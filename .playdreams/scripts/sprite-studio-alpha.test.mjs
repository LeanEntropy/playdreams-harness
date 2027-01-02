// A synthetic fixture corpus: a clean cut-out, a fully opaque image, a hard binary key and
// a leaky interior — plus the degenerate geometries (1x1, a canvas smaller than the border
// ring, non-square) that the brief calls out as the ones most likely to divide by zero or
// silently mis-grade. Each is graded with the expected verdict.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { ALPHA_THRESHOLDS, verifyAlpha, verifyAlphaFile } from "./sprite-studio-alpha.mjs";

function make(w, h, fn) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [r, g, b, a] = fn(x, y);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  return { width: w, height: h, data };
}

const R = 9;
const dist = (x, y) => Math.hypot(x - 15.5, y - 15.5);

// A disc with a one-pixel antialiased rim inside a 32x32 frame.
const cleanCutout = make(32, 32, (x, y) => {
  const d = dist(x, y);
  if (d <= R - 1) return [20, 160, 90, 255];
  if (d <= R + 1) return [20, 160, 90, Math.round(255 * (1 - (d - (R - 1)) / 2))];
  return [0, 0, 0, 0];
});

const fullyOpaque = make(32, 32, () => [20, 160, 90, 255]);

const hardBinary = make(32, 32, (x, y) => (dist(x, y) <= R ? [20, 160, 90, 255] : [0, 0, 0, 0]));

const leakyInterior = make(32, 32, (x, y) => {
  const d = dist(x, y);
  if (d <= R - 1) return [20, 160, 90, (x + y) % 2 ? 120 : 255];
  if (d <= R + 1) return [20, 160, 90, 128];
  return [0, 0, 0, 0];
});

const noAlpha = { width: 32, height: 32, data: fullyOpaque.data, channels: 3 };

test("the documented thresholds are the ones the checks use", () => {
  assert.deepEqual(ALPHA_THRESHOLDS, {
    borderPx: 2,
    borderTransparentMin: 0.9,
    interiorOpaqueMin: 0.99,
    edgePartialMin: 0.01,
  });
});

test("a clean cut-out passes with a transparent border, opaque interior and a partial edge band", () => {
  const v = verifyAlpha(cleanCutout);
  assert.equal(v.ok, true);
  assert.equal(v.verdict, "transparent-ok");
  assert.equal(v.failure, null);
  assert.ok(v.checks.borderTransparent >= 0.9);
  assert.ok(v.checks.interiorOpaque >= 0.99);
  assert.ok(v.checks.edgePartial >= 0.01);
});

test("a fully opaque image when transparency was requested is a failure, named as one", () => {
  const v = verifyAlpha(fullyOpaque);
  assert.equal(v.ok, false);
  assert.equal(v.verdict, "fully-opaque");
  assert.match(v.failure, /transparent background requested/i);
});

test("a hard binary key is rejected — that is a cut-out, not an alpha channel", () => {
  const v = verifyAlpha(hardBinary);
  assert.equal(v.ok, false);
  assert.equal(v.verdict, "hard-binary-edge");
});

test("a subject interior that is not fully opaque is rejected", () => {
  const v = verifyAlpha(leakyInterior);
  assert.equal(v.ok, false);
  assert.equal(v.verdict, "leaky-interior");
});

test("an image with no alpha channel is rejected before any fraction is computed", () => {
  const v = verifyAlpha(noAlpha);
  assert.equal(v.ok, false);
  assert.equal(v.verdict, "no-alpha-channel");
});

test("with requireTransparent false an opaque image is accepted", () => {
  const v = verifyAlpha(fullyOpaque, { requireTransparent: false });
  assert.equal(v.ok, true);
  assert.equal(v.verdict, "opaque-ok");
});

// --- Degenerate geometry ------------------------------------------------------------

test("a 1x1 fully opaque pixel is graded fully-opaque, not a crash", () => {
  const px = { width: 1, height: 1, data: Buffer.from([10, 10, 10, 255]) };
  const v = verifyAlpha(px);
  assert.equal(v.ok, false);
  assert.equal(v.verdict, "fully-opaque");
  for (const k of ["borderTransparent", "interiorOpaque", "edgePartial"])
    assert.ok(Number.isFinite(v.checks[k]), `${k} is finite`);
});

test("a 1x1 fully transparent pixel has no interior to leak — the checker fails closed instead of reporting a false leak", () => {
  const px = { width: 1, height: 1, data: Buffer.from([0, 0, 0, 0]) };
  const v = verifyAlpha(px);
  assert.equal(v.ok, false);
  // The naive bug: interior === 0 forces interiorOpaque to 0, and 0 < 0.99 would wrongly
  // report "leaky-interior" for an image that has no subject at all to leak.
  assert.notEqual(v.verdict, "leaky-interior");
  assert.equal(v.checks.interiorOpaque, 0);
});

test("a canvas smaller than twice the border ring still produces bounded, finite fractions", () => {
  // 3x3 with borderPx 2: x<2 or x>=1 covers every column, same for rows — the whole image
  // is "border" by the ring test. Must not divide by zero or overflow [0,1].
  const tiny = make(3, 3, (x, y) => (x === 1 && y === 1 ? [10, 10, 10, 255] : [0, 0, 0, 0]));
  const v = verifyAlpha(tiny);
  for (const k of ["borderTransparent", "interiorOpaque", "edgePartial"]) {
    assert.ok(Number.isFinite(v.checks[k]), `${k} is finite`);
    assert.ok(v.checks[k] >= 0 && v.checks[k] <= 1, `${k} is a fraction`);
  }
});

test("a non-square canvas grades width and height independently", () => {
  const w = 40;
  const h = 20;
  const cx = 10;
  const cy = 10;
  const r = 6;
  const wide = make(w, h, (x, y) => {
    const d = Math.hypot(x - cx, y - cy);
    if (d <= r - 1) return [20, 160, 90, 255];
    if (d <= r + 1) return [20, 160, 90, Math.round(255 * (1 - (d - (r - 1)) / 2))];
    return [0, 0, 0, 0];
  });
  const v = verifyAlpha(wide);
  assert.equal(v.ok, true);
  assert.equal(v.verdict, "transparent-ok");
});

// --- The file variant -----------------------------------------------------------------

test("verifyAlphaFile decodes then verifies, without duplicating the verdict logic", () => {
  const dir = makeTempDir("sprite-studio-alpha-");
  const path = join(dir, "cutout.png");
  writeFileSync(path, encodePng(cleanCutout));
  const v = verifyAlphaFile(path);
  assert.equal(v.ok, true);
  assert.equal(v.verdict, "transparent-ok");
  assert.deepEqual(v.checks, verifyAlpha(cleanCutout).checks);
});

test("a PNG encoded with no alpha channel round-trips as fully-opaque, not no-alpha-channel — decodePng upsamples every color type to RGBA and cannot recover the source channel count (a documented limitation of the file path)", () => {
  const dir = makeTempDir("sprite-studio-alpha-");
  const path = join(dir, "no-alpha.png");
  writeFileSync(path, encodePng({ ...fullyOpaque, colorType: 2 }));
  const v = verifyAlphaFile(path);
  assert.equal(v.ok, false);
  assert.equal(v.verdict, "fully-opaque");
});
