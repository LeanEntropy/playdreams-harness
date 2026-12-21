import assert from "node:assert/strict";
import { test } from "node:test";
import { CAPTURE_KINDS } from "./studio-capture.js";
import { clipToViewport, stripLayout, timingStats } from "./studio-capture-core.js";

test("stripLayout keeps the aspect, caps the cell at 128 px and wraps at 2048 px", () => {
  assert.deepEqual(stripLayout(4, 64, 32), {
    cols: 4,
    rows: 1,
    cellW: 64,
    cellH: 32,
    width: 256,
    height: 32,
  });
  const big = stripLayout(40, 256, 256);
  assert.equal(big.cellW, 128);
  assert.equal(big.cols, 16);
  assert.equal(big.rows, 3);
});

test("clipToViewport intersects, and an off-screen rect is null", () => {
  assert.deepEqual(clipToViewport({ x: -10, y: 5, w: 50, h: 20 }, 30, 100), {
    x: 0,
    y: 5,
    w: 30,
    h: 20,
  });
  assert.equal(clipToViewport({ x: 200, y: 0, w: 10, h: 10 }, 100, 100), null);
});

test("timingStats: steady 12 fps is on target; a run with long stalls is not", () => {
  const steady = timingStats(Array(24).fill(1000 / 12), 12);
  assert.equal(steady.onTarget, true);
  assert.equal(steady.dropped, 0);
  assert.ok(Math.abs(steady.measuredFps - 12) < 1e-9);
  const stalled = timingStats([...Array(20).fill(83), 400, 400, 400, 400], 12);
  assert.equal(stalled.onTarget, false);
  assert.equal(stalled.dropped, 4);
  assert.equal(timingStats([], 12).onTarget, false);
});

test("the page answers shot and play captures (and nothing touches the DOM at import)", () => {
  assert.equal(typeof CAPTURE_KINDS.shot, "function");
  assert.equal(typeof CAPTURE_KINDS.play, "function");
});
