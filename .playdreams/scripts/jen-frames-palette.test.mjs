import assert from "node:assert/strict";
import test from "node:test";
import {
  extractPalette,
  kmeansPalette,
  makeRng,
  samplePixels,
  snapToPalette,
} from "./jen-frames-palette.mjs";

function buf(pixels) {
  const b = Buffer.alloc(pixels.length * 4);
  pixels.forEach((p, i) => {
    b[i * 4] = p[0];
    b[i * 4 + 1] = p[1];
    b[i * 4 + 2] = p[2];
    b[i * 4 + 3] = p[3];
  });
  return b;
}

test("makeRng is deterministic and in [0,1)", () => {
  const a = [...Array(5)].map(makeRng(7));
  const b = [...Array(5)].map(makeRng(7));
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, [...Array(5)].map(makeRng(8)));
  for (const v of a) assert.ok(v >= 0 && v < 1);
});

test("samplePixels drops transparent pixels and the background key colour", () => {
  const rgba = buf([
    [255, 0, 255, 255], // key colour, opaque -> dropped
    [10, 20, 30, 0], // transparent -> dropped
    [40, 50, 60, 255], // kept
  ]);
  assert.deepEqual(samplePixels(rgba, { keyRgb: [255, 0, 255] }), [40, 50, 60]);
});

test("kmeansPalette recovers well-separated clusters and is seed-repeatable", () => {
  const pts = [];
  for (let i = 0; i < 40; i++) pts.push(10, 10, 10);
  for (let i = 0; i < 40; i++) pts.push(240, 240, 240);
  const p1 = kmeansPalette(pts, 2, { seed: 7 });
  const p2 = kmeansPalette(pts, 2, { seed: 7 });
  assert.deepEqual(p1, p2, "same seed -> same palette");
  assert.deepEqual(p1, [
    [10, 10, 10],
    [240, 240, 240],
  ]);
});

test("kmeansPalette refuses an empty reference rather than returning nothing useful", () => {
  assert.throws(() => kmeansPalette([], 8), /no opaque, non-key pixels/);
});

test("extractPalette keys magenta out of the reference sprite", () => {
  const rgba = buf([
    [255, 0, 255, 255],
    [200, 30, 30, 255],
    [30, 30, 200, 255],
  ]);
  const pal = extractPalette(rgba, { colors: 2 });
  assert.equal(pal.length, 2);
  assert.ok(!pal.some((c) => c[0] === 255 && c[1] === 0 && c[2] === 255));
});

test("snapToPalette kills per-frame tint drift and never touches transparent pixels", () => {
  const palette = [
    [200, 30, 30],
    [30, 30, 200],
  ];
  // Two "frames" of the same red, re-tinted slightly by the generator.
  const f1 = snapToPalette(buf([[203, 28, 34, 255]]), palette);
  const f2 = snapToPalette(buf([[196, 35, 27, 255]]), palette);
  assert.deepEqual([f1[0], f1[1], f1[2]], [200, 30, 30]);
  assert.deepEqual([f2[0], f2[1], f2[2]], [200, 30, 30], "the shimmer is gone");

  const clear = snapToPalette(buf([[9, 9, 9, 0]]), palette);
  assert.deepEqual([clear[0], clear[1], clear[2], clear[3]], [9, 9, 9, 0]);
});

test("snapToPalette is a no-op with no palette", () => {
  const src = buf([[1, 2, 3, 255]]);
  assert.deepEqual([...snapToPalette(src, null)], [...src]);
});
