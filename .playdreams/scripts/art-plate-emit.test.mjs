import assert from "node:assert/strict";
import test from "node:test";
import {
  countColourUnderTransparent,
  dilateRejected,
  encodePlatePng,
  gateAlpha,
  OUTPUT_MEANING,
  opaquePlane,
  subtractRegions,
} from "./art-plate-emit.mjs";
import { decodePng } from "./png-codec.mjs";

// four pixels, all carrying furniture-bright colour before gating
const bright = () =>
  Buffer.from([200, 10, 10, 255, 20, 200, 20, 255, 10, 10, 200, 255, 90, 90, 90, 255]);

test("dilateRejected grows the rejected set by the radius, in both axes", () => {
  // 5x5 all-keep except the centre
  const m = new Uint8Array(25).fill(1);
  m[12] = 0;
  const r1 = dilateRejected(m, 5, 5, 1);
  for (const p of [6, 7, 8, 11, 12, 13, 16, 17, 18])
    assert.equal(r1[p], 0, `pixel ${p} touches the rejection and must be rejected`);
  assert.equal(r1[0], 1, "a corner two steps away survives at radius 1");
  assert.equal(dilateRejected(m, 5, 5, 2)[0], 0, "at radius 2 it does not");
  assert.equal(
    r1.reduce((a, b) => a + b, 0),
    25 - 9,
  );
});

test("dilation clamps at the edges instead of wrapping to the other side", () => {
  const m = new Uint8Array(9).fill(1);
  m[0] = 0; // top-left corner
  const d = dilateRejected(m, 3, 3, 1);
  assert.deepEqual([...d], [0, 0, 1, 0, 0, 1, 1, 1, 1]);
});

test("radius 0 is a no-op, so dilation is opt-out without a special path", () => {
  const m = Uint8Array.from([1, 0, 1, 1]);
  assert.deepEqual([...dilateRejected(m, 2, 2, 0)], [1, 0, 1, 1]);
});

test("REGRESSION: an antialiased fringe around a rejection does not survive", () => {
  // 1-D analogue of the real defect: a rejected glyph core at p3, with its
  // antialiased edge at p2 and p4 wrongly corroborated.
  const pixels = 7;
  const classes = Uint8Array.from([0, 0, 0, 3, 0, 0, 0]);
  const rgba = Buffer.alloc(pixels * 4);
  for (let p = 0; p < pixels; p++) {
    const halo = p === 2 || p === 4 ? 55 : 45; // the ~10 luma ghost
    rgba[p * 4] = halo;
    rgba[p * 4 + 1] = halo;
    rgba[p * 4 + 2] = halo;
    rgba[p * 4 + 3] = 255;
  }
  const { data, opaque } = gateAlpha(rgba, classes, pixels, new Set([0]), {
    width: pixels,
    height: 1,
    radius: 1,
  });
  for (const p of [2, 3, 4])
    assert.deepEqual([...data.subarray(p * 4, p * 4 + 4)], [0, 0, 0, 0], `fringe at ${p} survived`);
  assert.equal(opaque, 4, "only pixels clear of the rejection stay opaque");
  assert.equal(countColourUnderTransparent(data, pixels), 0, "and the fringe keeps no colour");
});

test("subtractRegions rejects everything inside a known UI box", () => {
  const m = new Uint8Array(25).fill(1);
  const out = subtractRegions(m, 5, 5, [{ x: 1, y: 1, w: 2, h: 2 }]);
  for (const p of [6, 7, 11, 12]) assert.equal(out[p], 0);
  assert.equal(out[0], 1, "outside the box is untouched");
  assert.equal(
    out.reduce((a, b) => a + b, 0),
    21,
  );
});

test("the margin widens the box, because resolved regions carry rounding error", () => {
  const m = new Uint8Array(25).fill(1);
  const tight = subtractRegions(m, 5, 5, [{ x: 2, y: 2, w: 1, h: 1 }]);
  const wide = subtractRegions(m, 5, 5, [{ x: 2, y: 2, w: 1, h: 1 }], 1);
  assert.equal(
    tight.reduce((a, b) => a + b, 0),
    24,
  );
  assert.equal(
    wide.reduce((a, b) => a + b, 0),
    25 - 9,
  );
});

test("a box hanging off the edge clips instead of wrapping or throwing", () => {
  const m = new Uint8Array(9).fill(1);
  const out = subtractRegions(m, 3, 3, [{ x: -2, y: -2, w: 3, h: 3 }], 0);
  assert.deepEqual([...out], [0, 1, 1, 1, 1, 1, 1, 1, 1]);
});

test("REGRESSION: a corroborated pixel inside a UI box is rejected anyway", () => {
  // the glow case — statistics said "background", the known bounds say otherwise
  const pixels = 9;
  const classes = new Uint8Array(pixels); // ALL corroborated
  const rgba = Buffer.alloc(pixels * 4, 60);
  for (let p = 0; p < pixels; p++) rgba[p * 4 + 3] = 255;
  const { data, opaque, opaqueFromClasses } = gateAlpha(rgba, classes, pixels, new Set([0]), {
    width: 3,
    height: 3,
    exclude: [{ x: 0, y: 0, w: 3, h: 1 }],
  });
  assert.equal(opaqueFromClasses, 9, "corroboration alone would have kept every pixel");
  assert.equal(opaque, 6, "the known-UI box overrides it");
  for (let p = 0; p < 3; p++)
    assert.deepEqual([...data.subarray(p * 4, p * 4 + 4)], [0, 0, 0, 0], "and is zeroed too");
});

test("a gated-out pixel keeps NO colour, not just no alpha", () => {
  const { data: out } = gateAlpha(bright(), Uint8Array.from([0, 1, 2, 3]), 4, new Set([0]));
  assert.deepEqual([...out.subarray(0, 4)], [200, 10, 10, 255], "the kept pixel survives intact");
  for (const p of [1, 2, 3]) {
    const o = p * 4;
    assert.deepEqual(
      [...out.subarray(o, o + 4)],
      [0, 0, 0, 0],
      "a hole must be zeroed in all four channels — alpha alone is only a hint",
    );
  }
  assert.equal(countColourUnderTransparent(out, 4), 0);
});

test("the permissive gate zeroes only what it actually drops", () => {
  const { data: out } = gateAlpha(bright(), Uint8Array.from([0, 1, 2, 3]), 4, new Set([0, 1, 2]));
  assert.equal(out[3], 255);
  assert.equal(out[7], 255);
  assert.equal(out[11], 255);
  assert.deepEqual([...out.subarray(12, 16)], [0, 0, 0, 0]);
  assert.equal(countColourUnderTransparent(out, 4), 0);
});

test("countColourUnderTransparent finds colour hiding under alpha 0", () => {
  const dirty = Buffer.from([200, 10, 10, 0, 0, 0, 0, 0, 5, 0, 0, 0, 1, 2, 3, 255]);
  assert.equal(countColourUnderTransparent(dirty, 4), 2);
  assert.equal(countColourUnderTransparent(Buffer.alloc(16), 4), 0);
});

test("encodePlatePng REFUSES a plate with colour under a transparent pixel", () => {
  const dirty = Buffer.from([200, 10, 10, 0, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
  assert.throws(
    () => encodePlatePng({ width: 2, height: 2, data: dirty }),
    /refusing to write .*1 transparent pixel/,
  );
});

test("a clean plate encodes, and survives the round trip with its holes intact", () => {
  const { data: clean } = gateAlpha(bright(), Uint8Array.from([0, 3, 3, 3]), 4, new Set([0]));
  const png = decodePng(encodePlatePng({ width: 2, height: 2, data: clean }));
  assert.equal(png.width, 2);
  assert.deepEqual([...png.data.subarray(0, 4)], [200, 10, 10, 255]);
  assert.equal(countColourUnderTransparent(png.data, 4), 0, "the invariant must survive encoding");
});

test("opaquePlane expands packed RGB and hides nothing", () => {
  const out = opaquePlane(Uint8Array.from([1, 2, 3, 4, 5, 6]), 2);
  assert.deepEqual([...out], [1, 2, 3, 255, 4, 5, 6, 255]);
  assert.equal(countColourUnderTransparent(out, 2), 0);
});

test("the shipping output is documented as zeroed, so the guarantee is discoverable", () => {
  assert.match(OUTPUT_MEANING.plate, /zeroed in RGB/);
  assert.match(OUTPUT_MEANING.rawMedian, /NOT AN ASSET/);
});
