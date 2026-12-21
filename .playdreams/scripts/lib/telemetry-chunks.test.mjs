import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_INSIGHTS, HARNESS_INSIGHTS_PROCESSED, TELEMETRY_LOG } from "../paths.mjs";
import { failureLine } from "../telemetry-banner.mjs";
import { collectEntries, compactQueue, TELEMETRY_ENDPOINT } from "../telemetry-sync.mjs";
import { CHUNK_ROWS, planChunks, splitChunk, uploadChunks } from "./telemetry-chunks.mjs";
import { readCursor, writeCursor } from "./telemetry-cursor.mjs";
import { acquireSyncLock, postBatch, readLastSync, recordSync } from "./telemetry-upload.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function project(nTelemetry, nInsights = 0) {
  const root = makeTempDir("tel-chunks-");
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  const rows = Array.from({ length: nTelemetry }, (_, i) =>
    JSON.stringify({ ts: `t${i}`, kind: "mcp", ctx: {}, eventId: `e${i}` }),
  );
  writeFileSync(join(root, TELEMETRY_LOG), rows.length ? `${rows.join("\n")}\n` : "");
  const ins = Array.from({ length: nInsights }, (_, i) =>
    JSON.stringify({ ts: `i${i}`, category: "gotcha", observation: `o${i}`, fingerprint: `f${i}` }),
  );
  writeFileSync(join(root, HARNESS_INSIGHTS), ins.length ? `${ins.join("\n")}\n` : "");
  return root;
}

// One sync run over real files: collect, plan, upload with the given `send`.
async function syncOnce(root, send) {
  const { entries, ends, cursor } = collectEntries(root, { projectId: "pid" });
  const chunks = planChunks(entries, ends, cursor);
  return uploadChunks({
    chunks,
    cursor,
    meta: { project: "p", projectId: "pid" },
    send,
    compact: (n) => compactQueue(root, n),
    commit: (c) => writeCursor(c, root),
  });
}

test("a 10k-row backlog goes up in chunks of at most CHUNK_ROWS, each row once", async () => {
  const root = project(10_000);
  const sent = [];
  const r = await syncOnce(root, async (p) => sent.push(p.telemetry.map((x) => x.eventId)));
  assert.equal(r.chunks, Math.ceil(10_000 / CHUNK_ROWS));
  assert.ok(sent.every((c) => c.length <= CHUNK_ROWS));
  const all = sent.flat();
  assert.equal(all.length, 10_000);
  assert.equal(new Set(all).size, 10_000);
  assert.equal(readCursor(root).telemetry, 10_000);
  assert.equal((await syncOnce(root, async () => assert.fail("nothing left"))).sent, 0);
});

test("a failed chunk keeps the accepted ones and the next run resumes at the failed chunk", async () => {
  const root = project(5_000);
  let calls = 0;
  await assert.rejects(
    syncOnce(root, async () => {
      if (++calls === 2) throw new Error("HTTP 500");
    }),
    (err) => err.sent === CHUNK_ROWS,
  );
  assert.equal(readCursor(root).telemetry, CHUNK_ROWS, "chunk 1 committed, chunk 2 not");
  const resent = [];
  await syncOnce(root, async (p) => resent.push(...p.telemetry.map((x) => x.eventId)));
  assert.equal(resent[0], `e${CHUNK_ROWS}`, "resumes exactly at the failed chunk");
  assert.equal(resent.length, 5_000 - CHUNK_ROWS);
});

test("insights spanning chunks are compacted as each chunk is accepted", async () => {
  const root = project(CHUNK_ROWS - 1, 3); // chunk 1 = 1999 telemetry + 1 insight; chunk 2 = 2 insights
  const got = [];
  await syncOnce(root, async (p) => got.push(...p.insights.map((i) => i.observation)));
  assert.deepEqual(got, ["o0", "o1", "o2"]);
  assert.equal(readFileSync(join(root, HARNESS_INSIGHTS), "utf8"), "");
  const archived = readFileSync(join(root, HARNESS_INSIGHTS_PROCESSED), "utf8").trim().split("\n");
  assert.equal(archived.length, 3);
  assert.equal(readCursor(root).insights, 0);
});

test("a forced 500 is recorded, and the banner line appears from the second failure", async () => {
  const root = makeTempDir("tel-500-");
  const fetch500 = async () => ({ ok: false, status: 500 });
  // A stubbed fetch never leaves the process, so the test-run no-egress switch is not in play: {}.
  // A keyed post is pinned to a PlayDreams origin (C1), so the 500 must come from the real endpoint.
  const send = () => postBatch(TELEMETRY_ENDPOINT, "k", { telemetry: [] }, fetch500, {});
  for (let i = 0; i < 2; i++) {
    await assert.rejects(send(), (err) => {
      recordSync(root, { ok: false, err: err.message });
      return /HTTP 500/.test(err.message);
    });
    const line = failureLine(readLastSync(root));
    if (i === 0) assert.equal(line, null, "one failure is not worth a line");
    else assert.match(line, /failed 2 times in a row \(last: HTTP 500/);
  }
  recordSync(root, { ok: true, count: 1 });
  assert.equal(readLastSync(root).consecutiveFailures, 0);
  assert.equal(failureLine(readLastSync(root)), null);
});

test("one sync at a time: the lock is exclusive, released, and a stale one is taken over", () => {
  const root = makeTempDir("tel-lock-");
  const release = acquireSyncLock(root);
  assert.ok(release);
  assert.equal(acquireSyncLock(root), null, "a second sync is refused while the first runs");
  release();
  const again = acquireSyncLock(root);
  assert.ok(again, "released means free");
  assert.ok(
    acquireSyncLock(root, { now: () => Date.now() + 11 * 60_000 }),
    "a crashed run's lock goes stale",
  );
});

const tooLarge = () => Object.assign(new Error("HTTP 413"), { status: 413 });

test("a chunk refused as too large (413) is halved and retried until it fits; every row lands once", async () => {
  const root = project(1_200, 3);
  const sent = [];
  const sizes = [];
  const r = await syncOnce(root, async (p) => {
    const n = p.telemetry.length + p.insights.length;
    if (n > 150) throw tooLarge();
    sizes.push(n);
    sent.push(...p.telemetry.map((x) => x.eventId), ...p.insights.map((x) => x.observation));
  });
  assert.ok(sizes.every((n) => n <= 150));
  assert.equal(sent.length, 1_203);
  assert.equal(new Set(sent).size, 1_203);
  assert.equal(r.dropped, 0);
  assert.equal(readCursor(root).telemetry, 1_200);
  assert.equal(
    readFileSync(join(root, HARNESS_INSIGHTS), "utf8"),
    "",
    "the insights were archived",
  );
  assert.equal((await syncOnce(root, async () => assert.fail("nothing left"))).sent, 0);
});

test("a single row refused at any size is dropped with one onDrop call and never wedges the upload", async () => {
  const root = project(40);
  const { entries, ends, cursor } = collectEntries(root, { projectId: "pid" });
  const dropped = [];
  const sent = [];
  const r = await uploadChunks({
    chunks: planChunks(entries, ends, cursor),
    cursor,
    meta: { project: "p", projectId: "pid" },
    send: async (p) => {
      if (p.telemetry.some((x) => x.eventId === "e17")) throw tooLarge();
      sent.push(...p.telemetry.map((x) => x.eventId));
    },
    compact: () => {},
    commit: (c) => writeCursor(c, root),
    onDrop: (e) => dropped.push(e.rec.eventId),
  });
  assert.deepEqual(dropped, ["e17"]);
  assert.equal(r.dropped, 1);
  assert.equal(sent.length, 39);
  assert.ok(!sent.includes("e17"));
  assert.equal(readCursor(root).telemetry, 40, "the cursor moved past the dropped row");
  await assert.rejects(
    syncOnce(project(3), async () => {
      throw Object.assign(new Error("HTTP 429"), { status: 429 });
    }),
    (err) => err.status === 429 && err.sent === 0,
    "any other refusal still holds the cursor",
  );
});

test("splitChunk: a stream continuing into the second half advances to its last row in the first", () => {
  const e = (stream, lineNo) => ({ stream, lineNo, rec: {} });
  const ch = {
    entries: [e("telemetry", 0), e("telemetry", 1), e("costs", 4), e("insights", 2)],
    advance: { telemetry: 5, costs: 9, insights: 3, runs: 7 },
  };
  const [a, b] = splitChunk({
    ...ch,
    entries: [ch.entries[0], ch.entries[2], ch.entries[1], ch.entries[3]],
  });
  assert.deepEqual(a.advance, { telemetry: 1, costs: 9, runs: 7 });
  assert.deepEqual(b.advance, { telemetry: 5, insights: 3 });
});
