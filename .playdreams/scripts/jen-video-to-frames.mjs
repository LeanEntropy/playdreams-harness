#!/usr/bin/env node
// jen-video-to-frames — one AI-generated video (or a folder of raw frames) ->
// a clean, engine-ready numbered PNG sprite sequence.
//
// No Python, no pip: the image math lives in
// jen-frames-matte.mjs / jen-frames-palette.mjs on the harness's zero-dep PNG
// codec. ffmpeg is the only external dependency and it is preflighted.
//
//   node jen-video-to-frames.mjs --video clip.mp4 --out art/anim/boss_death --fps 15
//   node jen-video-to-frames.mjs --frames <dir> --out art/anim/boss_loop --keep-all
//   node jen-video-to-frames.mjs --frames <dir> --out <dir> --trim-first 4 --trim-last 9 --pingpong
//
// Matte mode is THE decision that matters: the default keep_main keeps only the
// largest connected blob (kills specks and background bars) but DROPS a held
// prop whose thin handle keys apart. --keep-all keeps everything but the two
// background colours. If something vanished, that is always why.
import "./lib/help-gate.mjs";
import { mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadIndex } from "./art-registry.mjs";
import { probeMedia } from "./art-registry-media.mjs";
import { recordArt, recordRoot } from "./art-registry-record.mjs";
import { cliTarget, cliWritePath } from "./art-write-root.mjs";
import { extractFrames, ffmpegPreflight, listFrames } from "./jen-frames-ffmpeg.mjs";
import { checkStartImage } from "./jen-frames-margin.mjs";
import {
  chromaKeyColor,
  chromaKeyMagenta,
  DEFAULT_KEY,
  fitTo,
  keepAll,
  keepLargestComponent,
  letterboxCropBox,
  premultBoxDownscale,
} from "./jen-frames-matte.mjs";
import { extractPalette, snapToPalette } from "./jen-frames-palette.mjs";
import { pingPongOrder } from "./jen-frames-register.mjs";
import { cropRgba } from "./jen-remove-bg.mjs";
import { defringe, MAGENTA } from "./lib/defringe.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { softClean } from "./sprite-studio-soft-matte.mjs";

export { checkStartImage };

export const DEFAULT_MAXDIM = 260;

// Decode ONE frame off disk into the flat { data, width, height } shape the
// clean pass works on. Pulled out of decodeAll so the windowed importer can
// stream frames one (or one window) at a time instead of the whole clip.
export function decodeOne(p) {
  const png = decodePng(readFileSync(p));
  return { data: png.data, width: png.width, height: png.height, path: p };
}

export function decodeAll(paths) {
  return paths.map(decodeOne);
}

// The whole clean pass over decoded frames — PURE (no fs), so it is testable
// without touching disk. Returns new { data, width, height } frames.
export function processFrames(frames, options = {}) {
  const { autocrop = true, pingpong = false } = options;
  if (frames.length === 0) throw new Error("no input frames");

  // The letterbox crop is taken ONCE across the whole clip, never per frame:
  // a per-frame crop would shift the subject between frames and destroy the
  // within-clip registration a still-camera source gives you for free.
  const crop = autocrop ? letterboxCropBox(frames) : null;
  const out = frames.map((f) => cleanFrame(f, crop, options));
  if (!pingpong) return out;
  return pingPongOrder(out.length).map((i) => out[i]);
}

// One decoded frame through the clean pipeline, given the clip-wide crop box (or
// null). Pulled out of processFrames so the windowed importer cleans frame by
// frame through the SAME math — byte-identity is structural, not re-derived.
export function cleanFrame(f, crop, options = {}) {
  const {
    key = DEFAULT_KEY,
    colorKey = null,
    keepAll: useKeepAll = false,
    maxdim = DEFAULT_MAXDIM,
    palette = null,
    matte = null,
  } = options;
  let { data, width, height } = f;
  if (crop) ({ data, width, height } = cropRgba(data, width, height, crop, 0));
  // The full reviewed matte (§5.10) is OPT-IN: only a `matte: { mode: "soft", … }` recipe field takes
  // this branch. With it ABSENT — every existing take, the console tool, a default re-clean — the
  // hard-key path below runs byte-for-byte as before, so nothing already on disk changes.
  if (matte && matte.mode === "soft") {
    data = softClean(data, width, height, matte, colorKey);
  } else {
    // A supplied key colour selects the general Euclidean key; absent, the default magenta path
    // runs byte-for-byte as before, so the console tool and existing takes are untouched.
    data = colorKey ? chromaKeyColor(data, colorKey) : chromaKeyMagenta(data, key);
    data = useKeepAll ? keepAll(data, width, height) : keepLargestComponent(data, width, height);
  }
  // Rim despill BEFORE the downscale: averaging first would smear the cast rim into the outline.
  data = defringe(data, width, height, { key: colorKey ?? MAGENTA });
  const target = fitTo(width, height, maxdim);
  data = premultBoxDownscale(data, width, height, target.width, target.height);
  if (palette) data = snapToPalette(data, palette);
  return { data, width: target.width, height: target.height };
}

// Clear stale f_*.png (and its Godot sidecar) past index `keep` — playback loads
// until the first MISSING index, so a leftover longer sequence would silently
// splice old frames onto the end of the new one. Frames 1..keep are about to be
// rewritten in place, so their `.import` sidecars stay: the sidecar holds the
// UID every scene references, and deleting it re-mints the UID and breaks them
// (I224). keep = 0 clears the whole sequence.
export function clearSequence(outDir, keep = 0) {
  // write-root: outDir is cliWritePath-checked at the CLI entry; the store importer passes its frames dir
  mkdirSync(outDir, { recursive: true });
  for (const name of readdirSync(outDir)) {
    const m = /^f_(\d+)\.png(\.import)?$/i.exec(name);
    // write-root: outDir is cliWritePath-checked at the CLI entry; the store importer passes its frames dir
    if (m && Number(m[1]) > keep) unlinkSync(join(outDir, name));
  }
}

// Write ONE cleaned frame as f_00i.png at a zero-based index. The windowed
// importer writes with a running index so its files land byte-for-byte where a
// whole-clip writeSequence would have put them.
// `assertDest`, when supplied, is called with the computed destination path BEFORE the write — a
// store caller passes a containment check so a generated frame can never land outside its tree. The
// console tool omits it (it writes to an arbitrary `--out`), so its behaviour is unchanged.
export function writeFrameAt(outDir, index, frame, assertDest) {
  const p = join(outDir, `f_${String(index + 1).padStart(3, "0")}.png`);
  if (assertDest) assertDest(p);
  // write-root: outDir is cliWritePath-checked at the CLI entry; the store importer passes its frames dir
  writeFileSync(p, encodePng({ width: frame.width, height: frame.height, data: frame.data }));
  return p;
}

// Write frames as f_001.png … into `outDir`, clearing any stale f_*.png past the new count first.
export function writeSequence(outDir, frames) {
  clearSequence(outDir, frames.length);
  return frames.map((f, i) => writeFrameAt(outDir, i, f));
}

export function parseArgs(argv) {
  const out = { key: { ...DEFAULT_KEY } };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--keep-all") out.keepAll = true;
    else if (a === "--no-autocrop") out.autocrop = false;
    else if (a === "--pingpong") out.pingpong = true;
    else if (a === "--video") out.video = argv[++i];
    else if (a === "--frames") out.frames = argv[++i];
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--fps") out.fps = Number(argv[++i]);
    else if (a === "--maxdim") out.maxdim = Number(argv[++i]);
    else if (a === "--rmin") out.key.rmin = Number(argv[++i]);
    else if (a === "--bmin") out.key.bmin = Number(argv[++i]);
    else if (a === "--gdiff") out.key.gdiff = Number(argv[++i]);
    else if (a === "--palette-ref") out.paletteRef = argv[++i];
    else if (a === "--palette-n") out.paletteN = Number(argv[++i]);
    else if (a === "--trim-first") out.trimFirst = Number(argv[++i]);
    else if (a === "--trim-last") out.trimLast = Number(argv[++i]);
    else if (a === "--check-start") out.checkStart = argv[++i];
    else throw new Error(`unknown flag: ${a}`);
  }
  return out;
}

export function applyTrims(paths, { trimFirst = 0, trimLast = 0 } = {}) {
  const end = trimLast > 0 ? paths.length - trimLast : paths.length;
  return paths.slice(trimFirst, Math.max(trimFirst, end));
}

function usage() {
  console.error(
    "usage: node jen-video-to-frames.mjs (--video <mp4> | --frames <dir>) --out <dir>\n" +
      "  [--fps 12] [--maxdim 260] [--keep-all] [--no-autocrop] [--pingpong]\n" +
      "  [--rmin 130] [--bmin 100] [--gdiff 30] [--palette-ref <png>] [--palette-n 24]\n" +
      "  [--trim-first N] [--trim-last N]\n" +
      "   or: node jen-video-to-frames.mjs --check-start <start.png>  (>= 25% empty margin per side)",
  );
}

// Provenance: ONE `set` record for the written sequence; a registered source clip (matched by sha)
// becomes its parent. Never fails the run — recordArt swallows its own errors, the lookup here too.
function register(root, written, video) {
  if (!root) return;
  let parents = [];
  try {
    const recs = video ? loadIndex(root).bySha.get(probeMedia(resolve(video)).sha256) : null;
    parents = [...new Set((recs ?? []).map((r) => r.artId))];
  } catch {}
  const generator = { tool: "jen-video-to-frames", provider: null, model: null, op: "extract" };
  const cost = { estUsd: 0, actualUsd: null, basis: "free" };
  recordArt(root, { files: written, kind: "set", origin: "derived", generator, parents, cost });
}

export function run(args, { root, preflight = ffmpegPreflight, extract = extractFrames } = {}) {
  // Pre-generation gate on the START image: no frames involved, so it runs alone.
  if (args.checkStart) {
    const r = checkStartImage(resolve(args.checkStart));
    if (!r.ok) throw new Error(`start image ${args.checkStart}: ${r.reason}`);
    console.log(`[V] start image ${args.checkStart}: ${r.reason}`);
    return r;
  }
  if (!args.out) throw new Error("--out is required");
  if (Boolean(args.video) === Boolean(args.frames))
    throw new Error("pass exactly one of --video / --frames");
  let rawDir = args.frames ? resolve(args.frames) : null;
  let tmp = null;
  try {
    if (args.video) {
      const pre = preflight();
      if (!pre.ok) throw new Error(`${pre.reason}. ${pre.hint}`);
      const fps = args.fps ?? 12;
      tmp = makeProjectTempDir("pd-v2f-");
      console.log(`[1] ${pre.bin} extract @ ${fps}fps -> ${tmp}`);
      extract({ video: resolve(args.video), fps, outDir: tmp, preflight: pre });
      rawDir = tmp;
    }
    const paths = applyTrims(listFrames(rawDir), args);
    if (paths.length === 0) throw new Error(`no input frames in ${rawDir}`);
    const palette = args.paletteRef
      ? extractPalette(decodePng(readFileSync(resolve(args.paletteRef))).data, {
          colors: args.paletteN ?? 24,
        })
      : null;
    const matte = args.keepAll ? "keep-all (magenta + border-black)" : "keep_main (largest blob)";
    console.log(`[2] cleaning ${paths.length} frames — matte: ${matte}`);
    if (palette)
      console.log(`[2b] palette: ${palette.length} colors from ${basename(args.paletteRef)}`);
    const cleaned = processFrames(decodeAll(paths), { ...args, palette });
    const written = writeSequence(resolve(args.out), cleaned);
    register(recordRoot(root), written, args.video);
    console.log(`[3] wrote ${written.length} frames -> ${resolve(args.out)}`);
    console.log(
      "    next: pick the loop window — node .playdreams/scripts/jen-frame-picker-publish.mjs",
    );
    return written;
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  withPipelineEvent(
    "jen-video-to-frames",
    () => {
      try {
        const args = parseArgs(process.argv.slice(2));
        // Frames and their record land in the cwd's checkout only (art-write-root.mjs).
        const out = args.out ? cliWritePath(args.out) : args.out;
        run({ ...args, out }, { root: args.out ? cliTarget().root : undefined });
      } catch (e) {
        console.error(`[jen-video-to-frames] ERROR: ${e.message}`);
        usage();
        process.exit(1);
      }
    },
    { untilExit: true },
  );
}
