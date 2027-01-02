// Perception decoders: binary threshold and empty rule, palette snap / speckle / min area, normals
// validity and the cancellation fallback, cutout alpha, and the quality checks that mark an item
// partial (empty mask, a point outside its mask, a shifted mask).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeBinary,
  decodeNormals,
  decodePalette,
  isEmptyMap,
  maskOutputs,
  PALETTE_MAX_D2,
  speckle,
} from "./perception-decode.mjs";
import {
  checkReturned,
  freezeTransform,
  prepareInput,
  sourceFootprints,
} from "./perception-geometry.mjs";
import { alignmentScore, boxIoU, decodeOutputs } from "./perception-outputs.mjs";

const img = (w, h, f) => {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) data.set([...f(x, y), 255].slice(0, 4), (y * w + x) * 4);
  return { width: w, height: h, data };
};
const solid = (w, h, rgb) => img(w, h, () => rgb);

test("binary: truncated mean > 127; the empty rule at 9 / 10 from black", () => {
  assert.equal(decodeBinary(solid(1, 1, [128, 128, 127])).fg[0], 0);
  assert.equal(decodeBinary(solid(1, 1, [128, 128, 128])).fg[0], 1);
  assert.ok(isEmptyMap(solid(2, 2, [9, 9, 9])));
  assert.equal(isEmptyMap(solid(2, 2, [10, 0, 0])), false);
  assert.equal(decodeBinary(solid(2, 2, [9, 0, 0])).empty, true);
});

test("palette: a +20 shift snaps to its colour; 19,600 kept, 19,601 dropped", () => {
  const map = solid(4, 4, [235, 20, 20]); // (255,0,0) shifted: d2 = 400 * 3 = 1,200
  assert.ok(decodePalette(map, [[255, 0, 0]]).labels.every((l) => l === 1));
  const at = (d2) => {
    // a grey-free offset along blue only: d2 = b^2
    const b = Math.sqrt(d2);
    return decodePalette(solid(4, 4, [255, 0, b]), [[255, 0, 0]]).labels[0];
  };
  assert.equal(PALETTE_MAX_D2, 19600);
  assert.equal(at(140 * 140), 1);
  assert.equal(decodePalette(solid(4, 4, [255, 0, 141]), [[255, 0, 0]]).labels[0], 0);
});

test("speckle drops an isolated pixel; min area drops a tiny class", () => {
  const labels = new Uint8Array(25);
  labels[12] = 1;
  assert.equal(speckle(labels, 5, 5, 1)[12], 0);
  const big = img(200, 200, (x, y) =>
    x < 100 ? [255, 0, 0] : x === 150 && y < 2 ? [0, 255, 0] : [0, 0, 0],
  );
  const r = decodePalette(big, [
    [255, 0, 0],
    [0, 255, 0],
  ]);
  assert.equal(r.labels[0], 1);
  assert.equal(r.labels[150], 0, "a 2-px class under 1e-4 of the map is dropped");
});

function normalsRig(map, src) {
  const t = freezeTransform(src.width, src.height, "1K");
  const fit = checkReturned(t, map.width, map.height);
  return decodeNormals(map, sourceFootprints(t, fit), src, prepareInput(t, src).alpha, fit);
}

test("normals: (128,128,255) -> +z; red -> engine x ~ -1; teal -> x ~ +1 (OpenGL)", () => {
  const src = solid(16, 16, [10, 10, 10]);
  const t = freezeTransform(16, 16, "1K");
  const one = (rgb) => normalsRig(solid(t.prepared.w, t.prepared.h, rgb), src).rgba;
  const z = one([128, 128, 255]);
  assert.ok(z[2] > 250 && Math.abs(z[0] - 128) <= 1 && Math.abs(z[1] - 128) <= 1);
  assert.ok(one([255, 128, 128])[0] < 3, "red is -x");
  assert.ok(one([0, 128, 128])[0] > 252, "teal is +x");
});

test("normals: a cancelling footprint takes the nearest valid sample; none valid -> unusable", () => {
  const src = solid(2, 2, [0, 0, 0]);
  const t = freezeTransform(2, 2, "1K");
  const half = (x) => (x < t.prepared.w / 4 ? [255, 128, 128] : [0, 127, 127]);
  const r = normalsRig(img(t.prepared.w, t.prepared.h, half), src);
  assert.ok([...r.rgba].every(Number.isFinite));
  assert.equal(r.usable[0], 255, "the fallback picked a real direction");
  const none = normalsRig(solid(t.prepared.w, t.prepared.h, [128, 128, 128]), src);
  assert.equal(none.usable[0], 0, "a zero vector everywhere is unusable");
  assert.deepEqual([...none.rgba.subarray(0, 3)], [128, 128, 255]);
});

test("normals: invalid neighbours and transparent pixels never tilt the result", () => {
  const src = img(4, 4, (x) => [9, 9, 9, x < 2 ? 255 : 0].slice(0, 3));
  src.data.forEach((_, i) => {
    if (i % 4 === 3) src.data[i] = (i / 4) % 4 < 2 ? 255 : 0;
  });
  const t = freezeTransform(4, 4, "1K");
  const map = img(t.prepared.w, t.prepared.h, (X) =>
    X < t.prepared.w / 2 ? [128, 128, 255] : [255, 128, 128],
  );
  const r = normalsRig(map, src);
  assert.ok(r.rgba[2] > 250, "the opaque half is camera-facing");
  assert.equal(r.rgba[3], 255);
  assert.equal(r.rgba[3 * 4 + 3], 0, "alpha follows the source");
  assert.equal(r.usableFrac, 1);
});

test("cutout alpha = min(source alpha, mask coverage); source RGB untouched", () => {
  const src = { width: 2, height: 1, data: Buffer.from([1, 2, 3, 100, 4, 5, 6, 255]) };
  const { mask, cutout } = maskOutputs(Float32Array.from([1, 0.5]), src);
  assert.deepEqual([...cutout], [1, 2, 3, 100, 4, 5, 6, 128]);
  assert.deepEqual([...mask], [255, 255, 255, 255, 255, 255, 255, 128]);
});

function maskSpec(src, extra) {
  const t = freezeTransform(src.width, src.height, "1K");
  return { mode: "mask", transform: t, tier: "1K", ...extra };
}
const disc = (_w, _h, cx, cy, r) => (x, y) => Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r;

test("quality: an empty text mask is partial; a good one passes with alignment > 1", () => {
  const inDisc = disc(64, 64, 32, 32, 12);
  const src = img(64, 64, (x, y) => (inDisc(x, y) ? [220, 40, 40] : [30, 30, 30]));
  const spec = maskSpec(src, { target: "the disc" });
  const t = spec.transform;
  const map = img(t.prepared.w, t.prepared.h, (X, Y) => {
    const x = (X + 0.5 - t.content.x) / t.sx;
    const y = (Y + 0.5 - t.content.y) / t.sy;
    return inDisc(Math.floor(x), Math.floor(y)) ? [255, 255, 255] : [0, 0, 0];
  });
  const ok = decodeOutputs(spec, map, src);
  assert.equal(ok.status, "ok", ok.reasons.join());
  assert.ok(ok.checks.alignment > 2, `alignment ${ok.checks.alignment}`);
  const empty = decodeOutputs(spec, solid(t.prepared.w, t.prepared.h, [0, 0, 0]), src);
  assert.equal(empty.status, "partial");
  assert.match(empty.reasons[0], /coverage/);
  const shifted = new Float32Array(64 * 64).map((_, i) =>
    inDisc((i % 64) - 9, Math.floor(i / 64)) ? 1 : 0,
  );
  assert.ok(alignmentScore(shifted, src) < ok.checks.alignment, "a shifted mask scores lower");
});

test("quality: a point outside its own mask, or a wrong box, marks the item partial", () => {
  const src = solid(64, 64, [50, 50, 50]);
  const spec = maskSpec(src, {
    targets: [
      { label: "a", box: { x: 4, y: 4, w: 10, h: 10 } },
      { label: "b", point: { x: 50, y: 50 } },
    ],
    legend: [
      [255, 0, 0],
      [0, 255, 0],
    ],
  });
  const t = spec.transform;
  const map = img(t.prepared.w, t.prepared.h, (X, Y) => {
    const x = (X + 0.5 - t.content.x) / t.sx;
    const y = (Y + 0.5 - t.content.y) / t.sy;
    if (x >= 30 && x < 40 && y >= 30 && y < 40) return [255, 0, 0]; // a's mask, far from its box
    if (x >= 20 && x < 28 && y >= 20 && y < 28) return [0, 255, 0]; // b's mask misses its point
    return [0, 0, 0];
  });
  const r = decodeOutputs(spec, map, src);
  assert.equal(r.status, "partial");
  assert.ok(r.reasons.some((m) => /box: a/.test(m)));
  assert.ok(r.reasons.some((m) => /point: b/.test(m)));
  assert.deepEqual(
    r.files.map((f) => f.kind),
    ["cutout", "mask-a", "cutout-a", "mask-b", "cutout-b"],
  );
  assert.equal(boxIoU({ x: 0, y: 0, w: 2, h: 2 }, { x: 1, y: 0, w: 2, h: 2 }), 1 / 3);
});
