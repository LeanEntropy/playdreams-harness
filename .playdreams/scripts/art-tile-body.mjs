#!/usr/bin/env node
// Draw the tile body — the blank cream slab a face symbol is stamped onto.
//
//   node .playdreams/scripts/art-tile-body.mjs --size 113x137 --out assets/greybox/tile-body.png
//   node .playdreams/scripts/art-tile-body.mjs --size 113x137 --ramp 4 --edge 2 --radius 6 --out o.png
//
// WHY THIS IS A COMMITTED SCRIPT. The body that shipped was drawn once, by hand, and its geometry
// existed only inside the PNG: a 112x136 canvas whose cream face was 106x121, so every tile sat in
// its cell with a 6 px horizontal and a 15 px VERTICAL gap. The reference's gap is about 2 px. That
// was invisible to review because nothing recorded what the numbers were supposed to be. Now they
// are flags with measured defaults and a test.
//
// THE BEVEL IS ASYMMETRIC, AND THAT IS MEASURED, NOT STYLED. Scanned on clip 2 f90 (native rate,
// 30 fps) at the tile edges:
//   top edge    (x=60, y=340): cream at full strength IMMEDIATELY — 251,251,246. No highlight band.
//   left edge   (y=420, x=20): the same — 251,251,248. No bevel.
//   seam down   (x=40, y=470..478): cream, a 6 px ramp to ~157,177,163, a 1-2 px dark green line,
//               then the next tile's cream. Two abutting tiles share that band.
//   seam across (y=360, x=126..134): the same shape, ramp then 60,111,64 then cream.
//   outer bottom(x=40, y=608..617): ramp, then a 5 px BRIGHT green side — 27,130,25 — then backdrop.
// So the tile is lit from the top-left: no edge treatment there, and its whole 3D side sits at the
// bottom and right. Drawing a symmetric border, or a 10 px skirt under the face, is what shrank the
// cream face inside its cell.

import "./lib/script-run.mjs";
import { writeFileSync } from "node:fs";
import { encodePng } from "./png-codec.mjs";

// Measured off clip 2 f90. Cream is the face's own interior; EDGE is the tile's lit green side,
// sampled where the cluster's bottom row meets the backdrop and nothing shadows it.
export const CREAM = [249, 246, 240];
export const EDGE = [27, 130, 25];
// The ramp's far end, where the shading meets the edge line.
export const RAMP_END = [158, 166, 168];

export const DEFAULTS = { ramp: 4, edge: 2, radius: 6 };

const lerp = (a, b, t) => Math.round(a + (b - a) * t);

// Rounded-rectangle coverage at a pixel centre, 0..1, sampled 4x4 for the corners.
function coverage(x, y, w, h, r) {
  let hit = 0;
  for (let sy = 0; sy < 4; sy++)
    for (let sx = 0; sx < 4; sx++) {
      const px = x + (sx + 0.5) / 4,
        py = y + (sy + 0.5) / 4;
      if (px < 0 || py < 0 || px > w || py > h) continue;
      const cx = Math.min(Math.max(px, r), w - r);
      const cy = Math.min(Math.max(py, r), h - r);
      const dx = px - cx,
        dy = py - cy;
      if (dx * dx + dy * dy <= r * r) hit++;
    }
  return hit / 16;
}

export function drawBody(
  w,
  h,
  { ramp = DEFAULTS.ramp, edge = DEFAULTS.edge, radius = DEFAULTS.radius, rgb = CREAM } = {},
) {
  const fill = rgb;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const cov = coverage(x, y, w, h, radius);
      if (cov <= 0) continue;
      // Distance INTO the tile from the two shaded sides only. The lit sides get nothing.
      const fromRight = w - 1 - x;
      const fromBottom = h - 1 - y;
      const d = Math.min(fromRight, fromBottom);
      let rgb;
      if (d < edge) {
        rgb = EDGE;
      } else if (d < edge + ramp) {
        // Ramp from the face toward the edge: nearest the edge is darkest.
        const t = (edge + ramp - d) / ramp;
        rgb = [
          lerp(fill[0], RAMP_END[0], t),
          lerp(fill[1], RAMP_END[1], t),
          lerp(fill[2], RAMP_END[2], t),
        ];
      } else {
        rgb = fill;
      }
      const o = (y * w + x) * 4;
      data[o] = rgb[0];
      data[o + 1] = rgb[1];
      data[o + 2] = rgb[2];
      data[o + 3] = Math.round(cov * 255);
    }
  return { width: w, height: h, data };
}

export function parseSize(text) {
  const m = /^(\d+)x(\d+)$/.exec(String(text).trim());
  if (!m) throw new Error(`--size wants WxH, got "${text}"`);
  const w = Number(m[1]),
    h = Number(m[2]);
  if (w < 8 || h < 8) throw new Error(`--size ${text} is too small to carry a bevel`);
  return [w, h];
}

function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const key = a.slice(2);
    if (!["size", "out", "ramp", "edge", "radius", "rgb"].includes(key))
      throw new Error(`unknown flag ${a}`);
    const value = argv[++i];
    if (value === undefined) throw new Error(`${a} needs a value`);
    args[key] = value;
  }
  for (const need of ["size", "out"]) if (!args[need]) throw new Error(`--${need} is required`);
  const [w, h] = parseSize(args.size);
  const opts = {
    ramp: args.ramp === undefined ? DEFAULTS.ramp : Number(args.ramp),
    edge: args.edge === undefined ? DEFAULTS.edge : Number(args.edge),
    radius: args.radius === undefined ? DEFAULTS.radius : Number(args.radius),
  };
  // --rgb draws the same shape in another colour. The badge disc is this shape with the bevel
  // turned off: a flat circle. Keeping it here beats a second script that draws a filled shape.
  const fillRgb = args.rgb === undefined ? CREAM : args.rgb.split(",").map((n) => Number(n.trim()));
  if (fillRgb.length !== 3 || fillRgb.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`--rgb wants three 0-255 integers, got "${args.rgb}"`);
  }
  for (const [k, v] of Object.entries(opts)) {
    if (!Number.isInteger(v) || v < 0)
      throw new Error(`--${k} wants a non-negative integer, got "${v}"`);
  }
  const img = drawBody(w, h, { ...opts, rgb: fillRgb });
  writeFileSync(args.out, encodePng(img));
  // Report the FACE's own extent — the number the shipped tile body got wrong. "Face" means the
  // fill area, so it is measured against whatever colour was drawn rather than against cream.
  let x0 = w,
    x1 = -1,
    y0 = h,
    y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (img.data[o + 3] < 128) continue;
      const isFill =
        img.data[o] === fillRgb[0] &&
        img.data[o + 1] === fillRgb[1] &&
        img.data[o + 2] === fillRgb[2];
      if (!isFill) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  console.log(`wrote ${args.out}  ${w}x${h}`);
  console.log(
    `  ramp ${opts.ramp} edge ${opts.edge} radius ${opts.radius} fill rgb(${fillRgb.join(",")})` +
      ` — face ${x1 - x0 + 1}x${y1 - y0 + 1} (${((x1 - x0 + 1) / w).toFixed(3)} x ${((y1 - y0 + 1) / h).toFixed(3)} of the cell)`,
  );
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("/art-tile-body.mjs")) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`art-tile-body: ${err.message}`);
    process.exit(1);
  }
}
