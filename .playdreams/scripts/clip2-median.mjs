#!/usr/bin/env node
// Per-pixel temporal median across a set of raw rgb24 frames of identical size.
// Used to composite a settled screen plate while dropping transients (a moving
// cursor, falling confetti) that occupy any given pixel in a minority of frames.
//
//   node clip2-median.mjs --w 720 --h 1280 --out plate.rgb a.rgb b.rgb c.rgb ...
//
// Streams one scanline band at a time so N frames never all sit in memory.

import "./lib/script-run.mjs";
import { closeSync, openSync, readSync, statSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function parseArgs(argv) {
  const out = { w: 720, h: 1280, band: 64, inputs: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out.inputs.push(a);
      continue;
    }
    const key = a.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) throw new Error(`flag --${key} needs a value`);
    if (["w", "h", "band"].includes(key)) out[key] = Number(val);
    else if (key === "out") out.out = val;
    else throw new Error(`unknown flag --${key}`);
    i += 1;
  }
  if (out.inputs.length === 0) throw new Error("at least one input frame is required");
  return out;
}

export function medianOf(values) {
  values.sort((a, b) => a - b);
  const m = values.length >> 1;
  return values.length % 2 ? values[m] : Math.round((values[m - 1] + values[m]) / 2);
}

export function medianFrames(paths, w, h, bandRows = 64) {
  const frameBytes = w * h * 3;
  for (const p of paths) {
    const s = statSync(p).size;
    if (s !== frameBytes) throw new Error(`${p} is ${s} bytes, expected ${frameBytes}`);
  }
  const fds = paths.map((p) => openSync(p, "r"));
  const out = Buffer.allocUnsafe(frameBytes);
  const rowBytes = w * 3;
  try {
    for (let y0 = 0; y0 < h; y0 += bandRows) {
      const rows = Math.min(bandRows, h - y0);
      const bytes = rows * rowBytes;
      const bufs = fds.map((fd) => {
        const b = Buffer.allocUnsafe(bytes);
        readSync(fd, b, 0, bytes, y0 * rowBytes);
        return b;
      });
      const scratch = new Array(bufs.length);
      for (let i = 0; i < bytes; i += 1) {
        for (let k = 0; k < bufs.length; k += 1) scratch[k] = bufs[k][i];
        out[y0 * rowBytes + i] = medianOf(scratch.slice());
      }
    }
  } finally {
    for (const fd of fds) closeSync(fd);
  }
  return out;
}

export function main(argv) {
  const args = parseArgs(argv);
  const px = medianFrames(args.inputs, args.w, args.h, args.band);
  if (args.out) writeFileSync(args.out, px);
  return { bytes: px.length, frames: args.inputs.length, w: args.w, h: args.h };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const r = main(process.argv.slice(2));
    console.log(`median of ${r.frames} frames -> ${r.bytes} bytes (${r.w}x${r.h})`);
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
