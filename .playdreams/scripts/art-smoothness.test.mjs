import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CEILING,
  detailProfile,
  FLOOR,
  PATCH,
  patchDetail,
  smoothnessVerdict,
} from "./art-smoothness.mjs";
import { skipInPublicClone } from "./lib/dev-repo.fixtures.test.mjs";
import { decodePng } from "./png-codec.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FROZEN = join(
  HERE,
  "..",
  "..",
  "harness-dev",
  "fixtures",
  "remediation-2026-08-09",
  "backdrop",
  "backdrop-image.png",
);

/** A plate that is a smooth gradient plus per-pixel grain — what a real capture looks like. */
function grainy(w, h, amp = 1.5, seed = 1) {
  const data = new Uint8Array(w * h * 4);
  let s = seed;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const n = ((s >>> 16) % 1000) / 1000 - 0.5;
      const base = 30 + (60 * y) / h;
      const o = (y * w + x) * 4;
      data[o] = Math.round(base * 0.5 + n * amp);
      data[o + 1] = Math.round(base + n * amp);
      data[o + 2] = Math.round(base * 0.65 + n * amp);
      data[o + 3] = 255;
    }
  return { width: w, height: h, data };
}

/** The same plate with a rectangle of it replaced by one flat colour — the median-fill signature. */
function withFlatFill(png, x0, y0, w, h) {
  const out = { width: png.width, height: png.height, data: Uint8Array.from(png.data) };
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) {
      const o = (y * out.width + x) * 4;
      out.data[o] = 34;
      out.data[o + 1] = 62;
      out.data[o + 2] = 40;
      out.data[o + 3] = 255;
    }
  return out;
}

test("A FLAT PATCH MEASURES ZERO and a grainy one does not", () => {
  const flat = { width: 32, height: 32, data: new Uint8Array(32 * 32 * 4).fill(80) };
  assert.equal(patchDetail(flat, 0, 0, 32), 0);
  assert.ok(patchDetail(grainy(32, 32), 0, 0, 32) > 1);
});

test("THE PROFILE IS PER-PATCH — a whole-image mean is what lets a half-invented plate pass", () => {
  const p = detailProfile(grainy(500, 700));
  assert.ok(p.count > 8, `too few patches to say anything (${p.count})`);
  assert.ok(p.min > 0);
  assert.ok(p.min <= p.median && p.median <= p.max);
});

test("AN IMAGE SMALLER THAN ONE PATCH IS SKIPPED, not silently passed", () => {
  const v = smoothnessVerdict({ width: 96, height: 200, data: new Uint8Array(96 * 200 * 4) });
  assert.equal(v.tooSmall, true);
  assert.equal(v.ok, null, "a skip must not read as a pass");
  assert.match(v.reason, /smaller than one/);
});

test("A FLAT-FILLED REGION FIRES THE CHECK; the same plate without it passes", () => {
  const clean = grainy(600, 800);
  assert.equal(smoothnessVerdict(clean).ok, true, "a grainy gradient is a normal plate");
  const filled = withFlatFill(clean, 100, 200, 300, 300);
  const v = smoothnessVerdict(filled);
  assert.equal(v.ok, false);
  assert.ok(v.flat > 0);
  assert.match(v.reason, /flatter than any bare reference patch/);
});

test("PURE NOISE IS NOT A BACKDROP EITHER — the ceiling guards the other direction", () => {
  const v = smoothnessVerdict(grainy(600, 800, 60, 7));
  assert.equal(v.ok, false);
  assert.match(v.reason, /above the reference ceiling/);
});

test("FIRES ON THE FROZEN GHOSTED PLATE: 25 of its 66 patches are flat by construction", (t) => {
  if (skipInPublicClone(t)) return;
  const v = smoothnessVerdict(decodePng(readFileSync(FROZEN)));
  assert.equal(v.ok, false);
  assert.equal(v.count, 66);
  assert.equal(v.flat, 25);
  assert.ok(v.min < 0.2, `the median fill leaves near-zero patches, got ${v.min}`);
});

test("THE BAND IS THE ONE MEASURED, and it is stated where it came from", () => {
  assert.equal(FLOOR, 0.47);
  assert.equal(CEILING, 5.27);
  assert.equal(PATCH, 200);
  const src = readFileSync(join(HERE, "art-smoothness.mjs"), "utf8");
  assert.match(src, /195 bare 200x200/, "the floor must carry its sample size");
  assert.match(
    src,
    /those patches simply CONTAINED TILES/,
    "the correction to §B.1 must stay recorded",
  );
});
