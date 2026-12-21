// S8 (plan 2026-11-20 §6.6): "Re-sample at N fps" remaps the selection by time. Each selected frame
// goes to the nearest frame at the new rate; a frame with no frame at its time is reported, never
// dropped silently; events move with their frames. A clip opens at its native rate, capped at 60 fps
// and at 1024 frames.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeSampling, remapSelection } from "./sprite-record-resample.mjs";

test("every selected frame maps to the nearest frame at the new rate; durations follow", () => {
  const sel = { frames: [1, 4, 7, 10], durationsMs: [20, 30, 40, 50], events: [] };
  const r = remapSelection(sel, { fromFps: 30, toFps: 12, toCount: 12 });
  assert.deepEqual(r.frames, [1, 2, 3, 5]);
  assert.deepEqual(r.durationsMs, [20, 30, 40, 50]);
  assert.deepEqual(r.unmapped, []);
  const up = remapSelection(
    { frames: [1, 2, 3], events: [] },
    { fromFps: 12, toFps: 24, toCount: 48 },
  );
  assert.deepEqual(up.frames, [1, 3, 5]);
  assert.equal(up.durationsMs, undefined, "a selection without durations stays without");
});

test("a frame whose time has no frame at the new rate is reported with its time, never dropped silently", () => {
  const sel = { frames: [1, 15, 30], durationsMs: [10, 20, 30], events: [] };
  const r = remapSelection(sel, { fromFps: 30, toFps: 10, toCount: 4 });
  assert.deepEqual(r.frames, [1]);
  assert.deepEqual(r.unmapped, [
    { pos: 1, frame: 15, timeSec: 0.467 },
    { pos: 2, frame: 30, timeSec: 0.967 },
  ]);
  assert.equal(r.frames.length + r.unmapped.length, sel.frames.length);
});

test("events move with their frames; an event on an unmapped frame is reported", () => {
  const sel = {
    frames: [1, 30, 7, 10],
    events: [
      { name: "flap", pos: 2 },
      { name: "land", pos: 1 },
    ],
  };
  const r = remapSelection(sel, { fromFps: 30, toFps: 30, toCount: 12 });
  assert.deepEqual(r.frames, [1, 7, 10]);
  assert.deepEqual(r.events, [{ name: "flap", pos: 1 }]);
  assert.deepEqual(r.lostEvents, [{ name: "land", pos: 1 }]);
});

test("the native rate comes from the probe, capped at 60 fps and at 1024 frames", () => {
  assert.deepEqual(nativeSampling({ fps: 24, frameCount: 100, durationSec: 4.167 }), {
    fps: 24,
    frames: 100,
    overLong: false,
    inSec: 0,
    outSec: null,
  });
  const fast = nativeSampling({ fps: 120, durationSec: 2 });
  assert.deepEqual([fast.fps, fast.frames, fast.overLong], [60, 120, false]);
  const long = nativeSampling({ fps: 30, frameCount: 2000, durationSec: 66.667 });
  assert.deepEqual([long.overLong, long.frames, long.inSec, long.outSec], [true, 2000, 0, 34.1]);
  assert.equal(nativeSampling({ fps: null, durationSec: null }).fps, null);
});
