#!/usr/bin/env node
// art-screen-sweep — find every DISTINCT full-screen state in a recording, including
// the ones too short for a slow frame dump to see.
//
// A 1 fps dump cannot report a splash or loading screen as absent, because a 1 fps
// dump could not have caught one: they routinely last well under a second. So the
// sweep runs at the video's NATIVE frame rate — the ceiling, above which there is
// nothing left to miss — and "absent" then means absent, not missed.
//
// Full-resolution frames are never needed to tell one SCREEN from another; a 72x160
// thumbnail already separates a title card from gameplay from a modal dimmer. So the
// sweep works over a downscaled raw cache (megabytes, not gigabytes), clusters the
// frames, and only then pulls full-resolution stills for the handful of cluster
// representatives a human actually looks at.
//
// Clustering is deliberately blunt: online, single-pass, nearest-centroid with a
// distance floor. Gameplay drifts continuously as tiles move, so it will split into
// several clusters — that is the correct failure direction. Over-splitting costs one
// extra representative to eyeball; under-splitting silently swallows the one-second
// screen the whole sweep exists to find.
import "./lib/script-run.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const SWEEP_DEFAULTS = {
  grid: 8, // thumbnail pixels per feature block
  joinDistance: 14, // mean abs channel distance below which a frame joins a cluster
};

// Mean RGB per grid block: small enough to compare 4000 frames pairwise-ish, coarse
// enough that a moving tile does not read as a different screen.
export function blockFeature(frame, width, height, grid) {
  const bw = Math.ceil(width / grid);
  const bh = Math.ceil(height / grid);
  const sum = new Float64Array(bw * bh * 3);
  const n = new Float64Array(bw * bh);
  for (let y = 0; y < height; y++) {
    const by = (y / grid) | 0;
    for (let x = 0; x < width; x++) {
      const b = by * bw + ((x / grid) | 0);
      const o = (y * width + x) * 3;
      sum[b * 3] += frame[o];
      sum[b * 3 + 1] += frame[o + 1];
      sum[b * 3 + 2] += frame[o + 2];
      n[b] += 1;
    }
  }
  const f = new Float64Array(bw * bh * 3);
  for (let b = 0; b < bw * bh; b++) {
    for (let c = 0; c < 3; c++) f[b * 3 + c] = sum[b * 3 + c] / n[b];
  }
  return f;
}

// Mean absolute difference over every channel of every block.
export function featureDistance(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

export function meanLuma(f) {
  let s = 0;
  for (let i = 0; i < f.length; i += 3) s += 0.299 * f[i] + 0.587 * f[i + 1] + 0.114 * f[i + 2];
  return (s / (f.length / 3)) || 0;
}

// Online nearest-centroid clustering. Each frame joins the closest cluster within
// `joinDistance`, otherwise opens a new one. Centroids are running means, so a
// cluster tracks slow drift without letting a genuinely new screen merge into it.
export function clusterFrames(features, joinDistance) {
  const clusters = [];
  const assign = new Int32Array(features.length).fill(-1);
  for (let i = 0; i < features.length; i++) {
    let best = -1;
    let bestD = Infinity;
    for (let c = 0; c < clusters.length; c++) {
      const d = featureDistance(features[i], clusters[c].centroid);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best < 0 || bestD > joinDistance) {
      clusters.push({ centroid: Float64Array.from(features[i]), members: [i] });
      assign[i] = clusters.length - 1;
      continue;
    }
    const cl = clusters[best];
    cl.members.push(i);
    const k = cl.members.length;
    for (let j = 0; j < cl.centroid.length; j++) {
      cl.centroid[j] += (features[i][j] - cl.centroid[j]) / k;
    }
    assign[i] = best;
  }
  return { clusters, assign };
}

// Contiguous frame runs of one cluster. A state that appears three times gives three
// runs, and a run one frame long is exactly the short-lived screen being hunted.
export function runsOf(assign) {
  const runs = [];
  let cur = null;
  for (let i = 0; i < assign.length; i++) {
    if (cur && assign[i] === cur.cluster) {
      cur.end = i;
      continue;
    }
    if (cur) runs.push(cur);
    cur = { cluster: assign[i], start: i, end: i };
  }
  if (cur) runs.push(cur);
  return runs.map((r) => ({ ...r, frames: r.end - r.start + 1 }));
}

// One report row per cluster: when it appears, for how long, how bright it is, and
// which single frame to pull at full resolution to look at it.
export function summarize(clusters, assign, fps) {
  const runs = runsOf(assign);
  return clusters
    .map((cl, id) => {
      const mine = runs.filter((r) => r.cluster === id);
      const frames = cl.members.length;
      const longest = mine.reduce((a, b) => (b.frames > a.frames ? b : a), mine[0]);
      return {
        id,
        frames,
        durationS: +(frames / fps).toFixed(3),
        appearances: mine.length,
        longestRunS: +(longest.frames / fps).toFixed(3),
        firstSeenS: +(mine[0].start / fps).toFixed(3),
        meanLuma: +meanLuma(cl.centroid).toFixed(2),
        representativeFrame: longest.start + ((longest.frames / 2) | 0),
        windowsS: mine.map((r) => [+(r.start / fps).toFixed(2), +((r.end + 1) / fps).toFixed(2)]),
      };
    })
    .sort((a, b) => a.firstSeenS - b.firstSeenS);
}

export function parseArgs(argv) {
  const out = { grid: SWEEP_DEFAULTS.grid, join: SWEEP_DEFAULTS.joinDistance };
  const known = ["raw", "width", "height", "fps", "grid", "join", "out"];
  const num = new Set(["width", "height", "fps", "grid", "join"]);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2);
    if (!known.includes(k)) throw new Error(`unknown flag --${k}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`--${k} needs a value`);
    i += 1;
    out[k] = num.has(k) ? Number(v) : v;
  }
  for (const k of ["raw", "width", "height", "fps", "out"]) {
    if (out[k] === undefined) throw new Error(`need --${k}`);
  }
  return out;
}

export function run(argv) {
  const args = parseArgs(argv);
  const buf = readFileSync(resolve(args.raw));
  const frameBytes = args.width * args.height * 3;
  if (buf.length % frameBytes !== 0) {
    throw new Error(`raw size ${buf.length} is not a whole number of ${frameBytes}-byte frames`);
  }
  const count = buf.length / frameBytes;
  const features = [];
  for (let i = 0; i < count; i++) {
    const f = new Uint8Array(buf.buffer, buf.byteOffset + i * frameBytes, frameBytes);
    features.push(blockFeature(f, args.width, args.height, args.grid));
  }
  const { clusters, assign } = clusterFrames(features, args.join);
  const report = {
    schemaVersion: 1,
    raw: args.raw,
    thumbSize: { width: args.width, height: args.height },
    sweptFps: args.fps,
    framesSwept: count,
    durationS: +(count / args.fps).toFixed(3),
    grid: args.grid,
    joinDistance: args.join,
    clusterCount: clusters.length,
    clusters: summarize(clusters, assign, args.fps),
  };
  writeFileSync(resolve(args.out), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(
    `swept ${count} frames @ ${args.fps}fps -> ${clusters.length} clusters\n${args.out}\n`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`art-screen-sweep: ${err.message}\n`);
    process.exitCode = 1;
  }
}
