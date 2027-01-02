// The frozen perception transform: ratio pick, the exact output table, the content rect and pad,
// forward/inverse round trips, prompt coordinates, returned-raster tolerance, area resampling.
import assert from "node:assert/strict";
import { test } from "node:test";
import { planeToSource } from "./perception-decode.mjs";
import {
  axisWeights,
  boxToPrompt,
  checkReturned,
  freezeTransform,
  NB3_SIZES,
  pickRatio,
  pointToPrompt,
  prepareInput,
  sourceFootprints,
  toPrepared,
  toSource,
} from "./perception-geometry.mjs";
import { centroid, maskBox } from "./perception-outputs.mjs";

test("the size table: 14 ratios, Google's 1K and 2K outputs (pinned 2026-12-09)", () => {
  assert.equal(Object.keys(NB3_SIZES).length, 14);
  assert.deepEqual(NB3_SIZES["16:9"], { "1K": [1344, 756], "2K": [2720, 1530] });
  assert.deepEqual(NB3_SIZES["4:5"], { "1K": [895, 1120], "2K": [1817, 2272] });
  assert.deepEqual(NB3_SIZES["21:9"], { "1K": [1493, 640], "2K": [3061, 1312] });
  for (const [r, t] of Object.entries(NB3_SIZES)) {
    const [a, b] = r.split(":").map(Number);
    for (const [w, h] of Object.values(t)) assert.ok(Math.abs(w / h / (a / b) - 1) < 0.01, r);
  }
});

test("ratio pick: nearest in log space", () => {
  assert.equal(pickRatio(416, 401), "1:1");
  assert.equal(pickRatio(1009, 1000), "1:1");
  assert.equal(pickRatio(1280, 720), "16:9");
  assert.equal(pickRatio(1451, 3140), "9:16");
});

test("content rect: same aspect has no pad; a near aspect pads, odd pad split floor / ceil", () => {
  const t = freezeTransform(1280, 720, "1K");
  assert.deepEqual(t.prepared, { w: 1344, h: 756 });
  assert.deepEqual(t.content, { x: 0, y: 0, w: 1344, h: 756 });
  const g = freezeTransform(416, 401, "1K");
  assert.deepEqual(g.prepared, { w: 1024, h: 1024 });
  assert.equal(g.content.w, 1024);
  assert.equal(g.content.h, Math.round(401 * (1024 / 416)));
  const pad = 1024 - g.content.h;
  assert.equal(g.content.y, Math.floor(pad / 2), "the top pad is the floor half");
  assert.notEqual(g.sx, g.sy, "rounding leaves sx and sy apart");
});

test("forward and inverse maps round-trip within 1e-9", () => {
  const t = freezeTransform(1009, 1000, "2K");
  for (const [x, y] of [
    [0, 0],
    [1009, 1000],
    [12.25, 700.5],
  ]) {
    const [X, Y] = toPrepared(t, x, y);
    const [a, b] = toSource(t, X, Y);
    assert.ok(Math.abs(a - x) < 1e-9 && Math.abs(b - y) < 1e-9);
  }
});

test("prompt coordinates: boxes [ymin, xmin, ymax, xmax] and point centres in 0-1000", () => {
  const t = freezeTransform(1280, 720, "1K");
  assert.deepEqual(boxToPrompt(t, { x: 0, y: 0, w: 1280, h: 720 }), [0, 0, 1000, 1000]);
  assert.deepEqual(boxToPrompt(t, { x: 640, y: 360, w: 320, h: 180 }), [500, 500, 750, 750]);
  assert.deepEqual(pointToPrompt(t, { x: 639, y: 359 }), [499, 500]);
});

test("returned raster: +1 px accepted, +3 px or a 2% aspect change refused", () => {
  const t = freezeTransform(1280, 720, "1K");
  assert.ok(checkReturned(t, 1344, 756).ok);
  const near = checkReturned(t, 1345, 757);
  assert.ok(near.ok);
  assert.ok(Math.abs(near.kx - 1345 / 1344) < 1e-12);
  assert.equal(checkReturned(t, 1347, 756).ok, false);
  assert.equal(checkReturned(t, 1344, 741).ok, false);
});

test("area weights cover each interval exactly; a synthetic area survives the round trip", () => {
  const ws = axisWeights(3, 0.5, 1.5, 10);
  assert.deepEqual(ws[0].taps, [
    [0, 1 / 3],
    [1, 2 / 3],
  ]);
  const t = freezeTransform(40, 30, "1K");
  const fit = checkReturned(t, t.prepared.w, t.prepared.h);
  const plane = new Float32Array(t.prepared.w * t.prepared.h);
  // a rectangle of exactly 10x6 source pixels painted in prepared space
  for (let Y = 0; Y < t.prepared.h; Y++)
    for (let X = 0; X < t.prepared.w; X++) {
      const [x, y] = toSource(t, X + 0.5, Y + 0.5);
      if (x >= 5 && x < 15 && y >= 4 && y < 10) plane[Y * t.prepared.w + X] = 1;
    }
  const cov = planeToSource(plane, sourceFootprints(t, fit), 40, 30);
  const area = cov.reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(area - 60) < 1, `area ${area}`);
  assert.deepEqual(maskBox(cov, 40, 30), { x: 5, y: 4, w: 10, h: 6 });
});

test("a known same-aspect shift shows up as centroid offset", () => {
  const t = freezeTransform(64, 36, "1K");
  const fit = checkReturned(t, t.prepared.w, t.prepared.h);
  const paint = (dx) => {
    const p = new Float32Array(t.prepared.w * t.prepared.h);
    for (let Y = 0; Y < t.prepared.h; Y++)
      for (let X = 0; X < t.prepared.w; X++) {
        const [x, y] = toSource(t, X + 0.5 - dx, Y + 0.5);
        if (x >= 20 && x < 30 && y >= 10 && y < 20) p[Y * t.prepared.w + X] = 1;
      }
    return planeToSource(p, sourceFootprints(t, fit), 64, 36);
  };
  const [a] = centroid(paint(0), 64, 36);
  const [b] = centroid(paint(21), 64, 36); // 21 prepared px = 1 source px at this scale
  assert.ok(Math.abs(b - a - 1) < 0.05, `offset ${b - a}`);
});

test("prepareInput: grey pad outside the content, source alpha carried in", () => {
  const src = { width: 2, height: 1, data: Buffer.from([255, 0, 0, 255, 0, 0, 255, 0]) };
  const t = freezeTransform(2, 1, "1K");
  const { rgba, alpha } = prepareInput(t, src);
  const at = (X, Y) => [
    ...rgba.subarray((Y * t.prepared.w + X) * 4, (Y * t.prepared.w + X) * 4 + 4),
  ];
  assert.deepEqual(at(0, 0), [128, 128, 128, 255], "pad is neutral grey");
  const mid = Math.floor(t.content.y + t.content.h / 2);
  assert.deepEqual(at(t.content.x + 1, mid), [255, 0, 0, 255], "opaque red kept");
  assert.deepEqual(
    at(t.content.x + t.content.w - 2, mid),
    [128, 128, 128, 255],
    "transparent becomes grey",
  );
  assert.equal(alpha[mid * t.prepared.w + t.content.x + 1], 1);
  assert.equal(alpha[0], 0);
});
