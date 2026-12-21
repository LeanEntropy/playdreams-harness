import assert from "node:assert/strict";
import { test } from "node:test";
import { pingPongOrder } from "./jen-frames-register.mjs";
import {
  clearFrames,
  DEFAULT_FPS,
  EVENT_NAME,
  FPS_MAX,
  frameAt,
  holdAt,
  isDirty,
  markSaved,
  moveFrame,
  newPicker,
  playbackOrder,
  removeAt,
  selectAll,
  selectStride,
  setFps,
  setPingpong,
  toggleFrame,
} from "./sprite-studio-assets/picker-state.js";
import { EVENT_NAME as EVENT_NAME_NEUTRAL } from "./sprite-studio-neutral.mjs";

const pick = (frameCount, ...ns) =>
  ns.reduce((s, n) => toggleFrame(s, n), newPicker({ frameCount }));

test("picking inserts at the frame's source position; picking a picked frame drops every copy of it", () => {
  assert.deepEqual(pick(10, 5, 2, 9).order, [2, 5, 9]);
  assert.deepEqual(holdAt(pick(10, 5, 2, 9), 1).order, [2, 5, 5, 9]);
  assert.deepEqual(toggleFrame(holdAt(pick(10, 5, 2, 9), 1), 5).order, [2, 9]);
});

test("frames 1 and 3 picked, then 2: the play order is 1, 2, 3 (source order, not appended)", () => {
  assert.deepEqual(pick(10, 1, 3, 2).order, [1, 2, 3]);
  assert.deepEqual(pick(10, 3, 1).order, [1, 3]);
  assert.deepEqual(pick(10, 2, 4, 9, 1).order, [1, 2, 4, 9]);
  // A hand-reordered play order keeps its order: the pick lands before the first later frame.
  const reordered = moveFrame(pick(10, 2, 8), 1, 0); // [8, 2]
  assert.deepEqual(reordered.order, [8, 2]);
  assert.deepEqual(toggleFrame(reordered, 5).order, [5, 8, 2]);
  assert.deepEqual(toggleFrame(reordered, 9).order, [8, 2, 9]);
});

test("a hold repeats one position; remove drops exactly one position", () => {
  const s = holdAt(holdAt(pick(10, 4, 7), 0), 0);
  assert.deepEqual(s.order, [4, 4, 4, 7]);
  assert.deepEqual(removeAt(s, 1).order, [4, 4, 7]);
  assert.equal(holdAt(s, 9), s);
  assert.equal(removeAt(s, -1), s);
});

test("a frame outside the clip, or not a whole number, changes nothing", () => {
  const s = pick(4, 1);
  for (const n of [0, 5, 1.5, "2", null]) assert.equal(toggleFrame(s, n), s, String(n));
});

test("moving is by play position, clamped to the ends", () => {
  const s = { ...newPicker({ frameCount: 10 }), order: [5, 2, 9, 3] }; // a hand-built play order
  assert.deepEqual(moveFrame(s, 3, 1).order, [5, 3, 2, 9]);
  assert.deepEqual(moveFrame(s, 0, 99).order, [2, 9, 3, 5]);
  assert.deepEqual(moveFrame(s, 2, -4).order, [9, 5, 2, 3]);
  assert.equal(moveFrame(s, 7, 0), s);
});

test("select all is every frame in clip order; clear empties it; nothing mutates", () => {
  const s = pick(4, 3);
  assert.deepEqual(selectAll(s).order, [1, 2, 3, 4]);
  assert.deepEqual(clearFrames(s).order, []);
  assert.deepEqual(s.order, [3]);
});

test("stride seeds the play order by step; skip 0/1/N and the start offset", () => {
  const s = newPicker({ frameCount: 16 });
  assert.deepEqual(
    selectStride(s, { start: 1, skip: 0 }).order,
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  );
  assert.deepEqual(selectStride(s, { start: 13, skip: 0 }).order, [13, 14, 15, 16]);
  assert.deepEqual(selectStride(s, { start: 13, skip: 1 }).order, [13, 15]);
  assert.deepEqual(selectStride(s, { start: 1, skip: 1 }).order, [1, 3, 5, 7, 9, 11, 13, 15]);
  assert.deepEqual(selectStride(s, { start: 3, skip: 2 }).order, [3, 6, 9, 12, 15]);
  // last frame past the end is never emitted; a start at the last frame is a single-frame order
  assert.deepEqual(selectStride(s, { start: 16, skip: 3 }).order, [16]);
});

test("stride clamps a bad start and floors skip to step 1; it replaces order and never mutates", () => {
  const s = selectStride(newPicker({ frameCount: 8 }), { start: 2, skip: 1 });
  assert.deepEqual(s.order, [2, 4, 6, 8]);
  // start below 1 or past the clip clamps into [1, frameCount]
  assert.deepEqual(selectStride(s, { start: 0, skip: 0 }).order, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(selectStride(s, { start: 99, skip: 0 }).order, [8]);
  // skip < 0, and a non-whole start or skip, fall back to start 1 / step 1
  assert.deepEqual(selectStride(s, { start: 3, skip: -4 }).order, [3, 4, 5, 6, 7, 8]);
  assert.deepEqual(selectStride(s, { start: 2.5, skip: 1.5 }).order, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(selectStride(s, {}).order, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(s.order, [2, 4, 6, 8]);
  // fps/pingpong/savedKey ride through untouched — a bulk set, not a reset
  const withFps = setPingpong(setFps(newPicker({ frameCount: 8 }), 6), true);
  const seeded = selectStride(withFps, { start: 1, skip: 1 });
  assert.deepEqual([seeded.fps, seeded.pingpong, seeded.savedKey], [6, true, null]);
});

test("after a stride select the order is still fully hand-editable", () => {
  const seeded = selectStride(newPicker({ frameCount: 16 }), { start: 2, skip: 3 });
  assert.deepEqual(seeded.order, [2, 6, 10, 14]);
  assert.deepEqual(removeAt(seeded, 0).order, [6, 10, 14]);
  assert.deepEqual(moveFrame(seeded, 3, 0).order, [14, 2, 6, 10]);
  assert.deepEqual(holdAt(seeded, 1).order, [2, 6, 6, 10, 14]);
  assert.deepEqual(toggleFrame(seeded, 6).order, [2, 10, 14]);
  assert.deepEqual(toggleFrame(seeded, 3).order, [2, 3, 6, 10, 14]);
});

test("the preview's ping-pong is the sheet's ping-pong, for every length, holds included", () => {
  for (let n = 0; n <= 20; n++) {
    const order = Array.from({ length: n }, (_, i) => 100 + (i % 3));
    assert.deepEqual(
      playbackOrder({ order, pingpong: true }),
      pingPongOrder(n).map((i) => order[i]),
      `n=${n}`,
    );
    assert.deepEqual(playbackOrder({ order, pingpong: false }), order);
  }
});

test("fps is a whole number clamped to 1..60; ping-pong is a boolean", () => {
  const s = newPicker({ frameCount: 4 });
  assert.equal(s.fps, DEFAULT_FPS);
  assert.deepEqual([setFps(s, 0).fps, setFps(s, 500).fps, setFps(s, 7.6).fps], [1, FPS_MAX, 8]);
  assert.equal(setFps(s, Number.NaN), s);
  assert.equal(setPingpong(s, "yes"), s);
});

test("the playing position follows elapsed time and wraps", () => {
  assert.deepEqual(
    [frameAt(4, 124, 8), frameAt(4, 125, 8), frameAt(4, 500, 8), frameAt(0, 999, 8)],
    [0, 1, 0, 0],
  );
});

test("a saved selection restores, reads clean, and any change is unsaved until saved", () => {
  const saved = { frames: [3, 1, 1], fps: 8, pingpong: true, savedAt: "t", stale: false };
  const s = newPicker({ frameCount: 4, saved });
  assert.deepEqual([s.order, s.fps, s.pingpong, isDirty(s)], [[3, 1, 1], 8, true, false]);
  assert.equal(isDirty(setFps(s, 9)), true);
  assert.equal(isDirty(markSaved(setFps(s, 9), "t2")), false);
  assert.deepEqual(newPicker({ frameCount: 4, saved: { ...saved, stale: true } }).order, []);
  assert.equal(isDirty(newPicker({ frameCount: 4 })), false);
  assert.equal(isDirty(toggleFrame(newPicker({ frameCount: 4 }), 2)), true);
});

test("the browser EVENT_NAME regex is identical to the neutral/server one (they must stay in sync)", () => {
  // picker-state.js duplicates the pattern because the neutral module cannot be imported into the
  // browser bundle. This is the structural guard its comment asks for: if either side edits the
  // pattern, this fails rather than letting the browser and server validators drift apart.
  assert.equal(EVENT_NAME.source, EVENT_NAME_NEUTRAL.source);
  assert.equal(EVENT_NAME.flags, EVENT_NAME_NEUTRAL.flags);
});
