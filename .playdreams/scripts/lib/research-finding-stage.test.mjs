// 6.6 — finding staging: per-path scan state (mtime and size in either direction, content hash);
// one `agent-finding` candidate per valid finding line, filed by role directory and attribution
// rule 1, with its class, review-by date and cited sources only; the shared dedupe and refusals; no
// intake cap; silent, never throws, cheap when nothing changed.
import assert from "node:assert/strict";
import nodeFs, { existsSync, readFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readCandidates, writeCandidate } from "../lesson-events.mjs";
import { CTX, NOW, project, put } from "./agent-lesson.fixtures.test.mjs";
import { STAGE_STATS } from "./agent-lesson-stage.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";
import { indexText, STORE_INDEX } from "./field-knowledge-store.mjs";
import { REFUSED_FEED } from "./lesson-flags.mjs";
import { NOTE, writeNote } from "./research.fixtures.test.mjs";
import { changedNotes, FINDING_SCAN, stageFindings } from "./research-finding-stage.mjs";

const CLAIM =
  "Store listing video under 30 s converts better for casual mobile titles, because viewers drop off before the first tap.";
const NEUTRAL_CLAIM =
  "Short tutorial videos beat long ones for retention of new players, because attention falls off after a minute.";
const run = (root, over = {}) => stageFindings({ root, ctx: CTX, now: NOW, ...over });
const findings = (root) => readCandidates(root).filter((c) => c.kind === "agent-finding");

test("a new Dani note with a finding -> one candidate under dani; replay stages nothing", async () => {
  const root = project();
  const rel = writeNote(root, "dani", "video-length", NOTE());
  const r = await run(root);
  assert.equal(r.staged.length, 1);
  const [c] = findings(root);
  assert.equal(c.role, "dani");
  assert.equal(c.proof, "sourced");
  assert.equal(c.class, "market");
  assert.equal(c.reviewBy, "2027-04-01");
  assert.equal(c.lesson, CLAIM);
  assert.equal(c.sources.length, 2);
  assert.equal(c.notePath, rel);
  assert.equal(c.kb.kind, "finding");
  assert.equal(c.kb.sendable, true, c.kb.reasons?.join());
  assert.equal(c.status, "proposed");
  assert.deepEqual((await run(root)).staged, [], "replay -> nothing new");
  // only the cited sources travel with the candidate
  const one = project();
  writeNote(one, "dani", "video-one", NOTE({ finding: `${CLAIM} [src=2]` }));
  await run(one);
  assert.deepEqual(
    findings(one)[0].sources.map((s) => s.title),
    ["Store listing best practices"],
  );
});

test("design -> reviewBy null; no finding line -> nothing; a Jen note on growth -> dani", async () => {
  const root = project();
  writeNote(
    root,
    "dani",
    "evergreen",
    NOTE({ class: "design", finding: `${NEUTRAL_CLAIM} [src=1]` }),
  );
  writeNote(root, "dani", "plain", NOTE({ finding: null, summary: "Another summary line." }));
  writeNote(root, "jen", "growth-from-art", NOTE({ summary: "Third summary here." }));
  await run(root);
  const all = findings(root);
  assert.equal(all.length, 2);
  assert.equal(all.find((c) => c.class === "design").reviewBy, null);
  const growth = all.find((c) => c.notePath.includes("/jen/"));
  assert.equal(growth.role, "dani", "rule 1: one domain fires -> its owner");
});

test("two notes with the same mtime both stage; an edit with an older mtime is re-read", async () => {
  const root = project();
  const a = writeNote(root, "dani", "a-note", NOTE({ finding: `${NEUTRAL_CLAIM} [src=1]` }));
  const b = writeNote(root, "dani", "b-note", NOTE({ finding: `${CLAIM} [src=1]` }));
  const t = new Date("2026-10-01T00:00:00Z");
  utimesSync(join(root, a), t, t);
  utimesSync(join(root, b), t, t);
  assert.equal((await run(root)).staged.length, 2);
  const c = writeNote(root, "civi", "c-note", NOTE({ finding: null }));
  await run(root);
  const before = statSync(join(root, c)).mtimeMs;
  const claim = "Players forgive a hard level when the retry costs under five seconds of travel.";
  writeNote(root, "civi", "c-note", NOTE({ finding: `${claim} [src=1]` }));
  const old = new Date(before - 86_400_000);
  utimesSync(join(root, c), old, old);
  assert.equal((await run(root)).staged.length, 1, "an older mtime is still a change");
  // touched with unchanged content: read, hashed, nothing new
  const now = new Date();
  utimesSync(join(root, c), now, now);
  assert.equal((await run(root)).staged.length, 0);
  const scan = JSON.parse(readFileSync(join(root, FINDING_SCAN), "utf8"));
  assert.equal(scan.notes[c].sha256.length, 64);
});

test("no intake cap: a finding stages beside many recent candidates; the scan keeps no retry list", async () => {
  const root = project();
  for (let i = 0; i < 50; i++)
    writeCandidate(root, {
      id: `L-20261026-${String(i).padStart(6, "0")}`,
      kind: "agent-lesson",
      role: "dani",
      lesson: `filler ${i}`,
      proposedAt: NOW(),
      status: "applied",
    });
  writeNote(root, "dani", "many", NOTE());
  const r = await run(root);
  assert.deepEqual([r.staged.length, r.dropped], [1, {}]);
  assert.equal("retry" in JSON.parse(readFileSync(join(root, FINDING_SCAN), "utf8")), false);
});

test("engineering with no engine -> counted; refused wrong -> not staged; a refused source -> local", async () => {
  const root = project();
  const claim =
    "Pooling short-lived particles avoids frame spikes on low-end phones, because allocation stalls the main thread.";
  writeNote(root, "engineering", "pooling", NOTE({ class: "engine", finding: `${claim} [src=1]` }));
  const r = await run(root, { ctx: { engine: "", genre: "" } });
  assert.deepEqual([r.staged.length, r.dropped["no-engine"]], [0, 1]);
  const stats = JSON.parse(readFileSync(join(root, STAGE_STATS), "utf8"));
  assert.equal(stats["finding-no-engine"], 1);

  const refused = project();
  const fp = fingerprintOf({
    agent: "dani",
    scope: "universal",
    genre: null,
    engine: "any",
    kind: "finding",
    claim: CLAIM,
  });
  const feed = JSON.stringify([{ fingerprint: fp, category: "wrong" }]);
  put(refused, REFUSED_FEED, feed);
  put(refused, STORE_INDEX, indexText({ [REFUSED_FEED]: feed }));
  writeNote(refused, "dani", "video-length", NOTE());
  assert.deepEqual((await run(refused)).dropped, { refused: 1 });

  const named = project({ project: { name: "Zephyrion" }, feature: { id: "f-1", status: "done" } });
  writeNote(
    named,
    "dani",
    "video-length",
    NOTE({
      sources: ["https://example.com/zephyrion-review | A public review | 2026-10-01"],
      finding: `${CLAIM} [src=1]`,
    }),
  );
  await run(named);
  const [c] = findings(named);
  assert.equal(c.kb.sendable, false);
  assert.match(c.kb.reasons.join(), /names project content — "Zephyrion"/);
});

test("silent, never throws, and cheap when no note changed", async () => {
  const root = project();
  writeNote(root, "dani", "video-length", NOTE());
  const log = console.log;
  let printed = 0;
  console.log = () => printed++;
  try {
    await run(root);
  } finally {
    console.log = log;
  }
  assert.equal(printed, 0);
  const broken = {
    readdirSync: () => {
      throw new Error("boom");
    },
    readFileSync: () => {
      throw new Error("boom");
    },
  };
  assert.deepEqual(await run(root, { fsLike: broken }), { staged: [], dropped: {} });
  // The deterministic half: a run over an unchanged note stats it, never reads or rewrites it.
  const touched = [];
  const spy = {
    ...nodeFs,
    readFileSync: (f, ...rest) => {
      touched.push(`read ${String(f).replaceAll("\\", "/")}`);
      return nodeFs.readFileSync(f, ...rest);
    },
    writeFileSync: (f, ...rest) => {
      touched.push(`write ${String(f).replaceAll("\\", "/")}`);
      return nodeFs.writeFileSync(f, ...rest);
    },
  };
  assert.deepEqual(await run(root, { fsLike: spy }), { staged: [], dropped: {} });
  assert.deepEqual(
    touched.filter((x) => x.includes("/research/") || x.startsWith("write ")),
    [],
    "an unchanged note was read or the scan state rewritten",
  );
  // The timing half, judged against a same-process baseline measured INTERLEAVED with it: the
  // change detection alone (changedNotes), the work no run can skip. A loaded full suite slowed a
  // fixed 5 ms budget past itself (5.45 ms fastest of 20 mid-suite, well under 1 ms alone); load
  // inflates both sides together, while re-reading, re-hashing or re-staging an unchanged note
  // costs every run, the fastest included.
  const times = [];
  const base = [];
  for (let i = 0; i < 20; i++) {
    let t = process.hrtime.bigint();
    changedNotes(root);
    base.push(Number(process.hrtime.bigint() - t) / 1e6);
    t = process.hrtime.bigint();
    await run(root);
    times.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  const fastest = Math.min(...times);
  const floor = Math.min(...base);
  assert.ok(
    fastest < 2 * floor + 1,
    `fastest of ${times.length} runs: ${fastest} ms with no changed note; detection alone ${floor} ms`,
  );
  assert.equal(existsSync(join(root, ".playdreams/var/lessons/finding-scan.json")), false);
});

test("both capture points stage a changed note; the next Stop applies it", async () => {
  const { onPostTool, onStop, lessonsNeedStop } = await import("./agent-lesson-hooks.mjs");
  const root = project();
  writeNote(root, "dani", "video-length", NOTE());
  const payload = { tool_name: "Task", tool_response: "done, no marker here", session_id: "s1" };
  assert.equal(await onPostTool(payload, { root }), null, "no lesson marker: nothing returned");
  assert.equal(findings(root).length, 1, "the dispatch capture point staged the finding");
  assert.equal(lessonsNeedStop(root), true, "a proposed finding needs the Stop step");
  const main = project();
  writeNote(main, "civi", "levels", NOTE({ finding: `${NEUTRAL_CLAIM} [src=1]` }));
  assert.equal(
    await onStop({ last_assistant_message: "all done", session_id: "s2" }, { root: main }),
    null,
  );
  assert.equal(findings(main)[0].status, "applied", "staged and applied at the same Stop");
});
