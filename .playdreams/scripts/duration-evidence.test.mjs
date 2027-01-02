import assert from "node:assert/strict";
import test from "node:test";
import { compareExpectation, compareTraces } from "./conformance-compare.mjs";
import { observationFor } from "./conformance-gate.mjs";
import {
  ENDPOINT_EPS_S,
  evidenceSourceOf,
  MIN_OBSERVED_FRAMES,
  readDurationEvidence,
} from "./duration-evidence.mjs";

// A well-formed observation: a named clock, two edges on it, and a frame span between them.
const observed = (valueS, extra = {}) => ({
  valueS,
  evidence: "observed",
  startS: 0.5,
  endS: 0.5 + valueS,
  frames: 14,
  source: "process-frame sampler",
  ...extra,
});

// The trace side of a duration row that is otherwise fully scoreable, so every assertion below is
// about the BUILD's evidence and nothing else.
const CLAIM = {
  id: "FEEL-001",
  loadBearing: true,
  captureFps: 24.166666666666668,
  measuredRegion: { label: "score readout", x: 228, y: 70, w: 130, h: 44 },
  edges: { start: "first-motion", end: "motion-ceases" },
};
// 2.0 s, not the real count-up's 0.28 s, because this file's two tolerance tests
// need a claim the gate still DECIDES: since the 0.5 s perceptual floor, a claim
// under GATING_MIN_CLAIM_S = 1.5 s is `measured`, never passed or failed. The
// evidence rules below are length-independent and unaffected.
const EXPECT = { claimId: "FEEL-001", kind: "duration", field: "anim.scoreCountUp", valueS: 2.0 };
const ctx = { claim: CLAIM };

// ── the rule itself ──────────────────────────────────────────────────────────

test("a declared-config value ALONE cannot satisfy a duration claim, even when it matches exactly", () => {
  // The circularity, stated as a test: the build hands back the very number the trace claims. Under
  // the old rule this was the strongest possible pass; it proves only that the constant was copied.
  const r = compareExpectation(EXPECT, { valueS: 2.0, raw: 2.0 }, {}, ctx);
  assert.equal(r.verdict, "untestable");
  assert.equal(r.evidenceCode, "declared-not-observed");
  assert.match(r.detail, /copied across/);
});

test('an explicit _durationEvidence:"declared-config" label does not upgrade a bare number', () => {
  const obs = observationFor(EXPECT, {
    "anim.scoreCountUp": 2.0,
    _durationEvidence: "declared-config",
  });
  const r = compareExpectation(EXPECT, obs, {}, ctx);
  assert.equal(r.verdict, "untestable");
  assert.equal(r.evidenceCode, "declared-not-observed");
});

test('nor does the driver simply asserting _durationEvidence:"observed" over a bare number', () => {
  const obs = observationFor(EXPECT, { "anim.scoreCountUp": 2.0, _durationEvidence: "observed" });
  const r = compareExpectation(EXPECT, obs, {}, ctx);
  assert.equal(r.verdict, "untestable");
  assert.equal(r.evidenceCode, "declared-not-observed");
});

test("an observed interval within tolerance passes and carries its endpoints into the row", () => {
  const r = compareExpectation(EXPECT, observed(2.3), {}, ctx);
  assert.equal(r.verdict, "pass");
  assert.equal(r.observedEvidence.frames, 14);
  assert.equal(r.observedEvidence.source, "process-frame sampler");
  assert.ok(Math.abs(r.observedEvidence.endS - r.observedEvidence.startS - 2.3) < 1e-9);
});

test("an observed interval outside tolerance FAILS — observing does not mean passing", () => {
  const r = compareExpectation(EXPECT, observed(2.8), {}, ctx);
  assert.equal(r.verdict, "fail");
  assert.match(r.detail, /off by 800 ms/);
});

test("an untestable duration BLOCKS when the claim is load-bearing", () => {
  const trace = {
    claims: [CLAIM],
    actions: [{ id: "ACT-002", expect: [EXPECT] }],
    limits: { fps: 24.166666666666668 },
  };
  const run = compareTraces(trace, {
    observations: { "ACT-002/FEEL-001": { valueS: 2.0, raw: 2.0 } },
  });
  assert.equal(run.ok, false);
  assert.equal(run.counts.untestable, 1);
  assert.equal(run.counts.pass, 0);
  assert.equal(run.coverage, 0);
  assert.match(run.blocking[0], /FEEL-001 \(untestable, load-bearing\)/);
});

// ── the shape checks, one refusal each ───────────────────────────────────────

test('"observed" without a named clock is refused', () => {
  const r = readDurationEvidence(observed(0.28, { source: "  " }));
  assert.equal(r.ok, false);
  assert.equal(r.code, "observed-without-clock");
});

test('"observed" without a usable interval is refused', () => {
  for (const bad of [{ startS: 1, endS: 1 }, { endS: undefined }, { startS: -1, endS: 0.1 }]) {
    const r = readDurationEvidence(observed(0.28, bad));
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(r.code, "observed-without-endpoints");
  }
});

test("a measurement spanning fewer than two sampled frames is refused", () => {
  assert.equal(
    readDurationEvidence(observed(0.28, { frames: MIN_OBSERVED_FRAMES - 1 })).code,
    "observed-without-samples",
  );
  assert.equal(
    readDurationEvidence(observed(0.28, { frames: 2.5 })).code,
    "observed-without-samples",
  );
  assert.equal(
    readDurationEvidence(observed(0.28, { frames: undefined })).code,
    "observed-without-samples",
  );
  assert.equal(readDurationEvidence(observed(0.28, { frames: MIN_OBSERVED_FRAMES })).ok, true);
});

test("a value that is not the interval its own endpoints delimit is refused", () => {
  // The forgery this closes: real endpoints pasted around the trace's number.
  const r = readDurationEvidence({ ...observed(0.56), valueS: 0.28 });
  assert.equal(r.ok, false);
  assert.equal(r.code, "observed-endpoints-inconsistent");
  assert.match(r.detail, /280\.0 ms but its own endpoints span 560\.0 ms/);
  // …and the epsilon is tight enough that only a non-derived value trips it.
  assert.equal(
    readDurationEvidence({ ...observed(0.28), valueS: 0.28 + ENDPOINT_EPS_S / 2 }).ok,
    true,
  );
});

test("a malformed VALUE is passed through as the build's failure, not a provenance refusal", () => {
  const r = compareExpectation(
    EXPECT,
    { ...observed(0.28), valueS: Number.NaN, endS: 0.5, startS: 0.4 },
    {},
    ctx,
  );
  assert.equal(r.verdict, "fail");
  assert.match(r.detail, /malformed evidence is a failure/);
});

test("a missing duration is still plain untestable, with the adapter exposing nothing", () => {
  assert.equal(observationFor(EXPECT, { other: 1 }), undefined);
  assert.equal(compareExpectation(EXPECT, undefined, {}, ctx).verdict, "untestable");
});

test("evidenceSourceOf reads an adapter observation and a hand-built one alike", () => {
  assert.deepEqual(
    evidenceSourceOf({ valueS: 1, raw: 0.28, scenarioEvidence: "declared-config" }),
    {
      raw: 0.28,
      scenarioEvidence: "declared-config",
    },
  );
  const direct = observed(0.28);
  assert.deepEqual(evidenceSourceOf(direct), { raw: direct, scenarioEvidence: null });
});
