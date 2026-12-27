// Motion/feel verdict (B1): consumes a burst of frames (decoded via the
// zero-dep png-codec) and answers the question a single still cannot — did the
// effect actually MOVE? A dead tween and a perfect one produce the same
// screenshot; they produce very different pixel-delta timelines.
//   verdicts: "static"  (nothing moved — a dead effect)
//             "motion"  (+ the energy curve, for decay/attack judgment)
//             "flicker" (energy oscillates hard — blinking/strobing)
// Also renders a deterministic CONTACT SHEET (grid montage) so Jen reviews one
// image, not N. Pure core + colocated tests; CLI decodes real PNGs.
// An OFFER for the vfx-verify loop — never a gate (VFX doctrine).
import "./lib/script-run.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { autoBbox, cropFrames, parseCrop } from "./motion-crop.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

// Mean absolute RGB delta per pixel between two same-size RGBA frames (0..255).
export function frameDelta(a, b) {
  if (a.width !== b.width || a.height !== b.height)
    throw new Error(`frame size mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  const n = a.width * a.height;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    sum +=
      Math.abs(a.data[o] - b.data[o]) +
      Math.abs(a.data[o + 1] - b.data[o + 1]) +
      Math.abs(a.data[o + 2] - b.data[o + 2]);
  }
  return sum / (n * 3);
}

// Fraction of pixels whose RGB differs from the reference frame by more than `epsilon` on any
// channel. Magnitude alone cannot separate "a small element animated hard" from "the whole
// screen became a different screen"; area can.
export function changedAreaFraction(a, b, epsilon = 8) {
  if (a.width !== b.width || a.height !== b.height)
    throw new Error(`frame size mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  const n = a.width * a.height;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (
      Math.abs(a.data[o] - b.data[o]) > epsilon ||
      Math.abs(a.data[o + 1] - b.data[o + 1]) > epsilon ||
      Math.abs(a.data[o + 2] - b.data[o + 2]) > epsilon
    )
      changed++;
  }
  return changed / n;
}

// Per-pair delta timeline for a frame list (length = frames-1).
export function deltaTimeline(frames) {
  const out = [];
  for (let i = 1; i < frames.length; i++) out.push(frameDelta(frames[i - 1], frames[i]));
  return out;
}

// Classify a delta timeline. `staticThreshold` = mean-abs-delta below which a
// pair counts as unchanged (sub-noise). Flicker = the energy curve reverses
// direction on most steps while staying energetic (blink/strobe), vs a smooth
// attack/decay a real tween produces.
export function motionVerdict(deltas, { staticThreshold = 0.5, flickerReversalRatio = 0.7 } = {}) {
  if (deltas.length === 0) return { verdict: "static", reason: "fewer than 2 frames", deltas };
  const moving = deltas.filter((d) => d > staticThreshold);
  if (moving.length === 0)
    return {
      verdict: "static",
      reason: `no frame pair moved above ${staticThreshold} mean-delta — dead effect`,
      deltas,
    };
  let reversals = 0;
  for (let i = 2; i < deltas.length; i++) {
    const prev = deltas[i - 1] - deltas[i - 2];
    const cur = deltas[i] - deltas[i - 1];
    if (prev * cur < 0 && Math.abs(cur) > staticThreshold) reversals++;
  }
  const steps = Math.max(1, deltas.length - 2);
  if (deltas.length >= 4 && reversals / steps >= flickerReversalRatio)
    return {
      verdict: "flicker",
      reason: `energy reversed direction on ${reversals}/${steps} steps`,
      deltas,
      reversals,
    };
  return {
    verdict: "motion",
    reason: `${moving.length}/${deltas.length} frame pairs moved`,
    deltas,
    peak: Math.max(...deltas),
  };
}

// Deterministic contact-sheet montage: frames left-to-right, wrapping every
// `cols`, 2px gutter, on a dark background. Returns {width,height,data} ready
// for encodePng. Frames must share one size.
export function contactSheet(frames, { cols = 4, gutter = 2 } = {}) {
  if (frames.length === 0) throw new Error("contactSheet: no frames");
  const fw = frames[0].width;
  const fh = frames[0].height;
  const c = Math.min(cols, frames.length);
  const rows = Math.ceil(frames.length / c);
  const width = c * fw + (c + 1) * gutter;
  const height = rows * fh + (rows + 1) * gutter;
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 24;
    data[i + 1] = 24;
    data[i + 2] = 28;
    data[i + 3] = 255;
  }
  frames.forEach((f, idx) => {
    if (f.width !== fw || f.height !== fh) throw new Error("contactSheet: frame size mismatch");
    const gx = gutter + (idx % c) * (fw + gutter);
    const gy = gutter + Math.floor(idx / c) * (fh + gutter);
    for (let y = 0; y < fh; y++) {
      const src = y * fw * 4;
      const dst = ((gy + y) * width + gx) * 4;
      f.data.copy(data, dst, src, src + fw * 4);
    }
  });
  return { width, height, data };
}

// CLI: node .playdreams/scripts/motion-verdict.mjs <frame1.png> <frame2.png> ...
//        [--sheet <out.png>] [--static-threshold N] [--crop x,y,w,h | --auto-bbox]
// --crop / --auto-bbox score motion inside the figure box (motion-crop.mjs): a small figure on a
// still frame otherwise dilutes the whole-frame mean and reads "static". The sheet stays full-frame.
// Prints a JSON verdict; --sheet writes the contact-sheet montage for Jen.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : undefined;
  };
  const BOOLEAN_FLAGS = new Set(["--auto-bbox"]);
  const pngs = argv.filter(
    (a, i) =>
      !a.startsWith("--") &&
      (i === 0 || !argv[i - 1].startsWith("--") || BOOLEAN_FLAGS.has(argv[i - 1])),
  );
  if (pngs.length < 2) {
    console.error(
      "usage: motion-verdict.mjs <frame1.png> <frame2.png> [...] [--sheet out.png] [--static-threshold N]\n" +
        "       [--crop x,y,w,h | --auto-bbox]   score motion inside the figure box only",
    );
    process.exit(2);
  }
  try {
    const frames = pngs.map((p) => decodePng(readFileSync(p)));
    const opts = {};
    const staticThreshold = flag("static-threshold");
    if (staticThreshold !== undefined) opts.staticThreshold = Number(staticThreshold);
    const cropArg = flag("crop");
    if (cropArg !== undefined && argv.includes("--auto-bbox"))
      throw new Error("pass --crop or --auto-bbox, not both");
    const crop =
      cropArg !== undefined
        ? parseCrop(cropArg)
        : argv.includes("--auto-bbox")
          ? autoBbox(frames)
          : null;
    const scored = crop ? cropFrames(frames, crop) : frames;
    const v = motionVerdict(deltaTimeline(scored), opts);
    if (crop) v.crop = crop;
    const sheetPath = flag("sheet");
    if (sheetPath) {
      writeFileSync(sheetPath, encodePng(contactSheet(frames)));
      v.sheetPath = sheetPath;
    }
    console.log(JSON.stringify(v));
    // static/flicker are FINDINGS, not failures — this channel is an offer,
    // never a gate; exit 0 whenever the analysis itself succeeded.
    process.exit(0);
  } catch (err) {
    console.error(String(err?.message || err));
    process.exit(1);
  }
}
