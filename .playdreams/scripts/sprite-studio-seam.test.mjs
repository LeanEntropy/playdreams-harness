import assert from "node:assert/strict";
import { test } from "node:test";
import { seamScore, suggestLoop } from "./sprite-studio-seam.mjs";

// A solid w×h frame of one RGBA colour — enough to make the seam between two frames a known number.
const solid = (w, h, [r, g, b, a]) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { width: w, height: h, data };
};

test("seamScore: an identical wrap is a zero seam", () => {
  const f = solid(4, 4, [40, 160, 60, 255]);
  assert.equal(seamScore([f, solid(4, 4, [1, 2, 3, 255]), f], [1, 2, 3]), 0);
});

test("seamScore: a fully-opaque one-channel jump is that jump / (4·255)", () => {
  const frames = [solid(2, 2, [0, 0, 0, 255]), solid(2, 2, [255, 0, 0, 255])];
  // per pixel: |0-255| red + 0 + 0 + |255-255| alpha = 255 → mean per channel 255/4 → /255 = 0.25
  assert.equal(seamScore(frames, [1, 2]), 0.25);
});

test("seamScore: premultiplication makes a transparent frame differ from its opaque twin", () => {
  // Same RGB (100,0,0); one clear, one opaque. Straight-RGBA MAD would see only the alpha jump
  // (255/4/255 = 0.25); premultiplied, the red survives on one side only, so the seam is larger.
  const frames = [solid(3, 3, [100, 0, 0, 0]), solid(3, 3, [100, 0, 0, 255])];
  const score = seamScore(frames, [1, 2]);
  assert.ok(Math.abs(score - (100 + 255) / 4 / 255) < 1e-12, `premultiplied seam was ${score}`);
  assert.ok(score > 0.25, "premultiplied seam must exceed the naive straight-alpha 0.25");
});

test("seamScore: fewer than two frames has no wrap and scores 0", () => {
  assert.equal(seamScore([solid(2, 2, [9, 9, 9, 255])], [1]), 0);
  assert.equal(seamScore([], []), 0);
});

test("seamScore: a named-but-absent frame is an error, never a silent 0", () => {
  assert.throws(() => seamScore([solid(2, 2, [1, 1, 1, 255])], [1, 5]), { code: "BAD_FRAME" });
});

test("seamScore: a size mismatch across the wrap is a corrupt take, not a 0", () => {
  const frames = [solid(2, 2, [1, 1, 1, 255]), solid(3, 3, [1, 1, 1, 255])];
  assert.throws(() => seamScore(frames, [1, 2]), { code: "SEAM_MISMATCH" });
});

test("suggestLoop: the zero-seam window nearest a target is chosen", () => {
  // 16 distinct colours EXCEPT frame 8 repeats frame 1 — so the only seamless wrap is 1..8, and 8 is
  // itself a target count, so its stride-1 window wins outright with a raw seam of 0.
  const frames = Array.from({ length: 16 }, (_, i) => solid(2, 2, [i + 1, 0, 0, 255]));
  frames[7] = solid(2, 2, [1, 0, 0, 255]); // frame 8 == frame 1
  const { order, score } = suggestLoop(frames);
  assert.deepEqual(order, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(score, 0);
});

test("suggestLoop: the returned score is the chosen loop's own seam", () => {
  const frames = Array.from({ length: 16 }, (_, i) => solid(2, 2, [i + 1, 0, 0, 255]));
  frames[7] = solid(2, 2, [1, 0, 0, 255]);
  const { order, score } = suggestLoop(frames);
  assert.equal(score, seamScore(frames, order));
});

test("suggestLoop: fewer than two clean frames has nothing to suggest", () => {
  assert.deepEqual(suggestLoop([solid(2, 2, [1, 1, 1, 255])]), { order: [], score: null });
  assert.deepEqual(suggestLoop([]), { order: [], score: null });
});
