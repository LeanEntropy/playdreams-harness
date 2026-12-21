#!/usr/bin/env node
// jen-value-map — does a candidate keep the reference's VALUE STRUCTURE? Two numbers, no opinion:
//   gridDelta       mean absolute difference of a coarse luminance grid (0 = same, 1 = inverted)
//   hotspotOffset   where the brightest spot moved, in normalized 0..1 coordinates (candidate - ref)
// Insights I236/I239: a composite matched palette and subject yet moved the brightest spot and
// flattened the value grouping; eyeballing missed it, a coarse grid does not. Both images are
// sampled in normalized coordinates, so a different resolution or aspect does not count as change.
// Advisory measurement for Jen's screenshot review — not a gate; the judgment stays Jen's.
//
// PNG decodes in-process; a JPEG (A26: projects ship JPEG backgrounds) goes through the ffmpeg the
// harness already discovers (jen-frames-ffmpeg.mjs) — no decoder dependency; absent ffmpeg refuses
// with the install hint and the convert-to-PNG remedy.
//
// usage: node jen-value-map.mjs <ref.png|jpg> <candidate.png|jpg> [--grid N] [--json]
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { sniffImageFormat } from "./image-bytes.mjs";
import { ffmpegPreflight } from "./jen-frames-ffmpeg.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { decodePng } from "./png-codec.mjs";
import { EXIT } from "./verdict.mjs";

const GRID_DEFAULT = 8;
const HOTSPOT_GRID = 32;

// Rec.709 luma of straight RGBA, premultiplied by alpha (transparent reads as black), 0..1.
function lumaAt(img, x, y) {
  const i = (y * img.width + x) * 4;
  const d = img.data;
  return ((0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) * (d[i + 3] / 255)) / 255;
}

// Mean luma per cell of an n x n grid laid over the whole image.
function cellMeans(img, n) {
  const sum = new Float64Array(n * n);
  const count = new Float64Array(n * n);
  for (let y = 0; y < img.height; y++) {
    const cy = Math.min(n - 1, Math.floor((y * n) / img.height));
    for (let x = 0; x < img.width; x++) {
      const c = cy * n + Math.min(n - 1, Math.floor((x * n) / img.width));
      sum[c] += lumaAt(img, x, y);
      count[c] += 1;
    }
  }
  return Array.from(sum, (s, c) => (count[c] ? s / count[c] : 0));
}

/** { grid, n, hotspot:{x,y} } for a decoded RGBA image ({ width, height, data }). */
export function valueMap(img, n = GRID_DEFAULT) {
  const fine = cellMeans(img, HOTSPOT_GRID);
  let best = 0;
  for (let c = 1; c < fine.length; c++) if (fine[c] > fine[best]) best = c;
  const hotspot = {
    x: ((best % HOTSPOT_GRID) + 0.5) / HOTSPOT_GRID,
    y: (Math.floor(best / HOTSPOT_GRID) + 0.5) / HOTSPOT_GRID,
  };
  return { n, grid: cellMeans(img, n), hotspot };
}

const ffmpegToPng = (bin, args) =>
  execFileSync(bin, args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });

/** Decode PNG or JPEG bytes to RGBA. JPEG needs ffmpeg (`preflight` / `run` injectable). */
export function decodeImage(bytes, filePath, { preflight, run = ffmpegToPng } = {}) {
  const fmt = sniffImageFormat(bytes);
  if (fmt === "png") return decodePng(bytes);
  if (fmt !== "jpeg")
    throw new Error(`${filePath} is ${fmt ?? "not a recognised image"}; PNG or JPEG only`);
  const ff = preflight ?? ffmpegPreflight();
  if (!ff.ok)
    throw new Error(
      `${filePath} is JPEG and decoding it needs ffmpeg: ${ff.reason}. ${ff.hint} — or convert it to PNG first (\`ffmpeg -i <in> <out>.png\` or \`magick <in> <out>.png\`)`,
    );
  const args = ["-v", "error", "-i", filePath, "-f", "image2pipe", "-vcodec", "png", "-"];
  return decodePng(run(ff.bin, args));
}

const r4 = (v) => Math.round(v * 10000) / 10000;

/** Compare two value maps of the same grid size. All numbers are normalized. */
export function compareValueMaps(ref, cand) {
  if (ref.n !== cand.n) throw new Error("value maps use different grid sizes");
  const diffs = ref.grid.map((v, i) => Math.abs(v - cand.grid[i]));
  let worst = 0;
  for (let i = 1; i < diffs.length; i++) if (diffs[i] > diffs[worst]) worst = i;
  const dx = cand.hotspot.x - ref.hotspot.x;
  const dy = cand.hotspot.y - ref.hotspot.y;
  return {
    grid: ref.n,
    gridDelta: r4(diffs.reduce((a, b) => a + b, 0) / diffs.length),
    maxCellDelta: r4(diffs[worst]),
    maxCell: { col: worst % ref.n, row: Math.floor(worst / ref.n) },
    refHotspot: { x: r4(ref.hotspot.x), y: r4(ref.hotspot.y) },
    candidateHotspot: { x: r4(cand.hotspot.x), y: r4(cand.hotspot.y) },
    hotspotOffset: { dx: r4(dx), dy: r4(dy) },
    hotspotDistance: r4(Math.hypot(dx, dy)),
  };
}

function render(r, refPath, candPath) {
  return [
    `[jen-value-map] ${refPath} -> ${candPath} (grid ${r.grid}x${r.grid})`,
    `  grid delta      ${r.gridDelta} (mean |luma diff|, 0..1); worst cell col ${r.maxCell.col} row ${r.maxCell.row} = ${r.maxCellDelta}`,
    `  hotspot         ref (${r.refHotspot.x}, ${r.refHotspot.y}) -> candidate (${r.candidateHotspot.x}, ${r.candidateHotspot.y})`,
    `  hotspot offset  dx ${r.hotspotOffset.dx}, dy ${r.hotspotOffset.dy}, distance ${r.hotspotDistance} (normalized)`,
  ].join("\n");
}

export function main(argv) {
  const pos = [];
  let n = GRID_DEFAULT;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") json = true;
    else if (argv[i] === "--grid") n = Number(argv[++i]);
    else pos.push(argv[i]);
  }
  if (pos.length !== 2 || !Number.isInteger(n) || n < 1 || n > 64) {
    console.error(
      "usage: jen-value-map.mjs <ref.png|jpg> <candidate.png|jpg> [--grid N (1-64)] [--json]",
    );
    return EXIT.unverifiable;
  }
  const missing = pos.filter((p) => !existsSync(p));
  if (missing.length) {
    console.error(
      `[jen-value-map] input image not on disk: ${missing.map((p) => resolve(p)).join(", ")}`,
    );
    return EXIT.absent;
  }
  let ref;
  let cand;
  try {
    ref = valueMap(decodeImage(readFileSync(pos[0]), pos[0]), n);
    cand = valueMap(decodeImage(readFileSync(pos[1]), pos[1]), n);
  } catch (e) {
    console.error(`[jen-value-map] cannot decode input: ${e.message}`);
    return EXIT.unverifiable;
  }
  const r = compareValueMaps(ref, cand);
  console.log(json ? JSON.stringify(r, null, 2) : render(r, pos[0], pos[1]));
  return EXIT.pass;
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
