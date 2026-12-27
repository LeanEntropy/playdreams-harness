#!/usr/bin/env node
// Produce a full-screen backdrop plate, and the corner band that sits on top of it.
//
//   node .playdreams/scripts/art-plate-cut.mjs --frame <src.png> --band x,y,w,h --out <plate.png>
//   node .playdreams/scripts/art-plate-cut.mjs --edge-from <plate.png> --size 84x160 --out <edge.png>
//
// WHY THIS IS A COMMITTED SCRIPT. Same reason as the tile faces: whatever produces shipped art at
// scale is a committed script with a recorded invocation, or the next person cannot re-derive it or
// audit it. Both modes are deterministic and take every parameter on the command line.
//
// --band CUTS, IT DOES NOT RECONSTRUCT. No median, no quantile, no hole-fill, no resample — the
// output is a rectangle of the source frame's own pixels. The whole point is that the caller has
// already found a frame where the region is DIRECTLY VISIBLE; the estimator that filled unexposed
// holes with one flat colour is what put UI-shaped ghosts in the plate this replaces.
//
// --edge-from IS PROCEDURAL, AND IT IS DECLARED PROCEDURAL. The engine draws a separate overlay at
// the screen's bottom-left and bottom-right corners (a Backdrop `edge_band`). Measured on the
// reference, those corners sit 2.5 luma from their own surround — the reference has no distinct
// edge element there, the corners are simply more backdrop. So the correct content for that slot is
// CONTINUITY, and continuity cannot be cut from a frame: a plate that covers only the middle of the
// screen has no pixels for the screen's bottom corner, and the reference's true corner measures
// 11.9 luma below what the plate renders at that position — a bigger step than the ghost it would
// replace. This mode therefore samples the PLATE's own colour field at the matching corner and
// feathers it to nothing inwards, so the slot renders as continuous backdrop instead of a
// rectangle. It reproduces the plate's gradient and vignette; it does NOT reproduce the reference's
// corner foliage, which sits at that same 2.5 luma and is left unreproduced rather than invented.
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { decodePng, encodePng } from "./png-codec.mjs";

export const DEFAULT_EDGE = { w: 84, h: 160 };
// The feather runs across this fraction of the band, inwards from the screen corner. Chosen so the
// asset is at full strength only where it is the outermost pixels and has faded out well before any
// boundary a viewer could resolve — a soft ramp cannot read as a rectangle however well the level
// is matched.
export const FEATHER = 0.55;

export function parseRect(s, what = "--band") {
  const m = /^(\d+),(\d+),(\d+),(\d+)$/.exec(s ?? "");
  if (!m) throw new Error(`${what} wants x,y,w,h — got "${s}"`);
  const r = { x: +m[1], y: +m[2], w: +m[3], h: +m[4] };
  if (r.w === 0 || r.h === 0) throw new Error(`${what} has zero area`);
  return r;
}

export function parseSize(s) {
  const m = /^(\d+)x(\d+)$/.exec(s ?? "");
  if (!m) throw new Error(`--size wants WxH — got "${s}"`);
  return { w: +m[1], h: +m[2] };
}

/**
 * Ramp alpha to zero over the outer `px` of a cut, so an element with a GLOW does not end at a
 * hard rectangle. A crop stops where the band stops; the glow does not, so a band tight enough to
 * be useful still slices through live pixels and composites as a box — measured on the tray
 * container, a 28-luma step at the cut's top edge against 0.05 on plain backdrop. Feathering
 * makes the element's own falloff finish the job the crop started.
 */
export function featherEdges(png, px) {
  if (px <= 0) return png;
  const { width: w, height: h, data } = png;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const d = Math.min(x, y, w - 1 - x, h - 1 - y);
      if (d >= px) continue;
      const o = (y * w + x) * 4;
      data[o + 3] = Math.round(data[o + 3] * (d / px));
    }
  return png;
}

/** A rectangle of the source's own pixels. Throws rather than clamping a band off the edge. */
export function cutBand(png, band) {
  if (band.x < 0 || band.y < 0 || band.x + band.w > png.width || band.y + band.h > png.height)
    throw new Error(
      `band ${band.x},${band.y},${band.w},${band.h} does not fit inside ${png.width}x${png.height}`,
    );
  const data = new Uint8Array(band.w * band.h * 4);
  for (let y = 0; y < band.h; y++)
    for (let x = 0; x < band.w; x++) {
      const s = ((band.y + y) * png.width + band.x + x) * 4,
        d = (y * band.w + x) * 4;
      data[d] = png.data[s];
      data[d + 1] = png.data[s + 1];
      data[d + 2] = png.data[s + 2];
      data[d + 3] = 255;
    }
  return { width: band.w, height: band.h, data };
}

/**
 * The corner band, sampled from the plate's own bottom-left region and feathered inwards.
 * `corner` selects which of the plate's corners supplies the field; the engine draws one texture at
 * both screen corners, so "left" is the one that matches on the side it is authored for.
 */
export function edgeFromPlate(plate, { w, h } = DEFAULT_EDGE, { feather = FEATHER } = {}) {
  if (plate.width < 8 || plate.height < 8) throw new Error("the plate is too small to sample from");
  // SAMPLE THE PLATE'S BOTTOM-CENTRE, NOT ITS BOTTOM-CORNER. The plate is drawn KEEP_ASPECT_COVERED,
  // so a plate narrower than the viewport's aspect has its own left and right edges cropped away —
  // what actually renders along the bottom of the screen is the plate's MIDDLE. Sampling its corner
  // put a band 9.7 luma off its surround on screen (measured); its bottom-centre is the field the
  // band has to disappear into.
  const srcW = Math.max(2, Math.round(plate.width * 0.35));
  const srcH = Math.max(2, Math.round(plate.height * 0.12));
  const srcX = Math.round((plate.width - srcW) / 2),
    srcY = plate.height - srcH;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = Math.min(
        plate.width - 1,
        srcX + Math.round((x / Math.max(1, w - 1)) * (srcW - 1)),
      );
      const sy = Math.min(
        plate.height - 1,
        srcY + Math.round((y / Math.max(1, h - 1)) * (srcH - 1)),
      );
      const s = (sy * plate.width + sx) * 4,
        d = (y * w + x) * 4;
      // FEATHER ON ALL FOUR SIDES. The engine draws ONE texture at both the bottom-left and the
      // bottom-right corner, unflipped, so a feather that runs one way is opaque against the screen
      // on the other side — that is what produced a 29.7 seam at x=636. Fading out on every side
      // is the only shape that cannot form an edge at either position.
      const t = (v, span) => Math.min(1, v / Math.max(1, span));
      const span = feather * 0.5;
      const a = Math.min(
        t(x, span * w),
        t(w - 1 - x, span * w),
        t(y, span * h),
        t(h - 1 - y, span * h),
      );
      data[d] = plate.data[s];
      data[d + 1] = plate.data[s + 1];
      data[d + 2] = plate.data[s + 2];
      data[d + 3] = Math.round(255 * Math.max(0, Math.min(1, a)));
    }
  }
  return { width: w, height: h, data };
}

export function parseArgs(argv) {
  const o = { frame: null, band: null, out: null, "edge-from": null, size: null, feather: null };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith("--") ? argv[i].slice(2).split("=") : [null, null];
    if (!flag) throw new Error(`unexpected argument "${argv[i]}"`);
    if (!(flag in o)) throw new Error(`unknown flag --${flag}`);
    const val = inline ?? argv[++i];
    if (val === undefined) throw new Error(`--${flag} needs a value`);
    o[flag] = val;
  }
  if (!o.out) throw new Error("--out is required");
  const cut = Boolean(o.frame || o.band),
    edge = Boolean(o["edge-from"]);
  if (cut === edge) throw new Error("pass either --frame with --band, or --edge-from");
  if (cut && !(o.frame && o.band)) throw new Error("--frame and --band go together");
  return o;
}

export function run(argv, log = console.log) {
  const o = parseArgs(argv);
  let img, what;
  if (o["edge-from"]) {
    const plate = decodePng(readFileSync(o["edge-from"]));
    img = edgeFromPlate(plate, o.size ? parseSize(o.size) : DEFAULT_EDGE);
    what = `corner band derived from ${o["edge-from"]} (${plate.width}x${plate.height}), feathered inwards`;
  } else {
    const band = parseRect(o.band);
    const src = decodePng(readFileSync(o.frame));
    img = cutBand(src, band);
    const feather = o.feather == null ? 0 : Number(o.feather);
    if (feather > 0) featherEdges(img, feather);
    what =
      `cut ${band.x},${band.y},${band.w},${band.h} out of ${o.frame} (${src.width}x${src.height}) — no resample, no fill` +
      (feather > 0 ? `; alpha feathered to zero over the outer ${feather} px` : "");
  }
  mkdirSync(dirname(o.out), { recursive: true });
  writeFileSync(o.out, encodePng(img));
  log(`wrote ${o.out}  ${img.width}x${img.height}`);
  log(`  ${what}`);
  return { path: o.out, width: img.width, height: img.height };
}

const invokedDirectly = process.argv[1]?.replaceAll("\\", "/").endsWith("art-plate-cut.mjs");
if (invokedDirectly) {
  try {
    run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`art-plate-cut: ${err.message}\n`);
    process.exit(1);
  }
}
