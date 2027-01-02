import assert from "node:assert/strict";
import test from "node:test";
import {
  applyGain,
  backdropCeiling,
  channelGap,
  conflictBands,
  coverageSummary,
  decidePixel,
  emptyCounts,
  fitToneGain,
  MASK_LEVELS,
  PIXEL_CLASSES,
  quantileFromHistogram,
  stackStats,
} from "./art-plate.mjs";
import { buildPlateSidecar } from "./art-plate-emit.mjs";

const stack = (rows) => rows.map((r) => Uint8Array.from(r));

test("quantileFromHistogram reads the value at the requested rank", () => {
  const h = new Uint16Array(256);
  h[10] = 3;
  h[200] = 2;
  assert.equal(quantileFromHistogram(h, 5, 0.5), 10);
  assert.equal(quantileFromHistogram(h, 5, 0.95), 200);
  assert.equal(quantileFromHistogram(h, 5, 0.05), 10);
});

test("p95 ignores a lone outlier — the range must mean MOTION, not one bad frame", () => {
  const h = new Uint16Array(256);
  h[10] = 19;
  h[250] = 1;
  assert.equal(quantileFromHistogram(h, 20, 0.95), 10);
});

test("the median rejects a transient occluder that covers a minority of frames", () => {
  // one pixel, background (20,30,40), covered by white in 2 of 7 frames
  const bg = [20, 30, 40];
  const samples = stack([bg, bg, [255, 255, 255], bg, [255, 255, 255], bg, bg]);
  const s = stackStats(samples, 1);
  assert.deepEqual([...s.median], bg);
  assert.equal(s.agree[0], 5);
  assert.ok(s.range[0] > 24, "a pixel that was covered must read as having moved");
});

test("a pixel nothing ever crossed reads as zero range and full agreement", () => {
  const s = stackStats(
    stack([
      [9, 9, 9],
      [9, 9, 9],
      [9, 9, 9],
    ]),
    1,
  );
  assert.equal(s.range[0], 0);
  assert.equal(s.agree[0], 3);
});

test("stackStats refuses a ragged stack rather than reading past the end", () => {
  assert.throws(
    () =>
      stackStats(
        stack([
          [1, 2, 3],
          [1, 2],
        ]),
        1,
      ),
    /sample length/,
  );
  assert.throws(() => stackStats([], 1), /empty sample stack/);
});

test("two states agreeing on a value corroborate it, and the value is kept", () => {
  const a = { rgb: [40, 60, 30], range: 90 };
  const b = { rgb: [42, 58, 31], range: 0 };
  const d = decidePixel(a, b, channelGap(Uint8Array.from(a.rgb), Uint8Array.from(b.rgb), 0));
  assert.equal(d.cls, "corroborated");
  assert.deepEqual(d.rgb, [41, 59, 31]);
});

test("when the states disagree the DARKER candidate is the exposed backdrop", () => {
  const backdrop = { rgb: [40, 60, 30] };
  const chrome = { rgb: [200, 200, 200] };
  assert.equal(decidePixel(backdrop, chrome, 170, 200).cls, "a-only");
  assert.deepEqual(decidePixel(backdrop, chrome, 170, 200).rgb, [40, 60, 30]);
  assert.equal(decidePixel(chrome, backdrop, 170, 200).cls, "b-only");
  assert.deepEqual(decidePixel(chrome, backdrop, 170, 200).rgb, [40, 60, 30]);
});

test("both candidates above the measured ceiling is UNRECOVERABLE, never a guess", () => {
  const d = decidePixel({ rgb: [200, 200, 200] }, { rgb: [240, 240, 240] }, 40, 82.5);
  assert.equal(d.cls, "conflict");
  assert.equal(d.rgb, null, "an unrecoverable pixel must carry NO invented colour");
});

test("backdropCeiling is measured from the corroborated pixels, not chosen", () => {
  const lumas = [];
  for (let i = 0; i < 1000; i++) lumas.push(30 + (i % 40));
  const c = backdropCeiling(lumas, { ceilingQuantile: 0.999, ceilingMargin: 12 });
  assert.ok(c >= 81 && c <= 82, `ceiling ${c} should sit just above the brightest backdrop`);
  const none = backdropCeiling([]);
  assert.equal(none, Number.POSITIVE_INFINITY, "no evidence must not create a ceiling");
});

test("the brightness tie-break is a stated premise: a DARK overlay defeats it", () => {
  // documents the limitation rather than hiding it — a dark scrim over the
  // backdrop would be picked as the backdrop, because it is the darker candidate.
  const backdrop = { rgb: [40, 60, 30] };
  const darkOverlay = { rgb: [4, 6, 3] };
  assert.equal(decidePixel(backdrop, darkOverlay, 54, 200).cls, "b-only");
});

test("fitToneGain recovers a scrim's gain and is not dragged off by chrome", () => {
  // 100 pixels: 80 backdrop dimmed to 0.8, 20 unrelated chrome in the second state
  const ref = new Uint8Array(100 * 3);
  const other = new Uint8Array(100 * 3);
  for (let p = 0; p < 100; p++) {
    const v = 40 + (p % 30);
    for (let c = 0; c < 3; c++) {
      ref[p * 3 + c] = v;
      other[p * 3 + c] = p < 80 ? Math.round(v * 0.8) : 250;
    }
  }
  const { gain, samples } = fitToneGain(ref, other, 100);
  for (const g of gain) assert.ok(Math.abs(g - 1.25) < 0.05, `gain ${g} should recover 1/0.8`);
  assert.equal(samples[0], 100);
});

test("fitToneGain ignores pixels too dark to carry a stable ratio", () => {
  const ref = Uint8Array.from([5, 5, 5, 100, 100, 100]);
  const other = Uint8Array.from([2, 2, 2, 50, 50, 50]);
  const { gain, samples } = fitToneGain(ref, other, 2, { minLevel: 20 });
  assert.deepEqual(samples, [1, 1, 1]);
  assert.equal(gain[0], 2);
});

test("applyGain clamps into the byte range instead of wrapping", () => {
  assert.equal(applyGain(200, 2), 255);
  assert.equal(applyGain(10, -1), 0);
  assert.equal(applyGain(100, 1.25), 125);
});

test("coverage counts the two single-source classes as covered but reports them apart", () => {
  const counts = { corroborated: 60, "a-only": 20, "b-only": 5, conflict: 15 };
  const c = coverageSummary(counts, 100);
  assert.equal(c.coverageFraction, 0.85);
  assert.equal(c.corroboratedFraction, 0.6);
  assert.equal(c.unrecoverableFraction, 0.15);
  assert.equal(c.fractions["a-only"], 0.2);
});

test("conflictBands names the row spans that are missing", () => {
  const w = 10;
  const h = 6;
  const classes = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    classes[2 * w + x] = 3;
    classes[3 * w + x] = 3;
  }
  const bands = conflictBands(classes, w, h);
  assert.equal(bands.length, 1);
  const b0 = bands[0];
  assert.deepEqual({ y0: b0.y0, y1: b0.y1, rows: b0.rows }, { y0: 2, y1: 3, rows: 2 });
  assert.equal(bands[0].peakRowFraction, 1);
});

test("a clean plate reports no missing bands", () => {
  assert.deepEqual(conflictBands(new Uint8Array(40), 10, 4), []);
});

test("every class has a mask level and they are distinguishable", () => {
  const levels = PIXEL_CLASSES.map((c) => MASK_LEVELS[c]);
  assert.equal(levels.filter((l) => Number.isInteger(l)).length, PIXEL_CLASSES.length);
  assert.equal(new Set(levels).size, PIXEL_CLASSES.length);
  assert.equal(MASK_LEVELS.conflict, 0, "unrecoverable must read as black in the mask");
});

test("emptyCounts covers exactly the declared classes", () => {
  assert.deepEqual(Object.keys(emptyCounts()).sort(), [...PIXEL_CLASSES].sort());
});

test("the sidecar keeps the batch shape and carries the coverage block", () => {
  const s = buildPlateSidecar({
    label: "backdrop-plate",
    element: "backdrop / backdrop-image",
    rights: { rights: "owner", declaredBy: "director" },
    sourceVideo: "clip.mp4",
    screenState: "gameplay",
    sourceFrames: { a: 10, b: 4 },
    width: 8,
    height: 4,
    coverage: coverageSummary({ corroborated: 30, "a-only": 1, "b-only": 1, conflict: 0 }, 32),
    note: "n",
  });
  assert.equal(s.schemaVersion, 1);
  assert.equal(s.provenance, "extracted-from-reference-footage");
  assert.equal(s.output.upscaleFactor, 1);
  assert.equal(s.output.upscaleMethod, "none");
  assert.equal(s.sourceRegion.resolvedPx.w, 8);
  assert.equal(s.coverage.coverageFraction, 1);
  assert.equal(s.separation, "rectangular");
});
