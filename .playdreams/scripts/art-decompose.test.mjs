import assert from "node:assert/strict";
import test from "node:test";
import {
  affineFit,
  autocorrPeak,
  columnProfile,
  cropRgb,
  edgeEnergy,
  positionTrend,
  rowProfile,
  stackStats,
} from "./art-decompose.mjs";

// A synthetic "tile": a constant bevel ring plus a face patch whose colour is the
// only thing that changes per instance. This is exactly the structure the real
// measurement is looking for, so the tests assert the decomposition recovers it.
function tile(w, h, faceValue, { ring = 60, faceInset = 4 } = {}) {
  const data = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const inFace =
        x >= faceInset && x < w - faceInset && y >= faceInset && y < h - faceInset;
      const v = inFace ? faceValue : ring;
      const i = (y * w + x) * 3;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
    }
  }
  return { width: w, height: h, channels: 3, data };
}

test("cropRgb lifts an exact window and clamps rather than throwing at the edge", () => {
  const f = tile(10, 10, 200);
  const c = cropRgb(f, { x: 0, y: 0, w: 4, h: 4 });
  assert.equal(c.length, 4 * 4 * 3);
  assert.equal(c[0], 60); // ring pixel
  const clamped = cropRgb(f, { x: 8, y: 8, w: 4, h: 4 });
  assert.equal(clamped.length, 4 * 4 * 3);
});

test("stackStats separates a shared ring from a per-instance face", () => {
  const w = 16;
  const h = 16;
  const crops = [40, 90, 140, 190, 240].map((v) =>
    cropRgb(tile(w, h, v), { x: 0, y: 0, w, h }),
  );
  const st = stackStats(crops, w, h);
  assert.equal(st.count, 5);
  // Ring corner: identical in every instance.
  assert.ok(st.spread[0] < 0.001, `ring spread ${st.spread[0]} should be ~0`);
  // Face centre: spread across the five values.
  const centre = (h / 2) * w + w / 2;
  assert.ok(st.spread[centre] > 50, `face spread ${st.spread[centre]} should be large`);
});

test("affineFit reads a pure tint as a=k, r2=1; unrelated art collapses r2", () => {
  const base = [10, 40, 90, 150, 220];
  const tinted = base.map((v) => v * 0.55 + 3);
  const fit = affineFit(base, tinted);
  assert.ok(fit.ok);
  assert.ok(Math.abs(fit.a - 0.55) < 1e-6);
  assert.ok(fit.r2 > 0.9999);
  assert.ok(fit.maxResid < 1e-6);

  const unrelated = affineFit(base, [200, 10, 180, 30, 120]);
  assert.ok(unrelated.r2 < 0.5, `unrelated art r2 ${unrelated.r2} should be low`);
});

test("affineFit refuses a degenerate sample instead of returning a number", () => {
  assert.equal(affineFit([5, 5, 5], [1, 2, 3]).ok, false);
  assert.equal(affineFit([1], [1]).ok, false);
});

test("positionTrend flags a position-dependent metric and stays flat for a sprite", () => {
  const pos = [0, 0.25, 0.5, 0.75, 1];
  const perspective = positionTrend(
    pos.map((p) => 10 + 6 * p),
    pos,
  );
  assert.ok(perspective.decidable);
  assert.ok(Math.abs(perspective.slope - 6) < 1e-6);
  assert.ok(perspective.r2 > 0.999);

  const flat = positionTrend([10.1, 9.9, 10.0, 10.05, 9.95], pos);
  assert.ok(Math.abs(flat.slope) < 0.5, `flat slope ${flat.slope}`);
});

test("autocorrPeak finds the repeat pitch of a tiled profile and refuses a flat one", () => {
  const sig = Array.from({ length: 120 }, (_, i) => Math.sin((i / 12) * 2 * Math.PI));
  const peak = autocorrPeak(sig, { minLag: 4 });
  assert.ok(peak.decidable);
  assert.ok(Math.abs(peak.lag - 12) <= 1, `lag ${peak.lag} should be ~12`);
  assert.ok(peak.correlation > 0.8);

  assert.equal(peak.pinnedToMinLag, false, "a real pitch does not sit on the minimum lag");

  // A smooth ramp has no pitch: its best lag pins to the minimum offered.
  const ramp = autocorrPeak(Array.from({ length: 120 }, (_, i) => i * 0.5), { minLag: 6 });
  assert.equal(ramp.pinnedToMinLag, true);

  // Uniform up to floating-point residue is FLAT, not periodic.
  assert.equal(autocorrPeak(new Array(60).fill(7)).decidable, false);
  const residue = Array.from({ length: 120 }, (_, i) => 64 + (i % 2 ? 1e-14 : 0));
  assert.equal(autocorrPeak(residue, { minLag: 6 }).decidable, false);
  assert.equal(autocorrPeak([1, 2, 3]).decidable, false);
});

test("column/row profiles and edgeEnergy read a flat field as flat", () => {
  const f = tile(12, 12, 60, { ring: 60 }); // uniform
  const col = columnProfile(f, { x: 0, y: 0, w: 12, h: 12 });
  const row = rowProfile(f, { x: 0, y: 0, w: 12, h: 12 });
  assert.equal(edgeEnergy(col), 0);
  assert.equal(edgeEnergy(row), 0);

  const textured = tile(12, 12, 200);
  assert.ok(edgeEnergy(columnProfile(textured, { x: 0, y: 0, w: 12, h: 12 })) > 0);
});

test("stackStats refuses a mismatched crop rather than reading past the buffer", () => {
  assert.throws(() => stackStats([new Float32Array(3)], 2, 2), /crop size mismatch/);
  assert.throws(() => stackStats([], 2, 2), /at least one crop/);
});
