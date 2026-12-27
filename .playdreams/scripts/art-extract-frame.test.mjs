import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { resolveRegion } from "./art-extract.mjs";
import {
  collectCrops,
  DEFAULT_CANDIDATES,
  extractOne,
  listFrames,
  parseArgs,
  parseRegion,
  run,
  sampleIndices,
} from "./art-extract-frame.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

const W = 64;
const H = 128;

// A synthetic 8-frame "capture": flat backdrop, a fixed disc in the lower half
// (the stand-in for a button), and — on two frames only — a bright bar over it
// (the stand-in for a popup/animation the picker must avoid).
function frameBuffer(i) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1)
    for (let x = 0; x < W; x += 1) {
      const p = (y * W + x) * 4;
      const inDisc = (x - 32) ** 2 + (y - 96) ** 2 <= 12 * 12;
      const occluded = (i === 3 || i === 4) && y > 80;
      const v = occluded ? [250, 250, 250] : inDisc ? [210, 70, 70] : [40, 50, 40];
      data[p] = v[0];
      data[p + 1] = v[1];
      data[p + 2] = v[2];
      data[p + 3] = 255;
    }
  return encodePng({ width: W, height: H, data: Buffer.from(data) });
}

function fixture() {
  const dir = makeTempDir("art-extract-");
  const frames = join(dir, "frames");
  mkdirSync(frames);
  for (let i = 1; i <= 8; i += 1)
    writeFileSync(join(frames, `f_${String(i).padStart(4, "0")}.png`), frameBuffer(i));
  return { dir, frames };
}

test("parseArgs accepts known flags and fails loudly on the rest", () => {
  const a = parseArgs(["--label", "x", "--region", "0,0,1,1", "--upscale", "2"]);
  assert.equal(a.label, "x");
  assert.equal(a.upscale, 2);
  assert.equal(a.candidates, DEFAULT_CANDIDATES);
  assert.throws(() => parseArgs(["--nope", "1"]), /unknown flag/);
  assert.throws(() => parseArgs(["--label"]), /needs a value/);
  assert.throws(() => parseArgs(["label"]), /unexpected argument/);
});

test("parseRegion takes four proportions and nothing else", () => {
  assert.deepEqual(parseRegion("0.1,0.2,0.3,0.4"), { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  assert.throws(() => parseRegion("0.1,0.2,0.3"), /four proportions/);
  assert.throws(() => parseRegion("a,b,c,d"), /four proportions/);
});

test("sampleIndices spans the clip and always includes both ends", () => {
  assert.deepEqual(sampleIndices(5, 10), [1, 2, 3, 4, 5]);
  const s = sampleIndices(162, 5);
  assert.equal(s[0], 1);
  assert.equal(s.at(-1), 162);
  assert.equal(s.length, 5);
});

test("run REFUSES with exit 2 when no rights are declared, and writes no asset", () => {
  const { dir, frames } = fixture();
  const out = join(dir, "out");
  const code = run([
    "--frames",
    frames,
    "--out",
    out,
    "--label",
    "disc",
    "--region",
    "0,0.5,1,0.5",
  ]);
  assert.equal(code, 2);
  assert.throws(() => readdirSync(out));
});

test("run extracts, separates and writes a sidecar once rights are declared", () => {
  const { dir, frames } = fixture();
  const out = join(dir, "out");
  const code = run([
    "--frames",
    frames,
    "--out",
    out,
    "--label",
    "button-disc",
    "--element",
    "action-button",
    "--region",
    "0.25,0.5,0.5,0.375",
    "--rights",
    "owner",
    "--rights-note",
    "test",
  ]);
  assert.equal(code, 0);
  const side = JSON.parse(readFileSync(join(out, "button-disc.json"), "utf8"));
  assert.equal(side.provenance, "extracted-from-reference-footage");
  assert.equal(side.element, "action-button");
  assert.equal(side.rights.rights, "owner");
  assert.equal(side.separation, "clean");
  assert.deepEqual(side.sourceRegion.resolvedPx, { x: 16, y: 64, w: 32, h: 48 });
  assert.deepEqual(side.sourceRegion.proportional, { x: 0.25, y: 0.5, w: 0.5, h: 0.375 });
  assert.equal(side.output.upscaleFactor, 1);
  // The occluded frames (3, 4) must lose to a neutral one.
  assert.ok(
    ![3, 4].includes(side.sourceFrame.index),
    `picked occluded frame ${side.sourceFrame.index}`,
  );
  const png = decodePng(readFileSync(join(out, "button-disc.png")));
  assert.equal(png.width, 32);
  assert.equal(png.height, 48);
  assert.equal(png.data[3], 0, "corner must be transparent after separation");
  // The run manifest is checkpointed.
  const man = JSON.parse(readFileSync(join(out, "extract-run.json"), "utf8"));
  assert.equal(man.results.length, 1);
});

test("--separate none emits the rectangular crop untouched and says so", () => {
  const { dir, frames } = fixture();
  const out = join(dir, "out");
  run([
    "--frames",
    frames,
    "--out",
    out,
    "--label",
    "plate",
    "--region",
    "0,0,1,0.25",
    "--separate",
    "none",
    "--rights",
    "owner",
    "--rights-note",
    "test",
  ]);
  const side = JSON.parse(readFileSync(join(out, "plate.json"), "utf8"));
  assert.equal(side.separation, "rectangular");
  assert.equal(side.separationMeasured, null);
  const png = decodePng(readFileSync(join(out, "plate.png")));
  assert.equal(png.data[3], 255);
});

test("upscale is recorded with the captured size, never presented as capture", () => {
  const { dir, frames } = fixture();
  const out = join(dir, "out");
  run([
    "--frames",
    frames,
    "--out",
    out,
    "--label",
    "up",
    "--region",
    "0.25,0.5,0.5,0.375",
    "--upscale",
    "3",
    "--rights",
    "owner",
    "--rights-note",
    "test",
  ]);
  const side = JSON.parse(readFileSync(join(out, "up.json"), "utf8"));
  assert.equal(side.output.width, 96);
  assert.equal(side.output.capturedWidth, 32);
  assert.equal(side.output.upscaleFactor, 3);
  assert.match(side.output.upscaleMethod, /no invented detail/);
});

test("batch mode decodes once for many assets and checkpoints each", () => {
  const { dir, frames } = fixture();
  const out = join(dir, "out");
  const spec = join(dir, "batch.json");
  writeFileSync(
    spec,
    JSON.stringify({
      frames,
      out,
      sourceVideo: "synthetic",
      fps: 1,
      assets: [
        { label: "a", element: "e1", region: { x: 0.25, y: 0.5, w: 0.5, h: 0.375 } },
        { label: "b", element: "e2", region: { x: 0, y: 0, w: 1, h: 0.25 }, separate: "none" },
      ],
    }),
  );
  const code = run(["--batch", spec, "--rights", "owner", "--rights-note", "test"]);
  assert.equal(code, 0);
  const man = JSON.parse(readFileSync(join(out, "extract-run.json"), "utf8"));
  assert.deepEqual(
    man.results.map((r) => r.label),
    ["a", "b"],
  );
  assert.equal(JSON.parse(readFileSync(join(out, "a.json"), "utf8")).sourceVideo, "synthetic");
});

test("collectCrops resolves the same box every frame it is asked for", () => {
  const { frames } = fixture();
  const files = listFrames(frames);
  assert.equal(files.length, 8);
  const box = resolveRegion({ x: 0, y: 0, w: 0.5, h: 0.5 }, { width: W, height: H });
  const specs = [{ label: "s", box, indices: [1, 2] }];
  const crops = collectCrops(files, specs, { width: W, height: H });
  assert.deepEqual([...crops.get("s").keys()], [1, 2]);
  assert.equal(crops.get("s").get(1).length, box.w * box.h * 4);
});

test("extractOne is pure enough to drive on hand-built crops", () => {
  const { dir, frames } = fixture();
  const files = listFrames(frames);
  const box = resolveRegion({ x: 0.25, y: 0.5, w: 0.5, h: 0.375 }, { width: W, height: H });
  const crops = collectCrops(files, [{ label: "s", box, indices: [1, 2, 3] }], {
    width: W,
    height: H,
  });
  const r = extractOne(
    { label: "s", region: { x: 0.25, y: 0.5, w: 0.5, h: 0.375 }, box, separate: "auto" },
    crops.get("s"),
    {
      outDir: dir,
      files,
      size: { width: W, height: H },
      fps: 1,
      sourceVideo: null,
      rights: { rights: "owner" },
    },
  );
  assert.equal(r.separation, "clean");
  assert.equal(r.size, "32x48");
});

// ── the disqualifier refuses AT THE PRODUCING BOUNDARY (2026-08-11) ──────────
// The defect this whole method exists to prevent: an extractor that measured
// "background is not flat" and "element runs to the crop edge", wrote both into
// the sidecar as notes, and emitted the asset anyway. 39 of 42 tile faces shipped
// holding another slot's pixels. These tests demonstrate the refusal FIRING on a
// disqualifying region and PASSING on a clean one, at the runner boundary where
// files actually appear on disk.

// A NOISY capture: no flat ground anywhere, so a colour key cannot separate
// anything and the region disqualifies itself on its own measurement.
function noisyFrameBuffer(i) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1)
    for (let x = 0; x < W; x += 1) {
      const p = (y * W + x) * 4;
      data[p] = (x * 29 + y * 71 + i) % 256;
      data[p + 1] = (x * 113 + y * 17 + i) % 256;
      data[p + 2] = (x * 61 + y * 149 + i) % 256;
      data[p + 3] = 255;
    }
  return encodePng({ width: W, height: H, data: Buffer.from(data) });
}

function noisyFixture() {
  const dir = makeTempDir("art-extract-bad-");
  const frames = join(dir, "frames");
  mkdirSync(frames);
  for (let i = 1; i <= 8; i += 1)
    writeFileSync(join(frames, `f_${String(i).padStart(4, "0")}.png`), noisyFrameBuffer(i));
  return { dir, frames };
}

const RIGHTS = ["--rights", "owner", "--rights-note", "synthetic test fixture"];

test("a disqualifying region: EXIT 1 and NO file on disk", () => {
  const { dir, frames } = noisyFixture();
  const out = join(dir, "extracted");
  const code = run([
    "--frames",
    frames,
    "--out",
    out,
    "--region",
    "0.2,0.2,0.5,0.5",
    "--label",
    "tile-face",
    ...RIGHTS,
  ]);
  assert.equal(code, 1, "a disqualified region must exit nonzero");
  const files = readdirSync(out);
  assert.ok(!files.includes("tile-face.png"), `no promotable PNG may exist, got: ${files}`);
  assert.ok(!files.includes("tile-face.json"), "and no sidecar that could read as an extraction");

  // The run manifest still records what happened — refusing is not going quiet.
  const manifest = JSON.parse(readFileSync(join(out, "extract-run.json"), "utf8"));
  const r = manifest.results[0];
  assert.equal(r.refused, true);
  assert.equal(r.classification, "baked-region");
  assert.equal(r.pngPath, null);
  assert.ok(r.disqualifiers.length > 0);
});

test("--allow-baked-region emits a DIFFERENT artifact, named and classified apart", () => {
  const { dir, frames } = noisyFixture();
  const out = join(dir, "extracted");
  const code = run([
    "--frames",
    frames,
    "--out",
    out,
    "--region",
    "0.2,0.2,0.5,0.5",
    "--label",
    "tile-face",
    "--allow-baked-region",
    ...RIGHTS,
  ]);
  assert.equal(code, 0, "the lower rung, taken deliberately, is not a failure");
  const files = readdirSync(out);
  assert.ok(!files.includes("tile-face.png"), "it must NOT occupy the extracted element's name");
  assert.ok(files.includes("tile-face.baked-region.png"), `got: ${files}`);

  const sidecar = JSON.parse(readFileSync(join(out, "tile-face.baked-region.json"), "utf8"));
  assert.equal(sidecar.classification, "baked-region");
  assert.equal(sidecar.promotable, false);
  assert.equal(sidecar.provenance, "baked-region-from-reference-footage");
  assert.match(sidecar.notPromotableBecause, /not a replaceable element/);
  assert.ok(sidecar.disqualifiers.length > 0);
});

test("a clean region is unaffected: exit 0, promotable, under its own name", () => {
  const { dir, frames } = fixture();
  const out = join(dir, "extracted");
  const code = run([
    "--frames",
    frames,
    "--out",
    out,
    "--region",
    "0.25,0.55,0.5,0.4",
    "--label",
    "button-disc",
    ...RIGHTS,
  ]);
  assert.equal(code, 0);
  const files = readdirSync(out);
  assert.ok(files.includes("button-disc.png"), `got: ${files}`);
  assert.ok(!files.some((f) => f.includes("baked-region")));
  const sidecar = JSON.parse(readFileSync(join(out, "button-disc.json"), "utf8"));
  assert.equal(sidecar.promotable, true);
  assert.equal(sidecar.classification, "isolated-element");
  assert.equal(sidecar.provenance, "extracted-from-reference-footage");
  assert.deepEqual(sidecar.disqualifiers, []);
});

test("--allow-baked-region is a boolean flag and is off by default", () => {
  assert.equal(parseArgs(["--label", "x"]).allowBakedRegion, false);
  assert.equal(parseArgs(["--allow-baked-region", "--label", "x"]).allowBakedRegion, true);
  assert.equal(parseArgs(["--label", "x", "--allow-baked-region"]).allowBakedRegion, true);
});
