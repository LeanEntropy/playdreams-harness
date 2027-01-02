import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { chromaKeyMagenta } from "./jen-frames-matte.mjs";
import {
  applyTrims,
  checkStartImage,
  cleanFrame,
  decodeAll,
  parseArgs,
  processFrames,
  run,
  writeSequence,
} from "./jen-video-to-frames.mjs";
import { castFraction } from "./lib/defringe.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

// A frame on a magenta field with a solid subject block plus one detached speck.
function rawFrame({
  width = 8,
  height = 8,
  subject = { x0: 2, x1: 5, y0: 2, y1: 5 },
  speck = null,
} = {}) {
  const data = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    data[p * 4] = 255;
    data[p * 4 + 1] = 0;
    data[p * 4 + 2] = 255;
    data[p * 4 + 3] = 255;
  }
  const set = (x, y, rgb) => {
    const i = (y * width + x) * 4;
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
  };
  for (let y = subject.y0; y <= subject.y1; y++)
    for (let x = subject.x0; x <= subject.x1; x++) set(x, y, [40, 160, 90]);
  if (speck) set(speck[0], speck[1], [40, 160, 90]);
  return { data, width, height };
}
const alphaAt = (f, x, y) => f.data[(y * f.width + x) * 4 + 3];

test("parseArgs reads the flags and rejects an unknown one loudly", () => {
  const a = parseArgs([
    "--frames",
    "in",
    "--out",
    "out",
    "--fps",
    "15",
    "--keep-all",
    "--gdiff",
    "20",
  ]);
  assert.equal(a.frames, "in");
  assert.equal(a.fps, 15);
  assert.equal(a.keepAll, true);
  assert.equal(a.key.gdiff, 20);
  assert.equal(a.key.rmin, 130, "unspecified key thresholds keep their defaults");
  assert.throws(() => parseArgs(["--nope"]), /unknown flag: --nope/);
});

test("applyTrims drops leading and trailing frames", () => {
  const p = ["a", "b", "c", "d", "e"];
  assert.deepEqual(applyTrims(p, { trimFirst: 1, trimLast: 2 }), ["b", "c"]);
  assert.deepEqual(applyTrims(p, {}), p);
});

test("the default matte drops a detached speck; --keep-all keeps it", () => {
  const src = [rawFrame({ speck: [7, 0] })];
  const [main] = processFrames(src, { maxdim: 8, autocrop: false });
  assert.equal(alphaAt(main, 3, 3), 255, "subject survives");
  assert.equal(alphaAt(main, 7, 0), 0, "keep_main dropped the detached piece");
  const [all] = processFrames(src, { maxdim: 8, autocrop: false, keepAll: true });
  assert.equal(alphaAt(all, 7, 0), 255, "--keep-all kept it");
});

test("the magenta background is fully keyed out and never bleeds into the subject edge", () => {
  const [f] = processFrames([rawFrame()], { maxdim: 8, autocrop: false });
  assert.equal(alphaAt(f, 0, 0), 0, "background is transparent");
  const i = (3 * f.width + 3) * 4;
  assert.deepEqual(
    [f.data[i], f.data[i + 1], f.data[i + 2]],
    [40, 160, 90],
    "no pink in the subject",
  );
});

test("downscale honours maxdim and preserves aspect", () => {
  const [f] = processFrames([rawFrame({ width: 16, height: 8 })], { maxdim: 8, autocrop: false });
  assert.deepEqual([f.width, f.height], [8, 4]);
});

test("--pingpong bakes the reverse run into the FRAMES: N becomes 2N-2", () => {
  const src = [rawFrame(), rawFrame(), rawFrame(), rawFrame()];
  assert.equal(processFrames(src, { maxdim: 8, autocrop: false }).length, 4);
  assert.equal(processFrames(src, { maxdim: 8, autocrop: false, pingpong: true }).length, 6);
});

test("processFrames refuses an empty clip", () => {
  assert.throws(() => processFrames([]), /no input frames/);
});

// A 12x8 magenta-ground fixture with a green body block — the same bytes captured against the
// pre-change pipeline. The general colour-key path is purely additive: the default (no colorKey)
// magenta clean MUST stay byte-for-byte identical, or the console tool and every imported take
// silently shift. This golden hash is that guarantee.
const MAGENTA_GOLDEN = "931f6c090684730e7d70180b56e687b8bbbcefad1c19400e627851fbc321df6c";
function magentaFixture() {
  const width = 12;
  const height = 8;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const body = x >= 4 && x < 8 && y >= 2 && y < 6;
      const px = body ? [40, 160, 60, 255] : [255, 0, 255, 255];
      data[i] = px[0];
      data[i + 1] = px[1];
      data[i + 2] = px[2];
      data[i + 3] = px[3];
    }
  return { data, width, height };
}

test("the magenta default clean is byte-identical after the colour-key change", () => {
  const out = processFrames([magentaFixture()], {})[0];
  assert.equal(createHash("sha256").update(out.data).digest("hex"), MAGENTA_GOLDEN);
  // cleanFrame's default (no colorKey) is the same magenta path — same bytes.
  const cf = cleanFrame(magentaFixture(), null, {});
  assert.equal(createHash("sha256").update(cf.data).digest("hex"), MAGENTA_GOLDEN);
});

// The ENCODED PNG bytes writeSequence puts on disk, not just the raw RGBA — pins the console
// tool's actual output through encodePng, so a change to encoder or pipeline is caught.
const ENCODED_GOLDEN = "a66f059a9f2199c7434b9234def31f0579e43a5d48f5fac18b798fbe400a4c02";
test("the magenta writeSequence output is byte-pinned as an encoded PNG", () => {
  const dir = makeTempDir("pd-v2f-enc-");
  writeSequence(dir, processFrames([magentaFixture()], {}));
  const bytes = readFileSync(join(dir, "f_001.png"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), ENCODED_GOLDEN);
});

test("a supplied colorKey routes cleanFrame through the general key, not the magenta one", () => {
  // A BLUE-ground frame: the magenta key leaves it opaque; a matching colorKey clears it.
  const f = rawFrame();
  for (let p = 0; p < f.width * f.height; p++) {
    if (f.data[p * 4 + 3] === 255 && f.data[p * 4] === 255) {
      f.data[p * 4] = 12;
      f.data[p * 4 + 1] = 34;
      f.data[p * 4 + 2] = 200; // repaint the magenta ground blue
    }
  }
  const magenta = cleanFrame({ ...f, data: Buffer.from(f.data) }, null, { maxdim: 8 });
  assert.equal(alphaAt(magenta, 0, 0), 255, "the magenta key does nothing to a blue background");
  const keyed = cleanFrame({ ...f, data: Buffer.from(f.data) }, null, {
    maxdim: 8,
    colorKey: { r: 12, g: 34, b: 200, tolerance: 3 },
  });
  assert.equal(alphaAt(keyed, 0, 0), 0, "the colour key clears the blue background");
  assert.equal(alphaAt(keyed, 3, 3), 255, "the subject survives the colour key");
});

test("writeSequence numbers contiguously from f_001 and clears stale longer sequences", () => {
  const dir = makeTempDir("pd-v2f-");
  const frames = processFrames([rawFrame(), rawFrame(), rawFrame()], {
    maxdim: 8,
    autocrop: false,
  });
  writeSequence(dir, frames);
  writeFileSync(join(dir, "f_009.png.import"), "stale sidecar");
  assert.deepEqual(
    listFrames(dir).map((p) => p.split(/[\\/]/).pop()),
    ["f_001.png", "f_002.png", "f_003.png"],
  );
  // A shorter re-run must not leave f_003 behind: load-until-missing would splice it on.
  writeSequence(dir, frames.slice(0, 2));
  assert.deepEqual(
    listFrames(dir).map((p) => p.split(/[\\/]/).pop()),
    ["f_001.png", "f_002.png"],
  );
  assert.equal(decodeAll(listFrames(dir)).length, 2, "the written PNGs decode back");
});

// A video frame whose blue disc carries a 2 px magenta-cast rim — the blend a video model paints at
// the subject/key boundary. Dark enough (R < 130) that the hard magenta key lets it through.
function castRimFrame() {
  const size = 48;
  const data = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 23.5, y - 23.5);
      const px = d <= 12 ? [40, 90, 200] : d <= 14 ? [120, 40, 230] : [255, 0, 255];
      data.set([...px, 255], (y * size + x) * 4);
    }
  return { data, width: size, height: size };
}

test("the rim despill runs before the downscale: < 5 % of outline pixels stay magenta-cast", () => {
  const src = castRimFrame();
  const keyed = chromaKeyMagenta(src.data);
  assert.ok(
    castFraction(keyed, 48, 48).fraction > 0.9,
    "the fixture's rim survives the key, cast — the finish has something to fix",
  );
  const [f] = processFrames([src], { maxdim: 24, autocrop: false });
  assert.equal(f.width, 24);
  const { outline, fraction } = castFraction(f.data, f.width, f.height);
  assert.ok(outline > 40, `the disc has an outline (${outline} px)`);
  assert.ok(fraction < 0.05, `${(fraction * 100).toFixed(1)} % of the outline is still cast`);
});

// I224: a re-run must keep the Godot sidecar (and so the UID every scene references) of each frame
// it rewrites, and drop only the frames past the new count with their sidecars.
function seedEight(dir) {
  const frames = processFrames(
    Array.from({ length: 8 }, () => rawFrame()),
    { maxdim: 8, autocrop: false },
  );
  writeSequence(dir, frames);
  for (let i = 1; i <= 8; i++) {
    const n = String(i).padStart(3, "0");
    writeFileSync(join(dir, `f_${n}.png.import`), `uid="uid://frame${n}"`);
  }
  return frames;
}
const sidecars = (dir) =>
  readdirSync(dir)
    .filter((n) => n.endsWith(".png.import"))
    .sort();

test("rewriting 8 frames over 8 keeps all 8 sidecars and their UIDs", () => {
  const dir = makeTempDir("pd-v2f-uid-");
  const frames = seedEight(dir);
  writeSequence(dir, frames);
  assert.equal(sidecars(dir).length, 8);
  assert.equal(readFileSync(join(dir, "f_005.png.import"), "utf8"), 'uid="uid://frame005"');
});

test("rewriting 6 frames over 8 removes the 2 extra frames and their sidecars", () => {
  const dir = makeTempDir("pd-v2f-uid6-");
  const frames = seedEight(dir);
  writeSequence(dir, frames.slice(0, 6));
  assert.deepEqual(
    sidecars(dir),
    ["001", "002", "003", "004", "005", "006"].map((n) => `f_${n}.png.import`),
  );
  assert.equal(listFrames(dir).length, 6);
  assert.equal(readFileSync(join(dir, "f_006.png.import"), "utf8"), 'uid="uid://frame006"');
});

// Provenance: one `set` record per written sequence; a registered source clip becomes its parent.
function rawDir(root, n) {
  const dir = join(root, "raw");
  mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= n; i++)
    writeFileSync(join(dir, `r_${String(i).padStart(3, "0")}.png`), encodePng(rawFrame()));
  return dir;
}
const setRecords = (root) => [...loadIndex(root).records.values()].filter((r) => r.file.members);

test("a 24-frame sequence registers exactly one derived set record with 24 members", () => {
  const root = makeTempDir("pd-v2f-reg-");
  const frames = rawDir(root, 24);
  const out = join(root, "art", "anim", "walk");
  run({ frames, out, maxdim: 8, autocrop: false }, { root });
  const sets = setRecords(root);
  assert.equal(sets.length, 1);
  assert.equal(sets[0].file.kind, "set");
  assert.equal(sets[0].file.members.length, 24);
  assert.equal(sets[0].origin, "derived");
  assert.equal(sets[0].generator.tool, "jen-video-to-frames");
  assert.equal(sets[0].generator.op, "extract");
  assert.deepEqual(sets[0].parents, []);
});

test("frames extracted from a registered clip carry parents [clipArtId]", () => {
  const root = makeTempDir("pd-v2f-parent-");
  const raw = rawDir(root, 3);
  const clip = join(root, "art", "clips", "boss.mp4");
  mkdirSync(dirname(clip), { recursive: true });
  writeFileSync(clip, Buffer.from("not really an mp4, but stable bytes"));
  const gen = { tool: "jen-generate", provider: "stub", model: "m", op: "generate", params: {} };
  const { artId: clipArtId } = recordArt(root, {
    files: [clip],
    origin: "generated",
    generator: gen,
  });
  assert.ok(clipArtId);
  const extract = ({ outDir }) => {
    for (const n of readdirSync(raw)) copyFileSync(join(raw, n), join(outDir, n));
  };
  const out = join(root, "art", "anim", "boss");
  run(
    { video: clip, out, maxdim: 8, autocrop: false },
    {
      root,
      preflight: () => ({ ok: true, bin: "ffmpeg-stub" }),
      extract,
    },
  );
  const sets = setRecords(root);
  assert.equal(sets.length, 1);
  assert.equal(sets[0].file.members.length, 3);
  assert.deepEqual(sets[0].parents, [clipArtId]);
});

// I100: a start image whose subject crowds an edge yields a clip that cuts the subject off.
function startImage(margin) {
  const size = 100;
  const data = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const body = x >= margin && x < size - margin && y >= 30 && y < 70;
      data.set(body ? [40, 160, 60, 255] : [255, 0, 255, 255], (y * size + x) * 4);
    }
  return { data, width: size, height: size };
}

test("--check-start fails an 8 % margin start image and passes a 30 % one", () => {
  const dir = makeTempDir("pd-v2f-start-");
  const tight = join(dir, "tight.png");
  const roomy = join(dir, "roomy.png");
  writeFileSync(tight, encodePng(startImage(8)));
  writeFileSync(roomy, encodePng(startImage(30)));
  assert.equal(parseArgs(["--check-start", tight]).checkStart, tight);
  const bad = checkStartImage(tight);
  assert.equal(bad.ok, false);
  assert.equal(bad.margins.left, 0.08);
  assert.match(bad.reason, /left 8%/);
  assert.equal(checkStartImage(roomy).ok, true);
  assert.throws(() => run({ checkStart: tight }), /start image/);
  assert.equal(run({ checkStart: roomy }).ok, true);
});
