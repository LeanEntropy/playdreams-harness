#!/usr/bin/env node
// Turn a swept, fully-unoccluded tile-face crop into a GLYPH-ONLY texture on the slot's canvas.
//
//   node .playdreams/scripts/art-face-key.mjs --faces <dir> --identity <identity.json> \
//        --out <dir> [--canvas 112x136] [--report <json>]
//
// WHY THIS IS A COMMITTED SCRIPT. The 42 tile faces in the first proof build were produced by an
// ad-hoc keying pass that was never committed, so its output could not be re-derived or audited —
// see the 2026-08-09 visual-comparison report, §"One process change worth making" and §C.2. This is
// the second half of that repair: the sweep (footage-unoccluded-sweep.mjs) says WHICH pixels are a
// fully-unoccluded face; this says how those pixels become a `tile-face-symbol` file.
//
// WHAT A `tile-face-symbol` FILE IS ALLOWED TO HOLD. mahjong_tile.gd keeps `Body` and `FaceSymbol`
// as separate Sprite2Ds with separate textures, so the face file must hold the glyph and NOTHING
// else — no cream body, no green side rim, no outline, no drop shadow, no backdrop, no neighbour
// edge. `art-provenance.json` previously DECLARED exactly that and it was false (V§C.2); this
// script is what makes the declaration true, and art-crop-audit.mjs is what measures it.
//
// THE KEY, stated so it can be checked:
//  0. The crop is the cream component's own bbox, straight from the sweep — so its border is the
//     face's own edge: cream along the flats, rim/backdrop/shadow in the rounded corners.
//  1. Classify cream with the SAME predicate the sweep used (`isCream`, imported, not re-stated),
//     so "what counts as the tile body" has one definition in the repo.
//  2. Flood non-cream inward from the border. Anything non-cream that the border can reach is
//     OUTSIDE the face — the corner rim, the side green, a shadow sliver. Anything non-cream the
//     border CANNOT reach is enclosed by cream, which is precisely the glyph (and 白's or 中's
//     enclosed pockets stay transparent because those pockets are cream, not ink).
//  3. Alpha ramps on distance from the crop's OWN measured cream colour, so an antialiased stroke
//     edge lands as partial alpha rather than a hard staircase.
//  4. Resample to the slot canvas with PREMULTIPLIED alpha. The face crop is scaled whole — never
//     trimmed to the ink's bbox — so each glyph keeps its own size and position inside the tile.
//     That is also why the repaired family cannot repeat the old defect of 30 files sharing one
//     77x84 ink box (V§C.1): a shared box is the signature of a crop that framed the cell, not the
//     glyph.
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { decodePng, encodePng } from "./png-codec.mjs";
import { isCream } from "./footage-unoccluded-sweep.mjs";
import { drawGlyph } from "./art-face-draw.mjs";

export const CANVAS_W = 112; // Enums.TILE_WIDTH  — the slot's canvas
export const CANVAS_H = 136; // Enums.TILE_HEIGHT
// COVERAGE IS LOCAL, NOT A FIXED RAMP. A stroke's edge pixel in the frame is `a*ink + (1-a)*cream`,
// so its coverage is `dist(px, cream) / dist(ink, cream)` — and the ink term is per-STROKE, because
// one face carries navy, red, green, gold and pink at once. A single global cream->ink ramp
// saturates the moment a pixel is a third of the way to ANY ink, which hands a washed half-cream
// colour full alpha; measured on the swept 三, that left 145 opaque near-neutral pixels along the
// bar edges, which is tile-body contamination by any honest audit. So the denominator is the
// LOCAL maximum distance-from-cream (radius COVER_RADIUS), which is the pure ink of whatever
// stroke this pixel belongs to.
export const ALPHA_LO = 18; // noise floor, in RGB distance — video compression on flat cream
export const COVER_RADIUS = 3; // px; a stroke's core is never further than this from its edge
export const MIN_CORE_DIST = 45; // no ink this close to cream anywhere nearby -> not a glyph
// A per-pixel local MAXIMUM saturates exactly one pixel per neighbourhood, so a stroke whose
// interior carries a compression gradient comes out entirely semi-transparent — measured on the
// swept dots-8, 3,730 partial pixels against 278 opaque. Treating "within SATURATE of the local
// core" as full coverage fills stroke interiors while leaving the true edge ramp intact.
export const SATURATE = 0.88;
// The face's own rounded edge — outline, side rim, drop shadow — lies in a thin band hugging the
// crop border, and part of it is ENCLOSED by cream (cream outside it along the flats, cream inside
// it), so the flood in step 2 cannot reach it. The crop IS the face's own bbox, so a margin this
// thin is never glyph: every observed glyph, including the season/flower corner label, is inset by
// three times this. Measured on the swept crops at 87x104 and 109x131.
export const EDGE_MARGIN = 0.035; // of min(w, h)
// NO MAHJONG INK IS BRIGHTER THAN THE TILE FACE. Navy, red, green, gold, pink — every observed ink
// is darker than the cream it sits on. A pixel brighter than the crop's own cream is therefore the
// tile's specular top edge, not a glyph, and the distance ramp alone would keep it (it is far from
// the mean in the WRONG direction). One clause, and the residual highlight bars disappear.
export const HIGHLIGHT_MARGIN = 6; // luminance units above the crop's mean cream

/** Mean RGB of every cream pixel in an RGBA buffer. Throws when the crop holds no tile face. */
export function creamMean(data, w, h) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (!isCream(data, o)) continue;
    r += data[o]; g += data[o + 1]; b += data[o + 2]; n += 1;
  }
  if (n === 0) throw new Error("no cream pixel in the crop — this is not a tile face");
  return { r: r / n, g: g / n, b: b / n, n };
}

/**
 * Mark every non-cream pixel the crop's border can reach through non-cream pixels. Those are
 * OUTSIDE the face (corner rim, side green, shadow sliver). Non-cream the border cannot reach is
 * enclosed by cream — the glyph. §C.5's nesting argument, applied to one crop instead of a frame.
 */
export function floodOutside(data, w, h) {
  const outside = new Uint8Array(w * h);
  const stack = [];
  const push = (x, y) => {
    const i = y * w + x;
    if (outside[i] || isCream(data, i * 4)) return;
    outside[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w, y = (i / w) | 0;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }
  return outside;
}

export const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
export const clamp8 = (v) => Math.max(0, Math.min(255, Math.round(v)));

/** Separable box maximum — the local pure-ink distance each coverage estimate divides by. */
export function localMax(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++)
        if (src[y * w + k] > m) m = src[y * w + k];
      tmp[y * w + x] = m;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++)
        if (tmp[k * w + x] > m) m = tmp[k * w + x];
      out[y * w + x] = m;
    }
  return out;
}

/** Crop RGBA -> RGBA with everything but the glyph made transparent. Geometry is untouched. */
export function keyFace(png) {
  const { width: w, height: h, data } = png;
  const mean = creamMean(data, w, h);
  const creamLum = lum(mean.r, mean.g, mean.b);
  const outside = floodOutside(data, w, h);
  const margin = Math.max(1, Math.round(EDGE_MARGIN * Math.min(w, h)));
  const dist = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    const dr = data[o] - mean.r, dg = data[o + 1] - mean.g, db = data[o + 2] - mean.b;
    dist[i] = Math.sqrt(dr * dr + dg * dg + db * db);
  }
  const core = localMax(dist, w, h, COVER_RADIUS);
  const out = new Uint8Array(w * h * 4);
  let ink = 0;
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    const x = i % w, y = (i / w) | 0;
    const d = dist[i];
    let a = 0;
    if (core[i] >= MIN_CORE_DIST && d > ALPHA_LO)
      a = Math.round(255 * Math.min(1, (d - ALPHA_LO) / (SATURATE * (core[i] - ALPHA_LO))));
    if (outside[i]) a = 0;
    if (x < margin || y < margin || x >= w - margin || y >= h - margin) a = 0;
    if (lum(data[o], data[o + 1], data[o + 2]) > creamLum + HIGHLIGHT_MARGIN) a = 0;
    // UNMIX, don't just cut. A stroke's edge pixel in the frame is `a*ink + (1-a)*cream`; keeping
    // that blended RGB and calling it partly-transparent ink leaves a cream halo baked into the
    // file, which composites wrong over any other body and reads as tile-body contamination to
    // art-crop-audit. Dividing the cream term out recovers the ink's own colour, which is what
    // straight-alpha compositing expects.
    const f = a / 255;
    out[o] = f > 0 ? clamp8((data[o] - (1 - f) * mean.r) / f) : 0;
    out[o + 1] = f > 0 ? clamp8((data[o + 1] - (1 - f) * mean.g) / f) : 0;
    out[o + 2] = f > 0 ? clamp8((data[o + 2] - (1 - f) * mean.b) / f) : 0;
    out[o + 3] = a;
    if (a > 0) ink += 1;
  }
  if (ink === 0) throw new Error("the key left no ink at all — the crop is a blank face");
  return { width: w, height: h, data: out, inkPixels: ink, cream: mean };
}

/** Bilinear resample of RGBA, done PREMULTIPLIED so a transparent pixel's RGB never bleeds in. */
export function resample(png, W, H) {
  const { width: w, height: h, data } = png;
  const out = new Uint8Array(W * H * 4);
  const sx = w / W, sy = h / H;
  for (let y = 0; y < H; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), tx = fx - x0;
      let r = 0, g = 0, b = 0, a = 0;
      for (const [px, py, wt] of [
        [x0, y0, (1 - tx) * (1 - ty)], [x1, y0, tx * (1 - ty)],
        [x0, y1, (1 - tx) * ty], [x1, y1, tx * ty],
      ]) {
        const o = (py * w + px) * 4;
        const al = data[o + 3] / 255;
        r += data[o] * al * wt; g += data[o + 1] * al * wt; b += data[o + 2] * al * wt;
        a += data[o + 3] * wt;
      }
      const o = (y * W + x) * 4;
      const al = a / 255;
      out[o] = al > 0 ? Math.min(255, Math.round(r / al)) : 0;
      out[o + 1] = al > 0 ? Math.min(255, Math.round(g / al)) : 0;
      out[o + 2] = al > 0 ? Math.min(255, Math.round(b / al)) : 0;
      out[o + 3] = Math.round(a);
    }
  }
  return { width: W, height: H, data: out };
}

/** The whole rung-1 path for one face: read the swept crop, key it, land it on the slot canvas. */
export function faceFromCrop(buf, W = CANVAS_W, H = CANVAS_H) {
  const keyed = keyFace(decodePng(buf));
  return { ...resample(keyed, W, H), inkPixels: keyed.inkPixels, cream: keyed.cream };
}

export function parseArgs(argv) {
  const o = { faces: null, identity: null, out: null, report: null, w: CANVAS_W, h: CANVAS_H };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith("--") ? argv[i].slice(2).split("=") : [null, null];
    if (!flag) throw new Error(`unexpected argument "${argv[i]}"`);
    const val = inline ?? argv[++i];
    if (val === undefined) throw new Error(`--${flag} needs a value`);
    if (flag === "faces") o.faces = val;
    else if (flag === "identity") o.identity = val;
    else if (flag === "out") o.out = val;
    else if (flag === "report") o.report = val;
    else if (flag === "canvas") {
      const m = /^(\d+)x(\d+)$/.exec(val);
      if (!m) throw new Error(`--canvas wants WxH, got "${val}"`);
      o.w = Number(m[1]); o.h = Number(m[2]);
    } else throw new Error(`unknown flag --${flag}`);
  }
  for (const need of ["faces", "identity", "out"])
    if (!o[need]) throw new Error(`--${need} is required`);
  return o;
}

export async function run(argv, log = console.log) {
  const opts = parseArgs(argv);
  const identity = JSON.parse(readFileSync(opts.identity, "utf8"));
  mkdirSync(opts.out, { recursive: true });
  const rows = [];
  for (const e of identity.faces) {
    const file = `tile-face-symbol_${String(e.index).padStart(2, "0")}.png`;
    let img;
    if (e.rung === "extract") {
      if (e.rep === undefined || e.rep === null)
        throw new Error(`index ${e.index} claims rung "extract" with no representative`);
      const crop = `${opts.faces}/face_${String(e.rep).padStart(2, "0")}.png`;
      img = faceFromCrop(readFileSync(crop), opts.w, opts.h);
    } else if (e.rung === "procedural") {
      img = drawGlyph(e.glyphSpec, opts.w, opts.h);
    } else {
      throw new Error(`index ${e.index} has rung "${e.rung}"; only extract|procedural are handled`);
    }
    writeFileSync(`${opts.out}/${file}`, encodePng(img));
    rows.push({ index: e.index, file, rung: e.rung, inkPixels: img.inkPixels ?? null });
  }
  log(`wrote ${rows.length} faces into ${opts.out}`);
  log(`  extracted: ${rows.filter((r) => r.rung === "extract").length} | drawn: ${rows.filter((r) => r.rung === "procedural").length}`);
  if (opts.report) {
    mkdirSync(dirname(opts.report), { recursive: true });
    writeFileSync(opts.report, `${JSON.stringify({ canvas: `${opts.w}x${opts.h}`, rows }, null, 1)}\n`);
    log(`wrote ${opts.report}`);
  }
  return rows;
}

const invokedDirectly = process.argv[1]?.replaceAll("\\", "/").endsWith("art-face-key.mjs");
if (invokedDirectly) {
  try {
    await run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`art-face-key: ${err.message}\n`);
    process.exit(1);
  }
}
