import assert from "node:assert/strict";
import { test } from "node:test";
import {
  firstFrameDiverges,
  frameDelta,
  orderCheck,
  seamCheck,
  suggestWindows,
} from "./jen-frames-seam.mjs";

// A 16x16 frame with an opaque 4x4 square at x = pos.
function sq(pos) {
  const data = Buffer.alloc(16 * 16 * 4);
  for (let y = 6; y < 10; y++)
    for (let x = pos; x < pos + 4; x++) data.set([200, 50, 50, 255], (y * 16 + x) * 4);
  return { width: 16, height: 16, data };
}
// A ping-pong walk: 2,3,4,5,6,5,4,3 then repeats. It closes at 1..8 (seam 3 -> 2 is one step).
const loop = [2, 3, 4, 5, 6, 5, 4, 3, 2, 3, 4, 5].map(sq);

test("identical frames differ by zero; any shift differs", () => {
  assert.equal(frameDelta(sq(3), sq(3)), 0);
  assert.ok(frameDelta(sq(3), sq(4)) > 0);
});

test("a window that returns to its start closes; one that jumps does not", () => {
  const good = seamCheck(loop, { inFrame: 1, outFrame: 8 });
  assert.equal(good.closes, true);
  assert.ok(good.ratio <= 1);
  const bad = seamCheck(loop, { inFrame: 1, outFrame: 5 });
  assert.equal(bad.closes, false);
  assert.throws(() => seamCheck(loop, { inFrame: 3, outFrame: 4 }), /at least 3 frames/);
});

test("the window search finds a closing window and skips frame 1 by default", () => {
  const [best] = suggestWindows(loop, { minLen: 4 });
  assert.ok(best.closes);
  assert.ok(best.inFrame >= 2);
});

test("a re-rendered first frame is flagged", () => {
  const clip = [sq(12), sq(2), sq(3), sq(2), sq(3), sq(2)];
  assert.equal(firstFrameDiverges(clip), true);
  assert.equal(firstFrameDiverges(loop), false);
});

test("frame order: numeric, gaps and duplicates reported, unnumbered names reported", () => {
  const names = ["f_1.png", "f_2.png", "f_4.png", "f_10.png", "f_004.png", "cover.png"];
  const r = orderCheck(names);
  assert.equal(r.ok, false);
  assert.deepEqual(r.gaps, [
    [2, 4],
    [4, 10],
  ]);
  assert.deepEqual(r.duplicates, [4]);
  assert.deepEqual(r.nonNumeric, ["cover.png"]);
  assert.equal(orderCheck(["f_001.png", "f_002.png", "f_003.png"]).ok, true);
});
