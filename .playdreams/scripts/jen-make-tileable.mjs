#!/usr/bin/env node
// jen-make-tileable — finish a generated texture so it tiles, then prove it with the seam measure and a 3x3 preview.
//
// Irregular textures (grass, rock, noise; the default): a half-tile offset cross-fade, one axis at
// a time. The image is blended with a copy of itself shifted by half a tile, weighted by a tent
// that is 0 at the edges (the shifted copy, which wraps cleanly there) and 1 in the middle (the
// original, which hides the copy's own seam). Blending two decorrelated copies lowers contrast, so
// the blend is MEAN-PRESERVING and renormalised: mean + (a*(X-mean) + b*(Y-mean)) / sqrt(a^2+b^2).
// Then a low-frequency colour flatten (--grid 8: an 8x8 grid of block means, interpolated with
// wrap-around) removes the blotches the cross-fade leaves; --flatten 0..1 sets its strength.
// --regular (bricks, tiles, grids): resize only (--size), never blended, plus an edge-alignment
// check: the pattern's period along each axis must divide the tile size.
// Always writes <out>.3x3.png (the tile repeated 3x3, scaled to at most 2048 px), runs
// jen-seam-check.mjs's measure on the output and reports it.
//   node .playdreams/scripts/jen-make-tileable.mjs <in.png> --out <out.png>
//        [--regular] [--size <px>] [--grid 8] [--flatten 1] [--json report.json]
// Exit: the verdict contract (0 pass, 1 fail, 2 bad usage or unreadable input).
import "./lib/script-run.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { cliWritePath } from "./art-write-root.mjs";
import { seamCheck } from "./jen-seam-check.mjs";
import { resample } from "./lib/image-fit.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "jen-make-tileable";
const PREVIEW_MAX = 2048;
const USAGE =
  "usage: jen-make-tileable.mjs <in.png> --out <out.png> [--regular] [--size <px>] [--grid 8] [--flatten 1] [--json report.json]";

const channelMeans = ({ width, height, data }) => {
  const m = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 4; c++) m[c] += data[i + c];
  return m.map((s) => s / (width * height));
};
const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/** One axis of the renormalised half-offset cross-fade. axis: "x" | "y". */
export function crossFade(img, axis, means = channelMeans(img)) {
  const { width: w, height: h, data } = img;
  const n = axis === "x" ? w : h;
  const half = Math.floor(n / 2);
  const out = new Uint8Array(data.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const t = axis === "x" ? x : y;
      // Tent: 0 on the first and last line, 1 in the middle.
      const a = n > 1 ? 1 - Math.abs((2 * t) / (n - 1) - 1) : 1;
      const b = 1 - a;
      const norm = Math.sqrt(a * a + b * b);
      const sx = axis === "x" ? (x + half) % w : x;
      const sy = axis === "y" ? (y + half) % h : y;
      const i = (y * w + x) * 4;
      const j = (sy * w + sx) * 4;
      for (let c = 0; c < 4; c++)
        out[i + c] = clamp(
          means[c] + (a * (data[i + c] - means[c]) + b * (data[j + c] - means[c])) / norm,
        );
    }
  return { width: w, height: h, data: out };
}

/** Low-frequency flatten: subtract the wrap-interpolated grid x grid block means, add the mean back. */
export function flattenLowFreq(img, { grid = 8, strength = 1 } = {}) {
  const { width: w, height: h, data } = img;
  const gx = Math.max(1, Math.min(grid, w));
  const gy = Math.max(1, Math.min(grid, h));
  const blocks = new Float64Array(gx * gy * 4);
  const counts = new Float64Array(gx * gy);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = Math.floor((y * gy) / h) * gx + Math.floor((x * gx) / w);
      counts[k]++;
      for (let c = 0; c < 4; c++) blocks[k * 4 + c] += data[(y * w + x) * 4 + c];
    }
  for (let k = 0; k < counts.length; k++)
    for (let c = 0; c < 4; c++) blocks[k * 4 + c] /= counts[k] || 1;
  const means = channelMeans(img);
  const out = new Uint8Array(data.length);
  // Block centres sit at (k + 0.5) * size / grid; interpolate between them with wrap-around, so
  // the low-frequency field itself tiles and the flatten never introduces a seam.
  for (let y = 0; y < h; y++) {
    const fy = ((y + 0.5) * gy) / h - 0.5;
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    const r0 = ((y0 % gy) + gy) % gy;
    const r1 = (r0 + 1) % gy;
    for (let x = 0; x < w; x++) {
      const fx = ((x + 0.5) * gx) / w - 0.5;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const c0 = ((x0 % gx) + gx) % gx;
      const c1 = (c0 + 1) % gx;
      const i = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        const at = (r, q) => blocks[(r * gx + q) * 4 + c];
        const low =
          (at(r0, c0) * (1 - tx) + at(r0, c1) * tx) * (1 - ty) +
          (at(r1, c0) * (1 - tx) + at(r1, c1) * tx) * ty;
        out[i + c] = clamp(data[i + c] - strength * (low - means[c]));
      }
    }
  }
  return { width: w, height: h, data: out };
}

/** The tile repeated 3x3, the tile first scaled so the preview is at most PREVIEW_MAX wide/tall. */
export function preview3x3(img) {
  const s = Math.min(1, PREVIEW_MAX / (3 * Math.max(img.width, img.height)));
  const t =
    s < 1
      ? resample(
          img,
          Math.max(1, Math.round(img.width * s)),
          Math.max(1, Math.round(img.height * s)),
        )
      : img;
  const W = t.width * 3;
  const out = { width: W, height: t.height * 3, data: new Uint8Array(W * t.height * 3 * 4) };
  for (let y = 0; y < out.height; y++)
    for (let x = 0; x < W; x++) {
      const j = ((y % t.height) * t.width + (x % t.width)) * 4;
      out.data.set(t.data.subarray(j, j + 4), (y * W + x) * 4);
    }
  return out;
}

// The smallest period worth reporting: a 2-3 px "period" is dithering or noise, not a tile pattern.
export const MIN_PERIOD = 4;
// Cost caps: at most MAX_PERIOD shifts, LINE_SAMPLES line pairs per shift, POINT_SAMPLES points per
// line, so a 2048 px tile costs about 1024 * 32 * 256 * 3 reads instead of n^3.
const MAX_PERIOD = 1024;
const LINE_SAMPLES = 32;
const POINT_SAMPLES = 256;

// Mean |a - b| (0..1, RGB) between line i and line j along an axis, over evenly spaced points.
function lineDelta({ width, height, data }, axis, i, j) {
  const len = axis === "x" ? height : width;
  const step = Math.max(1, Math.floor(len / POINT_SAMPLES));
  let s = 0;
  let n = 0;
  for (let k = 0; k < len; k += step) {
    const a = axis === "x" ? (k * width + i) * 4 : (i * width + k) * 4;
    const b = axis === "x" ? (k * width + j) * 4 : (j * width + k) * 4;
    for (let c = 0; c < 3; c++) s += Math.abs(data[a + c] - data[b + c]);
    n++;
  }
  return s / (n * 3 * 255);
}

/**
 * The repeat period of a regular pattern along one axis: the smallest shift p (MIN_PERIOD..n/2,
 * capped at MAX_PERIOD) whose mean line delta over sampled lines is near zero. null when the image
 * has no clear period (not a regular pattern).
 */
export function periodOf(img, axis, { tol = 0.02 } = {}) {
  const n = axis === "x" ? img.width : img.height;
  const top = Math.min(Math.floor(n / 2), MAX_PERIOD);
  for (let p = MIN_PERIOD; p <= top; p++) {
    const pairs = n - p;
    const step = Math.max(1, Math.floor(pairs / LINE_SAMPLES));
    let s = 0;
    let k = 0;
    for (let i = 0; i < pairs; i += step) {
      s += lineDelta(img, axis, i, i + p);
      k++;
    }
    if (s / k <= tol) return p;
  }
  return null;
}

/** --regular's check: each axis's period divides the tile size (or no period was found). */
export function edgeAlignment(img) {
  return ["x", "y"].map((axis) => {
    const n = axis === "x" ? img.width : img.height;
    const period = periodOf(img, axis);
    return { axis, size: n, period, aligned: period === null ? null : n % period === 0 };
  });
}

const fmtSeam = (pairs) =>
  pairs
    .map((p) => `${p.pair} edge ${p.edgeDelta.toFixed(4)} / baseline ${p.baseline.toFixed(4)}`)
    .join("; ");

/** in -> { out, preview, seam, alignment?, v }. Writes the output and the 3x3 preview. */
export function makeTileable(inPath, outPath, o = {}) {
  let img = decodePng(readFileSync(inPath));
  if (o.size) img = resample(img, o.size, o.size);
  let alignment = null;
  if (o.regular) alignment = edgeAlignment(img);
  else {
    const means = channelMeans(img);
    img = crossFade(crossFade(img, "x", means), "y", means);
    if ((o.flatten ?? 1) > 0)
      img = flattenLowFreq(img, { grid: o.grid ?? 8, strength: o.flatten ?? 1 });
  }
  // write-root: outPath is cliWritePath-checked at the CLI entry (the only CLI caller)
  writeFileSync(outPath, encodePng(img));
  const preview = outPath.replace(/(\.png)?$/i, ".3x3.png");
  // write-root: beside outPath, in the same checked directory
  writeFileSync(preview, encodePng(preview3x3(img)));
  const seam = seamCheck(img, "tile");
  let v = seam.v;
  if (o.regular) {
    const off = alignment.filter((a) => a.aligned === false);
    const say = alignment
      .map(
        (a) =>
          `${a.axis}: ${a.period ? `period ${a.period}px in ${a.size}px` : "no regular period found"}`,
      )
      .join("; ");
    v = off.length
      ? verdict({
          status: "fail",
          checked: 2,
          of: 2,
          unit: "axis(es)",
          reason: `edge alignment: ${say}`,
        })
      : verdict({
          status: "pass",
          checked: 2,
          of: 2,
          unit: "axis(es)",
          detail: `edge alignment: ${say}; seam measure (info): ${fmtSeam(seam.pairs)}`,
        });
  }
  return { out: outPath, preview, seam: seam.pairs, alignment, v };
}

const VALUE = {
  "--out": "out",
  "--size": "size",
  "--grid": "grid",
  "--flatten": "flatten",
  "--json": "json",
};

export function parseArgs(argv) {
  const o = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--regular") o.regular = true;
    else if (VALUE[a]) {
      if (argv[i + 1] === undefined) return { bad: `${a} needs a value` };
      o[VALUE[a]] = argv[++i];
    } else if (a.startsWith("--")) return { bad: `unknown option ${a}` };
    else pos.push(a);
  }
  if (pos.length !== 1 || !o.out) return { bad: "one input and --out are required" };
  for (const k of ["size", "grid"])
    if (o[k] !== undefined && !(Number.isInteger(Number(o[k])) && Number(o[k]) > 0))
      return { bad: `--${k} must be a positive integer` };
  if (o.flatten !== undefined && !(Number(o.flatten) >= 0 && Number(o.flatten) <= 1))
    return { bad: "--flatten must be 0..1" };
  return {
    in: pos[0],
    o: {
      ...o,
      size: o.size && Number(o.size),
      grid: o.grid && Number(o.grid),
      flatten: o.flatten && Number(o.flatten),
    },
  };
}

function main(argv) {
  const p = parseArgs(argv);
  if (p.bad) return report(TOOL, unverifiable(`${p.bad}. ${USAGE}`, { unit: "texture" }));
  let out;
  let json;
  try {
    // The cwd's checkout only (art-write-root.mjs), as jen-remove-bg: refused before any write.
    out = cliWritePath(p.o.out);
    json = p.o.json ? cliWritePath(p.o.json) : null;
  } catch (e) {
    return report(TOOL, unverifiable(`${e.code ?? "REFUSED"}: ${e.message}`, { unit: "texture" }));
  }
  let r;
  try {
    r = makeTileable(p.in, out, p.o);
  } catch (e) {
    return report(TOOL, unverifiable(`cannot finish ${p.in}: ${e.message}`, { unit: "texture" }));
  }
  console.log(`[${TOOL}] wrote ${r.out} and ${r.preview}; seam measure: ${fmtSeam(r.seam)}`);
  // write-root: json is cliWritePath-checked above
  if (json) writeFileSync(json, `${JSON.stringify(r, null, 2)}\n`);
  return report(TOOL, r.v);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(main(process.argv.slice(2)));
