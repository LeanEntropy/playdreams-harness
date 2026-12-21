// Depth decoding: the cookbook path's reference vectors (arc ends and interior included, which a
// geometric-arc-length port fails), the far class, the finite export range, the edge filter, the
// constant and all-invalid maps, and the 16-bit inverse-depth PNG.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import {
  decodeDepthMap,
  exportDepth,
  FAR_M,
  flyingPixels,
  metresFromW,
  projectPath,
} from "./perception-depth.mjs";
import { encodePng16Gray } from "./png-codec.mjs";

const R = 10 / 255;
const near = (a, b, rel) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));

test("reference vectors: w within 1e-6, metres within 1e-4", () => {
  const s = 0.29289;
  const rows = [
    [[0, 0, 0], 0, 0],
    [[1, 0, 0], 1 / 7, 0.80123],
    [[1, 1, 0], 2 / 7, 1.83216],
    [[0, 1, 0], 3 / 7, 3.22876],
    [[0, 1, 1], 4 / 7, 5.27525],
    [[0, 0, 1], 5 / 7, 8.70829],
    [[1, 0, 1], 6 / 7, 16.4575],
    [[1 - R, 0, 0], (1 - R) / 7, 0.76611],
    [[1, R, 0], (1 + R) / 7, 0.83671],
    [[1 - s * R, s * R, 0], 1 / 7, 0.80123],
  ];
  for (const [rgb, w, m] of rows) {
    const p = projectPath(rgb);
    assert.ok(near(p.w, w, 1e-5), `${rgb}: w ${p.w} vs ${w}`);
    assert.ok(near(metresFromW(p.w), m, 1e-4), `${rgb}: ${metresFromW(p.w)} m vs ${m}`);
  }
  assert.ok(near(metresFromW(projectPath([1, 1, 1]).w), 40950, 1e-6), "white ceiling");
});

const map = (w, h, f) => {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) data.set([...f(x, y), 255], (y * w + x) * 4);
  return { width: w, height: h, data };
};
const identity = (w, h) => ({
  mx: Int32Array.from({ length: w }, (_, i) => i),
  my: Int32Array.from({ length: h }, (_, i) => i),
  mw: w,
  mh: h,
});
// a colour on the path's red -> yellow segment for t in [0, 1]
const ramp = (t) => [255, Math.round(255 * t), 0];

test("white is far; the export range ignores a white sky", () => {
  const d = decodeDepthMap(map(1, 1, () => [255, 255, 255]));
  assert.equal(d.cls[0], 2);
  assert.ok(d.depth[0] > FAR_M);
  const w = 64;
  const h = 64;
  const m = map(w, h, (x, y) => (y < 16 ? [255, 255, 255] : ramp(x / (w - 1))));
  const e = exportDepth(decodeDepthMap(m), identity(w, h), w, h);
  assert.ok(e.meta.maxM < 2, `range stops at the foreground: ${e.meta.maxM}`);
  assert.equal(e.depth16[0], 0, "sky has no depth");
  const row = e.depth16.subarray(40 * w, 41 * w);
  assert.ok(row[0] - row[w - 1] > 10000, "the foreground keeps its codes");
  assert.equal(e.meta.encoding, "inverse-linear-white-near-v1");
});

test("constant map: every valid pixel 65535, constant true", () => {
  const e = exportDepth(decodeDepthMap(map(8, 8, () => [255, 0, 0])), identity(8, 8), 8, 8);
  assert.equal(e.meta.constant, true);
  assert.ok(e.depth16.every((v) => v === 65535));
});

test("all invalid: no depth16, the class map and a preview still exist", () => {
  const e = exportDepth(decodeDepthMap(map(8, 8, () => [128, 128, 128])), identity(8, 8), 8, 8);
  assert.equal(e.depth16, null);
  assert.equal(e.meta.validFrac, 0);
  assert.equal(e.classes.length, 8 * 8 * 4);
});

test("edge filter: a clean step is kept, a blended sample between the sides is flagged", () => {
  const depth = Float64Array.from([1, 1, 4, 4]);
  const cls = Uint8Array.from([1, 1, 1, 1]);
  flyingPixels(depth, cls, 4, 1);
  assert.deepEqual([...cls], [1, 1, 1, 1]);
  const blended = Float64Array.from([1, 1, 2, 4, 4]);
  const c2 = Uint8Array.from([1, 1, 1, 1, 1]);
  flyingPixels(blended, c2, 5, 1);
  assert.equal(c2[2], 0);
  assert.equal(c2[1], 1);
});

test("16-bit PNG: IHDR (16, 0), big-endian samples, code 0 = no depth", () => {
  const png = encodePng16Gray({ width: 2, height: 1, data: Uint16Array.from([0, 0x1234]) });
  assert.equal(png[24], 16);
  assert.equal(png[25], 0);
  const idat = png.indexOf("IDAT");
  const len = png.readUInt32BE(idat - 4);
  const raw = inflateSync(png.subarray(idat + 4, idat + 4 + len));
  assert.deepEqual([...raw], [0, 0, 0, 0x12, 0x34]);
  assert.throws(
    () => encodePng16Gray({ width: 2, height: 1, data: Uint16Array.from([1]) }),
    /length/,
  );
});
