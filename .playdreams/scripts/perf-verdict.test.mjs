import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_BUDGETS,
  MOBILE_MULTIPLIERS,
  perfVerdict,
  resolveBudget,
} from "./perf-verdict.mjs";

test("resolveBudget: profile defaults, mobile multipliers, overrides win", () => {
  const b2d = resolveBudget({});
  assert.deepEqual(b2d, DEFAULT_BUDGETS["2d"]);
  const mob = resolveBudget({ profile: "2d", mobile: true });
  assert.equal(mob.minFps, Math.round(55 * MOBILE_MULTIPLIERS.minFps));
  assert.equal(mob.maxMemoryMb, Math.round(512 * MOBILE_MULTIPLIERS.maxMemoryMb));
  const o = resolveBudget({ profile: "3d", overrides: { minFps: 30 } });
  assert.equal(o.minFps, 30, "override wins");
  assert.equal(o.maxDrawCalls, DEFAULT_BUDGETS["3d"].maxDrawCalls);
  // unknown profile falls back to 2d
  assert.equal(resolveBudget({ profile: "vr" }).minFps, DEFAULT_BUDGETS["2d"].minFps);
});

test("perfVerdict: within-budget report passes; breaches are itemized", () => {
  const budget = resolveBudget({});
  const good = perfVerdict({ fps: 60, frameMsP95: 12 }, budget);
  assert.equal(good.ok, true);
  assert.deepEqual(good.checked, ["fps", "frameMsP95"]);
  assert.ok(good.unchecked.includes("drawCalls"), "absent metrics are unchecked, not breaches");

  const bad = perfVerdict({ fps: 30, drawCalls: 900 }, budget);
  assert.equal(bad.ok, false);
  assert.deepEqual(
    bad.breaches.map((b) => b.metric),
    ["fps", "drawCalls"],
  );
  assert.equal(bad.advisory, true, "the channel is advisory by construction");
});

test("perfVerdict: an empty report is not-ok with a clear reason (nothing measured)", () => {
  const v = perfVerdict({}, resolveBudget({}));
  assert.equal(v.ok, false);
  assert.match(v.reason, /no perf metrics/);
  assert.deepEqual(v.breaches, []);
});
