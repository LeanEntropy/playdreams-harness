// The lines of a message: a proven `lesson:` becomes one entry in the owning role's project memory, one
// with open work waits, one without proof is only counted. No log, candidate or outbox row is written.
// `wrong:` switches an entry off at once; `used:` and `wrong: fk-…` stay local marks. Nothing prints.
import assert from "node:assert/strict";
import nodeFs, { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readCandidates, recordEvent } from "../lesson-events.mjs";
import { DESIGN_LOG, ENGINEERING_LOG, SCOPE_STATE } from "../paths.mjs";
import { readFeedback } from "./agent-feedback.mjs";
import { ART, NEUTRAL, NOW, project, put, stage } from "./agent-lesson.fixtures.test.mjs";
import { onStop } from "./agent-lesson-hooks.mjs";
import { STAGE_STATS } from "./agent-lesson-stage.mjs";
import { MARKS, readLines } from "./agent-lesson-store.mjs";
import { addEntry, readMemory } from "./agent-memory.mjs";

const PROVEN = `lesson: [ev=feature:f-1 for=projectile,shot] ${NEUTRAL}`;
const engine = { engine: { engine: "godot" } };
const godot = (feature = { id: "f-1", status: "done" }) => project({ feature, ...engine });
const marks = (root) => readLines(root, MARKS);
const stats = (root) => JSON.parse(readFileSync(join(root, STAGE_STATS), "utf8"));

test("a proven lesson is one memory entry; logs, candidates and the outbox stay as they were", async () => {
  const root = godot();
  const log = "# Engineering Log\r\n\n## 1. Old\n\nkept as it is  \n";
  put(root, ENGINEERING_LOG, log);
  const r = await stage(root, `Done.\n${PROVEN}`);
  const [e] = readMemory(root, "engineering");
  assert.deepEqual(r.staged, [e.id]);
  assert.equal(e.rule, NEUTRAL);
  assert.equal(e.kind, "failed");
  assert.equal(e.status, "active");
  assert.deepEqual(e.proof, { type: "feature-done", ref: "feature:f-1" });
  assert.deepEqual(e.where, { for: ["projectile", "shot"], feature: "f-1", engine: "godot" });
  assert.equal(readFileSync(join(root, ENGINEERING_LOG), "utf8"), log);
  assert.deepEqual(readCandidates(root), []);
  assert.equal(existsSync(join(root, ".playdreams/var/knowledge")), false);
  assert.deepEqual((await stage(root, PROVEN)).dropped, { duplicate: 1 }, "a replay adds nothing");
  assert.equal(readMemory(root, "engineering").length, 1);
});

test("an opinion, a foreign ref and an unknown one are counted, never stored", async () => {
  const root = godot();
  for (const line of [
    `lesson: [] ${NEUTRAL}`,
    `lesson: [method universal unproven] ${NEUTRAL}`,
    `lesson: [ev=feature:f-404] ${NEUTRAL}`,
  ])
    assert.deepEqual((await stage(root, line)).dropped, { unproven: 1 }, line);
  await stage(root, PROVEN, { session: "s2" }); // not that session's work
  assert.equal(stats(root).unproven, 4);
  assert.deepEqual(readMemory(root, "engineering"), []);
});

test("the owner of the subject gets the entry, whoever wrote it; a persona keeps its own", async () => {
  const root = godot();
  await stage(root, `lesson: [ev=feature:f-1] ${ART}`, { source: "main", edge: "turn:s1:a" });
  assert.equal(readMemory(root, "jen")[0].rule, ART);
  await stage(root, PROVEN, { subagentType: "civi" });
  assert.equal(readMemory(root, "civi")[0].rule, NEUTRAL);
  assert.equal(existsSync(join(root, DESIGN_LOG)), false);
  const none = project();
  assert.deepEqual((await stage(none, PROVEN, { source: "main" })).dropped, { "no-engine": 1 });
});

test("a lesson from open work waits, and is active at the Stop after the work is done", async () => {
  const root = godot({ id: "f-1", status: "built" });
  const r = await stage(root, PROVEN);
  assert.equal(r.staged.length, 0);
  assert.deepEqual(r.waiting, [readMemory(root, "engineering")[0].id]);
  const stop = () => onStop({ cwd: root, session_id: "s1", last_assistant_message: "" }, { root });
  await stop();
  assert.equal(readMemory(root, "engineering")[0].status, "waiting");
  const done = { feature: { id: "f-1", status: "done" }, ...engine };
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify(done));
  await stop();
  const [e] = readMemory(root, "engineering");
  assert.equal(e.status, "active");
  assert.equal(e.proof.type, "feature-done");
});

test("a gate decision is a `decision`", async () => {
  const root = project({ gates: { B_gdd: { status: "approved" } }, ...engine });
  const edge = { kind: "gate", name: "B_gdd", from: "pending", to: "approved" };
  recordEvent(root, edge, { session: "s1", now: NOW });
  await stage(root, `lesson: [ev=gate:B_gdd] ${NEUTRAL}`, { subagentType: "civi" });
  const [e] = readMemory(root, "civi");
  assert.equal(e.kind, "decision");
  assert.equal(e.where.feature, undefined);
});

test("wrong: <id> <reason> switches the entry off at once, only at the revision it names", async () => {
  const root = godot();
  await stage(root, PROVEN);
  const [{ id }] = readMemory(root, "engineering");
  await stage(root, `wrong: ${id}@7 an older reading`);
  assert.equal(readMemory(root, "engineering")[0].status, "active");
  await stage(root, `wrong: ${id} the pool is slower on the web build`);
  const [e] = readMemory(root, "engineering");
  assert.equal(e.status, "off");
  assert.equal(e.offReason, "the pool is slower on the web build");
  await stage(root, "wrong: LOG-civi-0a1b2c3d the shop moved to the map");
  assert.equal(readMemory(root, "civi")[0].suppress, true);
  assert.deepEqual(marks(root), [], "project memory leaves no mark");
});

test("a practice project stores nothing", async () => {
  const root = godot();
  put(root, ".playdreams/config.json", JSON.stringify({ practiceProject: true }));
  await stage(root, `${PROVEN}\nused: fk-civi-rule-0123456789`);
  assert.deepEqual(readMemory(root, "engineering"), []);
  const e = { role: "civi", kind: "ruling", rule: "x", proof: { type: "owner", ref: "y" } };
  assert.deepEqual(addEntry(root, e), { skipped: "practice" });
  assert.deepEqual(marks(root), []);
});

test("shared-record marks go to marks.jsonl, once per dispatch; no stdout", async () => {
  const root = godot();
  const writes = [];
  const orig = process.stdout.write;
  process.stdout.write = (s) => writes.push(s);
  const text =
    "used: fk-civi-rule-0123456789\nwrong: fk-jen-rule-1 ev=feature:f-1 — it broke the boss pacing";
  try {
    await Promise.all([stage(root, text, { subagentType: "jen" }), stage(root, text)]);
  } finally {
    process.stdout.write = orig;
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(
    marks(root)
      .map((m) => m.mark)
      .sort(),
    ["used", "wrong"],
  );
  assert.equal(readMemory(root, "jen")[0].id, "fk-jen-rule-1", "switched off here as well");
  const r = await stage(godot(), "no lesson lines at all");
  assert.deepEqual(r, { staged: [], waiting: [], marks: 0, dropped: {} });
});

// Task 6.3 (agent base/role-layer plan 10.1): a persona's `wrong:` mark is an agent-self feedback row.
test("a persona dispatch's wrong: mark is an agent-self feedback row, once; other dispatches none", async () => {
  const root = project();
  const text = "wrong: fk-jen-rule-1 ev=feature:f-1 — it broke the boss pacing";
  await stage(root, text, { subagentType: "jen" });
  await stage(root, text, { subagentType: "jen" });
  const rows = readFeedback({ root });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "lesson-wrong");
  assert.equal(rows[0].trust, "agent-self");
  assert.equal("text" in rows[0], false);
  const other = project();
  await stage(other, text);
  assert.deepEqual(readFeedback({ root: other }), []);
});

test("concurrent captures of one message store, mark and refuse once", async () => {
  const root = godot();
  const text = `${PROVEN}\nused: fk-engineering-method-0123456789\nlesson: [insight] Refused, because.`;
  await Promise.all([stage(root, text), stage(root, text), stage(root, text)]);
  assert.equal(readMemory(root, "engineering").length, 1);
  assert.equal(marks(root).length, 1);
  assert.equal(stats(root)["refused:bad-tag"], 1);
});

test("a mark that could not be written is written by the next capture", async () => {
  const root = godot();
  const appendFileSync = () => {
    throw new Error("EBUSY");
  };
  const text = "used: fk-civi-rule-0123456789";
  await stage(root, text, { fsLike: { ...nodeFs, appendFileSync } });
  assert.deepEqual(marks(root), []);
  await stage(root, text);
  assert.equal(marks(root).length, 1);
});
