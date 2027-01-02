#!/usr/bin/env node
// art-plate-exposure — for every pixel a plate could NOT corroborate, ask the whole
// recording one question: does ANY frame ever show the backdrop here?
//
// The answer splits the holes into the two kinds that need different work. A pixel
// under a permanently static element is never exposed in any frame, so no amount of
// extra footage of THIS session recovers it — it needs a fresh capture with the
// element hidden, or a generated fill. A pixel that IS exposed in some frames but
// too few (or not in both screen states) to corroborate is merely under-sampled, and
// more footage fixes it. Reporting both as one "unrecoverable" percentage hides that.
//
// The obvious test — "is this frame darker than the backdrop luma ceiling?" — does
// not work, and it is worth saying why so nobody reinstates it. Every layer the game
// draws over the backdrop IS brighter than it, so the ceiling correctly rejects
// chrome. But the recording also contains fades, dimmers and transitions where the
// WHOLE screen goes dark, and those pass a ceiling test at every pixel at once.
// Measured on this footage: all 294125 hole pixels dipped under the ceiling, median
// minimum luma 15. Dark is not backdrop.
//
// So the test is a COLOUR match against the local backdrop instead. The corroborated
// pixels are known backdrop, and a painted backdrop varies slowly, so the nearest
// corroborated colour is a good local reference. A frame is counted as exposing the
// pixel when its value there is within `matchTol` of that reference — which a fade
// fails (too dark), chrome fails (too bright/wrong hue), and real backdrop passes.
// The reference is a TEST PROBE ONLY. It is never written into a plate, or this whole
// stage would be inpainting under another name.
//
// Frames stream straight out of ffmpeg and are never all held: one frame buffer, and
// an accumulator over only the pixels actually in question.
import "./lib/script-run.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { channelGap, lumaRgb, PIXEL_CLASSES } from "./art-plate.mjs";
import { classesFromMask, KEPT_CLASS } from "./art-plate-alpha.mjs";
import { spawn } from "./lib/env-child.mjs";
import { decodePng } from "./png-codec.mjs";

export const DEFAULT_MATCH_TOL = 20;

// Pixel indices worth measuring: everything the plate did not corroborate.
export function pixelsInQuestion(classes) {
  const keep = PIXEL_CLASSES.indexOf(KEPT_CLASS);
  const idx = [];
  for (let p = 0; p < classes.length; p++) if (classes[p] !== keep) idx.push(p);
  return Uint32Array.from(idx);
}

// Grow the known-backdrop colours outward into the holes, one 4-neighbour ring per
// pass, recording how far each borrowed value travelled. Nearest corroborated colour
// is the local backdrop reference; `dist` is how much to trust it, because a pixel
// 90 px from any real backdrop sample has no reliable reference at all.
export function nearestBackdropColour(plateRgba, classes, width, height, maxPasses = 512) {
  const keep = PIXEL_CLASSES.indexOf(KEPT_CLASS);
  const n = width * height;
  const ref = new Uint8Array(n * 3);
  const dist = new Uint16Array(n).fill(65535);
  let front = [];
  for (let p = 0; p < n; p++) {
    if (classes[p] !== keep) continue;
    dist[p] = 0;
    ref[p * 3] = plateRgba[p * 4];
    ref[p * 3 + 1] = plateRgba[p * 4 + 1];
    ref[p * 3 + 2] = plateRgba[p * 4 + 2];
    front.push(p);
  }
  for (let pass = 1; pass <= maxPasses && front.length; pass++) {
    const next = [];
    for (const p of front) {
      const x = p % width;
      const y = (p / width) | 0;
      for (const q of [
        x > 0 ? p - 1 : -1,
        x < width - 1 ? p + 1 : -1,
        y > 0 ? p - width : -1,
        y < height - 1 ? p + width : -1,
      ]) {
        if (q < 0 || dist[q] !== 65535) continue;
        dist[q] = pass;
        ref[q * 3] = ref[p * 3];
        ref[q * 3 + 1] = ref[p * 3 + 1];
        ref[q * 3 + 2] = ref[p * 3 + 2];
        next.push(q);
      }
    }
    front = next;
  }
  return { ref, dist };
}

// One frame of rgb24 against the accumulator. `counts[i]` is how many frames so far
// showed a value at `indices[i]` matching the local backdrop reference; `minGap[i]`
// is the closest it ever came, kept because it says HOW far from backdrop a
// never-exposed pixel is (a gap of 22 is a near miss, 120 is solid furniture).
export function accumulateFrame(frame, indices, ref, tol, acc) {
  for (let i = 0; i < indices.length; i++) {
    const o = indices[i] * 3;
    const gap = channelGap(frame, ref, o);
    if (gap <= tol) acc.counts[i] += 1;
    if (gap < acc.minGap[i]) acc.minGap[i] = gap;
    const l = lumaRgb(frame[o], frame[o + 1], frame[o + 2]);
    if (l < acc.minLuma[i]) acc.minLuma[i] = l;
  }
  acc.frames += 1;
}

export function newAccumulator(n) {
  return {
    counts: new Uint32Array(n),
    minGap: new Float64Array(n).fill(255),
    minLuma: new Float64Array(n).fill(255),
    frames: 0,
  };
}

// Scatter the per-index results back onto a full-frame array, so callers index by
// pixel rather than by position in the question list. Corroborated pixels get a
// sentinel high count: they are not holes and must never be classified as one.
export function scatter(indices, values, pixels, fill) {
  const out = new Uint32Array(pixels).fill(fill);
  for (let i = 0; i < indices.length; i++) out[indices[i]] = values[i];
  return out;
}

export function parseArgs(argv) {
  const out = { fps: 12, tol: DEFAULT_MATCH_TOL };
  const known = ["video", "mask", "plate", "tol", "fps", "out"];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2);
    if (!known.includes(k)) throw new Error(`unknown flag --${k}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`--${k} needs a value`);
    i += 1;
    out[k] = k === "fps" || k === "tol" ? Number(v) : v;
  }
  for (const k of ["video", "mask", "plate", "out"]) {
    if (out[k] === undefined) throw new Error(`need --${k}`);
  }
  return out;
}

// Reassemble fixed-size frames out of an arbitrarily chunked stdout stream.
export function frameSplitter(frameBytes, onFrame) {
  let held = Buffer.alloc(0);
  return (chunk) => {
    held = held.length ? Buffer.concat([held, chunk]) : chunk;
    let off = 0;
    while (held.length - off >= frameBytes) {
      onFrame(held.subarray(off, off + frameBytes));
      off += frameBytes;
    }
    held = off ? held.subarray(off) : held;
  };
}

async function measure(args) {
  const mask = decodePng(readFileSync(resolve(args.mask)));
  const plate = decodePng(readFileSync(resolve(args.plate)));
  const { width, height } = mask;
  if (plate.width !== width || plate.height !== height) {
    throw new Error(`plate ${plate.width}x${plate.height} != mask ${width}x${height}`);
  }
  const pixels = width * height;
  const classes = classesFromMask(mask.data, pixels);
  const { ref, dist } = nearestBackdropColour(plate.data, classes, width, height);
  const indices = pixelsInQuestion(classes);
  const acc = newAccumulator(indices.length);
  const frameBytes = pixels * 3;
  const ff = spawn("ffmpeg", [
    "-v",
    "error",
    "-i",
    resolve(args.video),
    "-vf",
    `fps=${args.fps}`,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  const feed = frameSplitter(frameBytes, (f) => accumulateFrame(f, indices, ref, args.tol, acc));
  ff.stdout.on("data", feed);
  let err = "";
  ff.stderr.on("data", (d) => {
    err += d.toString();
  });
  const code = await new Promise((res) => ff.on("close", res));
  if (code !== 0) throw new Error(`ffmpeg exited ${code}: ${err.slice(0, 400)}`);
  return { width, height, pixels, classes, indices, acc, dist };
}

export async function run(argv) {
  const args = parseArgs(argv);
  const m = await measure(args);
  const never = Array.from(m.acc.counts).filter((c) => c === 0).length;
  const payload = {
    schemaVersion: 1,
    video: args.video,
    mask: args.mask,
    plate: args.plate,
    sampledFps: args.fps,
    framesSampled: m.acc.frames,
    matchTol: args.tol,
    method:
      "a frame counts as exposing a hole pixel when its value there is within matchTol of " +
      "the nearest corroborated backdrop colour. The reference is a test probe and is " +
      "never written into any plate.",
    pixelsInQuestion: m.indices.length,
    neverExposed: never,
    exposedAtLeastOnce: m.indices.length - never,
    // Flat parallel arrays: pixel index, matching frames, closest gap and darkest luma
    // ever seen, and how far the local backdrop reference had to be borrowed from.
    indices: Array.from(m.indices),
    counts: Array.from(m.acc.counts),
    minGap: Array.from(m.acc.minGap).map((v) => +v.toFixed(1)),
    minLuma: Array.from(m.acc.minLuma).map((v) => +v.toFixed(1)),
    refDistance: Array.from(m.indices).map((p) => m.dist[p]),
  };
  writeFileSync(resolve(args.out), `${JSON.stringify(payload)}\n`);
  process.stdout.write(
    `exposure: ${m.acc.frames} frames @ ${args.fps}fps, ${m.indices.length} pixels in question, ` +
      `${never} never exposed (${((never / m.indices.length) * 100).toFixed(2)}%)\n${args.out}\n`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run(process.argv.slice(2)).then(
    (c) => {
      process.exitCode = c;
    },
    (err) => {
      process.stderr.write(`art-plate-exposure: ${err.message}\n`);
      process.exitCode = 1;
    },
  );
}
