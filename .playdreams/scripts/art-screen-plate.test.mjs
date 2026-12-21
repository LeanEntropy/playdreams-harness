import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { parseArgs, run, runScreenPlate, uniformity } from "./art-screen-plate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng } from "./png-codec.mjs";

const W = 4;
const H = 4;
const RIGHTS = { rights: "owner", declaredBy: "test", source: "synthetic" };
const work = () => makeTempDir("art-screen-");

// A screen that holds still, with a bright speck drifting across it — the
// confetti case the median exists to remove.
function clip(dir, fill) {
  const frames = [];
  for (let i = 0; i < 5; i++) {
    const f = Buffer.alloc(W * H * 3);
    for (let p = 0; p < W * H; p++) {
      f[p * 3] = fill[0];
      f[p * 3 + 1] = fill[1];
      f[p * 3 + 2] = fill[2];
    }
    f[(i % (W * H)) * 3] = 255;
    f[(i % (W * H)) * 3 + 1] = 255;
    f[(i % (W * H)) * 3 + 2] = 255;
    frames.push(f);
  }
  const raw = join(dir, "clip.raw");
  writeFileSync(raw, Buffer.concat(frames));
  return raw;
}

const spec = (dir, raw, extra = {}) => ({
  label: "screen",
  element: "screen / test",
  raw,
  out: dir,
  width: W,
  height: H,
  bandRows: 2,
  sourceVideo: "synthetic.mp4",
  screenState: "test",
  samplingFps: 24,
  frames: [0, 1, 2, 3, 4].map((i) => ({ index: i, tS: +(10 + i / 24).toFixed(3) })),
  rights: RIGHTS,
  note: "n",
  ...extra,
});

test("parseArgs demands a spec and rejects anything it does not know", () => {
  assert.deepEqual(parseArgs(["--spec", "s.json"]), { spec: "s.json" });
  assert.deepEqual(parseArgs(["--spec", "s.json", "--band", "8"]), { spec: "s.json", band: 8 });
  assert.throws(() => parseArgs([]), /need --spec/);
  assert.throws(() => parseArgs(["--wat", "1"]), /unknown flag/);
  assert.throws(() => parseArgs(["--spec"]), /needs a value/);
});

test("uniformity MEASURES flatness instead of asserting it", () => {
  const flat = Buffer.alloc(4 * 4);
  for (let p = 0; p < 4; p++) {
    flat[p * 4] = 30;
    flat[p * 4 + 1] = 60;
    flat[p * 4 + 2] = 40;
  }
  const u = uniformity(flat, 4);
  assert.equal(u.uniform, true);
  assert.equal(u.lumaSpread, 0);
  flat[0] = 255;
  assert.equal(uniformity(flat, 4).uniform, false);
});

test("the median removes a drifting speck and keeps the screen", () => {
  const dir = work();
  const r = runScreenPlate(spec(dir, clip(dir, [30, 90, 40])));
  const png = decodePng(readFileSync(join(dir, "screen.png")));
  for (let p = 0; p < W * H; p++)
    assert.deepEqual([...png.data.subarray(p * 4, p * 4 + 3)], [30, 90, 40]);
  assert.equal(r.uniformity.uniform, true);
  assert.ok(r.stability > 0.75, `stability ${r.stability} should be high for a still screen`);
});

test("a plate carries its REAL clip timestamps, not indices into a window", () => {
  const dir = work();
  runScreenPlate(spec(dir, clip(dir, [30, 90, 40])));
  const side = JSON.parse(readFileSync(join(dir, "screen.json"), "utf8"));
  assert.equal(side.sourceFrames.count, 5);
  assert.equal(side.sourceFrames.timestampsS[0], 10);
  assert.equal(side.sourceFrames.samplingFps, 24);
  assert.equal(side.sourceMode, "temporal-median-plate");
  assert.equal(side.separation, "rectangular");
  assert.equal(side.output.upscaleFactor, 1);
  assert.equal(side.coverage, null, "a state plate must make NO reconstruction claim");
  assert.equal(side.screenPlate.uniformity.uniform, true);
});

test("one frame is recorded as single-frame, not as a median", () => {
  const dir = work();
  const s = spec(dir, clip(dir, [10, 20, 30]), { frames: [{ index: 2, tS: 27.167 }] });
  runScreenPlate(s);
  const side = JSON.parse(readFileSync(join(dir, "screen.json"), "utf8"));
  assert.equal(side.sourceMode, "single-frame");
  assert.deepEqual(side.sourceFrames.timestampsS, [27.167]);
});

test("an empty frame list is refused rather than silently emitting nothing", () => {
  const dir = work();
  const s = spec(dir, clip(dir, [1, 2, 3]), { frames: [] });
  assert.throws(() => runScreenPlate(s), /at least one/);
});

test("no rights declaration means no extraction", () => {
  const dir = work();
  const p = join(dir, "spec.json");
  writeFileSync(p, JSON.stringify({ label: "x", raw: "nope.raw", out: dir }));
  assert.equal(run(["--spec", p]), 2);
});
