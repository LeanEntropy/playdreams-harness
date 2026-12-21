import assert from "node:assert/strict";
import test from "node:test";
import { cropRgb, stackStats } from "./art-decompose.mjs";
import {
  countComponents,
  invariantMask,
  largestComponent,
  noiseFloor,
  openMask,
  otsuThreshold,
  variantGeometry,
} from "./art-masks.mjs";

// A synthetic "tile": a constant bevel ring plus a face patch whose colour is the
// only thing that changes per instance — the structure the real measurement hunts.
function tile(w, h, faceValue, { ring = 60, faceInset = 4, jitter = 0 } = {}) {
  const data = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const inFace = x >= faceInset && x < w - faceInset && y >= faceInset && y < h - faceInset;
      const base = inFace ? faceValue : ring;
      // Deterministic speckle: emulates the one-pixel edge shimmer that makes the
      // raw variant set confetti.
      const v = jitter && (x * 7 + y * 13) % 3 === 0 ? base + jitter : base;
      const i = (y * w + x) * 3;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
    }
  }
  return { width: w, height: h, channels: 3, data };
}

test("otsuThreshold splits a clean bimodal distribution between the modes", () => {
  const t = otsuThreshold([...Array(50).fill(1), ...Array(50).fill(100)]);
  assert.ok(t > 1 && t < 100, `threshold ${t} must sit between the modes`);
});

test("invariantMask + variantGeometry recover the face as an inset blob", () => {
  const w = 20;
  const h = 24;
  const crops = [30, 100, 170, 240].map((v) => cropRgb(tile(w, h, v), { x: 0, y: 0, w, h }));
  const st = stackStats(crops, w, h);
  const { mask, invariantFraction } = invariantMask(st.spread);
  assert.ok(invariantFraction > 0.2 && invariantFraction < 0.9, `got ${invariantFraction}`);
  const g = variantGeometry(mask, w, h);
  assert.equal(g.present, true);
  assert.equal(g.touchesEdge, false, "the varying face must not reach the crop edge");
  assert.deepEqual(g.box, { x: 4, y: 4, w: w - 8, h: h - 8 });
  assert.equal(g.fill, 1);
});

test("invariantMask never lets the threshold sink under the measured noise floor", () => {
  const w = 12;
  const crops = [200, 201, 202].map((v) => cropRgb(tile(w, w, v), { x: 0, y: 0, w, h: w }));
  const st = stackStats(crops, w, w);
  const strict = invariantMask(st.spread, { noiseFloor: 50 });
  assert.equal(strict.invariantFraction, 1, "everything under the noise floor is invariant");
});

test("variantGeometry reports absence when every instance is identical", () => {
  const w = 8;
  const crops = [1, 2, 3].map(() => cropRgb(tile(w, w, 200), { x: 0, y: 0, w, h: w }));
  const st = stackStats(crops, w, w);
  const { mask } = invariantMask(st.spread, { noiseFloor: 1 });
  assert.equal(variantGeometry(mask, w, w).present, false);
});

test("openMask removes speckle without moving the blob's boundary", () => {
  const w = 16;
  const h = 16;
  const raw = new Uint8Array(w * h);
  for (let y = 5; y < 11; y += 1) for (let x = 5; x < 11; x += 1) raw[y * w + x] = 1;
  raw[0] = 1; // isolated speckle
  raw[w * 15 + 15] = 1;
  const opened = openMask(raw, w, h, 1);
  assert.equal(opened[0], 0, "isolated speckle is gone");
  assert.equal(opened[w * 15 + 15], 0);
  assert.equal(opened[7 * w + 7], 1, "the blob survives");
  assert.equal(countComponents(opened, w, h).length, 1);
});

test("largestComponent keeps only the dominant blob and reports the rest", () => {
  const w = 20;
  const h = 20;
  const m = new Uint8Array(w * h);
  for (let y = 2; y < 10; y += 1) for (let x = 2; x < 12; x += 1) m[y * w + x] = 1; // 80 px
  for (let y = 14; y < 17; y += 1) for (let x = 14; x < 17; x += 1) m[y * w + x] = 1; // 9 px
  const lc = largestComponent(m, w, h);
  assert.equal(lc.size, 80);
  assert.deepEqual(lc.components, [80, 9]);
  assert.equal(lc.mask[15 * w + 15], 0, "the small blob is dropped");
  assert.equal(lc.mask[5 * w + 5], 1);
});

test("largestComponent on an empty mask returns nothing rather than throwing", () => {
  const lc = largestComponent(new Uint8Array(9), 3, 3);
  assert.equal(lc.size, 0);
  assert.deepEqual(lc.components, []);
});

test("noiseFloor reads a static region's own spread, so speckle is not art", () => {
  const w = 24;
  const statics = [0, 1, 2, 3].map((k) =>
    cropRgb(tile(w, w, 180, { jitter: k * 3 }), { x: 0, y: 0, w, h: w }),
  );
  const nf = noiseFloor(statics, w, w);
  assert.ok(nf > 0, "a shimmering static region has a non-zero floor");
  const clean = noiseFloor(
    [0, 0, 0].map(() => cropRgb(tile(w, w, 180), { x: 0, y: 0, w, h: w })),
    w,
    w,
  );
  assert.equal(clean, 0, "a truly identical region has no floor at all");
});
