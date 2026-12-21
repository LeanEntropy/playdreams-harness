// 3.3 wiring: a lesson approved into the DESIGN LOG goes through the `lessons` lane + Civi's merge,
// never straight into the log; a rolled-back approval retracts its lane entry so no later merge
// resurrects it; and the merge also folds in whatever other lanes were waiting.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  appendLaneEntry,
  LESSON_LANE,
  laneFile,
  mergeLanes,
  pendingEntries,
  readLane,
} from "./design-log-lanes.mjs";
import { approve } from "./lesson-apply.mjs";
import { base, NOW, okRun, preview, project } from "./lesson-propose.fixtures.test.mjs";
import { addCandidate } from "./lesson-propose.mjs";
import { DESIGN_LOG } from "./paths.mjs";

const SEED = "# Design Log\n\n## 1. Seed\n\n> seed\n";
function seeded() {
  const root = project();
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), SEED);
  return root;
}

test("an approved design-log lesson is appended to the lessons lane, then merged", () => {
  const root = seeded();
  addCandidate(root, base({ lesson: "Lane lesson." }), { now: NOW, id: "L-1" });
  preview(root, "L-1");
  const out = approve(root, "L-1", { by: "civi", now: NOW, run: okRun });
  const lane = readLane(laneFile(root, LESSON_LANE));
  assert.equal(lane.length, 1);
  assert.equal(lane[0].lessonId, "L-1");
  assert.equal(out.laneEntry, lane[0].id);
  assert.match(
    readFileSync(join(root, DESIGN_LOG), "utf8"),
    /## 2\. Lesson — 2026-09-03\n\n> Lane lesson\./,
  );
  assert.deepEqual(pendingEntries(root), [], "nothing left for Civi's merge");
  assert.equal(mergeLanes({ root }).merged, 0, "a re-merge never duplicates the lesson");
});

test("a rolled-back approval retracts its lane entry; other lanes' entries merge again later", () => {
  const root = seeded();
  mkdirSync(join(root, ".playdreams/scripts"), { recursive: true });
  writeFileSync(join(root, ".playdreams/scripts/design-verify.test.mjs"), "// stub\n");
  appendLaneEntry("lane-a", { title: "Waiting decision", body: "from another lane" }, { root });
  addCandidate(root, base({ lesson: "Doomed lesson." }), { now: NOW, id: "L-2" });
  preview(root, "L-2");
  const out = approve(root, "L-2", {
    by: "civi",
    now: NOW,
    run: (argv) => ({ ok: false, argv, output: "1 failing" }),
  });
  assert.equal(out.rolledBack, true);
  assert.equal(readFileSync(join(root, DESIGN_LOG), "utf8"), SEED);
  const pending = pendingEntries(root);
  assert.deepEqual(
    pending.map((r) => r.title),
    ["Waiting decision"],
    "the lesson is retracted; the other lane's entry waits for the next merge",
  );
  mergeLanes({ root });
  const log = readFileSync(join(root, DESIGN_LOG), "utf8");
  assert.match(log, /## 2\. Waiting decision/);
  assert.doesNotMatch(log, /Doomed lesson/);
});
