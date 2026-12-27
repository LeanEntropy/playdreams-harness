import assert from "node:assert/strict";
import test from "node:test";
import { ALPHA_FLOOR, applyPatch, keyRegion, parseNums } from "./art-glyph-patch.mjs";

// A 6x6 cream plate carrying a 2x2 navy blob, plus one half-covered edge pixel.
function frame() {
  const w = 6,
    h = 6;
  const data = new Uint8Array(w * h * 4);
  const put = (x, y, r, g, b) => {
    const o = (y * w + x) * 4;
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = 255;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, 250, 247, 240);
  put(2, 2, 30, 40, 90);
  put(3, 2, 30, 40, 90);
  put(2, 3, 30, 40, 90);
  put(3, 3, 30, 40, 90);
  put(4, 3, 140, 143, 165); // anti-aliased edge, about half covered
  return { width: w, height: h, data };
}

function face(w = 8, h = 8) {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 200;
    data[i + 1] = 20;
    data[i + 2] = 20;
    data[i + 3] = 255;
  }
  return { width: w, height: h, data };
}

test("the plate keys out and the glyph survives at full alpha", () => {
  const p = keyRegion(frame(), 0, 0, 6, 6);
  const at = (x, y) => p.data.slice((y * 6 + x) * 4, (y * 6 + x) * 4 + 4);
  assert.equal(at(0, 0)[3], 0, "plate must be transparent");
  assert.equal(at(2, 2)[3], 255, "the glyph core must be opaque");
});

test("a half-covered edge pixel keeps partial alpha and is unmixed toward the ink", () => {
  const p = keyRegion(frame(), 0, 0, 6, 6);
  const o = (3 * 6 + 4) * 4;
  const a = p.data[o + 3];
  assert.ok(a > 0 && a < 255, `edge alpha ${a}`);
  // Unmixed, not copied: the stored colour is far darker than the observed 140,143,165.
  assert.ok(p.data[o] < 120, `unmixed red ${p.data[o]} should be well below the observed 140`);
});

test("coverage below the floor is dropped", () => {
  const f = frame();
  // A pixel a hair off plate: below ALPHA_FLOOR of the plate-to-ink span.
  const o = (1 * 6 + 1) * 4;
  f.data[o] = 248;
  f.data[o + 1] = 245;
  f.data[o + 2] = 238;
  const p = keyRegion(f, 0, 0, 6, 6);
  assert.equal(p.data[o + 3], 0);
  assert.ok(ALPHA_FLOOR > 0);
});

test("a crop with no plate in it fails loudly instead of keying to nothing", () => {
  // The 2x2 blob alone: brightest and darkest deciles are the same navy, so there is nothing to
  // key against and every pixel would read as zero coverage.
  assert.throws(() => keyRegion(frame(), 2, 2, 2, 2), /no plate to key against/);
});

test("the clear rect wipes the old marks before the new glyph lands", () => {
  const p = keyRegion(frame(), 1, 1, 4, 4);
  const out = applyPatch(face(), p, 0, 0, [0, 0, 5, 5]);
  const at = (x, y) => out.data.slice((y * 8 + x) * 4, (y * 8 + x) * 4 + 4);
  // Inside the clear rect but outside the glyph: fully transparent, not the old red.
  assert.deepEqual([...at(4, 4)], [0, 0, 0, 0]);
  // Outside the clear rect: untouched.
  assert.equal(at(6, 6)[3], 255);
  assert.equal(at(6, 6)[0], 200);
  // The glyph itself landed: the blob was at 2,2 in the frame, so at 1,1 in a crop from 1,1.
  assert.equal(at(1, 1)[3], 255);
});

test("without a clear rect the patch composites over what was there", () => {
  const p = keyRegion(frame(), 1, 1, 4, 4);
  const out = applyPatch(face(), p, 0, 0, null);
  const at = (x, y) => out.data.slice((y * 8 + x) * 4, (y * 8 + x) * 4 + 4);
  assert.equal(at(6, 6)[0], 200, "an unpatched pixel keeps the face's own content");
});

test("a patch landing off the edge is clipped rather than wrapping", () => {
  const p = keyRegion(frame(), 0, 0, 6, 6);
  const out = applyPatch(face(), p, 5, 5, null);
  assert.equal(out.width, 8);
  assert.equal(out.data.length, 8 * 8 * 4);
});

test("parseNums enforces its arity", () => {
  assert.deepEqual(parseNums("482,347,22,19", 4, "--from"), [482, 347, 22, 19]);
  assert.throws(() => parseNums("1,2,3", 4, "--from"), /wants 4 integers/);
  assert.throws(() => parseNums("1,2,x,4", 4, "--from"), /wants 4 integers/);
});
