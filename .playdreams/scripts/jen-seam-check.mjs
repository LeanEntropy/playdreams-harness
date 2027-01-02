#!/usr/bin/env node
// jen-seam-check — measure whether a texture tiles instead of eyeballing a 2x2 repeat. An edge
// pair is seamless when its delta (mean absolute difference, per channel incl. alpha) is small
// RELATIVE to how much the image already varies: the baseline is the mean delta between lines a
// quarter of the image apart, so a noisy texture is not failed for being noisy.
//   node .playdreams/scripts/jen-seam-check.mjs --tile grass.png   # left/right AND top/bottom
//   node .playdreams/scripts/jen-seam-check.mjs --wrap sky.png     # equirect 360: left/right only
//     [--max-ratio 1.2] [--floor 0.002] [--json out.json]
import "./lib/script-run.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { decodePng } from "./png-codec.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "jen-seam-check";

// Mean |a - b| per channel (0..1) between line i and line j. A line is a column (axis "x") or a row.
function lineDelta(img, axis, i, j) {
  const { width, height, data } = img;
  const len = axis === "x" ? height : width;
  const sum = [0, 0, 0, 0];
  for (let k = 0; k < len; k++) {
    const a = axis === "x" ? (k * width + i) * 4 : (i * width + k) * 4;
    const b = axis === "x" ? (k * width + j) * 4 : (j * width + k) * 4;
    for (let c = 0; c < 4; c++) sum[c] += Math.abs(data[a + c] - data[b + c]);
  }
  return sum.map((s) => s / (len * 255));
}

const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;

export function edgePair(img, axis, { maxRatio = 1.2, floor = 0.002 } = {}) {
  const n = axis === "x" ? img.width : img.height;
  const edge = lineDelta(img, axis, 0, n - 1);
  const step = Math.floor(n / 4);
  const acc = [0, 0, 0, 0];
  for (let i = 0; i + step < n; i++) {
    const d = lineDelta(img, axis, i, i + step);
    for (let c = 0; c < 4; c++) acc[c] += d[c];
  }
  const baselineCh = acc.map((s) => s / (n - step));
  const edgeDelta = mean(edge);
  const baseline = mean(baselineCh);
  const ratio = baseline > 0 ? edgeDelta / baseline : Number.POSITIVE_INFINITY;
  const seamless = baseline >= floor ? ratio <= maxRatio : edgeDelta < floor;
  return {
    pair: axis === "x" ? "left/right" : "top/bottom",
    edge,
    edgeDelta,
    baseline,
    ratio,
    seamless,
  };
}

export function seamCheck(img, mode, opts = {}) {
  const axes = mode === "wrap" ? ["x"] : ["x", "y"];
  const pairs = axes.map((a) => edgePair(img, a, opts));
  const fmt = (p) =>
    `${p.pair} edge ${p.edgeDelta.toFixed(4)} vs baseline ${p.baseline.toFixed(4)}`;
  const bad = pairs.filter((p) => !p.seamless);
  const v = bad.length
    ? verdict({
        status: "fail",
        checked: pairs.length,
        of: pairs.length,
        unit: "edge pair(s)",
        reason: `seam: ${bad.map(fmt).join("; ")}`,
      })
    : verdict({
        status: "pass",
        checked: pairs.length,
        of: pairs.length,
        unit: "edge pair(s)",
        detail: pairs.map(fmt).join("; "),
      });
  return { pairs, v };
}

export function checkFile(path, mode, opts = {}) {
  let img;
  try {
    img = decodePng(readFileSync(path));
  } catch (e) {
    return {
      pairs: [],
      v: unverifiable(`cannot read ${path} as PNG: ${e.message}`, { unit: "edge pair(s)" }),
    };
  }
  if (img.width < 4 || img.height < 4)
    return {
      pairs: [],
      v: unverifiable(`${path} is ${img.width}x${img.height}; needs at least 4x4`, {
        unit: "edge pair(s)",
      }),
    };
  return seamCheck(img, mode, opts);
}

function main(argv) {
  const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const mode = flag("--tile") ? "tile" : flag("--wrap") ? "wrap" : null;
  if (!mode)
    return report(
      TOOL,
      verdict({
        status: "fail",
        unit: "edge pair(s)",
        reason: "usage: --tile <png> | --wrap <png>",
      }),
    );
  const opts = {
    maxRatio: Number(flag("--max-ratio") ?? 1.2),
    floor: Number(flag("--floor") ?? 0.002),
  };
  const { pairs, v } = checkFile(flag(`--${mode}`), mode, opts);
  if (flag("--json"))
    writeFileSync(flag("--json"), `${JSON.stringify({ mode, pairs, verdict: v }, null, 2)}\n`);
  return report(TOOL, v);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(main(process.argv.slice(2)));
