import assert from "node:assert/strict";
import test from "node:test";
import {
  boxColumnFillProfile,
  closeMask,
  createStructureAccumulator,
  highPassMask,
  maskCount,
  maskDiff,
  modalItemWidth,
  morph,
  normalizeBox,
  profileRuns,
  scaleBox,
  trimRegion,
  unionMask,
  xyCut,
} from "./footage-regions.mjs";

// A synthetic RGBA frame with a per-pixel luma function. Grey, so luma == the value.
function frame(width, height, at) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = at(x, y);
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  return { width, height, data };
}

const maskOf = (w, h, on) => {
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) m[y * w + x] = on(x, y) ? 1 : 0;
  return m;
};

test("highPassMask ignores a smooth gradient and keeps a sharp patch", () => {
  const inSquare = (x, y) => x >= 16 && x < 24 && y >= 16 && y < 24;
  const f = frame(40, 40, (x, y) => (inSquare(x, y) ? 220 : 50 + x * 2.5));
  const radius = 6;
  const m = highPassMask(f, { radius, tol: 20 });
  assert.equal(m[20 * 40 + 20], 1, "the patch centre is structure");
  // The gradient alone must produce nothing — including at the frame border, which
  // is why the window shrinks symmetrically instead of clipping. A halo within one
  // radius of the patch IS expected: that is what a high-pass filter does.
  const lit = [];
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 40; x++) {
      const near = x >= 16 - radius && x < 24 + radius && y >= 16 - radius && y < 24 + radius;
      if (!near && m[y * 40 + x]) lit.push(`${x},${y}`);
    }
  assert.deepEqual(
    lit,
    [],
    "nothing outside the patch's halo — no gradient response, no border ring",
  );
});

test("morph dilates and erodes; closeMask joins a gap without filling a wide one", () => {
  const w = 20;
  const h = 5;
  const m = maskOf(w, h, (x, y) => y === 2 && (x === 4 || x === 6 || x === 15));
  const dil = morph(m, w, h, { rx: 1, ry: 0, op: "max" });
  assert.equal(dil[2 * w + 5], 1, "the 1px gap is bridged by dilation");
  const closed = closeMask(m, w, h, { rx: 1, ry: 0 });
  assert.equal(closed[2 * w + 5], 1, "close keeps the bridged gap");
  assert.equal(closed[2 * w + 10], 0, "close does not bridge a 8px gap");
});

test("trimRegion returns the tight box, or null for an empty region", () => {
  const w = 10;
  const h = 10;
  const m = maskOf(w, h, (x, y) => x >= 3 && x <= 5 && y >= 6 && y <= 7);
  assert.deepEqual(trimRegion(m, w, { x: 0, y: 0, w, h }), { x: 3, y: 6, w: 3, h: 2 });
  assert.equal(trimRegion(m, w, { x: 0, y: 0, w, h: 3 }), null);
});

test("xyCut finds bands first, then cells, and leaves a dense region whole", () => {
  const W = 60;
  const H = 100;
  const bandA = (x, y) => y >= 10 && y <= 20 && ((x >= 5 && x <= 15) || (x >= 45 && x <= 55));
  const bandB = (_x, y) => y >= 41 && y <= 90;
  const boxes = xyCut(
    maskOf(W, H, (x, y) => bandA(x, y) || bandB(x, y)),
    W,
    H,
  );
  assert.equal(boxes.length, 3, "two cells in the top band plus the dense block");
  const [dense, ...cells] = boxes;
  assert.deepEqual(
    { x: dense.x, y: dense.y, w: dense.w, h: dense.h },
    { x: 0, y: 41, w: 60, h: 50 },
  );
  assert.equal(dense.density, 1, "a solid region is one object, not sliced into strips");
  const xs = cells.map((c) => c.x).sort((a, b) => a - b);
  assert.deepEqual(xs, [5, 45], "the two top-band cells are separated");
  for (const c of cells) assert.deepEqual({ y: c.y, h: c.h }, { y: 10, h: 11 });
});

test("xyCut does not split a hollow panel: its border occupies every row", () => {
  const W = 40;
  const H = 20;
  const ring = (x, y) =>
    x >= 5 && x <= 34 && y >= 4 && y <= 15 && (x === 5 || x === 34 || y === 4 || y === 15);
  const boxes = xyCut(maskOf(W, H, ring), W, H);
  assert.equal(boxes.length, 1, "the panel is one component");
  assert.deepEqual(
    { x: boxes[0].x, y: boxes[0].y, w: boxes[0].w, h: boxes[0].h },
    { x: 5, y: 4, w: 30, h: 12 },
  );
});

test("createStructureAccumulator keeps persistent chrome and busy regions, drops one-offs", () => {
  const W = 6;
  const H = 1;
  const acc = createStructureAccumulator(W, H);
  // x=0 always on (persistent); x=1 flips every frame (activity); x=2 on once only.
  for (let i = 0; i < 10; i++)
    acc.add(maskOf(W, H, (x) => x === 0 || (x === 1 && i % 2 === 0) || (x === 2 && i === 3)));
  const { mask, count } = acc.finish({ persistFrac: 0.5, activityFrac: 0.3 });
  assert.equal(count, 10);
  assert.deepEqual([...mask.slice(0, 4)], [1, 1, 0, 0]);
});

test("maskCount, maskDiff and unionMask measure structure, not brightness", () => {
  const W = 8;
  const H = 4;
  const a = maskOf(W, H, (x) => x < 4);
  const b = maskOf(W, H, (x) => x < 5);
  const box = { x: 0, y: 0, w: 8, h: 4 };
  assert.equal(maskCount(a, W, box), 16);
  assert.equal(maskDiff(a, b, W, box), 12.5, "4 of 32 pixels differ");
  assert.deepEqual([...unionMask(a, b)].slice(0, 6), [1, 1, 1, 1, 1, 0]);
});

test("profileRuns counts items, bridges internal gaps, and rejects slivers", () => {
  const prof = Uint32Array.from([0, 5, 5, 0, 5, 5, 0, 0, 0, 5, 5, 5, 0, 5]);
  assert.deepEqual(
    profileRuns(prof, { threshold: 1, minRun: 3, bridge: 1 }).map((r) => [r.start, r.end]),
    [
      [1, 5],
      [9, 13],
    ],
    "1-wide gaps are internal to an item; the 3-wide gap separates two items",
  );
  assert.deepEqual(
    profileRuns(prof, { threshold: 1, minRun: 3, bridge: 0 }).map((r) => [r.start, r.end]),
    [[9, 11]],
    "with no bridging only the 3-wide run survives minRun",
  );
});

test("modalItemWidth discovers the item size and ignores particle-sized runs", () => {
  assert.equal(modalItemWidth([3, 4, 24, 25, 24, 24, 5, 33], 120, { minFrac: 0.1 }), 24);
  assert.equal(
    modalItemWidth([3, 4, 5], 120, { minFrac: 0.1 }),
    null,
    "nothing above the floor = no item",
  );
});

test("boxColumnFillProfile reads fill against the box's OWN modal level", () => {
  // Dark box, two bright bars — the rest of the frame is bright, which must not matter.
  const f = frame(30, 10, (x, y) => {
    const inBox = x >= 10 && x < 26 && y >= 2 && y < 8;
    if (!inBox) return 240;
    return (x >= 12 && x < 15) || (x >= 20 && x < 23) ? 250 : 20;
  });
  const prof = boxColumnFillProfile(f, { x: 10, y: 2, w: 16, h: 6 }, { tol: 22 });
  const runs = profileRuns(prof, { threshold: 3, minRun: 2, bridge: 0 });
  assert.equal(runs.length, 2, "two items inside the box");
  assert.deepEqual(
    runs.map((r) => r.end - r.start + 1),
    [3, 3],
  );
});

test("normalizeBox and scaleBox move between analysis, capture and 0..1 space", () => {
  assert.deepEqual(normalizeBox({ x: 24, y: 53, w: 120, h: 45 }, 240, 534), {
    x: 0.1,
    y: 0.0993,
    w: 0.5,
    h: 0.0843,
  });
  assert.deepEqual(scaleBox({ x: 24, y: 53, w: 120, h: 45 }, 2.4), {
    x: 58,
    y: 127,
    w: 288,
    h: 108,
  });
});
