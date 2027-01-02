import assert from "node:assert/strict";
import test from "node:test";
import { MASK_LEVELS, PIXEL_CLASSES } from "./art-plate.mjs";
import {
  applyCorroboratedAlpha,
  bandsOf,
  classesFromMask,
  classifyHoles,
  expandExposure,
  HOLE_MAP_COLOURS,
  holeMap,
  KEPT_CLASS,
  LEVEL_TO_CLASS,
  promoteCorroborated,
  REGION_KINDS,
  regionKindForPixel,
} from "./art-plate-alpha.mjs";

const maskOf = (levels) => {
  const b = Buffer.alloc(levels.length * 4);
  levels.forEach((l, i) => {
    b[i * 4] = l;
    b[i * 4 + 1] = l;
    b[i * 4 + 2] = l;
    b[i * 4 + 3] = 255;
  });
  return b;
};

test("LEVEL_TO_CLASS inverts MASK_LEVELS for every class", () => {
  for (const cls of PIXEL_CLASSES) assert.equal(LEVEL_TO_CLASS[MASK_LEVELS[cls]], cls);
});

test("classesFromMask reads each grey level back to its class index", () => {
  const levels = PIXEL_CLASSES.map((c) => MASK_LEVELS[c]);
  const classes = classesFromMask(maskOf(levels), levels.length);
  assert.deepEqual(Array.from(classes), [0, 1, 2, 3]);
});

test("classesFromMask throws on a level that is not a plate class", () => {
  assert.throws(() => classesFromMask(maskOf([200]), 1), /not a plate class/);
});

test("classesFromMask throws when the mask is shorter than the pixel count", () => {
  assert.throws(() => classesFromMask(maskOf([255]), 2), /mask too small/);
});

test("applyCorroboratedAlpha keeps corroborated pixels opaque and zeroes the rest", () => {
  const rgba = Buffer.from([
    10,
    20,
    30,
    255, // corroborated
    40,
    50,
    60,
    255, // a-only
    70,
    80,
    90,
    255, // b-only
    1,
    2,
    3,
    255, // conflict
  ]);
  const classes = Uint8Array.from([0, 1, 2, 3]);
  const { data, opaque } = applyCorroboratedAlpha(rgba, classes);
  assert.equal(opaque, 1);
  assert.deepEqual(Array.from(data.subarray(0, 4)), [10, 20, 30, 255]);
  for (let p = 1; p < 4; p++) {
    assert.deepEqual(Array.from(data.subarray(p * 4, p * 4 + 4)), [0, 0, 0, 0]);
  }
});

test("applyCorroboratedAlpha zeroes RGB too, so an alpha-blind viewer sees no furniture", () => {
  const rgba = Buffer.from([255, 255, 255, 255]);
  const { data } = applyCorroboratedAlpha(rgba, Uint8Array.from([PIXEL_CLASSES.indexOf("a-only")]));
  assert.deepEqual(Array.from(data), [0, 0, 0, 0]);
});

test("regionKindForPixel separates never-exposed from merely under-sampled", () => {
  assert.equal(regionKindForPixel(0), "static-occluded");
  assert.equal(regionKindForPixel(1), "undersampled");
  assert.equal(regionKindForPixel(3, 5), "static-occluded");
});

test("REGION_KINDS documents both kinds", () => {
  assert.deepEqual(Object.keys(REGION_KINDS).sort(), ["static-occluded", "undersampled"]);
});

test("bandsOf reports contiguous row runs above the fraction floor", () => {
  const w = 10;
  const h = 4;
  const flags = new Uint8Array(w * h);
  for (let x = 0; x < 6; x++) flags[1 * w + x] = 1;
  for (let x = 0; x < 6; x++) flags[2 * w + x] = 1;
  const bands = bandsOf(flags, w, h, 0.5);
  assert.equal(bands.length, 1);
  const { y0, y1, rows } = bands[0];
  assert.deepEqual({ y0, y1, rows }, { y0: 1, y1: 2, rows: 2 });
  assert.equal(bands[0].peakRowFraction, 0.6);
});

test("bandsOf ignores rows below the floor", () => {
  const flags = new Uint8Array(10 * 2);
  flags[0] = 1;
  assert.deepEqual(bandsOf(flags, 10, 2, 0.5), []);
});

test("classifyHoles splits non-corroborated pixels by exposure and skips corroborated", () => {
  const w = 4;
  const h = 1;
  const classes = Uint8Array.from([0, 1, 2, 3]);
  const exposure = Uint32Array.from([9999, 0, 5, 0]);
  const r = classifyHoles(classes, exposure, w, h, { minFraction: 0.01 });
  assert.deepEqual(r.counts, { "static-occluded": 2, undersampled: 1 });
  assert.equal(r.fractions["static-occluded"], 0.5);
  assert.equal(r.bands["static-occluded"].length, 1);
  assert.equal(r.bands.undersampled.length, 1);
});

test("promoteCorroborated makes the corroborated fraction the headline number", () => {
  const sidecar = {
    coverage: { coverageFraction: 0.9956, corroboratedFraction: 0.601067 },
    note: "old",
  };
  const out = promoteCorroborated(sidecar, { holes: { counts: {} }, note: "new" });
  assert.equal(out.realFraction, 0.601067);
  assert.match(out.realFractionMeaning, /headline/);
  assert.equal(out.alphaPolicy.kept, KEPT_CLASS);
  assert.deepEqual(out.alphaPolicy.transparent, ["a-only", "b-only", "conflict"]);
  assert.match(out.coverage.coverageFractionIsDiagnostic, /STATIC occluder/);
  assert.equal(out.coverage.coverageFraction, 0.9956, "the diagnostic value is kept, not deleted");
  assert.equal(out.note, "new");
});

test("expandExposure marks corroborated pixels so they can never read as never-exposed", () => {
  const e = expandExposure([1], [0], 3);
  assert.equal(e[1], 0);
  assert.equal(e[0], 0xffffffff);
  assert.equal(regionKindForPixel(e[0]), "undersampled");
});

test("holeMap paints the three kinds in distinguishable colours", () => {
  const classes = Uint8Array.from([0, 1, 2]);
  const exposure = Uint32Array.from([9999, 0, 40]);
  const px = holeMap(classes, exposure);
  assert.deepEqual(Array.from(px.subarray(0, 3)), HOLE_MAP_COLOURS.corroborated);
  assert.deepEqual(Array.from(px.subarray(4, 7)), HOLE_MAP_COLOURS["static-occluded"]);
  assert.deepEqual(Array.from(px.subarray(8, 11)), HOLE_MAP_COLOURS.undersampled);
});
