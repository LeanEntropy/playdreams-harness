#!/usr/bin/env node
// Screen sweep over a raw rgb24 frame stack (every frame, native rate).
// Emits per-frame signatures, frame-to-frame change, and medoid clusters.
//
//   node clip2-sweep.mjs --raw <file> --w 72 --h 128 --fps 30 --out <json> [--join 14]
//
// Pure Node, no deps. Deliberately reads the stack in row-blocks so a 128 MB
// file never lands in one Buffer twice.

import "./lib/script-run.mjs";
import { closeSync, openSync, readSync, statSync, writeFileSync } from "node:fs";

export function parseArgs(argv) {
  const out = { w: 72, h: 128, fps: 30, join: 14, grid: 8 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) throw new Error(`flag --${key} needs a value`);
    if (["w", "h", "fps", "join", "grid"].includes(key)) out[key] = Number(val);
    else if (["raw", "out"].includes(key)) out[key] = val;
    else throw new Error(`unknown flag --${key}`);
    i += 1;
  }
  if (!out.raw) throw new Error("--raw is required");
  return out;
}

// Mean-RGB signature over a gridN x (gridN*h/w) cell grid, plus whole-frame mean.
export function signature(px, w, h, gridX, gridY) {
  const sig = new Float64Array(gridX * gridY * 3);
  const counts = new Int32Array(gridX * gridY);
  for (let y = 0; y < h; y += 1) {
    const gy = Math.min(gridY - 1, Math.floor((y * gridY) / h));
    for (let x = 0; x < w; x += 1) {
      const gx = Math.min(gridX - 1, Math.floor((x * gridX) / w));
      const c = gy * gridX + gx;
      const p = (y * w + x) * 3;
      sig[c * 3] += px[p];
      sig[c * 3 + 1] += px[p + 1];
      sig[c * 3 + 2] += px[p + 2];
      counts[c] += 1;
    }
  }
  for (let c = 0; c < counts.length; c += 1) {
    sig[c * 3] /= counts[c];
    sig[c * 3 + 1] /= counts[c];
    sig[c * 3 + 2] /= counts[c];
  }
  return sig;
}

export function dist(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return Math.sqrt(s / (a.length / 3));
}

export function lumaStats(px) {
  let min = 255;
  let max = 0;
  let sum = 0;
  const n = px.length / 3;
  for (let i = 0; i < px.length; i += 3) {
    const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    if (l < min) min = l;
    if (l > max) max = l;
    sum += l;
  }
  return {
    min: +min.toFixed(2),
    max: +max.toFixed(2),
    mean: +(sum / n).toFixed(2),
    spread: +(max - min).toFixed(2),
  };
}

// Greedy medoid clustering: a frame joins the first cluster within `join`.
export function cluster(sigs, join) {
  const clusters = [];
  const assign = new Int32Array(sigs.length);
  for (let i = 0; i < sigs.length; i += 1) {
    let best = -1;
    let bestD = Infinity;
    for (let c = 0; c < clusters.length; c += 1) {
      const d = dist(sigs[i], clusters[c].medoid);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best >= 0 && bestD <= join) {
      clusters[best].members.push(i);
      assign[i] = best;
    } else {
      clusters.push({ medoid: sigs[i], medoidFrame: i, members: [i] });
      assign[i] = clusters.length - 1;
    }
  }
  return { clusters, assign, worstFit: 0 };
}

export function runsOf(assign) {
  const runs = [];
  let start = 0;
  for (let i = 1; i <= assign.length; i += 1) {
    if (i === assign.length || assign[i] !== assign[start]) {
      runs.push({ cluster: assign[start], from: start, to: i - 1, len: i - start });
      start = i;
    }
  }
  return runs;
}

export function main(argv) {
  const args = parseArgs(argv);
  const frameBytes = args.w * args.h * 3;
  const size = statSync(args.raw).size;
  const nFrames = size / frameBytes;
  if (!Number.isInteger(nFrames))
    throw new Error(`raw size ${size} is not a whole number of ${frameBytes}-byte frames`);

  const fd = openSync(args.raw, "r");
  const buf = Buffer.allocUnsafe(frameBytes);
  const gridX = args.grid;
  const gridY = Math.round((args.grid * args.h) / args.w);
  const sigs = [];
  const luma = [];
  const change = [0];
  let prev = null;
  for (let f = 0; f < nFrames; f += 1) {
    readSync(fd, buf, 0, frameBytes, f * frameBytes);
    const sig = signature(buf, args.w, args.h, gridX, gridY);
    sigs.push(sig);
    luma.push(lumaStats(buf));
    if (prev) change.push(+dist(sig, prev).toFixed(3));
    prev = sig;
  }
  closeSync(fd);

  const { clusters, assign } = cluster(sigs, args.join);
  const runs = runsOf(assign);
  const result = {
    schemaVersion: 1,
    source: args.raw,
    frames: nFrames,
    fps: args.fps,
    sweptEveryFrame: true,
    grid: `${gridX}x${gridY}`,
    joinDistance: args.join,
    clusters: clusters.map((c, i) => ({
      id: i,
      medoidFrame: c.medoidFrame,
      medoidTimeS: +(c.medoidFrame / args.fps).toFixed(3),
      frames: c.members.length,
      durationS: +(c.members.length / args.fps).toFixed(3),
      firstFrame: c.members[0],
      firstTimeS: +(c.members[0] / args.fps).toFixed(3),
    })),
    runs: runs.map((r) => ({
      ...r,
      fromS: +(r.from / args.fps).toFixed(3),
      toS: +(r.to / args.fps).toFixed(3),
    })),
    change,
    luma,
  };
  if (args.out) writeFileSync(args.out, JSON.stringify(result, null, 2));
  return result;
}

import { pathToFileURL } from "node:url";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const r = main(process.argv.slice(2));
    console.log(`frames=${r.frames} clusters=${r.clusters.length} runs=${r.runs.length}`);
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
