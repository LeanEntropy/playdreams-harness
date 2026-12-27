import assert from "node:assert/strict";
import test from "node:test";
import {
  applySeparation,
  BG_SPREAD_LIMIT,
  borderStats,
  gradeSeparation,
  keepParts,
  localContrast,
  medianPlate,
  pickBestFrame,
  plateDistance,
  resolveRegion,
  separateByBackground,
  upscaleNearest,
} from "./art-extract.mjs";

// A synthetic crop: a flat background with a filled disc in the middle — the
// shape of every button/badge the extractor is pointed at.
function disc(w, h, { bg = [30, 40, 30], fg = [200, 60, 60], r = 0.35, bgJitter = 0 } = {}) {
  const data = new Uint8ClampedArray(w * h * 4);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const rr = Math.min(w, h) * r;
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const inside = (x - cx) ** 2 + (y - cy) ** 2 <= rr * rr;
      const i = (y * w + x) * 4;
      // Deterministic jitter so a "busy background" case is reproducible.
      const j = bgJitter && (x * 7 + y * 11) % 2 === 0 ? bgJitter : 0;
      for (let c = 0; c < 3; c += 1) data[i + c] = inside ? fg[c] : bg[c] + j;
      data[i + 3] = 255;
    }
  return data;
}

test("resolveRegion turns proportions into clamped integer pixels", () => {
  const box = resolveRegion({ x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, { width: 576, height: 1280 });
  assert.deepEqual(box, { x: 144, y: 640, w: 288, h: 320 });
});

test("resolveRegion clamps a region that runs off the frame", () => {
  const box = resolveRegion({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, { width: 100, height: 100 });
  assert.deepEqual(box, { x: 90, y: 90, w: 10, h: 10 });
});

test("resolveRegion rejects device pixels passed as proportions", () => {
  assert.throws(
    () => resolveRegion({ x: 137, y: 130, w: 302, h: 110 }, { width: 576, height: 1280 }),
    /0\.\.1/,
  );
  assert.throws(
    () => resolveRegion({ x: 0, y: 0, w: 0, h: 0.5 }, { width: 10, height: 10 }),
    /> 0/,
  );
});

test("medianPlate ignores a minority intruder", () => {
  const w = 4;
  const h = 4;
  const base = disc(w, h);
  const intruder = disc(w, h, { bg: [255, 255, 255], fg: [255, 255, 255] });
  const plate = medianPlate([base, base, base, intruder, base], w, h);
  assert.deepEqual(Array.from(plate), Array.from(base));
});

test("plateDistance is zero for the plate itself and rises with deviation", () => {
  const w = 8;
  const h = 8;
  const a = disc(w, h);
  const b = disc(w, h, { fg: [10, 10, 10] });
  const plate = medianPlate([a, a, a], w, h);
  assert.equal(plateDistance(a, plate), 0);
  assert.ok(plateDistance(b, plate) > 5);
});

test("localContrast separates a sharp instance from a flat one", () => {
  const w = 16;
  const h = 16;
  const sharp = disc(w, h);
  const flat = disc(w, h, { fg: [30, 40, 30] });
  assert.ok(localContrast(sharp, w, h) > localContrast(flat, w, h));
});

test("pickBestFrame takes the most neutral instance that clears the contrast gate", () => {
  const cands = [
    { index: 1, plateDistance: 0.4, contrast: 2 }, // most neutral but washed out
    { index: 2, plateDistance: 1.0, contrast: 20 },
    { index: 3, plateDistance: 3.0, contrast: 22 },
  ];
  const best = pickBestFrame(cands);
  assert.equal(best.index, 2);
  assert.equal(best.candidatesConsidered, 3);
  assert.equal(best.eligibleAfterContrastGate, 2);
  assert.match(best.reason, /most-neutral/);
});

test("pickBestFrame falls back to the whole pool when the gate excludes everything", () => {
  const best = pickBestFrame([{ index: 9, plateDistance: 5, contrast: 0 }]);
  assert.equal(best.index, 9);
  assert.equal(best.eligibleAfterContrastGate, 1);
});

test("borderStats reads the background, not the element", () => {
  const w = 32;
  const h = 32;
  const s = borderStats(disc(w, h), w, h, 2);
  assert.deepEqual(s.mean.map(Math.round), [30, 40, 30]);
  assert.ok(s.spread < 1);
});

test("separateByBackground alphas out a flat background and grades it clean", () => {
  const w = 32;
  const h = 32;
  const sep = separateByBackground(disc(w, h), w, h);
  assert.equal(sep.borderRemovedFraction, 1);
  assert.ok(sep.keptFraction > 0.2 && sep.keptFraction < 0.6);
  // Centre pixel opaque, corner pixel transparent.
  assert.equal(sep.data[(16 * w + 16) * 4 + 3], 255);
  assert.equal(sep.data[3], 0);
  assert.equal(gradeSeparation(sep).separation, "clean");
});

// The default tolerance is a MEASURED choice, not a taste: on the reference
// footage's back button, tol 26 keyed away 18% of the disc (kept 0.387 of an 80x80
// box) while the disc's true area is pi*31^2/6400 = 0.472 — which tol 16 recovers.
// Pin it, so a future tweak has to face the same test.
test("the default tolerance recovers a disc's full geometric area", () => {
  const w = 80;
  const h = 80;
  const r = 31 / 80;
  const sep = separateByBackground(disc(w, h, { r }), w, h);
  const expected = (Math.PI * 31 * 31) / (w * h);
  assert.ok(
    Math.abs(sep.keptFraction - expected) < 0.02,
    `kept ${sep.keptFraction.toFixed(3)} vs geometric ${expected.toFixed(3)}`,
  );
});

test("separateByBackground reports a busy background as unclean rather than shipping it", () => {
  const w = 32;
  const h = 32;
  const sep = separateByBackground(disc(w, h, { bgJitter: 90 }), w, h);
  assert.ok(sep.bgSpread > BG_SPREAD_LIMIT);
  const g = gradeSeparation(sep);
  assert.equal(g.separation, "unclean");
  assert.match(g.notes.join(" "), /not flat/);
});

// The reference's shuffle glyph is TWO separate arrows. Keeping only the largest
// component shipped one arrow and every other measurement still read "clean" —
// a silent truncation, which is the one outcome this tool must never produce.
test("a two-part glyph survives the key instead of losing a piece", () => {
  const w = 40;
  const h = 20;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      // Two blobs of similar size, separated by background.
      const big = x >= 5 && x < 17 && y >= 5 && y < 15;
      const small = x >= 23 && x < 34 && y >= 5 && y < 15;
      for (let c = 0; c < 3; c += 1) data[i + c] = big || small ? 220 : 30;
      data[i + 3] = 255;
    }
  const sep = separateByBackground(data, w, h);
  assert.equal(sep.keptParts, 2, "both arrows must survive");
  assert.equal(sep.partsDropped, 0);
  assert.equal(sep.data[(10 * w + 10) * 4 + 3], 255);
  assert.equal(sep.data[(10 * w + 28) * 4 + 3], 255, "the second part must stay opaque");
});

// Speckle must be dropped SILENTLY: every antialiased edge produces a stray pixel,
// and reporting those as lost art would make the truncation warning meaningless.
test("keepParts drops speckle without calling it a lost piece", () => {
  const w = 20;
  const h = 10;
  const m = new Uint8Array(w * h);
  for (let y = 2; y < 8; y += 1) for (let x = 2; x < 10; x += 1) m[y * w + x] = 1;
  m[5 * w + 17] = 1; // one stray pixel: 1/48 of the blob, well under SPECKLE_FLOOR
  const kept = keepParts(m, w, h);
  assert.equal(kept.parts, 1);
  assert.equal(kept.dropped, 0, "a single stray pixel is not a lost piece");
  assert.equal(kept.size, 48);
  assert.equal(kept.mask[5 * w + 17], 0);
});

test("keepParts DOES report a substantial component it had to drop", () => {
  const w = 30;
  const h = 12;
  const m = new Uint8Array(w * h);
  for (let y = 2; y < 10; y += 1) for (let x = 2; x < 14; x += 1) m[y * w + x] = 1; // 96 px
  for (let y = 5; y < 7; y += 1) for (let x = 22; x < 26; x += 1) m[y * w + x] = 1; // 8 px = 8%
  const kept = keepParts(m, w, h);
  assert.equal(kept.parts, 1);
  assert.equal(kept.dropped, 1, "8% of the largest is above speckle and below the keep floor");
});

// A lost piece MARKS the asset but must not condemn the key: falling back to the
// baked rectangle would throw away a separation that was otherwise correct.
test("gradeSeparation calls out a lost piece yet still trusts the key", () => {
  const g = gradeSeparation({
    bgSpread: 1,
    borderRemovedFraction: 1,
    keptFraction: 0.4,
    keptParts: 1,
    partsDropped: 2,
  });
  assert.equal(g.separation, "unclean");
  assert.equal(g.keyUsable, true);
  assert.match(g.notes.join(" "), /found 3 pieces and kept 1/);
});

test("gradeSeparation distrusts the key when the background is not flat", () => {
  const g = gradeSeparation({
    bgSpread: 40,
    borderRemovedFraction: 1,
    keptFraction: 0.4,
    keptParts: 1,
    partsDropped: 0,
  });
  assert.equal(g.keyUsable, false);
});

test("a clean grade is always a usable key", () => {
  const g = gradeSeparation({
    bgSpread: 1,
    borderRemovedFraction: 1,
    keptFraction: 0.4,
    keptParts: 1,
    partsDropped: 0,
  });
  assert.equal(g.separation, "clean");
  assert.equal(g.keyUsable, true);
});

test("gradeSeparation flags an element that runs to the crop edge", () => {
  const g = gradeSeparation({ bgSpread: 1, borderRemovedFraction: 0.2, keptFraction: 0.8 });
  assert.equal(g.separation, "unclean");
  assert.match(g.notes.join(" "), /runs to the crop edge/);
});

test("gradeSeparation flags a region that is all background", () => {
  const g = gradeSeparation({ bgSpread: 1, borderRemovedFraction: 1, keptFraction: 0.001 });
  assert.equal(g.separation, "unclean");
  assert.match(g.notes.join(" "), /region is background/);
});

test("upscaleNearest duplicates pixels exactly and refuses non-integer factors", () => {
  const w = 2;
  const h = 2;
  const src = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255, 10, 11, 12, 255]);
  const up = upscaleNearest(src, w, h, 2);
  assert.equal(up.width, 4);
  assert.equal(up.height, 4);
  assert.deepEqual(Array.from(up.data.slice(0, 8)), [1, 2, 3, 255, 1, 2, 3, 255]);
  assert.equal(upscaleNearest(src, w, h, 1).data, src);
  assert.throws(() => upscaleNearest(src, w, h, 1.5), /positive integer/);
  assert.throws(() => upscaleNearest(src, w, h, 0), /positive integer/);
});

// ── the disqualifier refuses (2026-08-11) ────────────────────────────────────
// THE FROZEN BAD MEASUREMENT. These are the values the first proof build's own
// extractor recorded into the tile-face sidecars and then ignored: border spread
// 69.2 against a limit of 14, and 94% of the border surviving the key. 39 of 42
// faces shipped holding another slot's pixels. The check below is demonstrated
// FIRING on exactly those numbers and PASSING on a clean separation.
const FROZEN_BAD = {
  bgSpread: 69.2,
  borderRemovedFraction: 0.06, // 94% of the border survived the key
  keptFraction: 0.55,
  keptParts: 1,
  partsDropped: 0,
};
const FIXED_GOOD = {
  bgSpread: 3.1,
  borderRemovedFraction: 0.99,
  keptFraction: 0.41,
  keptParts: 1,
  partsDropped: 0,
};

test("the frozen bad separation DISQUALIFIES — its own numbers refuse it", () => {
  const g = gradeSeparation(FROZEN_BAD);
  assert.equal(g.separation, "unclean");
  assert.equal(g.keyUsable, false);
  assert.deepEqual(g.disqualifiers.map((d) => d.code).sort(), [
    "background-not-flat",
    "runs-to-crop-edge",
  ]);
  assert.match(g.disqualifiers[0].message, /border spread 69\.2 > 14/);
  assert.match(g.disqualifiers[1].message, /94% of the border survived/);
});

test("the fixed separation passes with NO disqualifiers", () => {
  const g = gradeSeparation(FIXED_GOOD);
  assert.equal(g.separation, "clean");
  assert.equal(g.keyUsable, true);
  assert.deepEqual(g.disqualifiers, []);
});

test("a region that is all background disqualifies on its own code", () => {
  const g = gradeSeparation({ ...FIXED_GOOD, keptFraction: 0.001 });
  assert.deepEqual(
    g.disqualifiers.map((d) => d.code),
    ["region-is-background"],
  );
});

// The one finding that deliberately stays advisory. Condemning an otherwise-correct
// key because it kept too LITTLE would throw away good art; that reasoning predates
// this change and must survive it.
test("a dropped part MARKS the asset without disqualifying the key", () => {
  const g = gradeSeparation({ ...FIXED_GOOD, keptParts: 1, partsDropped: 1 });
  assert.equal(g.separation, "unclean");
  assert.deepEqual(g.disqualifiers, []);
  assert.equal(g.keyUsable, true);
  assert.match(g.notes[0], /multi-part art loses a piece/);
});

test("applySeparation classifies a disqualified region as baked-region, never an element", () => {
  // A 4x4 region on a NOISY ground: the key cannot separate painted detail.
  const w = 8;
  const h = 8;
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    px[i * 4] = (i * 37) % 256; // deliberately noisy background
    px[i * 4 + 1] = (i * 91) % 256;
    px[i * 4 + 2] = (i * 53) % 256;
    px[i * 4 + 3] = 255;
  }
  const r = applySeparation(px, { w, h }, { separate: "auto" });
  assert.equal(r.classification, "baked-region");
  assert.ok(r.disqualifiers.length > 0);
  assert.match(r.notes.join(" "), /BAKED/);

  // FORCING the key cannot launder the classification — forcing does not change
  // what is inside the box.
  const forced = applySeparation(px, { w, h }, { separate: "background" });
  assert.equal(forced.classification, "baked-region", "a forced key is still a baked region");
  assert.match(forced.notes.join(" "), /FORCED the colour key/);
});

test("a declared-rectangular element is its own classification, not a baked region", () => {
  const px = new Uint8ClampedArray(4 * 4 * 4).fill(255);
  const r = applySeparation(px, { w: 4, h: 4 }, { separate: "none" });
  assert.equal(r.classification, "rectangular");
  assert.deepEqual(r.disqualifiers, []);
});
