import assert from "node:assert/strict";
import test from "node:test";
import { affineFit, cropRgb, stackStats } from "./art-decompose.mjs";
import {
  alignInstances,
  decomposePieces,
  flankAsymmetry,
  meanLuma,
  meanSquaredDiff,
  silhouetteAgainstPlate,
  temporalPlate,
  tintOrSeparateArt,
} from "./art-entities.mjs";

const W = 40;
const H = 48;

// A synthetic scene: a dark plate, with an optional "tile" (constant body ring +
// a face patch whose value is the per-instance variable) painted at (ox,oy).
function scene(width, height, tiles, { plate = 30 } = {}) {
  const data = new Uint8Array(width * height * 3);
  data.fill(plate);
  for (const { ox, oy, face, gain = 1 } of tiles) {
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const px = ox + x;
        const py = oy + y;
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const inFace = x >= 8 && x < W - 8 && y >= 10 && y < H - 10;
        const v = Math.round((inFace ? face : 190) * gain);
        const i = (py * width + px) * 3;
        data[i] = v;
        data[i + 1] = v;
        data[i + 2] = v;
      }
    }
  }
  return { width, height, channels: 3, data };
}

test("meanLuma and meanSquaredDiff read what they say", () => {
  const f = scene(60, 60, []);
  const c = cropRgb(f, { x: 0, y: 0, w: 10, h: 10 });
  assert.ok(Math.abs(meanLuma(c) - 30) < 0.01);
  assert.equal(meanSquaredDiff(c, c), 0);
  assert.ok(
    meanSquaredDiff(
      c,
      cropRgb(scene(60, 60, [{ ox: 0, oy: 0, face: 200 }]), { x: 0, y: 0, w: 10, h: 10 }),
    ) > 0,
  );
});

test("alignInstances snaps offset instances back onto a common registration", () => {
  const frames = [0, 3, -2, 4].map((d) =>
    scene(80, 90, [{ ox: 20 + d, oy: 20 + d, face: 60 + d * 20 }]),
  );
  const seeds = frames.map((frame) => ({ frame, x: 20, y: 20 }));
  const { points } = alignInstances(seeds, { w: W, h: H, radius: 5, iterations: 3 });
  const xs = points.map((p) => p.x);
  // Every instance should land on ITS OWN tile origin, not on the seed.
  assert.deepEqual(xs, [20, 23, 18, 24]);
});

test("decomposePieces finds one shared body plus one varying face", () => {
  const crops = [40, 90, 150, 210].map((face) =>
    cropRgb(scene(60, 70, [{ ox: 0, oy: 0, face }]), { x: 0, y: 0, w: W, h: H }),
  );
  const d = decomposePieces(stackStats(crops, W, H), { noiseFloor: 1 });
  assert.equal(d.instances, 4);
  assert.equal(d.separablePiece, true);
  assert.equal(d.componentSizes.length, 1, "exactly one independently-varying region");
  const g = d.variantGeometry;
  assert.equal(g.box.x, 8);
  assert.equal(g.box.y, 10);
  assert.equal(g.box.w, W - 16);
  assert.equal(g.box.h, H - 20);
  assert.equal(g.touchesEdge, false);
});

test("decomposePieces reports NO separable piece when every instance is identical", () => {
  const crops = [1, 2, 3, 4].map(() =>
    cropRgb(scene(60, 70, [{ ox: 0, oy: 0, face: 120 }]), { x: 0, y: 0, w: W, h: H }),
  );
  const d = decomposePieces(stackStats(crops, W, H), { noiseFloor: 1 });
  assert.equal(d.separablePiece, false);
  assert.equal(d.componentSizes.length, 0);
});

test("temporalPlate recovers the background a transient entity stands on", () => {
  const box = { x: 0, y: 0, w: 50, h: 60 };
  const frames = [
    scene(50, 60, []),
    scene(50, 60, [{ ox: 5, oy: 5, face: 100 }]),
    scene(50, 60, []),
    scene(50, 60, [{ ox: 5, oy: 5, face: 200 }]),
    scene(50, 60, []),
  ];
  const plate = temporalPlate(frames, box);
  assert.ok(Math.abs(plate[0] - 30) < 0.01, "the plate is the empty background");
  const sil = silhouetteAgainstPlate(cropRgb(frames[1], box), plate, { w: 50, h: 60 });
  assert.equal(sil.present, true);
  assert.deepEqual(sil.box, { x: 5, y: 5, w: W, h: H });
  assert.ok(Math.abs(sil.aspect - W / H) < 1e-9);
  assert.ok(sil.coverage > 0.95);
});

test("silhouetteAgainstPlate reports absence rather than inventing a box", () => {
  const box = { x: 0, y: 0, w: 30, h: 30 };
  const empty = scene(30, 30, []);
  const plate = temporalPlate([empty, empty, empty], box);
  assert.equal(silhouetteAgainstPlate(cropRgb(empty, box), plate, { w: 30, h: 30 }).present, false);
});

test("tintOrSeparateArt calls a global multiply a tint and unrelated art separate", () => {
  const bright = cropRgb(scene(60, 70, [{ ox: 0, oy: 0, face: 100 }]), { x: 0, y: 0, w: W, h: H });
  const dimmed = cropRgb(scene(60, 70, [{ ox: 0, oy: 0, face: 100, gain: 0.6 }]), {
    x: 0,
    y: 0,
    w: W,
    h: H,
  });
  // The shared region: the body ring (everything outside the face patch).
  const shared = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      shared[y * W + x] = x >= 8 && x < W - 8 && y >= 10 && y < H - 10 ? 0 : 1;
    }
  }
  const tint = tintOrSeparateArt(bright, dimmed, shared, affineFit);
  assert.equal(tint.decidable, false, "a uniform ring cannot fit a gain — it must refuse");

  // Give the shared region real variation so the fit is well-posed.
  const textured = Float32Array.from(bright, (v, i) => v + ((i * 37) % 61));
  const tinted = Float32Array.from(textured, (v) => v * 0.6);
  const t2 = tintOrSeparateArt(textured, tinted, shared, affineFit);
  assert.equal(t2.mechanism, "tint");
  assert.ok(Math.abs(t2.gain - 0.6) < 1e-5);

  const unrelated = Float32Array.from(textured, (_v, i) => (i * 97) % 251);
  assert.equal(tintOrSeparateArt(textured, unrelated, shared, affineFit).mechanism, "separate-art");
});

test("flankAsymmetry is zero for a symmetric sprite and signed for a lit one", () => {
  const f = scene(80, 90, [{ ox: 10, oy: 10, face: 120 }]);
  assert.ok(Math.abs(flankAsymmetry(f, { x: 10, y: 10, w: W, h: H })) < 1e-6);

  const lit = scene(80, 90, [{ ox: 10, oy: 10, face: 120 }]);
  for (let y = 10; y < 10 + H; y += 1) {
    for (let x = 10; x < 16; x += 1) {
      const i = (y * 80 + x) * 3;
      lit.data[i] = 250;
      lit.data[i + 1] = 250;
      lit.data[i + 2] = 250;
    }
  }
  assert.ok(flankAsymmetry(lit, { x: 10, y: 10, w: W, h: H }) > 10);
});
