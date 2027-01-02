import assert from "node:assert/strict";
import { test } from "node:test";
import { edgeHalo, interiorHoles, qaImage, splitGrid } from "./jen-asset-qa-checks.mjs";
import { glyphCompare } from "./jen-asset-qa-glyph.mjs";
import { shadowCensus } from "./jen-asset-qa-shadow.mjs";

// A 32x32 canvas with a filled disk (radius 10) of `fill`, an optional 1px ring of `ring`,
// and an optional transparent inner hole (radius `hole`).
function disk({
  fill = [200, 40, 40],
  ring = null,
  hole = 0,
  alphaFill = 255,
  size = 32,
  r = 10,
} = {}) {
  const data = Buffer.alloc(size * size * 4);
  const c = size / 2;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      if (d > r || d < hole) continue;
      const col = ring && d > r - 1 ? ring : fill;
      data.set([...col, alphaFill], (y * size + x) * 4);
    }
  return { width: size, height: size, data };
}
const checks = (f) => f.map((x) => `${x.severity}:${x.check}`);

test("a clean sprite has no findings", () => {
  assert.deepEqual(qaImage(disk()), []);
});

test("a light fringe or a key-colour fringe is a halo; a dark outline is not", () => {
  assert.ok(edgeHalo(disk({ ring: [255, 255, 255] })).fraction > 0.5);
  assert.ok(
    edgeHalo(disk({ ring: [255, 0, 255] }), { key: { r: 255, g: 0, b: 255 } }).fraction > 0.5,
  );
  assert.equal(edgeHalo(disk({ ring: [10, 10, 10] })).flagged, 0);
  assert.deepEqual(checks(qaImage(disk({ ring: [255, 255, 255] }))), ["fail:halo"]);
});

test("an interior see-through hole fails unless allowed", () => {
  const donut = disk({ hole: 4 });
  assert.equal(interiorHoles(donut).length, 1);
  assert.deepEqual(checks(qaImage(donut)), ["fail:holes"]);
  assert.deepEqual(qaImage(donut, { allowHoles: true }), []);
});

test("a subject cut by the canvas edge is clipped", () => {
  const f = qaImage(disk({ size: 20, r: 12 }));
  assert.ok(checks(f).includes("fail:clipped"));
});

test("degenerate images give an explicit finding, never a crash or a pass", () => {
  const empty = { width: 4, height: 4, data: Buffer.alloc(64) };
  assert.deepEqual(checks(qaImage(empty)), ["fail:empty"]);
  const opaque = { width: 1, height: 1, data: Buffer.from([9, 9, 9, 255]) };
  assert.deepEqual(checks(qaImage(opaque)), ["fail:no-alpha"]);
  assert.deepEqual(qaImage(opaque, { expect: "opaque" }), []);
});

test("soft alpha mass only warns; a reference with dead margins fails", () => {
  const glow = disk({ alphaFill: 120 });
  assert.deepEqual(checks(qaImage(glow)), ["warn:baked-effect"]);
  assert.ok(checks(qaImage(disk(), { asReference: true })).includes("fail:untrimmed"));
});

// A five-pip glyph (dice five) of 10 px square dots on a transparent canvas, scaled by `s`;
// `blob` adds 426 px of stray ink between the top dots, inside the same bounding box.
function five({ s = 1, blob = false } = {}) {
  const size = 64 * s;
  const data = Buffer.alloc(size * size * 4);
  const ink = (x0, y0, w, h) => {
    for (let y = y0 * s; y < (y0 + h) * s; y++)
      for (let x = x0 * s; x < (x0 + w) * s; x++) data.set([20, 20, 20, 255], (y * size + x) * 4);
  };
  for (const [x, y] of [
    [8, 8],
    [46, 8],
    [27, 27],
    [8, 46],
    [46, 46],
  ])
    ink(x, y, 10, 10);
  if (blob) {
    ink(18, 8, 28, 15);
    ink(18, 23, 6, 1);
  }
  return { width: size, height: size, data };
}

test("a 5-dot glyph at IoU 0.54 against its master fails", () => {
  const g = glyphCompare(five({ blob: true }), five());
  assert.ok(Math.abs(g.iou - 0.54) < 0.005, `iou ${g.iou}`);
  const found = checks(qaImage(five({ blob: true }), { master: five() }));
  assert.ok(found.includes("fail:glyph-iou"));
  assert.ok(found.includes("fail:glyph-ink"));
});

test("a faithful glyph at another scale passes the silhouette gate", () => {
  const g = glyphCompare(five({ s: 2 }), five());
  assert.equal(g.iou, 1);
  assert.equal(g.inkRatio, 1);
  assert.deepEqual(qaImage(five({ s: 2 }), { master: five() }), []);
});

test("a master with no ink cannot grade a glyph", () => {
  const blank = { width: 8, height: 8, data: Buffer.alloc(256) };
  assert.equal(glyphCompare(five(), blank), null);
});

test("splitGrid yields one image per cell, row-major", () => {
  const cells = splitGrid(disk({ size: 32 }), 2, 2);
  assert.equal(cells.length, 4);
  assert.deepEqual([cells[1].row, cells[1].col, cells[1].img.width], [0, 1, 16]);
});

// Painted-shadow census (I001). A 32x40 jar: an opaque body whose bottom row (the foot) spans
// 12 columns (x 10..21, y 30), over an optional painted shadow: a dark, soft (alpha 90) ellipse
// 24 px wide hugging the ground from y 29 to y 34. `base` paints the foot rows near-black; `aa`
// adds a one-row soft anti-aliased edge under the foot.
function jar({ shadow = false, base = null, aa = null } = {}) {
  const [w, h] = [32, 40];
  const data = Buffer.alloc(w * h * 4);
  if (shadow)
    for (let y = 29; y <= 34; y++)
      for (let x = 0; x < w; x++)
        if (((x - 15.5) / 12) ** 2 + ((y - 31.5) / 3) ** 2 <= 1)
          data.set([20, 18, 16, 90], (y * w + x) * 4);
  for (let y = 6; y <= 30; y++) {
    const half = y < 10 ? 4 : y < 27 ? 9 : 6; // neck, belly, 12-column foot
    for (let x = 16 - half; x < 16 + half; x++)
      data.set([...(base && y >= 27 ? base : [150, 90, 40]), 255], (y * w + x) * 4);
  }
  if (aa) for (let x = 10; x < 22; x++) data.set([...aa, 110], (31 * w + x) * 4);
  return { width: w, height: h, data };
}

test("a jar with a painted shadow reports a 12-column foot and a shadow band", () => {
  const s = shadowCensus(jar({ shadow: true }));
  assert.equal(s.status, "shadow");
  assert.deepEqual(s.foot, { minX: 10, maxX: 21, y: 30, width: 12 });
  assert.deepEqual(s.boxWithoutBand, { minX: 7, minY: 6, maxX: 24, maxY: 30 });
  assert.deepEqual(s.boxWithBand, { minX: 4, minY: 6, maxX: 27, maxY: 34 });
  assert.equal(s.band.maxY, 34);
  assert.ok(s.band.width >= 12);
  assert.ok(checks(qaImage(jar({ shadow: true }))).includes("warn:painted-shadow"));
});

test("a sprite with no shadow reports no band", () => {
  const s = shadowCensus(jar());
  assert.equal(s.status, "clean");
  assert.equal(s.band, null);
  assert.deepEqual(s.boxWithBand, s.boxWithoutBand);
  assert.deepEqual(qaImage(jar()), []);
});

test("dark opaque feet and a dark anti-aliased edge row are not a shadow", () => {
  assert.equal(shadowCensus(jar({ base: [12, 10, 8] })).status, "clean");
  assert.equal(shadowCensus(jar({ base: [12, 10, 8], aa: [12, 10, 8] })).status, "clean");
});

test("an empty, coreless or malformed image cannot be censused", () => {
  assert.equal(
    shadowCensus({ width: 4, height: 4, data: Buffer.alloc(64) }).status,
    "unverifiable",
  );
  assert.equal(shadowCensus(disk({ alphaFill: 120 })).status, "unverifiable");
  assert.equal(shadowCensus(null).status, "unverifiable");
  assert.equal(shadowCensus({ width: 2, height: 2, data: Buffer.alloc(3) }).status, "unverifiable");
});

// Paint a dark soft (alpha 90) rectangle into an image from `jar()`.
function paintSoft(img, x0, x1, y0, y1) {
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) img.data.set([20, 18, 16, 90], (y * img.width + x) * 4);
  return img;
}

test("two disjoint dark decorations away from the foot never merge into a fake shadow", () => {
  const img = paintSoft(paintSoft(jar(), 0, 5, 33, 37), 26, 31, 33, 37);
  const s = shadowCensus(img);
  assert.equal(s.status, "clean");
  assert.deepEqual(s.boxWithBand, s.boxWithoutBand);
});

test("the band is the foot-adjacent component; a far decoration does not stretch its box", () => {
  const s = shadowCensus(paintSoft(jar({ shadow: true }), 0, 2, 37, 39));
  assert.equal(s.status, "shadow");
  assert.equal(s.band.maxY, 34, "the corner blob at y 37..39 is not part of the band");
  assert.deepEqual(s.boxWithBand, { minX: 4, minY: 6, maxX: 27, maxY: 34 });
});

test("an edge-touching, full-width band under the foot is still a shadow", () => {
  const s = shadowCensus(paintSoft(jar(), 0, 31, 31, 33));
  assert.equal(s.status, "shadow");
  assert.deepEqual([s.band.minX, s.band.maxX, s.band.width], [0, 31, 32]);
});

test("a core too flat to judge a band against is unverifiable, never a silent clean", () => {
  const [w, h] = [20, 10];
  const img = { width: w, height: h, data: Buffer.alloc(w * h * 4) };
  for (let x = 2; x < 18; x++) img.data.set([150, 90, 40, 255], (2 * w + x) * 4);
  for (let y = 3; y <= 6; y++)
    for (let x = 0; x < w; x++) img.data.set([20, 18, 16, 90], (y * w + x) * 4);
  const s = shadowCensus(img);
  assert.equal(s.status, "unverifiable");
  assert.match(s.reason, /1 row/);
});
