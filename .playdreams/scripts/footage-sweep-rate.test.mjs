import assert from "node:assert/strict";
import { test } from "node:test";
import { framePeriodProblem } from "./footage-sweep-rate.mjs";

test("framePeriodProblem refuses a sweep whose frame period exceeds the shortest event", () => {
  // 1000 / 0.0734 ≈ 13624 ms per frame — far coarser than a 500 ms event floor.
  const p = framePeriodProblem({ fps: 0.0734, minEventMs: 500 });
  assert.match(p, /13624\.\d ms/, "it names the frame period");
  assert.match(p, /--min-event-ms is 500/);
});

test("framePeriodProblem passes a fine-enough sweep and an undeclared floor", () => {
  assert.equal(framePeriodProblem({ fps: 30, minEventMs: 500 }), null, "33 ms < 500 ms floor");
  assert.equal(framePeriodProblem({ fps: 30 }), null, "no minEventMs => no floor declared");
  assert.equal(
    framePeriodProblem({ fps: 0.0734 }),
    null,
    "coarse but no floor => nothing to refuse",
  );
});
