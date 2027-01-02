#!/usr/bin/env node
// Replace ONE region of an existing face asset with a keyed crop from a reference frame.
//
//   node .playdreams/scripts/art-glyph-patch.mjs --face f.png --frame src.png \
//        --from 482,347,22,19 --to 10,7 --clear 0,0,44,44 --out f.png
//
// WHY A PATCH RATHER THAN A RE-EXTRACTION. A face can be right in every part but one. The 冬4 tile
// carried a correct pine sprig and a correct numeral with a DRAWN character that did not read as 冬
// at all — and the one frame where that character is unoccluded is a frame where the sprig is
// covered by a cap, so no single crop yields the whole face. Re-running the extractor would trade a
// good sprig for a good character. This replaces only the part that is wrong, and the provenance
// then records the face honestly as a composite: one region rung 1, the rest rung 2.
//
// THE KEY IS THE SAME IDEA AS art-face-key.mjs, SCOPED TO A RECTANGLE. Coverage is read from
// luminance against the crop's own plate (its brightest decile) and its own ink core (darkest
// decile), and the ink colour is unmixed out of the plate rather than sampled raw — a partially
// covered pixel is mostly plate, and copying it verbatim is what produces a washed halo.
//
// --clear IS SEPARATE FROM --to ON PURPOSE. The region being replaced is usually bigger than what
// replaces it, and leaving the old marks under a smaller new glyph is the failure this exists to
// avoid. The clear rect is declared, not inferred.

import "./lib/script-run.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { decodePng, encodePng } from "./png-codec.mjs";

const LUM = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

// Below this coverage a pixel is plate, not glyph. Keeps a rectangular haze off the patch.
export const ALPHA_FLOOR = 0.08;
// Percentile bands the plate and the ink core are read from.
export const PLATE_PCT = 0.9;
export const INK_PCT = 0.05;
// Minimum luma between the crop's plate and its ink for the key to mean anything.
export const MIN_SPAN = 20;

function band(values, lo, hi) {
  const sorted = [...values].sort((a, b) => a.l - b.l);
  const from = Math.max(0, Math.floor(sorted.length * lo));
  const to = Math.min(sorted.length, Math.max(from + 1, Math.ceil(sorted.length * hi)));
  const slice = sorted.slice(from, to);
  const n = slice.length;
  return [
    Math.round(slice.reduce((a, c) => a + c.r, 0) / n),
    Math.round(slice.reduce((a, c) => a + c.g, 0) / n),
    Math.round(slice.reduce((a, c) => a + c.b, 0) / n),
  ];
}

// Key a rectangle of `frame` into an RGBA image of glyph-only pixels.
export function keyRegion(frame, x, y, w, h) {
  const px = [];
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const o = ((y + j) * frame.width + (x + i)) * 4;
      const c = { r: frame.data[o], g: frame.data[o + 1], b: frame.data[o + 2] };
      px.push({ ...c, l: LUM(c.r, c.g, c.b) });
    }
  const plate = band(px, PLATE_PCT, 1);
  const ink = band(px, 0, INK_PCT);
  const plateL = LUM(...plate);
  const inkL = LUM(...ink);
  const span = plateL - inkL;
  // A crop tight enough to contain only ink has no plate to key against: its brightest and
  // darkest deciles are the same colour, every pixel reads as zero coverage, and the patch comes
  // out EMPTY. That is a cropping mistake, and silently emitting nothing is how it would ship.
  if (span < MIN_SPAN) {
    throw new Error(
      `the crop has no plate to key against — brightest rgb(${plate.join(",")}) and darkest ` +
        `rgb(${ink.join(",")}) are ${span.toFixed(1)} luma apart, under ${MIN_SPAN}. ` +
        `Widen --from so it includes the background around the glyph.`,
    );
  }

  const data = new Uint8Array(w * h * 4);
  for (let k = 0; k < px.length; k++) {
    const p = px[k];
    const cov = Math.min(1, Math.max(0, (plateL - p.l) / span));
    if (cov < ALPHA_FLOOR) continue;
    const o = k * 4;
    // Unmix: observed = cov*ink + (1-cov)*plate, solved for ink.
    for (let ch = 0; ch < 3; ch++) {
      const obs = ch === 0 ? p.r : ch === 1 ? p.g : p.b;
      const un = (obs - (1 - cov) * plate[ch]) / cov;
      data[o + ch] = Math.min(255, Math.max(0, Math.round(un)));
    }
    data[o + 3] = Math.round(cov * 255);
  }
  return { width: w, height: h, data, plate, ink };
}

// Clear a rect of `face` (to fully transparent) and composite `patch` at (tx, ty).
export function applyPatch(face, patch, tx, ty, clear) {
  const out = { width: face.width, height: face.height, data: new Uint8Array(face.data) };
  if (clear) {
    const [cx, cy, cw, ch] = clear;
    for (let j = 0; j < ch; j++)
      for (let i = 0; i < cw; i++) {
        const x = cx + i,
          y = cy + j;
        if (x < 0 || y < 0 || x >= out.width || y >= out.height) continue;
        const o = (y * out.width + x) * 4;
        out.data[o] = 0;
        out.data[o + 1] = 0;
        out.data[o + 2] = 0;
        out.data[o + 3] = 0;
      }
  }
  for (let j = 0; j < patch.height; j++)
    for (let i = 0; i < patch.width; i++) {
      const s = (j * patch.width + i) * 4;
      if (patch.data[s + 3] === 0) continue;
      const x = tx + i,
        y = ty + j;
      if (x < 0 || y < 0 || x >= out.width || y >= out.height) continue;
      const o = (y * out.width + x) * 4;
      for (let ch = 0; ch < 4; ch++) out.data[o + ch] = patch.data[s + ch];
    }
  return out;
}

export function parseNums(text, count, flag) {
  const parts = String(text)
    .split(",")
    .map((n) => Number(n.trim()));
  if (parts.length !== count || parts.some((n) => !Number.isInteger(n))) {
    throw new Error(`${flag} wants ${count} integers, got "${text}"`);
  }
  return parts;
}

function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const key = a.slice(2);
    if (!["face", "frame", "from", "to", "clear", "out"].includes(key))
      throw new Error(`unknown flag ${a}`);
    const value = argv[++i];
    if (value === undefined) throw new Error(`${a} needs a value`);
    args[key] = value;
  }
  for (const need of ["face", "frame", "from", "to", "out"]) {
    if (!args[need]) throw new Error(`--${need} is required`);
  }
  const [fx, fy, fw, fh] = parseNums(args.from, 4, "--from");
  const [tx, ty] = parseNums(args.to, 2, "--to");
  const clear = args.clear ? parseNums(args.clear, 4, "--clear") : null;

  const frame = decodePng(readFileSync(args.frame));
  if (fx < 0 || fy < 0 || fx + fw > frame.width || fy + fh > frame.height) {
    throw new Error(`--from ${args.from} falls outside the ${frame.width}x${frame.height} frame`);
  }
  const face = decodePng(readFileSync(args.face));
  const patch = keyRegion(frame, fx, fy, fw, fh);
  const out = applyPatch(face, patch, tx, ty, clear);
  writeFileSync(args.out, encodePng(out));

  let kept = 0;
  for (let i = 3; i < patch.data.length; i += 4) if (patch.data[i] > 0) kept++;
  console.log(`wrote ${args.out}  ${out.width}x${out.height}`);
  console.log(
    `  keyed ${fw}x${fh} at ${fx},${fy} -> ${tx},${ty}` +
      `${clear ? ` (cleared ${clear.join(",")})` : ""}`,
  );
  console.log(
    `  plate rgb(${patch.plate.join(",")})  ink rgb(${patch.ink.join(",")})  ${kept} px kept`,
  );
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("/art-glyph-patch.mjs")) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`art-glyph-patch: ${err.message}`);
    process.exit(1);
  }
}
