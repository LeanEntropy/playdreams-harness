import assert from "node:assert/strict";
import test from "node:test";
import {
  bodyBox,
  clipScaleFor,
  feetAnchorOffsetY,
  feetCentroid,
  offsetXFor,
  pingPongOrder,
  registrationFor,
  remapEventFrame,
  rowExtents,
  trimsForLoop,
} from "./jen-frames-register.mjs";

// A frame with an opaque rectangle "body" plus optional thin appendage columns.
function figure({ width, height, body, arm = null }) {
  const data = Buffer.alloc(width * height * 4);
  const set = (x, y) => {
    data[(y * width + x) * 4 + 3] = 255;
  };
  for (let y = body.y0; y <= body.y1; y++) for (let x = body.x0; x <= body.x1; x++) set(x, y);
  if (arm) for (let y = arm.y0; y <= arm.y1; y++) for (let x = arm.x0; x <= arm.x1; x++) set(x, y);
  return { data, width, height };
}

test("rowExtents reports the opaque run per row", () => {
  const f = figure({ width: 6, height: 3, body: { x0: 1, x1: 4, y0: 1, y1: 2 } });
  assert.deepEqual(rowExtents(f), [
    { y: 1, left: 1, right: 4, width: 4 },
    { y: 2, left: 1, right: 4, width: 4 },
  ]);
});

test("bodyBox ignores a thin raised arm — the documented trap that shrinks a character", () => {
  // Body is 10 rows tall and 10 wide; a 1px-wide arm reaches 6 rows higher.
  const f = figure({
    width: 20,
    height: 24,
    body: { x0: 5, x1: 14, y0: 10, y1: 19 },
    arm: { x0: 9, x1: 9, y0: 4, y1: 9 },
  });
  assert.equal(bodyBox(f).height, 10, "body height, not silhouette height");
  // The naive full-silhouette measurement is what the source warns against:
  const silhouette = rowExtents(f);
  assert.equal(silhouette[silhouette.length - 1].y - silhouette[0].y + 1, 16);
});

test("feetCentroid sits on the ground contact, not the bbox centre", () => {
  const f = figure({ width: 20, height: 20, body: { x0: 4, x1: 7, y0: 2, y1: 17 } });
  const feet = feetCentroid(f);
  assert.equal(feet.x, 5.5, "centred on the leg mass");
  assert.ok(feet.y > 15, `feet near the bottom row, got ${feet.y}`);
});

test("clipScaleFor reproduces the source's worked death-clip example (0.40, not 0.31)", () => {
  // Idle body 427px rendered at scale 0.199…; the death clip's body is 215px.
  // Correct: (427 * (85/427)) / 215 = 85/215 = 0.395…
  const scale = clipScaleFor({ clipBodyHeight: 215, idleBodyHeight: 427, idleScale: 85 / 427 });
  assert.ok(Math.abs(scale - 85 / 215) < 1e-12);
  assert.equal(Number(scale.toFixed(2)), 0.4);
  // Matching by FULL silhouette height (the trap) would have given ~0.31 and
  // the character would visibly shrink:
  const wrong = clipScaleFor({ clipBodyHeight: 274, idleBodyHeight: 427, idleScale: 85 / 427 });
  assert.equal(Number(wrong.toFixed(2)), 0.31);
});

test("offsetXFor re-roots a clip whose feet sit off-centre versus the idle", () => {
  // Source case: throw-clip feet +58px right of frame centre, idle feet -29px left.
  const offset = offsetXFor({
    clipFeetX: 500 + 58,
    clipFrameWidth: 1000,
    idleFeetX: 500 - 29,
    idleFrameWidth: 1000,
  });
  assert.equal(offset, -87);
});

test("offsetXFor converts through the scale difference between clip and idle", () => {
  // Same measured feet offsets, but the clip renders at half the idle's scale:
  // the correction must grow, not stay in idle texture px.
  const offset = offsetXFor({
    clipFeetX: 558,
    clipFrameWidth: 1000,
    idleFeetX: 471,
    idleFrameWidth: 1000,
    idleScale: 1,
    clipScale: 0.5,
  });
  assert.equal(offset, -29 / 0.5 - 58);
});

test("feetAnchorOffsetY reproduces the source's centred-death-sheet example", () => {
  assert.equal(feetAnchorOffsetY({ frameHeight: 400, feetY: 379 }), -179);
});

test("registrationFor measures both frames and returns scale + offsets together", () => {
  const idle = figure({ width: 40, height: 40, body: { x0: 15, x1: 25, y0: 10, y1: 29 } });
  const clip = figure({ width: 40, height: 40, body: { x0: 15, x1: 25, y0: 20, y1: 29 } });
  const r = registrationFor(clip, idle);
  assert.equal(r.measurements.idleBody.height, 20);
  assert.equal(r.measurements.clipBody.height, 10);
  assert.equal(r.scale, 2, "half-height clip must render at 2x to match the idle");
  assert.equal(r.offsetX, 0, "both are horizontally centred");
});

test("remapEventFrame converts by FRACTION, reproducing 83/144 -> 62 of 108", () => {
  assert.equal(
    remapEventFrame({ eventFrame: 83, sourceFrameCount: 144, processedFrameCount: 108 }),
    62,
  );
  // Copying the raw number instead would land far past the end of the clip.
  assert.equal(
    remapEventFrame({ eventFrame: 0, sourceFrameCount: 144, processedFrameCount: 108 }),
    0,
  );
  assert.equal(
    remapEventFrame({ eventFrame: 144, sourceFrameCount: 144, processedFrameCount: 108 }),
    107,
    "clamped to the last frame",
  );
});

test("trimsForLoop converts a 1-based inclusive pick into trim counts", () => {
  assert.deepEqual(trimsForLoop({ inFrame: 12, outFrame: 48, total: 60 }), {
    trimFirst: 11,
    trimLast: 12,
  });
  assert.deepEqual(trimsForLoop({ inFrame: 1, outFrame: 60, total: 60 }), {
    trimFirst: 0,
    trimLast: 0,
  });
  assert.throws(() => trimsForLoop({ inFrame: 5, outFrame: 4, total: 60 }), /bad loop window/);
  assert.throws(() => trimsForLoop({ inFrame: 1, outFrame: 61, total: 60 }), /bad loop window/);
});

test("pingPongOrder excludes both endpoints on the way back — N frames become 2N-2", () => {
  assert.deepEqual(pingPongOrder(5), [0, 1, 2, 3, 4, 3, 2, 1]);
  assert.equal(pingPongOrder(5).length, 2 * 5 - 2);
  assert.deepEqual(pingPongOrder(2), [0, 1]);
});
