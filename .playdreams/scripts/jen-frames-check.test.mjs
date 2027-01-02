import assert from "node:assert/strict";
import { test } from "node:test";
import { checkFrames, sliceSheet } from "./jen-frames-check.mjs";
import { motionProfile, motionVerdict } from "./jen-frames-motion.mjs";

function sq(pos) {
  const data = Buffer.alloc(16 * 16 * 4);
  for (let y = 6; y < 10; y++)
    for (let x = pos; x < pos + 4; x++) data.set([200, 50, 50, 255], (y * 16 + x) * 4);
  return { width: 16, height: 16, data };
}
const positions = [2, 3, 4, 5, 6, 5, 4, 3];
const numbered = (n) =>
  Array.from({ length: n }, (_, i) => `f_${String(i + 1).padStart(3, "0")}.png`);
const names = numbered(positions.length);
const motionOf = (parts) => parts.find((v) => v.subject?.startsWith("motion"));

test("a clean, closing loop passes order, seam and motion", () => {
  const { parts } = checkFrames({ names, frames: positions.map(sq), inFrame: 1, outFrame: 8 });
  assert.deepEqual(
    parts.map((p) => p.status),
    ["pass", "pass", "pass"],
  );
});

test("a gap in the numbering fails the order part", () => {
  const gappy = [...names.slice(0, 3), "f_005.png", ...names.slice(4)];
  const { parts } = checkFrames({ names: gappy, frames: positions.map(sq) });
  assert.equal(parts[0].status, "fail");
  assert.match(parts[0].reason, /gap 3..5/);
});

test("--suggest returns closing windows", () => {
  const { suggestions } = checkFrames({
    names,
    frames: [...positions, 2, 3].map(sq),
    suggest: true,
    minLen: 4,
  });
  assert.ok(suggestions.length > 0);
  assert.ok(suggestions[0].closes);
});

test("sliceSheet cuts a grid row-major", () => {
  const img = { width: 32, height: 16, data: Buffer.alloc(32 * 16 * 4) };
  const cells = sliceSheet(img, 2, 1);
  assert.equal(cells.length, 2);
  assert.equal(cells[1].width, 16);
});

// A figure 20 px wide standing on y=59 of a WxH canvas; `top` sets its head (a falling top is a
// crouch), `x` its left edge.
function figure({ top = 10, x = 22, w = 64 } = {}) {
  const data = Buffer.alloc(w * 64 * 4);
  for (let y = top; y < 60; y++)
    for (let xx = x; xx < x + 20; xx++) data.set([90, 140, 200, 255], (y * w + xx) * 4);
  return { width: w, height: 64, data };
}

test("a synthetic 28 px knee pump is reported as amplitude, with per-frame bbox and centroid", () => {
  const pump = [10, 17, 24, 31, 38, 31, 24, 17].map((top) => figure({ top }));
  const p = motionProfile(pump);
  assert.equal(p.frames.length, 8);
  assert.deepEqual(p.frames[4].bbox, { minX: 22, minY: 38, maxX: 41, maxY: 59 });
  assert.deepEqual(p.frames[0].centroid, { x: 31.5, y: 34.5 });
  assert.equal(p.amplitude.top, 28);
  assert.equal(p.amplitude.bottom, 0);
  assert.equal(p.amplitude.max, 28);
  const { parts } = checkFrames({ names: numbered(8), frames: pump, inFrame: 1, outFrame: 8 });
  const motion = motionOf(parts);
  assert.equal(motion.status, "pass");
  assert.match(motion.detail, /amplitude 28px/);
});

test("a 48 px loop-closure gap fails the motion part", () => {
  const walk = [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48].map((d) =>
    figure({ x: 10 + d, w: 96 }),
  );
  const p = motionProfile(walk);
  assert.equal(p.closure, 48);
  assert.equal(p.medianStep, 4);
  const { parts } = checkFrames({ names: numbered(13), frames: walk, inFrame: 1, outFrame: 13 });
  const motion = motionOf(parts);
  assert.equal(motion.status, "fail");
  assert.match(motion.reason, /loop closure 48px/);
  assert.equal(motionVerdict(p, { loop: true, maxLoopGapPx: 64 }).status, "pass");
  assert.equal(motionVerdict(p, { loop: false }).status, "pass");
});

test("frames with no separable figure are unverifiable, never a pass", () => {
  const opaque = { width: 4, height: 4, data: Buffer.alloc(64, 255) };
  assert.equal(
    motionVerdict(motionProfile([opaque, opaque]), { loop: true }).status,
    "unverifiable",
  );
  const empty = { width: 64, height: 64, data: Buffer.alloc(64 * 64 * 4) };
  assert.equal(motionVerdict(motionProfile([empty, figure()]), {}).status, "unverifiable");
  assert.equal(motionVerdict(motionProfile([]), {}).status, "unverifiable");
});
