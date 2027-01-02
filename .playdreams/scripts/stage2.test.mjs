// Stage-2 integration tests: ties together the deterministic pieces that the
// Stage-1 review flagged as prose-only — the Stage-4 lock-free ownership
// partition, the feature reject/fix/re-review lifecycle, and the model-run
// telemetry pipeline (run-log -> model-report).
//
// NOTE: reconcile drift detection is LLM-driven (Civi/the orchestrator decides
// what a screenshot vs the GDD implies) and is NOT unit-testable here. It is
// covered behaviorally by reconcile-detect's `shouldArm` test (the arming
// heuristic) plus the `/reconcile` command. No test for it is added below.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { matrix } from "./model-report.mjs";
import { classifyPath } from "./ownership.mjs";
import { appendRun, readRuns } from "./run-log.mjs";
import { GateError, initState, setFeatureStatus } from "./scope-state.mjs";

// 1. Disjoint ownership — two parallel features write non-overlapping sets.
test("two parallel feature file-sets classify disjointly (jen vs dev)", () => {
  const jenFeature = [
    "scenes/ui/pause_menu.tscn",
    "scripts/ui/pause_menu.gd",
    "themes/menu.tres",
    ".jen/art-direction.json",
    "art/icons/pause.png",
  ];
  const devFeature = [
    "scripts/systems/pause_controller.gd",
    "scenes/systems/pause_manager.tscn",
    "autoloads/pause_state.gd",
    "tests/test_pause.gd",
  ];

  assert.deepEqual(new Set(jenFeature.map(classifyPath)), new Set(["jen"]));
  assert.deepEqual(new Set(devFeature.map(classifyPath)), new Set(["dev"]));

  // Zero overlap: no jen path is dev-classified and vice-versa.
  for (const p of jenFeature) assert.notEqual(classifyPath(p), "dev");
  for (const p of devFeature) assert.notEqual(classifyPath(p), "jen");
});

// 2. Feature lifecycle — full reject/fix/re-review loop, plus an illegal jump.
test("feature lifecycle: built->reviewed->fixed->reviewed->done", () => {
  const now = () => "2026-06-02T12:00:00.000Z";
  let s = initState({ name: "Pause Feature" }, now);
  s.feature = { id: "F-pause", title: "Pause Menu", status: "planned" };

  for (const next of ["built", "reviewed", "fixed", "reviewed", "done"]) {
    s = setFeatureStatus(s, next, now);
  }
  assert.equal(s.feature.status, "done");
});

test("feature lifecycle: an illegal transition throws GateError", () => {
  const s = initState({}, () => "t");
  s.feature = { id: "F1", title: "X", status: "reviewed" };
  // reviewed -> built is not allowed (only fixed | done).
  assert.throws(() => setFeatureStatus(s, "built", () => "t"), GateError);
});

// 3. Telemetry end-to-end — append mixed records, read back, verify the matrix.
test("telemetry e2e: appendRun -> readRuns -> matrix yields correct pass rates", () => {
  const dir = makeTempDir("stage2-telemetry-");
  const log = join(dir, "model-runs.jsonl");
  const now = () => "2026-06-02T12:00:00.000Z";
  try {
    // sonnet|implement: 3 runs, 2 pass + 1 fail  -> passRate 2/3
    appendRun(
      { role: "dev-worker", model: "sonnet", taskType: "implement", outcome: "pass" },
      log,
      now,
    );
    appendRun(
      { role: "dev-worker", model: "sonnet", taskType: "implement", outcome: "pass" },
      log,
      now,
    );
    appendRun(
      { role: "dev-worker", model: "sonnet", taskType: "implement", outcome: "fail" },
      log,
      now,
    );
    // opus|gdd: 2 runs, both pass -> passRate 1.0
    appendRun({ role: "civi", model: "opus", taskType: "gdd", outcome: "pass" }, log, now);
    appendRun({ role: "civi", model: "opus", taskType: "gdd", outcome: "pass" }, log, now);
    // haiku|validation: 2 runs, 1 partial + 1 fail -> passRate 0
    appendRun(
      { role: "validator", model: "haiku", taskType: "validation", outcome: "partial" },
      log,
      now,
    );
    appendRun(
      { role: "validator", model: "haiku", taskType: "validation", outcome: "fail" },
      log,
      now,
    );

    const rows = readRuns(log);
    assert.equal(rows.length, 7);

    const m = matrix(rows);

    assert.equal(m["sonnet|implement"].total, 3);
    assert.equal(m["sonnet|implement"].pass, 2);
    assert.equal(m["sonnet|implement"].fail, 1);
    assert.ok(Math.abs(m["sonnet|implement"].passRate - 2 / 3) < 1e-9);

    assert.equal(m["opus|gdd"].total, 2);
    assert.equal(m["opus|gdd"].passRate, 1);

    assert.equal(m["haiku|validation"].total, 2);
    assert.equal(m["haiku|validation"].partial, 1);
    assert.equal(m["haiku|validation"].fail, 1);
    assert.equal(m["haiku|validation"].passRate, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
