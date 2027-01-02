#!/usr/bin/env node
// Derive a second colourway of an existing digit strip.
//
//   node .playdreams/scripts/art-digit-recolour.mjs --in <strip.png> --rgb 143,197,138 --out <mint.png>
//   node .playdreams/scripts/art-digit-recolour.mjs --in <strip.png> --rgb r,g,b --keep-outline --out <o.png>
//
// WHY RECOLOUR RATHER THAN RE-RASTERISE. A HUD that shows the same numerals in two colours must
// show the SAME numerals: identical glyph shapes, identical cell metrics, identical baseline. Going
// back to the font for the second colourway reintroduces every way those can drift — a different
// font resolution, a different hinting pass, a different padding — for no gain. Recolouring the
// shipped strip makes the two atlases the same art by construction, and the digit strip's consumer
// slices both by the same cell width.
//
// FLAT FILL IS THE DEFAULT, AND IT IS MEASURED. The reference's gold score carries a dark outline;
// its mint side readouts do not — they are a flat fill anti-aliased straight into the backdrop
// (measured on clip 1 f_0104, native rate: the mint glyph has no dark ring at any zoom). So the
// default drops the outline into coverage rather than recolouring it, and `--keep-outline` exists
// for the case where the target colourway does have one.
//
// HOW THE OUTLINE BECOMES COVERAGE. Each pixel's luminance is read as ink coverage against the
// strip's own brightest fill: a full-fill pixel is 1.0, a dark outline pixel is a low fraction, and
// the result multiplies the source alpha. The outline therefore survives as the soft edge it
// visually is, instead of as a ring in the wrong hue. Deterministic, no resample, no blur.

import "./lib/script-run.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { decodePng, encodePng } from "./png-codec.mjs";

const LUM = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

// Coverage floor. Below this the pixel is treated as fully transparent rather than as a very faint
// tint, so the strip does not carry a rectangular haze where the source's outline was.
export const COVERAGE_FLOOR = 0.06;

// Recolour one decoded image. Returns a new {width,height,data}.
export function recolour(img, rgb, { keepOutline = false } = {}) {
  const { width, height, data } = img;
  let peak = 1;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const l = LUM(data[i], data[i + 1], data[i + 2]);
    if (l > peak) peak = l;
  }
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 0) continue;
    const l = LUM(data[i], data[i + 1], data[i + 2]);
    if (keepOutline) {
      // Preserve the source's own light/dark structure, restated in the target hue.
      const k = Math.min(1, l / peak);
      out[i] = Math.round(rgb[0] * k);
      out[i + 1] = Math.round(rgb[1] * k);
      out[i + 2] = Math.round(rgb[2] * k);
      out[i + 3] = a;
      continue;
    }
    const cover = Math.min(1, l / peak);
    if (cover < COVERAGE_FLOOR) continue;
    out[i] = rgb[0];
    out[i + 1] = rgb[1];
    out[i + 2] = rgb[2];
    out[i + 3] = Math.round(a * cover);
  }
  return { width, height, data: out };
}

export function parseRgb(text) {
  const parts = String(text)
    .split(",")
    .map((n) => Number(n.trim()));
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`--rgb wants three 0-255 integers, got "${text}"`);
  }
  return parts;
}

function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--keep-outline") {
      args.keepOutline = true;
      continue;
    }
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const key = a.slice(2);
    if (!["in", "rgb", "out"].includes(key)) throw new Error(`unknown flag ${a}`);
    const value = argv[++i];
    if (value === undefined) throw new Error(`${a} needs a value`);
    args[key] = value;
  }
  for (const need of ["in", "rgb", "out"]) {
    if (!args[need]) throw new Error(`--${need} is required`);
  }
  const img = decodePng(readFileSync(args.in));
  const rgb = parseRgb(args.rgb);
  const outImg = recolour(img, rgb, { keepOutline: Boolean(args.keepOutline) });
  writeFileSync(args.out, encodePng(outImg));
  let ink = 0;
  for (let i = 3; i < outImg.data.length; i += 4) if (outImg.data[i] >= 128) ink++;
  console.log(`wrote ${args.out}  ${outImg.width}x${outImg.height}`);
  console.log(
    `  recoloured to rgb(${rgb.join(",")})${args.keepOutline ? " (outline kept)" : " (flat fill)"}` +
      ` — ${ink} px at alpha >= 128, from ${args.in}`,
  );
}

if (process.argv[1]?.endsWith("art-digit-recolour.mjs")) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`art-digit-recolour: ${err.message}`);
    process.exit(1);
  }
}
