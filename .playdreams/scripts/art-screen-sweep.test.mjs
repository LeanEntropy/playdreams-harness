import assert from "node:assert/strict";
import test from "node:test";
import {
  blockFeature,
  clusterFrames,
  featureDistance,
  meanLuma,
  parseArgs,
  runsOf,
  SWEEP_DEFAULTS,
  summarize,
} from "./art-screen-sweep.mjs";

const flat = (w, h, rgb) => {
  const f = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    f[i * 3] = rgb[0];
    f[i * 3 + 1] = rgb[1];
    f[i * 3 + 2] = rgb[2];
  }
  return f;
};

test("blockFeature averages each grid block", () => {
  const f = blockFeature(flat(4, 4, [10, 20, 30]), 4, 4, 2);
  assert.equal(f.length, 2 * 2 * 3);
  assert.deepEqual(Array.from(f.slice(0, 3)), [10, 20, 30]);
});

test("blockFeature handles a size the grid does not divide evenly", () => {
  const f = blockFeature(flat(3, 3, [8, 8, 8]), 3, 3, 2);
  assert.equal(f.length, 2 * 2 * 3);
  assert.ok(Array.from(f).every((v) => v === 8));
});

test("featureDistance is a mean absolute channel difference", () => {
  assert.equal(featureDistance(Float64Array.from([0, 0]), Float64Array.from([10, 20])), 15);
  assert.equal(featureDistance(Float64Array.from([5]), Float64Array.from([5])), 0);
});

test("meanLuma weights the channels", () => {
  assert.equal(+meanLuma(Float64Array.from([255, 255, 255])).toFixed(2), 255);
  assert.equal(meanLuma(Float64Array.from([0, 0, 0])), 0);
});

test("clusterFrames keeps near-identical frames together and splits a different screen", () => {
  const a = Float64Array.from([10, 10, 10]);
  const b = Float64Array.from([12, 11, 10]);
  const c = Float64Array.from([200, 200, 200]);
  const { clusters, assign } = clusterFrames([a, b, c], SWEEP_DEFAULTS.joinDistance);
  assert.equal(clusters.length, 2);
  assert.equal(assign[0], assign[1]);
  assert.notEqual(assign[0], assign[2]);
});

test("clusterFrames catches a screen only one frame long", () => {
  const bg = Float64Array.from([10, 10, 10]);
  const flash = Float64Array.from([250, 250, 250]);
  const { assign } = clusterFrames([bg, bg, flash, bg, bg], SWEEP_DEFAULTS.joinDistance);
  assert.equal(assign[2], 1, "the single-frame screen gets its own cluster");
  assert.deepEqual(Array.from(assign), [0, 0, 1, 0, 0]);
});

test("runsOf splits one cluster's separate appearances", () => {
  const runs = runsOf(Int32Array.from([0, 0, 1, 0]));
  assert.deepEqual(
    runs.map((r) => [r.cluster, r.start, r.end, r.frames]),
    [
      [0, 0, 1, 2],
      [1, 2, 2, 1],
      [0, 3, 3, 1],
    ],
  );
});

test("summarize reports duration, appearances and a representative frame per cluster", () => {
  const clusters = [
    { centroid: Float64Array.from([10, 10, 10]), members: [0, 1, 3] },
    { centroid: Float64Array.from([250, 250, 250]), members: [2] },
  ];
  const rows = summarize(clusters, Int32Array.from([0, 0, 1, 0]), 24);
  const short = rows.find((r) => r.id === 1);
  assert.equal(short.frames, 1);
  assert.equal(short.appearances, 1);
  assert.equal(short.representativeFrame, 2);
  assert.equal(short.durationS, +(1 / 24).toFixed(3));
  assert.deepEqual(
    rows.map((r) => r.id),
    [0, 1],
    "sorted by first appearance",
  );
});

test("parseArgs requires the raw geometry and rejects unknown flags", () => {
  const a = parseArgs([
    "--raw",
    "r",
    "--width",
    "72",
    "--height",
    "160",
    "--fps",
    "24",
    "--out",
    "o",
  ]);
  assert.equal(a.width, 72);
  assert.equal(a.fps, 24);
  assert.equal(a.grid, SWEEP_DEFAULTS.grid);
  assert.throws(() => parseArgs(["--raw", "r"]), /need --width/);
  assert.throws(() => parseArgs(["--raw"]), /needs a value/);
  assert.throws(() => parseArgs(["--zzz", "1"]), /unknown flag/);
});
