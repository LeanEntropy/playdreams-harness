#!/usr/bin/env node
// Cut a button icon out of a reference frame and key it off the disc it is printed on.
//
//   node .playdreams/scripts/art-icon-cut.mjs --frame <src.png> --band x,y,w,h --out <icon.png>
//        [--trim] [--badge-red 60] [--keep 34]
//
// WHY THIS IS A COMMITTED SCRIPT. Same rule as the tile faces and the backdrop plate: whatever
// produces shipped art is committed with a recorded invocation, or the next person cannot
// re-derive it. The three icons already in the build were produced by a pipeline that recorded its
// geometry in a sidecar but not its code; these two are produced by this.
//
// WHAT AN ICON FILE MAY HOLD. The button scene draws the disc and the icon as SEPARATE TextureRects
// (action_button.gd: `Disc` under `Icon`), so the icon file must hold the glyph and nothing else —
// no disc brown, no badge red. Two classes come out, and they are not symmetric:
//
//   THE DISC is a single flat-ish brown. Keyed by distance from the box's own modal colour, so the
//   threshold does not depend on a hardcoded palette.
//
//   THE BADGE is the red count marker that overlaps the box's top-right corner (recorded in the
//   existing button-icon-powerup sidecar as "~8x6 px"). It CANNOT be keyed by distance, because it
//   sits about as far from the disc brown as the glyph's own dark drop shadow does — measured, 82.8
//   against 86. It is separated by hue instead: the badge is red (r - g = 160) where the gold glyph
//   and its shadow both sit near 32, so one threshold at 60 splits them with room on both sides.
//
// THE GLYPH'S DARK EDGE IS KEPT. The reference icons carry a soft dark shadow along one side, and
// the three icons already committed kept it (measured: 118 of their opaque pixels are that shadow).
// Dropping it here would make two icons that do not match the three they sit beside.
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { decodePng, encodePng } from "./png-codec.mjs";

export const KEEP_DIST = 34; // RGB distance from the disc at which a pixel becomes fully glyph
export const BADGE_RED = 60; // r - g above this is the count badge, never the glyph or its shadow
export const SOFT = 0.45; //     the inner fraction of KEEP_DIST over which alpha ramps
export const RIM_CONDUCT = 160; // alpha at which the border flood may travel through a pixel
export const SPECKLE_FRAC = 0.02; // a kept part smaller than this fraction of the largest is debris

export function parseRect(s) {
  const m = /^(\d+),(\d+),(\d+),(\d+)$/.exec(s ?? "");
  if (!m) throw new Error(`--band wants x,y,w,h — got "${s}"`);
  const r = { x: +m[1], y: +m[2], w: +m[3], h: +m[4] };
  if (r.w === 0 || r.h === 0) throw new Error("--band has zero area");
  return r;
}

/** The box's modal colour, quantised — the disc, since the disc is most of the box. */
export function modalColour(png) {
  const bins = new Map();
  for (let i = 0; i < png.width * png.height; i++) {
    const o = i * 4;
    const k = `${png.data[o] >> 4},${png.data[o + 1] >> 4},${png.data[o + 2] >> 4}`;
    const e = bins.get(k) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n += 1; e.r += png.data[o]; e.g += png.data[o + 1]; e.b += png.data[o + 2];
    bins.set(k, e);
  }
  let best = null;
  for (const e of bins.values()) if (!best || e.n > best.n) best = e;
  return { r: best.r / best.n, g: best.g / best.n, b: best.b / best.n, n: best.n };
}

/**
 * Zero every kept pixel the box's border can reach through kept pixels. The disc's own outer rim
 * and its drop shadow are as far from the disc's flat face as the glyph is, so the distance key
 * keeps them — but they hug the border of the box, and the glyph never does (the three icons
 * already committed are inset ~4 px on every side of their 48px box). Same argument as the tile
 * faces: what the border can reach is the surround, not the element.
 */
export function dropBorderTouching(png, { conduct = RIM_CONDUCT } = {}) {
  const { width: w, height: h, data } = png;
  const seen = new Uint8Array(w * h);
  const stack = [];
  // CONDUCT ONLY THROUGH STRONGLY-KEPT PIXELS. The disc is not a flat colour — it carries a radial
  // gradient — so at the soft end of the ramp there is an unbroken chain of faintly-kept pixels
  // running from the rim right across the disc to the glyph. Flooding through "alpha > 0" walks
  // that bridge and erases the glyph (measured: the bulb came out empty). The rim is solidly kept
  // and the bridge is not, so the flood is restricted to the solid part.
  const push = (x, y) => {
    const i = y * w + x;
    if (seen[i] || data[i * 4 + 3] < conduct) return;
    seen[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }
  let dropped = 0;
  for (let i = 0; i < w * h; i++) if (seen[i]) { data[i * 4 + 3] = 0; dropped += 1; }
  return dropped;
}

/**
 * Drop kept components far smaller than the largest — the few stray pixels the disc's compression
 * noise leaves behind. Measured on the three bottom-bar icons: the glyph parts run 500-976 px and
 * the debris runs 1-4 px, 10-12 px in total, so the floor sits in a gap two orders wide. A FRACTION
 * of the largest part, not an absolute count, because the shuffle glyph is TWO arrows of ~50% each
 * and an absolute floor tuned to one icon would eat a legitimate part of another.
 */
export function dropSpeckle(png, { frac = SPECKLE_FRAC } = {}) {
  const { width: w, height: h, data } = png;
  const label = new Int32Array(w * h).fill(-1);
  const sizes = [];
  for (let i = 0; i < w * h; i++) {
    if (label[i] >= 0 || data[i * 4 + 3] === 0) continue;
    const id = sizes.length, stack = [i];
    label[i] = id;
    let n = 0;
    while (stack.length) {
      const j = stack.pop();
      n += 1;
      const x = j % w, y = (j / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = ny * w + nx;
        if (label[k] < 0 && data[k * 4 + 3] > 0) { label[k] = id; stack.push(k); }
      }
    }
    sizes.push(n);
  }
  if (!sizes.length) return 0;
  const floor = Math.max(...sizes) * frac;
  let dropped = 0;
  for (let i = 0; i < w * h; i++)
    if (label[i] >= 0 && sizes[label[i]] < floor) { data[i * 4 + 3] = 0; dropped += 1; }
  return dropped;
}

/** Cut the band, drop the disc and the badge, keep the glyph and its shadow. */
export function keyIcon(png, band, { keep = KEEP_DIST, badgeRed = BADGE_RED } = {}) {
  if (band.x < 0 || band.y < 0 || band.x + band.w > png.width || band.y + band.h > png.height)
    throw new Error(`band ${band.x},${band.y},${band.w},${band.h} does not fit inside ${png.width}x${png.height}`);
  const cut = { width: band.w, height: band.h, data: new Uint8Array(band.w * band.h * 4) };
  for (let y = 0; y < band.h; y++)
    for (let x = 0; x < band.w; x++) {
      const s = ((band.y + y) * png.width + band.x + x) * 4, d = (y * band.w + x) * 4;
      cut.data[d] = png.data[s]; cut.data[d + 1] = png.data[s + 1];
      cut.data[d + 2] = png.data[s + 2]; cut.data[d + 3] = 255;
    }
  const disc = modalColour(cut);
  const lo = keep * SOFT;
  let ink = 0;
  for (let i = 0; i < cut.width * cut.height; i++) {
    const o = i * 4;
    const r = cut.data[o], g = cut.data[o + 1], b = cut.data[o + 2];
    const dist = Math.hypot(r - disc.r, g - disc.g, b - disc.b);
    let a = dist <= lo ? 0 : dist >= keep ? 255 : Math.round((255 * (dist - lo)) / (keep - lo));
    if (r - g > badgeRed) a = 0;
    cut.data[o + 3] = a;
  }
  const rim = dropBorderTouching(cut);
  const speck = dropSpeckle(cut);
  for (let i = 0; i < cut.width * cut.height; i++) if (cut.data[i * 4 + 3] > 0) ink += 1;
  if (ink === 0) throw new Error("the key left no glyph at all — is the band on the disc?");
  return { ...cut, disc, inkPixels: ink, rimPixels: rim, specklePixels: speck };
}

/** Crop to the glyph's own extent, so each icon file is its own size rather than a fixed box. */
export function trimToInk(png) {
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = 0; y < png.height; y++)
    for (let x = 0; x < png.width; x++)
      if (png.data[(y * png.width + x) * 4 + 3] > 0) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
  if (x1 < 0) throw new Error("nothing to trim to — the image is empty");
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const s = ((y0 + y) * png.width + x0 + x) * 4, d = (y * w + x) * 4;
      data.set(png.data.subarray(s, s + 4), d);
    }
  return { width: w, height: h, data, trimmedFrom: { x: x0, y: y0 } };
}

/**
 * Normalise an ALREADY-KEYED icon to its own ink, without re-keying it.
 *
 * The icon is drawn centred on its disc, and a TextureRect centres the FILE — so any transparent
 * padding that is not symmetric moves the glyph off the disc's centre by half the asymmetry.
 * Measured on the three icons this build shipped before: the chevron's ink centroid sat 4.6 px
 * above its file's centre in a 46 px file, which is 10% of the disc. Trimming makes the file the
 * glyph, so "centre the file" and "centre the glyph" become the same instruction.
 */
export function normaliseToInk(png) {
  return trimToInk({ width: png.width, height: png.height, data: Uint8Array.from(png.data) });
}

export function parseArgs(argv) {
  const o = { frame: null, band: null, out: null, trim: false, "trim-only": false, "badge-red": null, keep: null };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith("--") ? argv[i].slice(2).split("=") : [null, null];
    if (!flag) throw new Error(`unexpected argument "${argv[i]}"`);
    if (!(flag in o)) throw new Error(`unknown flag --${flag}`);
    if (flag === "trim" || flag === "trim-only") {
      o[flag] = inline === undefined ? true : inline !== "false";
      continue;
    }
    const val = inline ?? argv[++i];
    if (val === undefined) throw new Error(`--${flag} needs a value`);
    o[flag] = val;
  }
  if (o["trim-only"]) {
    if (o.band) throw new Error("--trim-only takes no --band: it normalises an already-keyed file");
    for (const need of ["frame", "out"]) if (!o[need]) throw new Error(`--${need} is required`);
    return o;
  }
  for (const need of ["frame", "band", "out"]) if (!o[need]) throw new Error(`--${need} is required`);
  return o;
}

export function run(argv, log = console.log) {
  const o = parseArgs(argv);
  if (o["trim-only"]) {
    const before = decodePng(readFileSync(o.frame));
    const img = normaliseToInk(before);
    mkdirSync(dirname(o.out), { recursive: true });
    writeFileSync(o.out, encodePng({ width: img.width, height: img.height, data: img.data }));
    log(`wrote ${o.out}  ${img.width}x${img.height}`);
    log(`  trimmed ${before.width}x${before.height} to its ink (offset ${img.trimmedFrom.x},${img.trimmedFrom.y}) — no re-key`);
    return { path: o.out, width: img.width, height: img.height, trimmedFrom: img.trimmedFrom };
  }
  const band = parseRect(o.band);
  const src = decodePng(readFileSync(o.frame));
  const opts = {};
  if (o.keep != null) opts.keep = Number(o.keep);
  if (o["badge-red"] != null) opts.badgeRed = Number(o["badge-red"]);
  let img = keyIcon(src, band, opts);
  const disc = img.disc, ink = img.inkPixels;
  if (o.trim) img = trimToInk(img);
  mkdirSync(dirname(o.out), { recursive: true });
  writeFileSync(o.out, encodePng({ width: img.width, height: img.height, data: img.data }));
  log(`wrote ${o.out}  ${img.width}x${img.height}`);
  log(`  cut ${band.x},${band.y},${band.w},${band.h} out of ${o.frame}; keyed off the disc at rgb(${disc.r.toFixed(0)},${disc.g.toFixed(0)},${disc.b.toFixed(0)}); ${ink} glyph pixels`);
  return { path: o.out, width: img.width, height: img.height, inkPixels: ink, disc };
}

const invokedDirectly = process.argv[1]?.replaceAll("\\", "/").endsWith("art-icon-cut.mjs");
if (invokedDirectly) {
  try {
    run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`art-icon-cut: ${err.message}\n`);
    process.exit(1);
  }
}
