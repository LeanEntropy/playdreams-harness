// THE PER-PERSONA SILENCE COUNTER. A persona that ran dispatches for a week and produced no lesson
// is the signal the field project never saw (0 lessons in a month). The SessionStart lesson banner
// names each persona with dispatches and 0 staged or withheld lessons over 7 days; silent otherwise.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { lessonBanner, writeCandidate } from "../lesson-events.mjs";
import { RUN_LOG } from "../paths.mjs";
import { silenceLines } from "./lesson-silence.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NOW = Date.parse("2026-11-03T12:00:00.000Z");
const day = (n) => new Date(NOW - n * 86400_000).toISOString();
function runs(rows) {
  const root = makeTempDir("pd-silence-");
  const p = join(root, RUN_LOG);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
  return root;
}
const row = (sub, d) => ({
  ts: day(d),
  role: `dispatch:${sub}`,
  model: "opus",
  outcome: "unreviewed",
});

test("a persona with dispatches and no lesson in 7 days is named; one with a lesson is not", () => {
  const root = runs([
    row("dani", 1),
    row("dani", 2),
    row("dani", 3),
    row("jen", 1),
    row("civi", 10),
    row("general-purpose", 1),
  ]);
  writeCandidate(root, {
    id: "L-j1",
    kind: "agent-lesson",
    role: "jen",
    status: "applied",
    lesson: "x",
    proposedAt: day(2),
  });
  const lines = silenceLines(root, { nowMs: NOW });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Dani: 3 dispatches, 0 lessons in 7 days/);
  assert.ok(lessonBanner(root, { nowMs: NOW }).some((l) => /Dani: 3 dispatches/.test(l)));
});

test("no persona dispatches, or no run log at all, prints nothing", () => {
  assert.deepEqual(silenceLines(runs([row("general-purpose", 1)]), { nowMs: NOW }), []);
  assert.deepEqual(silenceLines(makeTempDir("pd-silence-none-"), { nowMs: NOW }), []);
});

// Phase 2.3: an attempt writes start + end + claim rows; only the end row counts as one dispatch.
test("an attempt's start and claim rows are not extra dispatches", () => {
  const root = runs([
    { ...row("dani", 1), phase: "start", attemptId: "t1", outcome: "started" },
    { ...row("dani", 1), phase: "end", attemptId: "t1", outcome: "unverified" },
    { ...row("dani", 1), phase: "stop", attemptId: "t1", outcome: "unverified" },
  ]);
  assert.match(silenceLines(root, { nowMs: NOW })[0], /Dani: 1 dispatch, 0 lessons/);
});
