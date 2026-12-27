import assert from "node:assert/strict";
import test from "node:test";
import {
  accumulateFrame,
  DEFAULT_MATCH_TOL,
  frameSplitter,
  nearestBackdropColour,
  newAccumulator,
  parseArgs,
  pixelsInQuestion,
  scatter,
} from "./art-plate-exposure.mjs";

test("pixelsInQuestion selects every class except corroborated", () => {
  const idx = pixelsInQuestion(Uint8Array.from([0, 1, 0, 2, 3]));
  assert.deepEqual(Array.from(idx), [1, 3, 4]);
});

test("accumulateFrame counts only frames matching the local backdrop reference", () => {
  const indices = Uint32Array.from([0, 1]);
  const ref = Uint8Array.from([40, 70, 50, 40, 70, 50]);
  const acc = newAccumulator(2);
  // pixel 0 shows backdrop; pixel 1 shows bright chrome.
  accumulateFrame(Uint8Array.from([42, 68, 52, 220, 230, 210]), indices, ref, 20, acc);
  assert.deepEqual(Array.from(acc.counts), [1, 0]);
  assert.equal(acc.frames, 1);
});

test("a whole-screen fade does NOT count as exposure — dark is not backdrop", () => {
  const indices = Uint32Array.from([0]);
  const ref = Uint8Array.from([40, 70, 50]);
  const acc = newAccumulator(1);
  accumulateFrame(Uint8Array.from([2, 3, 2]), indices, ref, 20, acc); // fade to black
  assert.equal(acc.counts[0], 0);
  assert.ok(acc.minLuma[0] < 10, "it was genuinely dark, and still not backdrop");
});

test("accumulateFrame tracks the closest each pixel ever came to backdrop", () => {
  const indices = Uint32Array.from([0]);
  const ref = Uint8Array.from([40, 70, 50]);
  const acc = newAccumulator(1);
  accumulateFrame(Uint8Array.from([200, 200, 200]), indices, ref, 20, acc);
  accumulateFrame(Uint8Array.from([70, 100, 80]), indices, ref, 20, acc);
  assert.equal(acc.frames, 2);
  assert.equal(acc.counts[0], 0, "never within tolerance => never exposed");
  assert.equal(acc.minGap[0], 30);
});

test("nearestBackdropColour grows corroborated colour outward and records the distance", () => {
  // 3x1: corroborated | a-only | conflict
  const plate = Buffer.from([10, 20, 30, 255, 0, 0, 0, 0, 0, 0, 0, 0]);
  const classes = Uint8Array.from([0, 1, 3]);
  const { ref, dist } = nearestBackdropColour(plate, classes, 3, 1);
  assert.deepEqual(Array.from(ref), [10, 20, 30, 10, 20, 30, 10, 20, 30]);
  assert.deepEqual(Array.from(dist), [0, 1, 2]);
});

test("nearestBackdropColour never reads a hole pixel's own baked RGB as a reference", () => {
  const plate = Buffer.from([10, 20, 30, 255, 250, 250, 250, 255]);
  const { ref } = nearestBackdropColour(plate, Uint8Array.from([0, 1]), 2, 1);
  assert.deepEqual(Array.from(ref.subarray(3, 6)), [10, 20, 30]);
});

test("DEFAULT_MATCH_TOL is a documented constant, not a magic number", () => {
  assert.equal(typeof DEFAULT_MATCH_TOL, "number");
});

test("scatter puts results back on full-frame indices and fills the rest", () => {
  const out = scatter(Uint32Array.from([2]), Uint32Array.from([7]), 4, 999);
  assert.deepEqual(Array.from(out), [999, 999, 7, 999]);
});

test("frameSplitter reassembles fixed-size frames from arbitrary chunks", () => {
  const seen = [];
  const feed = frameSplitter(3, (f) => seen.push(Array.from(f)));
  feed(Buffer.from([1, 2]));
  feed(Buffer.from([3, 4, 5, 6, 7]));
  feed(Buffer.from([8, 9]));
  assert.deepEqual(seen, [
    [1, 2, 3],
    [4, 5, 6],
    [7, 8, 9],
  ]);
});

test("frameSplitter holds a partial tail instead of emitting a short frame", () => {
  const seen = [];
  const feed = frameSplitter(4, (f) => seen.push(Array.from(f)));
  feed(Buffer.from([1, 2, 3]));
  assert.deepEqual(seen, []);
});

test("parseArgs requires every mandatory flag and defaults the sample rate", () => {
  const a = parseArgs([
    "--video",
    "v.mp4",
    "--mask",
    "m.png",
    "--plate",
    "p.png",
    "--out",
    "o.json",
  ]);
  assert.deepEqual(a, {
    fps: 12,
    tol: DEFAULT_MATCH_TOL,
    video: "v.mp4",
    mask: "m.png",
    plate: "p.png",
    out: "o.json",
  });
  assert.throws(() => parseArgs(["--video", "v.mp4"]), /need --mask/);
  assert.throws(() => parseArgs(["--nope", "1"]), /unknown flag/);
  assert.throws(() => parseArgs(["--video"]), /needs a value/);
});
