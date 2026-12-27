#!/usr/bin/env node
// Measure element boxes in a single raw rgb24 frame by colour class, so layout
// numbers come from pixels rather than from eyeballing a screenshot.
//
//   node clip2-measure.mjs --raw f.rgb --w 720 --h 1280 --class tileWhite --minArea 400
//
// Emits connected-component bounding boxes as JSON. Pure Node, no deps.

import "./lib/script-run.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const CLASSES = {
  // near-white tile faces
  tileWhite: (r, g, b) => r > 225 && g > 220 && b > 205,
  // warm orange HUD / powerup discs
  discOrange: (r, g, b) => r > 130 && r < 235 && g > 60 && g < 165 && b < 95 && r - b > 70,
  // saturated red count badges
  badgeRed: (r, g, b) => r > 165 && g < 95 && b < 80 && r - g > 90,
  // the popup's bright mint buttons
  buttonMint: (r, g, b) => g > 165 && g - r > 55 && g - b > 55,
  // any pixel clearly brighter than the dark green backdrop
  nonBackdrop: (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b > 110,
};

export function parseArgs(argv) {
  const out = { w: 720, h: 1280, minArea: 300, class: "tileWhite" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) throw new Error(`flag --${key} needs a value`);
    if (["w", "h", "minArea"].includes(key)) out[key] = Number(val);
    else if (["raw", "out", "class"].includes(key)) out[key] = val;
    else throw new Error(`unknown flag --${key}`);
    i += 1;
  }
  if (!out.raw) throw new Error("--raw is required");
  if (!CLASSES[out.class])
    throw new Error(`unknown class ${out.class}; known: ${Object.keys(CLASSES).join(",")}`);
  return out;
}

export function mask(px, w, h, pred) {
  const m = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < w * h; i += 1, p += 3) {
    if (pred(px[p], px[p + 1], px[p + 2])) m[i] = 1;
  }
  return m;
}

// Iterative 4-connected flood fill; returns boxes sorted top-to-bottom then left-to-right.
export function components(m, w, h, minArea) {
  const seen = new Uint8Array(w * h);
  const boxes = [];
  const stack = new Int32Array(w * h);
  for (let start = 0; start < w * h; start += 1) {
    if (!m[start] || seen[start]) continue;
    let sp = 1;
    stack[sp] = start;
    seen[start] = 1;
    let minX = w;
    let maxX = -1;
    let minY = h;
    let maxY = -1;
    let area = 0;
    while (sp > 0) {
      const i = stack[sp];
      sp -= 1;
      const x = i % w;
      const y = (i - x) / w;
      area += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && m[i - 1] && !seen[i - 1]) {
        seen[i - 1] = 1;
        sp += 1;
        stack[sp] = i - 1;
      }
      if (x < w - 1 && m[i + 1] && !seen[i + 1]) {
        seen[i + 1] = 1;
        sp += 1;
        stack[sp] = i + 1;
      }
      if (y > 0 && m[i - w] && !seen[i - w]) {
        seen[i - w] = 1;
        sp += 1;
        stack[sp] = i - w;
      }
      if (y < h - 1 && m[i + w] && !seen[i + w]) {
        seen[i + w] = 1;
        sp += 1;
        stack[sp] = i + w;
      }
    }
    if (area >= minArea)
      boxes.push({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, area });
  }
  boxes.sort((a, b) => a.y - b.y || a.x - b.x);
  return boxes;
}

// Per-row and per-column mask density — cheap way to find bands and gutters.
export function profiles(m, w, h) {
  const rows = new Int32Array(h);
  const cols = new Int32Array(w);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (m[y * w + x]) {
        rows[y] += 1;
        cols[x] += 1;
      }
    }
  }
  return { rows: Array.from(rows), cols: Array.from(cols) };
}

export function main(argv) {
  const args = parseArgs(argv);
  const px = readFileSync(args.raw);
  const expect = args.w * args.h * 3;
  if (px.length !== expect)
    throw new Error(`raw is ${px.length} bytes, expected ${expect} for ${args.w}x${args.h}`);
  const m = mask(px, args.w, args.h, CLASSES[args.class]);
  const boxes = components(m, args.w, args.h, args.minArea);
  const prof = profiles(m, args.w, args.h);
  const result = {
    raw: args.raw,
    size: { w: args.w, h: args.h },
    class: args.class,
    minArea: args.minArea,
    boxCount: boxes.length,
    boxes,
    profiles: prof,
  };
  if (args.out) writeFileSync(args.out, JSON.stringify(result, null, 2));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const r = main(process.argv.slice(2));
    for (const b of r.boxes) console.log(`x=${b.x} y=${b.y} w=${b.w} h=${b.h} area=${b.area}`);
    console.log(`# ${r.boxCount} boxes of class ${r.class}`);
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
