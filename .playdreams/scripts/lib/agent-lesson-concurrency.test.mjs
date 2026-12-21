// CONCURRENT STAGING STAGES ONCE. Two capture points can stage the same message at the same time (a
// foreground dispatch's PostToolUse and its SubagentStop are separate hook processes). Staging took a
// snapshot of the candidates, then awaited the send check before writing a randomly named file, so
// both calls staged; marks and refusals were check-then-append too. Every first-time write now goes
// through an ATOMIC deterministic reservation (exclusive create, keyed on the claim key / mark key /
// refusal key). The key is normalized TEXT equality — not semantic dedupe.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readCandidates } from "../lesson-events.mjs";
import { NEUTRAL, project, stage } from "./agent-lesson.fixtures.test.mjs";
import { claimKey } from "./agent-lesson-line.mjs";
import { reserve } from "./agent-lesson-stage.mjs";
import { MARKS, readLines, WITHHELD } from "./agent-lesson-store.mjs";

const TEXT = [
  `lesson: [method universal] ${NEUTRAL}`,
  "used: fk-engineering-method-0123456789",
  "lesson: [insight universal] An unknown kind is refused, because the grammar is closed.",
].join("\n");
const godot = () =>
  project({ feature: { id: "f-1", status: "done" }, engine: { engine: "godot" } });

test("two concurrent stagings of one message stage, mark and refuse exactly once", async () => {
  const root = godot();
  await Promise.all([stage(root, TEXT), stage(root, TEXT), stage(root, TEXT)]);
  assert.equal(readCandidates(root).length, 1);
  assert.equal(readLines(root, MARKS).length, 1);
  assert.equal(readLines(root, WITHHELD).filter((w) => w.stage === "parse").length, 1);
});

test("a claim another process already reserved is a duplicate here", async () => {
  const root = godot();
  assert.ok(reserve(root, "claim", claimKey(NEUTRAL)), "held, in flight, by this live process");
  assert.equal(reserve(root, "claim", claimKey(NEUTRAL)), null, "exclusive");
  const r = await stage(root, `lesson: [method universal] ${NEUTRAL}`);
  assert.equal(r.staged.length, 0);
  assert.equal(r.dropped.duplicate, 1);
});
