// Silent staging: one candidate per new claim with proof/flags/observedIn; replay, an existing claim
// in any status, store duplicates and owner refusals stage nothing; intake is unlimited (no per-role
// cap); marks go to marks.jsonl; nothing is printed.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readCandidates, readLedger, writeCandidate } from "../lesson-events.mjs";
import { readFeedback } from "./agent-feedback.mjs";
import { ART, NEUTRAL, project, put, stage } from "./agent-lesson.fixtures.test.mjs";
import { MARKS } from "./agent-lesson-store.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";
import { indexText, STORE_INDEX } from "./field-knowledge-store.mjs";
import { REFUSED_FEED } from "./lesson-flags.mjs";

const fpOf = (claim = NEUTRAL) =>
  fingerprintOf({
    agent: "engineering",
    scope: "universal",
    genre: null,
    engine: "godot",
    kind: "method",
    claim,
  });

const marks = (root) =>
  existsSync(join(root, MARKS))
    ? readFileSync(join(root, MARKS), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];

test("a dispatch lesson stages one candidate with proof, flags and observedIn, and one ledger edge", async () => {
  const root = project();
  const r = await stage(root, `done.\nlesson: [method universal ev=feature:f-1] ${NEUTRAL}`);
  assert.equal(r.staged.length, 1);
  const [c] = readCandidates(root);
  assert.equal(c.kind, "agent-lesson");
  assert.equal(c.role, "engineering");
  assert.equal(c.kb.engine, "godot");
  assert.equal(c.proof, "feature-done");
  assert.deepEqual(c.flags, []);
  assert.deepEqual(c.observedIn, { genre: null, engine: "godot" });
  assert.equal("offers" in c, false);
  assert.equal(typeof c.kb.sendable, "boolean");
  assert.equal(readLedger(root).filter((e) => e.kind === "proposal").length, 1);
  assert.equal(c.event, "proposal:dispatch:toolu_1");
});

test("the main session stages too; replay stages nothing new", async () => {
  const root = project();
  await stage(root, `lesson: [rule universal] ${ART}`, { source: "main", edge: "turn:s1:abc" });
  assert.equal(readCandidates(root)[0].role, "jen");
  const again = await stage(root, `lesson: [rule universal] ${ART}`, {
    source: "main",
    edge: "turn:s1:abc",
  });
  assert.equal(again.staged.length, 0);
  assert.equal(readCandidates(root).length, 1);
});

test("an existing claim in any status (rolled-back included) is not staged, whatever its spelling, role, scope or engine", async () => {
  for (const status of ["proposed", "applied", "rolled-back"]) {
    const root = project();
    await stage(root, `lesson: [method universal] ${NEUTRAL}`);
    writeCandidate(root, { ...readCandidates(root)[0], status });
    for (const line of [
      `lesson: [method universal] ${NEUTRAL}`,
      `lesson: [pitfall genre unity]   ${NEUTRAL.toUpperCase()}!!`,
    ]) {
      assert.equal((await stage(root, line)).staged.length, 0, `${status} ${line}`);
      assert.equal((await stage(root, line, { subagentType: "civi" })).staged.length, 0);
    }
    assert.equal(readCandidates(root).length, 1, status);
  }
});

test("an owner refusal: wrong or unsafe → not staged; not-general or already-covered → local-only", async () => {
  for (const [category, staged, sendable] of [
    ["wrong", 0, null],
    ["unsafe", 0, null],
    ["not-general", 1, false],
    ["already-covered", 1, false],
  ]) {
    const root = project();
    const feed = JSON.stringify([{ fingerprint: fpOf(), category }]);
    put(root, REFUSED_FEED, feed);
    put(root, STORE_INDEX, indexText({ [REFUSED_FEED]: feed }));
    const r = await stage(root, `lesson: [method universal] ${NEUTRAL}`);
    assert.equal(r.staged.length, staged, category);
    if (!staged) {
      assert.deepEqual(r.dropped, { refused: 1 }, category);
      continue;
    }
    const [c] = readCandidates(root);
    assert.equal(c.kb.sendable, sendable, category);
    assert.deepEqual(c.kb.reasons, ["refused by the owner"], category);
  }
  const corrupt = project();
  put(corrupt, REFUSED_FEED, "{not json");
  assert.equal((await stage(corrupt, `lesson: [method universal] ${NEUTRAL}`)).staged.length, 1);
  // an edited feed (hash no longer matches the shipped index) refuses nothing
  const edited = project();
  put(edited, STORE_INDEX, indexText({ [REFUSED_FEED]: "[]" }));
  put(edited, REFUSED_FEED, JSON.stringify([{ fingerprint: fpOf(), category: "wrong" }]));
  assert.equal((await stage(edited, `lesson: [method universal] ${NEUTRAL}`)).staged.length, 1);
});

test("a store duplicate is not staged and logs one confirms mark", async () => {
  const root = project();
  const fp = fpOf();
  const rel = ".playdreams/knowledge/engineering/universal.jsonl";
  const text = `${JSON.stringify({ fingerprint: fp })}\n`;
  put(root, rel, text);
  put(root, STORE_INDEX, indexText({ [rel]: text }));
  const r = await stage(root, `lesson: [method universal] ${NEUTRAL}`);
  assert.equal(r.staged.length, 0);
  assert.equal(marks(root).filter((m) => m.mark === "confirms").length, 1);
});

test("an unproven lesson stages; intake is unlimited (no per-role cap)", async () => {
  const root = project();
  for (let i = 0; i < 50; i++)
    writeCandidate(root, {
      id: `L-20261026-${String(i).padStart(6, "0")}`,
      kind: i % 2 ? "agent-lesson" : "agent-finding",
      role: "engineering",
      lesson: `claim number ${i} about engines`,
      proposedAt: "2026-10-25T09:00:00.000Z",
      status: "applied",
    });
  const r = await stage(root, `lesson: [method universal] ${NEUTRAL}`);
  assert.equal(r.staged.length, 1);
  assert.deepEqual(r.dropped, {});
  assert.equal(readCandidates(root).find((c) => c.id === r.staged[0]).proof, "unproven");
});

test("marks go to marks.jsonl; a message with no marker reads nothing; no stdout", async () => {
  const root = project();
  const writes = [];
  const orig = process.stdout.write;
  process.stdout.write = (s) => writes.push(s);
  try {
    await stage(
      root,
      "used: fk-civi-rule-0123456789\nwrong: fk-jen-rule-1 ev=feature:f-1 — it broke the boss pacing\nmoved: L-20261026-abcdef",
    );
  } finally {
    process.stdout.write = orig;
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(
    marks(root).map((m) => m.mark),
    ["used", "wrong", "moved"],
  );
  const r = await stage(project(), "no lesson lines at all");
  assert.deepEqual(r, { staged: [], upgraded: [], marks: 0, dropped: {} });
});

// Task 6.3 (agent base/role-layer plan 10.1): a persona's `wrong:` mark is an agent-self feedback row.
test("a persona dispatch's wrong: mark is an agent-self feedback row, once; other dispatches none", async () => {
  const root = project();
  const text = "wrong: fk-jen-rule-1 ev=feature:f-1 — it broke the boss pacing";
  await stage(root, text, { subagentType: "jen" });
  await stage(root, text, { subagentType: "jen" });
  const rows = readFeedback({ root });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].role, "jen");
  assert.equal(rows[0].kind, "lesson-wrong");
  assert.equal(rows[0].trust, "agent-self");
  assert.equal(rows[0].ref, "fk-jen-rule-1");
  assert.equal("text" in rows[0], false);
  const other = project();
  await stage(other, text);
  assert.deepEqual(readFeedback({ root: other }), []);
});

test("no known engine drops a neutral main-session line and counts it", async () => {
  const root = project();
  const r = await stage(root, `lesson: [method universal] ${NEUTRAL}`, {
    source: "main",
    ctx: { engine: "", genre: "" },
  });
  assert.deepEqual(r.dropped, { "no-engine": 1 });
  assert.equal(
    JSON.parse(readFileSync(join(root, ".playdreams/var/state/lesson-stage-stats.json"), "utf8"))[
      "no-engine"
    ],
    1,
  );
});
