import assert from "node:assert/strict";
import { test } from "node:test";
import {
  durationGating,
  durationOutlier,
  durationTolerance,
  GATING_MIN_CLAIM_S,
  isRegion,
  labelsDestinationOnly,
  MAX_TOTAL_RELATIVE,
  motionEndpoints,
  normalizeTokens,
  OUTLIER_RATIO,
  PERCEPTUAL_FLOOR_S,
  regionBinding,
  TOLERANCE_RELATIVE_P,
} from "./trace-durations.mjs";

const FPS_24 = 145 / 6; // the calibration clip's own r_frame_rate — provenance only now
const TRAY = { label: "tray", x: 60, y: 1040, w: 456, h: 150 };

// ── FIX 2: the perceptual floor (2026-08-04 director correction) ─────────────

test("the tolerance floor is the director's 0.5 s, and nothing shorter can lower it", () => {
  assert.equal(PERCEPTUAL_FLOOR_S, 0.5);
  for (const claimed of [0.05, 0.2269, 0.269, 0.56, 1.2827, 3]) {
    const t = durationTolerance(claimed);
    assert.ok(
      t.toleranceS >= PERCEPTUAL_FLOOR_S - 1e-9,
      `a ${claimed}s claim must not be given a window under the floor`,
    );
  }
  assert.equal(durationTolerance(0.269).dominant, "floor");
});

test("an 11 ms difference is not a significant difference", () => {
  // The concrete case that motivated the correction: FEEL-001 "passed" on
  // 0.2168 s measured against a 0.2276 s claim, and the old model reported that
  // 11 ms delta as a meaningful result inside a 62 ms window. It is noise.
  const t = durationTolerance(0.2276);
  assert.ok(0.0108 < t.toleranceS / 40, "11 ms is under a fortieth of the window it sits in");
  // ...and the model refuses to dress it up as a verdict at all: a 0.23 s claim
  // is below the gating cutoff, so there is no pass to be earned by 11 ms.
  const g = durationGating(0.2276);
  assert.equal(g.gated, false);
  assert.match(g.reason, /measured and reported rather than passed or failed/);
});

test("the relative term takes over on genuinely long beats", () => {
  // 0.5 s is too TIGHT proportionally on a long sequence — 5 % of 10 s is
  // invisible — so the relative term crosses the floor at 0.5/0.15 = 3.33 s.
  const short = durationTolerance(3);
  assert.equal(short.dominant, "floor");
  const long = durationTolerance(10);
  assert.equal(long.dominant, "relative");
  assert.ok(Math.abs(long.toleranceS - TOLERANCE_RELATIVE_P * 10) < 1e-4);
});

test("the reported shape is the floor, the relative term, and which one decided", () => {
  assert.deepEqual(Object.keys(durationTolerance(2)).sort(), [
    "dominant",
    "floorTermS",
    "p",
    "refusal",
    "relativeTermS",
    "toleranceS",
  ]);
});

// ── the gating cutoff, and why it exists ─────────────────────────────────────

test("below the cutoff a duration claim is measured, not gated — and the cutoff is derived", () => {
  assert.equal(GATING_MIN_CLAIM_S, 1.5);
  // At the cutoff the 0.5 s window is a third of the claim, so the gate can
  // still fail an implementation only 1.33x wrong. That is the derivation.
  const at = durationGating(GATING_MIN_CLAIM_S);
  assert.equal(at.gated, true);
  assert.ok(Math.abs(at.minErrorFactorCaught - 4 / 3) < 1e-3);
  // At 1.0 s nothing under 1.5x wrong could fail: a smoke alarm, not a gate.
  assert.equal(durationGating(1.0).gated, false);
  assert.ok(Math.abs(durationGating(1.0).minErrorFactorCaught - 1.5) < 1e-3);
  // ...and at 0.5 s the window covers the whole claim: a build that skips the
  // animation entirely passes, which is where "gate" stops meaning anything.
  assert.equal(durationGating(0.5).minErrorFactorCaught, 2);
  assert.equal(durationGating(0.269).gated, false);
});

test("the calibration's 2x flight error is NOT a defect under the director's threshold", () => {
  // 0.269 s claimed against 0.56 s truth is a 0.29 s gap. That gap motivated the
  // entire I2 calibration, and the director's answer is that nobody notices it.
  // It is therefore below the cutoff, reported, and not failed — and it is not
  // an outlier either, because 2.08x is under the 3x shout threshold.
  assert.equal(durationGating(0.269).gated, false);
  const o = durationOutlier(0.269, 0.56);
  assert.equal(o.outlier, false);
  assert.ok(Math.abs(o.ratio - 2.0818) < 1e-3);
});

test("a wild outlier still surfaces below the cutoff", () => {
  // The information that survives losing the gate: a 3 s flight against a 0.5 s
  // claim is not a perception question, it is a broken build or a wrong label.
  const o = durationOutlier(0.5, 3);
  assert.equal(o.outlier, true);
  assert.equal(o.ratio, 6);
  assert.equal(o.ratioLimit, OUTLIER_RATIO);
  // ...symmetric: far too FAST is equally an outlier.
  assert.equal(durationOutlier(3, 0.5).outlier, true);
  assert.equal(durationOutlier(0.5, 0.9).outlier, false);
  assert.equal(durationOutlier(0, 1).outlier, false, "a zero claim has no ratio");
});

test("the discrimination invariant survives as the guard on a `p` override", () => {
  // Unreachable with the defaults — at the cutoff the window is 33 % of the
  // claim and only falls from there — so it exists solely to stop an override
  // buying a window nothing under a doubling could fail.
  assert.equal(durationTolerance(2).refusal, null);
  const abused = durationTolerance(2, { p: 0.6 });
  assert.equal(abused.refusal, "tolerance-exceeds-discrimination-limit");
  assert.ok(abused.toleranceS > 2 * MAX_TOTAL_RELATIVE);
});

// ── FIX 1: region binding ────────────────────────────────────────────────────

test("a duration claim with no region is untestable, not a warning", () => {
  const r = regionBinding({ field: "anim.pop", statement: "pop" }, { kind: "duration" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "no-region");
  assert.match(r.detail, /not a pass/);
});

test("a region with no declared edges is untestable", () => {
  const r = regionBinding({ field: "anim.pop", measuredRegion: TRAY }, {});
  assert.equal(r.ok, false);
  assert.equal(r.code, "no-edges");
});

test("REGRESSION (the calibration's 2x error): a tile->tray claim measured in the tray is caught", () => {
  // FEEL-003 exactly as frozen: the detector timed the TRAY region's luminance
  // transit at 0.269 s and the claim was named for the tile FLIGHT (0.56 s).
  // Tight distribution, plausible magnitude, every automated check green.
  const feel003 = {
    id: "FEEL-003",
    field: "anim.tileToTray",
    statement: "Tile arrival transient in the tray (flight settle + landing pop)",
    measuredRegion: TRAY,
    edges: { start: "luminance-rise", end: "settle-to-static" },
    captureFps: FPS_24,
  };
  const r = regionBinding(feel003, { kind: "duration", field: "anim.tileToTray" });
  assert.equal(r.ok, false, "a moving subject measured in its DESTINATION must not be scoreable");
  assert.equal(r.code, "subject-region-mismatch");
  assert.deepEqual(r.endpoints, { from: "tile", to: "tray", via: "field" });
  assert.match(r.detail, /DESTINATION/);
  // The same claim measured over a region covering the path is fine.
  const path = { ...feel003, measuredRegion: { ...TRAY, label: "board and tray" } };
  assert.equal(regionBinding(path, {}).ok, true);
});

test("the destination test ignores filler but not a second real place", () => {
  assert.equal(labelsDestinationOnly("tray", "tray"), true);
  assert.equal(labelsDestinationOnly("the tray zone", "tray"), true, "filler is not a place");
  assert.equal(labelsDestinationOnly("board and tray", "tray"), false, "a path region names more");
  assert.equal(labelsDestinationOnly("scoreNum", "tray"), false);
  assert.equal(labelsDestinationOnly("", "tray"), false);
});

test("the prose form of the same error is caught too", () => {
  const r = regionBinding({
    field: "anim.collect",
    statement: "The tile travels to the tray",
    measuredRegion: TRAY,
    edges: { start: "first-motion", end: "motion-ceases" },
  });
  assert.equal(r.code, "subject-region-mismatch");
  assert.equal(r.endpoints.from, "tile");
  assert.equal(r.endpoints.to, "tray");
});

test("a static subject in its own region passes clean", () => {
  const r = regionBinding({
    field: "anim.scoreCountUp",
    statement: "Score number count-up tween",
    measuredRegion: { label: "scoreNum", x: 228, y: 70, w: 130, h: 44 },
    edges: { start: "first-motion", end: "motion-ceases" },
  });
  assert.equal(r.ok, true);
  assert.equal(r.code, null);
});

test("a moving subject with no declared endpoints warns but does not block", () => {
  const r = regionBinding({
    field: "anim.scorePopupLifetime",
    statement: "Floating +N score popup lifetime",
    measuredRegion: { label: "scorePop", x: 245, y: 112, w: 140, h: 34 },
    edges: { start: "first-motion", end: "motion-ceases" },
  });
  assert.equal(r.ok, true, "a warning, because the check cannot prove the subject leaves the box");
  assert.equal(r.code, "motion-subject-unbounded-region");
  assert.match(r.warning, /confirm by eye/);
});

test("what the check CANNOT catch is a real gap, not a rounding error", () => {
  // FEEL-004: region `tray`, subject "matched pair clear" — name and region
  // agree, and the measurement was still 2x wrong because the detector timed
  // only the terminal collide+burst beat. This check is blind to it BY DESIGN.
  const feel004 = {
    field: "anim.pairClear",
    statement: "Matched pair clear transient in the tray",
    measuredRegion: TRAY,
    edges: { start: "luminance-fall", end: "settle-to-static" },
  };
  assert.equal(regionBinding(feel004, {}).ok, true);
});

test("motionEndpoints reads camelCase fields and ignores incidental 'to'", () => {
  assert.deepEqual(motionEndpoints("anim.tileToTray"), { from: "tile", to: "tray", via: "field" });
  assert.equal(motionEndpoints("ui.autoToggle"), null, "lowercase after 'To' is not a destination");
  assert.equal(motionEndpoints("anim.pairClear", "Matched pair clear"), null);
});

test("normalizeTokens splits camelCase and punctuation alike", () => {
  assert.deepEqual(normalizeTokens("trayZone_2"), ["tray", "zone", "2"]);
  assert.deepEqual(normalizeTokens(null), []);
});

test("isRegion demands a label AND a real box", () => {
  assert.equal(isRegion(TRAY), true);
  assert.equal(isRegion({ label: "tray", x: 0, y: 0, w: 0, h: 10 }), false);
  assert.equal(isRegion({ x: 0, y: 0, w: 1, h: 1 }), false);
  assert.equal(isRegion(null), false);
});
