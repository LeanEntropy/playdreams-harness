// 2.4 + 2.7 — the `knowledge` stream: only agent rows backed by an applied, sendable local lesson
// (and their text-free upgrade rows) leave; each is re-checked and withheld on any failure; knowledge chunks stay within the row and
// byte caps and never mix with other streams; the cursor moves over the contiguous prefix the
// collector acknowledged, and a response that does not add up acknowledges nothing.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KNOWLEDGE_EXPORTED, KNOWLEDGE_OUTBOX } from "../field-knowledge.mjs";
import { readCandidates, writeCandidate } from "../lesson-events.mjs";
import { TELEMETRY_LOG } from "../paths.mjs";
import { NEUTRAL, NOW, put, stage, staged } from "./agent-lesson.fixtures.test.mjs";
import { WITHHELD } from "./agent-lesson-store.mjs";
import { buildEnvelope, buildRecord, CLAIM_MAX } from "./field-knowledge-nomination.mjs";
import { exportNominations, readOutboxRows } from "./knowledge-outbox.mjs";
import { planChunks, uploadChunks } from "./telemetry-chunks.mjs";
import { readCursor, writeCursor } from "./telemetry-cursor.mjs";
import {
  ackKnowledge,
  KNOWLEDGE_MAX_BYTES,
  knowledgeEntries,
  recordWithheld,
  rowBytes,
} from "./telemetry-knowledge.mjs";
import { collectEntries } from "./telemetry-streams.mjs";

const lines = (root, rel) =>
  existsSync(join(root, rel))
    ? readFileSync(join(root, rel), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse)
    : [];
const outbox = (root) => readOutboxRows(root);
const strip = ({ eventId: _e, ...rest }) => rest;

async function applied(claim = NEUTRAL) {
  const root = await staged(`lesson: [method universal] ${claim}`);
  assert.equal(outbox(root).length, 1, "fixture: one applied lesson's outbox line");
  return root;
}

/** The same envelope under another source / claim, fingerprint and id recomputed. */
function variant(env, { claim = env.record.claim, source = env.meta.source, evidence } = {}) {
  const r = env.record;
  const record = buildRecord({
    agent: r.agent,
    scope: r.scope,
    engine: r.engine,
    kind: r.kind,
    claim,
    evidence: evidence ?? r.evidence,
  });
  const { proof, flags, observedIn, ...base } = env.meta;
  return buildEnvelope(
    record,
    source === "agent" ? { ...base, source, proof, flags, observedIn } : { ...base, source },
  );
}
const addRow = (root, row) =>
  appendFileSync(join(root, KNOWLEDGE_OUTBOX), `${JSON.stringify(row)}\n`);

/** A fake collector: `accepted` the first time an eventId is seen, `duplicate` after. */
function collector() {
  const seen = new Set();
  const got = [];
  const send = async (p) => {
    got.push(p);
    const ids = (p.knowledge ?? []).map((r) => r.eventId);
    const k = {
      accepted: ids.filter((i) => !seen.has(i)),
      duplicate: ids.filter((i) => seen.has(i)),
      rejected: [],
    };
    for (const i of ids) seen.add(i);
    return new Response(JSON.stringify({ ok: true, knowledge: k }));
  };
  return { got, send, rows: () => got.flatMap((p) => p.knowledge ?? []) };
}

async function sync(root, send, { commit = (c) => writeCursor(c, root) } = {}) {
  const { entries, ends, cursor, withheld } = collectEntries(root, { projectId: "pid" });
  recordWithheld(root, withheld, { now: NOW });
  return uploadChunks({
    chunks: planChunks(entries, ends, cursor),
    cursor,
    meta: { project: "p", projectId: "pid" },
    send,
    compact: () => {},
    commit,
    acks: { knowledge: (res, ch) => ackKnowledge(root, res, ch, { now: NOW }) },
  });
}

test("an applied agent row reaches the collector byte-identical, once; exported before the cursor", async () => {
  const root = await applied();
  const c = collector();
  await sync(root, c.send);
  assert.equal(c.rows().length, 1);
  assert.deepEqual(strip(c.rows()[0]), outbox(root)[0]);
  assert.ok(!JSON.stringify(c.rows()[0]).includes("ev="), "no ev= ref travels");
  assert.equal(readCursor(root).knowledge, 1);
  assert.deepEqual(
    lines(root, KNOWLEDGE_EXPORTED).map((l) => l.via),
    ["sync"],
  );
  await sync(root, async () => assert.fail("nothing left to send"));
});

test("manual, harvest, lesson and unbacked agent rows never leave; export --out still lists them", async () => {
  const root = await applied();
  const env = outbox(root)[0];
  const other = (n) => `${NEUTRAL.slice(0, -1)} in variant ${n}.`;
  for (const [i, source] of ["manual", "harvest", "lesson"].entries())
    addRow(root, variant(env, { claim: other(i), source }));
  addRow(root, variant(env, { claim: other(9), source: "agent" })); // no lesson behind this claim
  addRow(root, variant(env, { claim: env.record.claim.toUpperCase(), source: "agent" })); // same fp, claim differs
  const c = collector();
  const { withheld } = collectEntries(root, { projectId: "pid" });
  assert.deepEqual(
    withheld.map((w) => w.reason),
    ["no local agent lesson behind the row", "the row does not match its lesson"],
  );
  await sync(root, c.send);
  assert.deepEqual(
    c.rows().map((r) => r.meta.source),
    ["agent"],
  );
  assert.equal(c.rows()[0].record.claim, env.record.claim);
  assert.equal(readCursor(root).knowledge, 6, "skipped rows are passed");
  const out = join(root, "kb-export.jsonl");
  exportNominations(root, out, { now: NOW });
  const exported = lines(root, "kb-export.jsonl").map((e) => e.meta.source);
  assert.deepEqual(exported.slice(0, 3), ["manual", "harvest", "lesson"]);
});

test("a non-allowlisted evidence ref, a row the scrub would alter and a scanner error are withheld", async () => {
  const root = await applied();
  const env = outbox(root)[0];
  const docs = variant(env, { evidence: [{ ...env.record.evidence[0], ref: "docs/notes.md" }] });
  const rows = [{ lineNo: 0, rec: docs }];
  const a = knowledgeEntries(root, rows, { userNames: [] });
  assert.equal(a.entries.length, 0);
  assert.match(a.withheld[0].reason, /not on the central allowlist/);
  const b = knowledgeEntries(root, [{ lineNo: 0, rec: env }], { userNames: ["Pool"] });
  assert.match(b.withheld[0].reason, /scrub would alter/);
  const named = {
    userNames: [],
    projectNames: [env.record.claim.split(" ").slice(0, 3).join("-")],
  };
  const c = knowledgeEntries(root, [{ lineNo: 0, rec: env }], named);
  assert.deepEqual(c.entries, [], "a lesson naming the project is withheld, not altered");
  assert.match(c.withheld[0].reason, /scrub would alter/);
  const boom = () => {
    throw new Error("inventory truncated");
  };
  const d = knowledgeEntries(root, [{ lineNo: 0, rec: env }], { leak: boom, userNames: [] });
  assert.deepEqual(d.entries, []);
  assert.match(d.withheld[0].reason, /scanner error: inventory truncated/);
  assert.equal(recordWithheld(root, d.withheld, { now: NOW }), 1);
  assert.equal(recordWithheld(root, d.withheld, { now: NOW }), 0, "recorded once per reason");
  assert.equal(lines(root, WITHHELD).length, 1);
});

test("a 413 acknowledges nothing; the cursor holds and the next sync succeeds", async () => {
  const root = await applied();
  await assert.rejects(
    sync(root, async () => {
      throw new Error("HTTP 413");
    }),
  );
  assert.equal(readCursor(root).knowledge, 0);
  const c = collector();
  await sync(root, c.send);
  assert.equal(c.rows().length, 1);
  assert.equal(readCursor(root).knowledge, 1);
});

test("a knowledge row never shares a chunk with another stream", async () => {
  const root = await applied();
  put(root, TELEMETRY_LOG, `${JSON.stringify({ ts: "t", kind: "mcp", ctx: {}, eventId: "e1" })}\n`);
  const c = collector();
  await sync(root, c.send);
  assert.equal(c.got.length, 2);
  for (const p of c.got) {
    const k = (p.knowledge ?? []).length;
    const other = p.telemetry.length + p.insights.length + p.costs.length;
    assert.ok(k > 0 !== other > 0, "one kind per chunk");
  }
  assert.ok(!("knowledge" in c.got[0]), "a telemetry-only payload carries no knowledge array");
});

test("the largest valid lesson envelope is far below the byte cap", async () => {
  const root = await applied();
  const env = variant(outbox(root)[0], {
    claim: `${"Pool projectiles because spikes stutter ".repeat(8)}`.slice(0, CLAIM_MAX),
  });
  assert.ok(rowBytes({ eventId: "f".repeat(64), ...env }) < KNOWLEDGE_MAX_BYTES / 20);
});

test("a crash between the exported append and the cursor write resends; the collector says duplicate", async () => {
  const root = await applied();
  const c = collector();
  const crash = (cur) => {
    if (cur.knowledge > 0) throw new Error("crash after the exported append");
    writeCursor(cur, root);
  };
  await assert.rejects(sync(root, c.send, { commit: crash }));
  assert.equal(lines(root, KNOWLEDGE_EXPORTED).length, 1, "exported was written first");
  assert.equal(readCursor(root).knowledge, 0);
  await sync(root, c.send);
  assert.equal(c.rows().length, 2, "resent once");
  assert.equal(readCursor(root).knowledge, 1);
});

test("2.7: an upgrade row travels byte-identical behind its applied lesson; a resend is a duplicate", async () => {
  const root = await applied();
  await stage(root, `lesson: [method universal ev=feature:f-1] ${NEUTRAL}`);
  const up = outbox(root).find((r) => r.kind === "upgrade");
  assert.ok(up, "fixture: an upgrade row");
  const c = collector();
  await sync(root, c.send);
  assert.deepEqual(
    c.rows().map((r) => r.kind),
    ["field-knowledge-nomination", "upgrade"],
  );
  assert.deepEqual(strip(c.rows()[1]), up);
  writeCursor({ ...readCursor(root), knowledge: 0 }, root);
  await sync(root, c.send);
  assert.equal(c.rows().length, 4, "resent after a cursor loss, answered as duplicate");
  assert.equal(readCursor(root).knowledge, 2);
  const orphan = { ...up, fingerprint: "0123456789abcdef" };
  const k = knowledgeEntries(root, [{ lineNo: 0, rec: orphan }], { userNames: [] });
  assert.deepEqual(k.entries, []);
  assert.match(k.withheld[0].reason, /not in the outbox/);
});

test("a row whose lesson was rolled back, made local-only or deleted stays home", async () => {
  const cases = [
    ["rolled back", (r, c) => writeCandidate(r, { ...c, status: "rolled-back" }), /rolled-back/],
    [
      "local-only",
      (r, c) => writeCandidate(r, { ...c, kb: { ...c.kb, sendable: false } }),
      /local-only/,
    ],
    [
      "deleted",
      (r, c) => rmSync(join(r, ".playdreams/var/lessons", `${c.id}.json`)),
      /no local agent lesson/,
    ],
  ];
  for (const [name, change, why] of cases) {
    const root = await applied();
    change(root, readCandidates(root)[0]);
    const { entries, withheld } = collectEntries(root, { projectId: "pid" });
    assert.equal(entries.filter((e) => e.stream === "knowledge").length, 0, name);
    assert.match(withheld[0].reason, why, name);
  }
});
