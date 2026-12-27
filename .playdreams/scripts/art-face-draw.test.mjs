import { strict as assert } from "node:assert";
import { test } from "node:test";
import { auditImage } from "./art-crop-audit.mjs";
import {
  BAMBOO_COLOURS,
  BAMBOO_LAYOUTS,
  DOT_COLOURS,
  DOT_LAYOUTS,
  drawGlyph,
  KANJI,
  raster,
} from "./art-face-draw.mjs";

const W = 112,
  H = 136;
const alphaAt = (img, x, y) => img.data[(y * img.width + x) * 4 + 3];

test("EVERY DOTS AND BAMBOO VALUE 1-9 HAS A LAYOUT, and its element count IS the value", () => {
  for (let n = 1; n <= 9; n++) {
    assert.equal(DOT_LAYOUTS[n].length, n, `dots ${n} must draw ${n} rings`);
    assert.equal(BAMBOO_LAYOUTS[n].length, n, `bamboo ${n} must draw ${n} bars`);
  }
});

test("A DECLARED COLOUR RUN COVERS ITS WHOLE LAYOUT — a short list would silently recolour", () => {
  for (const [n, cols] of Object.entries(DOT_COLOURS))
    assert.equal(cols.length, DOT_LAYOUTS[n].length, `dots ${n}`);
  for (const [n, cols] of Object.entries(BAMBOO_COLOURS))
    assert.equal(cols.length, BAMBOO_LAYOUTS[n].length, `bamboo ${n}`);
});

test("EVERY LAYOUT SITS INSIDE THE FACE, never against the canvas edge", () => {
  for (const layout of [...Object.values(DOT_LAYOUTS), ...Object.values(BAMBOO_LAYOUTS)])
    for (const [fx, fy] of layout) {
      assert.ok(fx > 0.1 && fx < 0.9, `x ${fx} is against the edge`);
      assert.ok(fy > 0.1 && fy < 0.95, `y ${fy} is against the edge`);
    }
});

test("A DRAWN FACE HOLDS NO OTHER SLOT'S PIXELS — the same bar an extracted one must clear", () => {
  const specs = [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ kind: "dots", n })),
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ kind: "bamboo", n })),
    ...Object.keys(KANJI).map((glyph) => ({ kind: "kanji", glyph })),
    { kind: "pine" },
  ];
  for (const s of specs) {
    const a = auditImage(drawGlyph(s, W, H));
    assert.ok(a.opaque > 200, `${JSON.stringify(s)} drew almost nothing (${a.opaque} px)`);
    assert.equal(a.foreign, 0, `${JSON.stringify(s)} -> ${JSON.stringify(a.bySlot)}`);
  }
});

test("EACH DRAWN GLYPH HAS ITS OWN INK EXTENT — no shared box like the 77x84 defect", () => {
  const boxes = new Map();
  for (let n = 1; n <= 9; n++) {
    for (const kind of ["dots", "bamboo"]) {
      const b = auditImage(drawGlyph({ kind, n }, W, H)).inkBbox;
      boxes.set(b, (boxes.get(b) ?? 0) + 1);
    }
  }
  const worst = Math.max(...boxes.values());
  assert.ok(worst / 18 <= 0.5, `one ink box is shared by ${worst} of 18 drawn suit faces`);
});

test("一 二 三 ARE ONE FAMILY: the drawn bars reuse the geometry measured off the swept 三", () => {
  const one = auditImage(drawGlyph({ kind: "kanji", glyph: "一" }, W, H)).inkBbox;
  const two = auditImage(drawGlyph({ kind: "kanji", glyph: "二" }, W, H)).inkBbox;
  assert.equal(one.split("x")[0], two.split("x")[0], "the bars must be the same width");
  assert.ok(Number(two.split("x")[1]) > Number(one.split("x")[1]), "二 is taller than 一");
});

test("THE RASTERISER ANTIALIASES rather than emitting a hard 1-bit edge", () => {
  const img = raster([{ t: "disc", cx: 20, cy: 20, r: 12, c: [45, 65, 109] }], 40, 40);
  assert.equal(alphaAt(img, 20, 20), 255);
  assert.equal(alphaAt(img, 2, 2), 0);
  let partial = 0;
  for (let i = 0; i < 40 * 40; i++) {
    const a = img.data[i * 4 + 3];
    if (a > 0 && a < 255) partial += 1;
  }
  assert.ok(partial > 10, "a circle's edge must ramp");
});

test("AN UNDRAWABLE SPEC THROWS — it never quietly emits an empty face", () => {
  assert.throws(() => drawGlyph(null, W, H), /glyphSpec is required/);
  assert.throws(() => drawGlyph({ kind: "runes" }, W, H), /unknown glyph kind/);
  assert.throws(() => drawGlyph({ kind: "dots", n: 12 }, W, H), /no dots layout/);
  assert.throws(() => drawGlyph({ kind: "bamboo", n: 0 }, W, H), /no bamboo layout/);
  assert.throws(() => drawGlyph({ kind: "kanji", glyph: "龍" }, W, H), /no stroke set/);
});
