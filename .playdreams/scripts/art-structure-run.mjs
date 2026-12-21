#!/usr/bin/env node
// art-structure-run — PHASE A of the art stage: derive the reference game's ART
// STRUCTURE from the footage, before looking at any real asset.
//
//   node .playdreams/scripts/art-structure-run.mjs --frames <dir> [--out <json>]
//
// What it produces is NOT a picture and NOT a style. It is, per entity: how many
// distinct art pieces it is composed of, each piece's proportional size, bounds
// and pivot, the layering order, the asset kind, the state variants and whether
// each is separate art or a tint — and, explicitly, what the footage could not
// determine. That last list is the point as much as the measurements: the failure
// this stage defends against is discovering at replacement time that a real tile
// is three layered images while the entity accepts one.
//
// The measurements come from art-entities.mjs; the boxes below are the only
// clip-specific data, and every one of them is a search WINDOW that a measurement
// then refines, never a reported result.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CHANNELS,
  affineFit,
  autocorrPeak,
  columnProfile,
  cropRgb,
  edgeEnergy,
  rowProfile,
  stackStats,
} from "./art-decompose.mjs";
import { invariantMask } from "./art-masks.mjs";
import {
  alignInstances,
  decomposePieces,
  meanLuma,
  silhouetteAgainstPlate,
  temporalPlate,
  tintOrSeparateArt,
} from "./art-entities.mjs";
import { decodePng } from "./png-codec.mjs";

export const CAPTURE = { w: 576, h: 1280 };

// Search windows, in capture pixels, taken from the frozen reference layout. Each
// is deliberately generous: the probe finds the real extent inside it.
export const WINDOWS = {
  trayBand: { x: 100, y: 100, w: 400, h: 175 },
  playArea: { x: 0, y: 307, w: 576, h: 742 },
  bottomBar: { x: 0, y: 1120, w: 576, h: 160 },
  topBar: { x: 0, y: 40, w: 576, h: 90 },
  backdropPatch: { x: 0, y: 260, w: 576, h: 45 },
};

export function parseArgs(argv) {
  const out = { frames: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--frames" || a === "--out") {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} requires a value`);
      out[a.slice(2)] = v;
      i += 1;
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!out.frames) throw new Error("--frames <dir> is required");
  return out;
}

export function loadFrames(dir, { every = 1 } = {}) {
  const files = readdirSync(dir)
    .filter((n) => n.toLowerCase().endsWith(".png"))
    .sort()
    .filter((_, i) => i % every === 0);
  return files.map((n) => ({ name: n, frame: decodePng(readFileSync(join(dir, n))) }));
}

// Bright horizontal runs inside a band: how tray tiles are found without assuming
// how many there are or where they sit.
export function brightRuns(frame, band, { threshold = 150, minRun = 20 } = {}) {
  const counts = [];
  for (let x = band.x; x < band.x + band.w; x += 1) {
    let n = 0;
    for (let y = band.y; y < band.y + band.h; y += 1) {
      const i = (y * frame.width + x) * 4;
      const d = frame.data;
      if (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] > threshold) n += 1;
    }
    counts.push(n);
  }
  const runs = [];
  let start = null;
  for (let i = 0; i <= counts.length; i += 1) {
    const on = i < counts.length && counts[i] > band.h * 0.15;
    if (on && start === null) start = i;
    if (!on && start !== null) {
      if (i - start >= minRun) runs.push({ x: band.x + start, w: i - start });
      start = null;
    }
  }
  return runs;
}

// PROBE 1 — the tray tile. The controlled experiment the whole stage hangs on:
// ONE slot position, MANY different faces passing through it over the clip. What
// stays put across them is a shared piece; what moves is a per-instance piece.
export function probeTile(frames, { window: band = WINDOWS.trayBand } = {}) {
  const plate = temporalPlate(frames.map((f) => f.frame), band);
  const seeds = [];
  for (const { frame } of frames) {
    for (const run of brightRuns(frame, band, { minRun: 30 })) {
      seeds.push({ frame, x: run.x - 4, y: band.y, w: run.w + 8 });
    }
  }
  if (seeds.length < 8) return { decidable: false, reason: `only ${seeds.length} tray instances found` };
  // The crop size is the MODE of the observed run widths, not an assumption.
  const widths = seeds.map((s) => s.w).sort((a, b) => a - b);
  const w = widths[widths.length >> 1];
  const h = band.h - 10;
  const aligned = alignInstances(
    seeds.map((s) => ({ frame: s.frame, x: s.x, y: s.y })),
    { w, h, radius: 6, iterations: 3 },
  );
  // Silhouette from the plate: content bounds and the pivot they imply.
  const best = aligned.points[0];
  const sil = silhouetteAgainstPlate(
    cropRgb(best.frame, { x: best.x, y: best.y, w, h }),
    cropRgb({ width: band.w, height: band.h, channels: 3, data: plate }, {
      x: best.x - band.x,
      y: best.y - band.y,
      w,
      h,
    }),
    { w, h, tol: 20 },
  );
  return {
    decidable: true,
    instances: aligned.stack.count,
    cropSize: { w, h },
    silhouette: sil,
    stack: aligned.stack,
    points: aligned.points,
  };
}

// PROBE 2 — the board's tile pitch, read from its own periodic edge structure.
export function probeBoardPitch(frame, window_ = WINDOWS.playArea) {
  const col = columnProfile(frame, window_);
  const row = rowProfile(frame, window_);
  const d = (p) => Array.from(p.slice(1)).map((v, i) => Math.abs(v - p[i]));
  return {
    columnPitch: autocorrPeak(d(col), { minLag: 60, maxLag: 200 }),
    rowPitch: autocorrPeak(d(row), { minLag: 60, maxLag: 200 }),
  };
}

// An 8x8 luma descriptor, mean-removed and sd-normalized. Pairing every crop with
// every other is quadratic, so the SAME-PICTURE test runs on 64 numbers rather
// than 12k: brightness has already been divided out, so a downsample loses the
// glyph detail but keeps the layout, which is what "same tile" means here.
export function descriptor(crop, w, h, mean, sd, g = 8) {
  const out = new Float32Array(g * g);
  const counts = new Float32Array(g * g);
  for (let y = 0; y < h; y += 1) {
    const gy = Math.min(g - 1, Math.floor((y * g) / h));
    for (let x = 0; x < w; x += 1) {
      const gx = Math.min(g - 1, Math.floor((x * g) / w));
      const i = (y * w + x) * CHANNELS;
      out[gy * g + gx] += 0.299 * crop[i] + 0.587 * crop[i + 1] + 0.114 * crop[i + 2];
      counts[gy * g + gx] += 1;
    }
  }
  for (let i = 0; i < out.length; i += 1) out[i] = (out[i] / counts[i] - mean) / sd;
  return out;
}

// PROBE 3 — is a dimmed instance a TINT of the bright one, or separate art? The
// pairing is temporal and content-matched: the same board cell, two moments, the
// same glyph, different brightness. A pair that fails the content match is thrown
// away rather than fitted.
export function probeDimState(candidates, { minDrop = 0.08, minCorrelation = 0.9, minSd = 12, minMean = 0, topPairs = 40 } = {}) {
  // Normalize each candidate so "same picture" can be tested independently of
  // "same brightness" — that separation IS the experiment.
  const norm = candidates.map((c) => {
    const m = meanLuma(c.crop);
    let v = 0;
    for (let i = 0; i < c.crop.length; i += CHANNELS) {
      v += (0.299 * c.crop[i] + 0.587 * c.crop[i + 1] + 0.114 * c.crop[i + 2] - m) ** 2;
    }
    const sd = Math.sqrt(v / (c.crop.length / CHANNELS));
    return { ...c, mean: m, sd, z: sd > 0 ? descriptor(c.crop, c.w, c.h, m, sd) : null };
  });
  const usable = norm.filter((c) => c.z && c.sd >= minSd && c.mean >= minMean);
  const pairs = [];
  for (let a = 0; a < usable.length; a += 1) {
    for (let b = 0; b < usable.length; b += 1) {
      if (a === b) continue;
      const drop = 1 - usable[b].mean / usable[a].mean;
      if (drop < minDrop) continue;
      let dot = 0;
      let na = 0;
      let nb = 0;
      for (let i = 0; i < usable[a].z.length; i += 1) {
        dot += usable[a].z[i] * usable[b].z[i];
        na += usable[a].z[i] ** 2;
        nb += usable[b].z[i] ** 2;
      }
      const corr = na && nb ? dot / Math.sqrt(na * nb) : 0;
      if (corr < minCorrelation) continue;
      pairs.push({ bright: usable[a], dim: usable[b], corr, drop });
    }
  }
  if (!pairs.length) {
    return { decidable: false, reason: "no content-matched bright/dim pair anywhere in the clip", examined: usable.length };
  }
  pairs.sort((p, q) => q.corr - p.corr);
  const fits = pairs.slice(0, topPairs).map((p) => {
    const all = new Uint8Array(p.bright.crop.length / CHANNELS).fill(1);
    return { ...tintOrSeparateArt(p.bright.crop, p.dim.crop, all, affineFit), corr: p.corr, drop: p.drop };
  });
  const decided = fits.filter((f) => f.decidable);
  const tints = decided.filter((f) => f.mechanism === "tint").length;
  return {
    decidable: decided.length > 0,
    pairsFound: pairs.length,
    fitted: decided.length,
    tintShare: decided.length ? tints / decided.length : 0,
    medianGain: decided.length
      ? decided.map((f) => f.gain).sort((a, b) => a - b)[decided.length >> 1]
      : null,
    medianR2: decided.length
      ? decided.map((f) => f.r2).sort((a, b) => a - b)[decided.length >> 1]
      : null,
    mechanism: decided.length && tints / decided.length >= 0.7 ? "tint" : "separate-art",
    samples: decided.slice(0, 6),
  };
}

// PROBE 4 — a static plate vs what moves on top of it. Used for the bottom bar
// (button art is static; its count badge is not) and for the backdrop.
export function probeStaticVsMoving(frames, box, { noiseFloor = 0 } = {}) {
  const crops = frames.map(({ frame }) => cropRgb(frame, box));
  const stack = stackStats(crops, box.w, box.h);
  const pieces = decomposePieces(stack, { noiseFloor, minVariantFraction: 0.004 });
  const plate = temporalPlate(frames.map((f) => f.frame), box);
  return { box, stack, pieces, plate };
}

// PROBE 5 — is the backdrop one painted asset or a repeating tile? A tiled
// surface correlates with itself at a lag well short of the region; a single
// painted backdrop does not.
export function probeBackdrop(frame, patch = WINDOWS.backdropPatch) {
  const col = columnProfile(frame, patch);
  const row = rowProfile(frame, { x: patch.x, y: 0, w: 40, h: CAPTURE.h });
  return {
    horizontalRepeat: autocorrPeak(Array.from(col), { minLag: 16, maxLag: 260 }),
    verticalRepeat: autocorrPeak(Array.from(row), { minLag: 16, maxLag: 500 }),
    textureEnergy: edgeEnergy(col),
    gradientRange: Math.max(...row) - Math.min(...row),
  };
}

// The measured noise floor of the capture: the spread of a region the game never
// touches. Everything below it is compression, not art.
export function probeNoiseFloor(frames, box) {
  const crops = frames.map(({ frame }) => cropRgb(frame, box));
  const { spread } = stackStats(crops, box.w, box.h);
  const sorted = Array.from(spread).sort((a, b) => a - b);
  return {
    box,
    p50: sorted[sorted.length >> 1],
    p90: sorted[Math.floor(sorted.length * 0.9)],
    p99: sorted[Math.floor(sorted.length * 0.99)],
  };
}

export function sha256OfDir(dir) {
  const h = createHash("sha256");
  for (const n of readdirSync(dir).sort()) h.update(n);
  return h.digest("hex");
}

export function writeJson(path, doc) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
}

export { existsSync, invariantMask };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const frames = loadFrames(args.frames);
  process.stdout.write(`loaded ${frames.length} frames\n`);
  const out = args.out ?? ".playdreams/var/reference/art-work/measurements.json";
  writeJson(out, { frames: frames.length, framesSha256: sha256OfDir(args.frames) });
  process.stdout.write(`wrote ${out}\n`);
}
