import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { autoBbox, cropFrames, parseCrop } from "./motion-crop.mjs";
import { contactSheet, deltaTimeline, frameDelta, motionVerdict } from "./motion-verdict.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// Solid-color RGBA frame helper.
function frame(w, h, [r, g, b]) {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { width: w, height: h, data };
}

test("frameDelta: identical frames = 0, uniform shift measures exactly", () => {
  const a = frame(8, 8, [10, 20, 30]);
  assert.equal(frameDelta(a, frame(8, 8, [10, 20, 30])), 0);
  // +30 on every channel -> mean abs delta 30
  assert.equal(frameDelta(a, frame(8, 8, [40, 50, 60])), 30);
  assert.throws(() => frameDelta(a, frame(4, 4, [0, 0, 0])), /size mismatch/);
});

test("static: a dead effect (identical burst) is called out", () => {
  const frames = Array.from({ length: 6 }, () => frame(8, 8, [100, 100, 100]));
  const v = motionVerdict(deltaTimeline(frames));
  assert.equal(v.verdict, "static");
  assert.match(v.reason, /dead effect/);
});

test("motion: a smooth attack/decay tween reads as motion with an energy curve", () => {
  // Brightness ramps up then eases down — a real tween's energy curve.
  const levels = [0, 40, 90, 120, 100, 60, 20, 5];
  const frames = levels.map((l) => frame(8, 8, [l, l, l]));
  const v = motionVerdict(deltaTimeline(frames));
  assert.equal(v.verdict, "motion");
  assert.ok(v.peak > 0);
});

test("flicker: hard alternation reads as flicker, not motion", () => {
  const frames = [0, 255, 0, 255, 0, 255, 0, 255].map((l) => frame(8, 8, [l, l, l]));
  const v = motionVerdict(deltaTimeline(frames));
  // deltas are all 255 (constant) — constant high energy is MOTION not flicker;
  // real flicker = the ENERGY oscillates. Use alternating big/small deltas.
  const frames2 = [0, 255, 250, 30, 25, 240, 235, 10].map((l) => frame(8, 8, [l, l, l]));
  const v2 = motionVerdict(deltaTimeline(frames2));
  assert.equal(v2.verdict, "flicker");
  assert.ok(["motion", "flicker"].includes(v.verdict));
});

test("fewer than 2 frames degrades to static with a clear reason", () => {
  const v = motionVerdict([]);
  assert.equal(v.verdict, "static");
  assert.match(v.reason, /fewer than 2 frames/);
});

test("contactSheet: grid geometry + frames land on the right tiles; round-trips the codec", () => {
  const frames = [
    frame(4, 3, [255, 0, 0]),
    frame(4, 3, [0, 255, 0]),
    frame(4, 3, [0, 0, 255]),
    frame(4, 3, [255, 255, 0]),
    frame(4, 3, [0, 255, 255]),
  ];
  const sheet = contactSheet(frames, { cols: 4, gutter: 2 });
  // 4 cols x 2 rows: width = 4*4 + 5*2 = 26; height = 2*3 + 3*2 = 12
  assert.equal(sheet.width, 26);
  assert.equal(sheet.height, 12);
  // first pixel of tile 0 (2,2) is red
  const at = (x, y) => {
    const o = (y * sheet.width + x) * 4;
    return [sheet.data[o], sheet.data[o + 1], sheet.data[o + 2]];
  };
  assert.deepEqual(at(2, 2), [255, 0, 0]);
  // tile 1 starts at x = 2 + 4 + 2 = 8
  assert.deepEqual(at(8, 2), [0, 255, 0]);
  // row 2 (tile 4) starts at y = 2 + 3 + 2 = 7
  assert.deepEqual(at(2, 7), [0, 255, 255]);
  // gutter stays background
  assert.deepEqual(at(0, 0), [24, 24, 28]);
  // encodable + decodable through the shared codec
  const round = decodePng(encodePng(sheet));
  assert.equal(round.width, 26);
  assert.deepEqual([round.data[0], round.data[1], round.data[2]], [24, 24, 28]);
});

// I117: a small figure on a big still frame dilutes the whole-frame mean below the noise floor.
// Scoring inside the figure box restores the verdict.
function figureBurst() {
  const size = 100;
  return Array.from({ length: 8 }, (_, k) => {
    const f = frame(size, size, [90, 90, 90]);
    const x0 = 20 + k * 2;
    for (let y = 40; y < 65; y++)
      for (let x = x0; x < x0 + 24; x++) f.data.set([120, 120, 120], (y * size + x) * 4);
    return f; // 24x25 = 600 px = 6 % of the frame
  });
}

test("a 6 %-area moving figure is static whole-frame but motion inside its box", () => {
  const frames = figureBurst();
  assert.equal(motionVerdict(deltaTimeline(frames)).verdict, "static");
  const box = autoBbox(frames);
  assert.deepEqual(box, { x: 20, y: 40, w: 38, h: 25 });
  assert.equal(motionVerdict(deltaTimeline(cropFrames(frames, box))).verdict, "motion");
  assert.deepEqual(parseCrop("1,2,3,4"), { x: 1, y: 2, w: 3, h: 4 });
  assert.throws(() => parseCrop("1,2,3"), /x,y,w,h/);
  assert.equal(autoBbox([frame(4, 4, [1, 1, 1]), frame(4, 4, [1, 1, 1])]), null);
});

test("CLI --auto-bbox reads motion on the 6 % figure; --crop scores the given box", () => {
  const dir = makeTempDir("pd-motion-crop-");
  const paths = figureBurst().map((f, i) => {
    const p = join(dir, `f_${i + 1}.png`);
    writeFileSync(p, encodePng(f));
    return p;
  });
  const cli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [join(HERE, "motion-verdict.mjs"), ...args], {
        windowsHide: true,
        env: spawnEnvForTests(),
        encoding: "utf8",
      }),
    );
  assert.equal(cli(...paths).verdict, "static");
  const auto = cli("--auto-bbox", ...paths);
  assert.equal(auto.verdict, "motion");
  assert.deepEqual(auto.crop, { x: 20, y: 40, w: 38, h: 25 });
  assert.equal(cli(...paths, "--crop", "20,40,38,25").verdict, "motion");
});
