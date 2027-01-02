import assert from "node:assert/strict";
import { test } from "node:test";
import { compareExpectation, compareTraces, exactEqual } from "./conformance-compare.mjs";

const TOL = { durationS: 0.04 };
const FPS_24 = 145 / 6;
const F24 = 1 / FPS_24;
// A duration claim is only scoreable once it is region-bound (trace-durations.mjs).
const BOUND = {
  measuredRegion: { label: "scoreNum", x: 228, y: 70, w: 130, h: 44 },
  edges: { start: "first-motion", end: "motion-ceases" },
  captureFps: FPS_24,
};
// ...and only once the BUILD's answer is an OBSERVED interval rather than a declared constant
// (duration-evidence.mjs). `obs` is the minimum well-formed measurement; duration-evidence.test.mjs
// owns the refusals, so every duration row below is about the tolerance model, not the provenance.
const obs = (valueS) => ({
  valueS,
  evidence: "observed",
  startS: 0.25,
  endS: 0.25 + valueS,
  frames: 9,
  source: "test sampler",
});
const NO_COUNTS = {
  pass: 0,
  fail: 0,
  measured: 0,
  untestable: 0,
  unresolvable: 0,
};

function ref(expect, claim = {}) {
  return {
    limits: { fps: FPS_24, frameIntervalS: F24, durationWorstCaseS: F24 },
    tolerances: {
      durationS: 0.04,
      scoreExact: true,
      transitionOrder: "strict",
      lockoutBound: "upper",
    },
    claims: [{ id: expect.claimId, loadBearing: true, ...claim }],
    actions: [
      {
        id: "ACT-001",
        atS: 1,
        input: { kind: "tap" },
        expect: [expect],
        evidence: { frames: [1], labelledBy: "human", confidence: "high" },
      },
    ],
  };
}

test("exactEqual compares structures, not references", () => {
  assert.equal(exactEqual({ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 }), true);
  assert.equal(exactEqual({ a: 1 }, { a: 1, b: 2 }), false);
  assert.equal(exactEqual([1, 2], { 0: 1, 1: 2 }), false);
});

test("a state-transition mismatch FAILS with the claim id in the message", () => {
  const e = {
    claimId: "RULE-007",
    kind: "state-transition",
    from: "idle",
    to: "resolving",
    byS: 0.05,
  };
  const bad = compareExpectation(e, { from: "idle", to: "idle", atS: 0.01 }, TOL);
  assert.equal(bad.verdict, "fail");
  assert.match(bad.detail, /RULE-007/);
  assert.match(bad.detail, /no tolerance/);
  assert.equal(
    compareExpectation(e, { from: "idle", to: "resolving", atS: 0.02 }, TOL).verdict,
    "pass",
  );
});

test("a state transition that arrives LATE fails even with the right states", () => {
  const e = {
    claimId: "RULE-007",
    kind: "state-transition",
    from: "idle",
    to: "resolving",
    byS: 0.05,
  };
  assert.equal(
    compareExpectation(e, { from: "idle", to: "resolving", atS: 0.5 }, TOL).verdict,
    "fail",
  );
});

test("an outcome is a rule: exact, with no tolerance", () => {
  const e = { claimId: "RULE-011", kind: "outcome", field: "score.delta", value: 250 };
  assert.equal(compareExpectation(e, { value: 250 }, TOL).verdict, "pass");
  assert.equal(compareExpectation(e, { value: 251 }, TOL).verdict, "fail");
  // structural outcomes compare structurally
  const s = {
    claimId: "RULE-002",
    kind: "outcome",
    field: "score.law",
    value: { base: 100, increment: 25 },
  };
  assert.equal(compareExpectation(s, { value: { increment: 25, base: 100 } }, TOL).verdict, "pass");
  assert.equal(compareExpectation(s, { value: { increment: 30, base: 100 } }, TOL).verdict, "fail");
});

test("a GATED duration inside tolerance passes and one outside fails, with the error reported", () => {
  // Only claims at or above the 1.5 s cutoff are gated at all — below it a 0.5 s
  // window could not fail an implementation under a doubling.
  const e = { claimId: "FEEL-003", kind: "duration", field: "anim.pop", valueS: 2.0 };
  const ctx = { claim: { id: "FEEL-003", field: "anim.pop", ...BOUND } };
  const ok = compareExpectation(e, obs(2.4), TOL, ctx);
  assert.equal(ok.verdict, "pass");
  assert.ok(Math.abs(ok.deltaS - 0.4) < 1e-6);
  assert.equal(ok.captureFps, FPS_24, "the capture rate is still recorded, as provenance");
  assert.equal(ok.tolerance.dominant, "floor");
  const bad = compareExpectation(e, obs(2.7), TOL, ctx);
  assert.equal(bad.verdict, "fail");
  assert.ok(Math.abs(bad.deltaS - 0.7) < 1e-6);
  assert.match(bad.detail, /2000 ms/);
  assert.match(bad.detail, /perceptual floor/, "the dominant term is reported alongside it");
});

test("an 11 ms difference is not treated as significant", () => {
  // FEEL-001 exactly as it stood: 0.2168 s measured against 0.2276 s claimed.
  // The old model called that a pass inside a 62 ms window, as though 11 ms had
  // been adjudicated. It is noise on a claim too short to gate at all.
  const e = { claimId: "FEEL-001", kind: "duration", field: "anim.scoreCountUp", valueS: 0.2276 };
  const ctx = { claim: { id: "FEEL-001", field: "anim.scoreCountUp", ...BOUND } };
  const r = compareExpectation(e, obs(0.2168), TOL, ctx);
  assert.equal(r.verdict, "measured", "not a pass — nothing was decided by 11 ms");
  assert.notEqual(r.verdict, "fail");
  assert.ok(Math.abs(r.deltaS - 0.0108) < 1e-4, "the number is still reported");
  assert.equal(r.outlier, false);
  assert.equal(r.gating.gated, false);
});

test("a sub-cutoff duration is MEASURED: reported, never passed, never blocking", () => {
  const e = { claimId: "FEEL-003", kind: "duration", field: "anim.pop", valueS: 0.269 };
  const claim = { id: "FEEL-003", field: "anim.pop", ...BOUND, loadBearing: true };
  const r = compareExpectation(e, obs(0.56), TOL, { claim });
  assert.equal(r.verdict, "measured");
  assert.equal(r.actual, 0.56, "the measurement survives losing the gate");
  assert.match(r.detail, /Not gated/);
  // ...and it does not hold a load-bearing run, nor count as decided.
  const run = compareTraces(ref(e, claim), { observations: { "ACT-001/FEEL-003": obs(0.56) } });
  assert.equal(run.blocking.length, 0, "a claim the gate declined to decide cannot block");
  assert.equal(run.counts.measured, 1);
  assert.equal(run.measuredNotGated, 1);
  assert.equal(run.coverage, 0, "measured is not decided, so it is not coverage");
  assert.equal(run.ok, false, "and a run that decided nothing is still not a pass");
});

test("a wild outlier surfaces even though nothing below the cutoff blocks", () => {
  const e = { claimId: "FEEL-003", kind: "duration", field: "anim.pop", valueS: 0.5 };
  const claim = { id: "FEEL-003", field: "anim.pop", ...BOUND, loadBearing: true };
  const run = compareTraces(ref(e, claim), { observations: { "ACT-001/FEEL-003": obs(3) } });
  assert.equal(run.rows[0].verdict, "measured");
  assert.equal(run.rows[0].outlier, true);
  assert.equal(run.rows[0].outlierRatio, 6);
  assert.match(run.rows[0].detail, /OUTLIER/);
  assert.equal(run.outliers.length, 1);
  assert.equal(run.blocking.length, 0, "surfaced, not blocking — below the cutoff nothing blocks");
});

test("a duration with NO measured region is untestable — never a pass", () => {
  const e = { claimId: "FEEL-003", kind: "duration", field: "anim.pop", valueS: 0.28 };
  const r = compareExpectation(e, obs(0.28), TOL, {
    claim: { id: "FEEL-003", field: "anim.pop", captureFps: FPS_24 },
  });
  assert.equal(r.verdict, "untestable", "an exactly-correct number is still not scoreable");
  assert.equal(r.regionCode, "no-region");
});

test("REGRESSION: the tray/flight 2x error is refused, not passed and not silently failed", () => {
  // FEEL-003 as frozen in the I2 calibration: the tray region's transit
  // (0.269 s) named as the tile flight (truly 0.56 s).
  const claim = {
    id: "FEEL-003",
    field: "anim.tileToTray",
    statement: "Tile arrival transient in the tray (flight settle + landing pop)",
    measuredRegion: { label: "tray", x: 60, y: 1040, w: 456, h: 150 },
    edges: { start: "luminance-rise", end: "settle-to-static" },
    captureFps: FPS_24,
    loadBearing: true,
  };
  const e = {
    claimId: "FEEL-003",
    kind: "duration",
    field: "anim.tileToTray",
    valueS: 0.269,
    toleranceS: 0.0414,
  };
  const r = compareExpectation(e, obs(0.56), TOL, { claim });
  assert.equal(r.verdict, "untestable");
  assert.equal(r.regionCode, "subject-region-mismatch");
  // And it blocks: an implementer must not read 0.269 s off this trace.
  const t = ref(e, claim);
  const run = compareTraces(t, { observations: { "ACT-001/FEEL-003": obs(0.56) } });
  assert.equal(run.ok, false);
  assert.equal(run.counts.untestable, 1);
  assert.equal(run.counts.pass, 0);
  assert.match(run.blocking[0], /FEEL-003 \(untestable, load-bearing\)/);
});

test("a missing capture rate no longer stops a claim being scored", () => {
  // It used to be `untestable` because the tolerance was a function of the frame
  // interval. It is provenance now: recorded when present, fatal to nothing.
  const e = { claimId: "FEEL-001", kind: "duration", field: "anim.pop", valueS: 2.0 };
  const claim = { id: "FEEL-001", field: "anim.pop", ...BOUND, loadBearing: true };
  claim.captureFps = undefined;
  const bare = compareExpectation(e, obs(2.1), TOL, { claim });
  assert.equal(bare.verdict, "pass");
  assert.equal(bare.captureFps, null);
  // ...and it still falls back to the trace's rate when the claim carries none.
  const r = compareTraces(ref(e, claim), { observations: { "ACT-001/FEEL-001": obs(2.1) } });
  assert.equal(r.counts.pass, 1);
  assert.equal(r.rows[0].captureFps, FPS_24);
});

test("input-lockout is compared as an UPPER BOUND — ours may be shorter, never longer", () => {
  const e = { claimId: "LOCK-001", kind: "input-lockout", forS: 0.455, bound: "upper" };
  const zero = compareExpectation(e, { forS: 0 }, TOL);
  assert.equal(zero.verdict, "pass", "a build with no lockout at all satisfies an upper bound");
  assert.ok(
    Math.abs(zero.slackS - 0.455) < 1e-6,
    "the slack is reported so a vacuous pass is visible",
  );
  assert.equal(compareExpectation(e, { forS: 0.6 }, TOL).verdict, "fail");
});

test("an unexposed assertion is UNTESTABLE — never a pass", () => {
  const e = { claimId: "RULE-011", kind: "outcome", field: "score.delta", value: 250 };
  const r = compareExpectation(e, undefined, TOL);
  assert.equal(r.verdict, "untestable");
  assert.match(r.detail, /not a pass/);
});

test("a load-bearing untestable claim BLOCKS the run", () => {
  const r = compareTraces(
    ref({ claimId: "RULE-011", kind: "outcome", field: "score.delta", value: 250 }),
    {
      unexposed: ["RULE-011"],
    },
  );
  assert.equal(r.ok, false);
  assert.equal(r.counts.untestable, 1);
  assert.equal(r.blocking.length, 1);
  assert.match(r.blocking[0], /RULE-011 \(untestable, load-bearing\)/);
});

test("untestable counts AGAINST coverage", () => {
  const t = ref({ claimId: "RULE-011", kind: "outcome", field: "score.delta", value: 250 });
  t.actions[0].expect.push({
    claimId: "FEEL-001",
    kind: "duration",
    field: "a",
    valueS: 0.3,
    toleranceS: 0.04,
  });
  t.claims.push({ id: "FEEL-001", loadBearing: false });
  const r = compareTraces(t, {
    observations: { "RULE-011": { value: 250 } },
    unexposed: ["FEEL-001"],
  });
  assert.equal(r.coverage, 0.5);
  assert.equal(r.counts.pass, 1);
  assert.equal(r.counts.untestable, 1);
});

test("claims the trace declared untestable are reported, never dropped", () => {
  const t = ref({ claimId: "RULE-001", kind: "outcome", field: "x", value: 1 });
  t.claims.push({ id: "RULE-004", loadBearing: true });
  t.untestable = [{ claimId: "RULE-004", reason: "unknown from footage" }];
  const r = compareTraces(t, { observations: { "RULE-001": { value: 1 } } });
  assert.equal(r.rows.length, 2);
  assert.ok(r.blocking.some((b) => /RULE-004/.test(b)));
});

test("a clean run reports ok with full coverage", () => {
  const r = compareTraces(ref({ claimId: "RULE-001", kind: "outcome", field: "x", value: 7 }), {
    observations: { "RULE-001": { value: 7 } },
  });
  assert.equal(r.ok, true);
  assert.equal(r.coverage, 1);
  assert.deepEqual(r.counts, { ...NO_COUNTS, pass: 1 });
});

test("one claim asserted in two kinds resolves per ACTION, not per claim id", () => {
  const t = ref({
    claimId: "RULE-001",
    kind: "state-transition",
    from: "idle",
    to: "resolving",
    byS: 0.05,
  });
  t.actions.push({
    id: "ACT-002",
    atS: 2,
    input: { kind: "tap" },
    expect: [{ claimId: "RULE-001", kind: "outcome", field: "match.tiles", value: 2 }],
    evidence: { frames: [9], labelledBy: "human", confidence: "high" },
  });
  const r = compareTraces(t, {
    observations: {
      "ACT-001/RULE-001": { from: "idle", to: "resolving", atS: 0.01 },
      "ACT-002/RULE-001": { value: 2 },
    },
  });
  assert.deepEqual(r.counts, { ...NO_COUNTS, pass: 2 });
  // Without the per-action key the outcome row would read the transition's shape and fail.
  const collided = compareTraces(t, {
    observations: { "RULE-001": { from: "idle", to: "resolving", atS: 0.01 } },
  });
  assert.equal(collided.counts.fail, 1);
});

test("an unknown expectation kind fails rather than passing by default", () => {
  const r = compareExpectation({ claimId: "RULE-001", kind: "vibes" }, { value: 1 }, TOL);
  assert.equal(r.verdict, "fail");
});
