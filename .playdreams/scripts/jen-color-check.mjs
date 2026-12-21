// jen-color-check — advisory colour drift between a reference image and a render, cell by cell.
//
// Answers "is the render greyer, more saturated, darker or brighter than the reference, and
// where?" with numbers, or says plainly why it cannot. It never blocks anything and never returns
// a number for a pair it cannot compare fairly (letterbox/pillarbox bars, mismatched aspect, a
// review composite, an undecodable file). "status: pass" only means a measurement was taken.
//
// Method: each image is split into the same grid of normalized cells (or the boxes of a regions
// map). Per cell we average HSV saturation, (max-min)/max, and HSV value, max/255, both on 0..1,
// sampling at most ~64x64 pixels per cell so 4K captures stay fast. Alpha policy: composite over
// black (colour scaled by alpha). Every delta is render minus reference, rounded to 3 decimals.
//
// Inputs: two PNG or JPEG files (JPEG needs ffmpeg). Regions map JSON:
//   { "regions": [ { "name": "sky", "ref": [x,y,w,h], "render": [x,y,w,h] } ] }  (0..1 boxes)
// Exit codes: 0 measured, 2 unavailable or bad usage, 3 an input file is absent.
// usage: node .playdreams/scripts/jen-color-check.mjs <ref.png|jpg> <render.png|jpg>
//          [--regions map.json] [--grid N] [--aspect-tol F] [--json]
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { sniffImageFormat } from "./image-bytes.mjs";
import { decodeImage } from "./jen-value-map.mjs";
import { detectBars, hasBars, overlapsBars } from "./lib/image-bars.mjs";
import { readTextChunks } from "./png-text-chunk.mjs";
import { EXIT } from "./verdict.mjs";

export { detectBars };

/** tEXt keyword jen-composite.mjs stamps on its output; this tool refuses such files. */
export const COMPOSITE_KEYWORD = "playdreams-composite";

/** Advisory flag thresholds on the 0..1 scale. */
export const THRESHOLDS = Object.freeze({ sat: 0.05, satCell: 0.15, val: 0.08, valCell: 0.2 });

const TOOL = "jen-color-check";
const USAGE =
  "usage: node .playdreams/scripts/jen-color-check.mjs <ref.png|jpg> <render.png|jpg> [--regions map.json] [--grid N] [--aspect-tol F] [--json]";
const MAX_SAMPLES_PER_AXIS = 64;
const SLACK = 1e-4;

const round3 = (v) => Math.round(v * 1000) / 1000 + 0;
const unavailable = (status, reason) => ({
  tool: TOOL,
  verdict: "unavailable",
  status,
  advisory: true,
  reason,
});

// Mean HSV saturation and value over a normalized box of one image.
function boxStats(img, box) {
  const { width: W, height: H, data } = img;
  const x0 = Math.min(W - 1, Math.max(0, Math.round(box.x * W)));
  const y0 = Math.min(H - 1, Math.max(0, Math.round(box.y * H)));
  const x1 = Math.max(x0 + 1, Math.min(W, Math.round((box.x + box.w) * W)));
  const y1 = Math.max(y0 + 1, Math.min(H, Math.round((box.y + box.h) * H)));
  const sx = Math.max(1, Math.floor((x1 - x0) / MAX_SAMPLES_PER_AXIS));
  const sy = Math.max(1, Math.floor((y1 - y0) / MAX_SAMPLES_PER_AXIS));
  let [sat, val, n] = [0, 0, 0];
  for (let y = y0; y < y1; y += sy) {
    for (let x = x0; x < x1; x += sx) {
      const i = (y * W + x) * 4;
      const a = data[i + 3] / 255;
      const hi = Math.max(data[i], data[i + 1], data[i + 2]) * a;
      const lo = Math.min(data[i], data[i + 1], data[i + 2]) * a;
      sat += hi > 0 ? (hi - lo) / hi : 0;
      val += hi / 255;
      n++;
    }
  }
  return { s: sat / n, v: val / n };
}

function gridCells(grid) {
  const out = [];
  const step = 1 / grid;
  for (let row = 0; row < grid; row++)
    for (let col = 0; col < grid; col++) {
      const box = { x: col * step, y: row * step, w: step, h: step };
      out.push({ id: { col, row }, ref: box, render: box });
    }
  return out;
}

// Largest absolute delta; the first one wins a tie.
function summarize(cells, key) {
  let [worst, sum] = [cells[0], 0];
  for (const c of cells) {
    sum += c[key];
    if (Math.abs(c[key]) > Math.abs(worst[key])) worst = c;
  }
  const { dS, dV, ...id } = worst;
  return { meanDelta: round3(sum / cells.length), worstCell: { delta: worst[key], ...id } };
}

const where = (cell) =>
  cell.name !== undefined ? `"${cell.name}"` : `col ${cell.col}, row ${cell.row}`;
const signed = (v) => (v > 0 ? `+${v}` : `${v}`);

/** Advisory sentences from a measured result's saturation/brightness summaries. */
export function flagsFor({ saturation, brightness }, t = THRESHOLDS) {
  const flags = [];
  const [s, v] = [saturation.meanDelta, brightness.meanDelta];
  if (s <= -t.sat) flags.push(`render is greyer than the reference (saturation ${signed(s)})`);
  if (s >= t.sat)
    flags.push(`render is more saturated than the reference (saturation ${signed(s)})`);
  const sw = saturation.worstCell;
  if (Math.abs(sw.delta) >= t.satCell)
    flags.push(`saturation is off in one region: ${where(sw)} by ${signed(sw.delta)}`);
  if (v <= -t.val) flags.push(`render is darker than the reference (brightness ${signed(v)})`);
  if (v >= t.val) flags.push(`render is brighter than the reference (brightness ${signed(v)})`);
  const vw = brightness.worstCell;
  if (Math.abs(vw.delta) >= t.valCell)
    flags.push(`brightness is off in one region: ${where(vw)} by ${signed(vw.delta)}`);
  return flags;
}

/** Measure two decoded RGBA images. Returns a measured or an unavailable result. */
export function colorCheck(ref, render, opts = {}) {
  const grid = opts.grid ?? 4;
  const aspectTol = opts.aspectTol ?? 0.02;
  const regions = Array.isArray(opts.regions) && opts.regions.length ? opts.regions : null;
  const refBars = detectBars(ref);
  const renderBars = detectBars(render);
  let plan;
  if (regions) {
    for (const r of regions) {
      if (overlapsBars(r.ref, refBars) || overlapsBars(r.render, renderBars))
        return unavailable(
          "unverifiable",
          `region "${r.name}" overlaps a letterbox/pillarbox bar; map it inside the picture area`,
        );
    }
    plan = regions.map((r) => ({ id: { name: r.name }, ref: r.ref, render: r.render }));
  } else {
    if (hasBars(refBars) || hasBars(renderBars))
      return unavailable(
        "unverifiable",
        "an input is letterboxed/pillarboxed; crop the bars off or pass --regions",
      );
    const refAspect = ref.width / ref.height;
    const renderAspect = render.width / render.height;
    if (Math.abs(refAspect / renderAspect - 1) > aspectTol)
      return unavailable(
        "unverifiable",
        `aspect ratios differ (reference ${refAspect.toFixed(3)}, render ${renderAspect.toFixed(3)}, tolerance ${aspectTol}); capture the same shot or pass --regions`,
      );
    plan = gridCells(grid);
  }
  const cells = plan.map((p) => {
    const a = boxStats(ref, p.ref);
    const b = boxStats(render, p.render);
    return { ...p.id, dS: round3(b.s - a.s), dV: round3(b.v - a.v) };
  });
  const result = {
    tool: TOOL,
    verdict: "measured",
    status: "pass",
    advisory: true,
    mode: regions ? "regions" : "grid",
    ...(regions ? { regions: regions.length } : { grid }),
    saturation: summarize(cells, "dS"),
    brightness: summarize(cells, "dV"),
  };
  result.flags = flagsFor(result);
  result.cells = cells;
  return result;
}

const inUnit = (n) => typeof n === "number" && Number.isFinite(n) && n >= -SLACK && n <= 1 + SLACK;
function toBox(arr) {
  if (!Array.isArray(arr) || arr.length !== 4 || !arr.every(inUnit)) return null;
  const [x, y, w, h] = arr;
  if (w <= 0 || h <= 0 || x + w > 1 + SLACK || y + h > 1 + SLACK) return null;
  return { x, y, w, h };
}

// Returns { regions } or { error }.
function loadRegions(path) {
  let doc;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { error: `cannot read regions map ${path}: ${e.message}` };
  }
  const list = doc?.regions;
  if (!Array.isArray(list) || list.length === 0)
    return { error: `regions map ${path} needs a non-empty "regions" array` };
  const regions = [];
  for (const [i, item] of list.entries()) {
    const name = typeof item?.name === "string" && item.name ? item.name : `region-${i}`;
    const ref = toBox(item?.ref);
    const render = toBox(item?.render);
    if (!ref || !render)
      return {
        error: `region "${name}" in ${path} needs ref and render boxes of 4 numbers [x,y,w,h] in 0..1 with w,h > 0 that stay inside the image`,
      };
    regions.push({ name, ref, render });
  }
  return { regions };
}

function isComposite(bytes) {
  if (sniffImageFormat(bytes) !== "png") return false;
  try {
    return readTextChunks(bytes).some((t) => t.keyword === COMPOSITE_KEYWORD);
  } catch {
    return false;
  }
}

/** File-level entry: never throws. */
export function colorCheckFiles(refPath, renderPath, opts = {}) {
  const paths = [refPath, renderPath];
  const missing = paths.filter((p) => !p || !existsSync(p));
  if (missing.length)
    return unavailable(
      "absent",
      `input not found: ${missing.map((p) => (p ? resolve(p) : "(none)")).join(", ")}`,
    );
  let regions;
  if (opts.regionsPath) {
    const loaded = loadRegions(resolve(opts.regionsPath));
    if (loaded.error) return unavailable("unverifiable", loaded.error);
    regions = loaded.regions;
  }
  const images = [];
  for (const p of paths) {
    const abs = resolve(p);
    let bytes;
    try {
      bytes = readFileSync(abs);
    } catch (e) {
      return unavailable("unverifiable", `cannot decode ${abs}: ${e.message}`);
    }
    if (isComposite(bytes))
      return unavailable(
        "unverifiable",
        `${abs} is a review composite from jen-composite.mjs; pass the two source images instead`,
      );
    try {
      images.push(decodeImage(bytes, abs));
    } catch (e) {
      return unavailable("unverifiable", `cannot decode ${abs}: ${e.message}`);
    }
  }
  return colorCheck(images[0], images[1], { grid: opts.grid, aspectTol: opts.aspectTol, regions });
}

function parseArgs(argv) {
  const out = { paths: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--regions") {
      out.regionsPath = argv[++i];
      if (!out.regionsPath) return null;
    } else if (a === "--grid") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 16) return null;
      out.grid = n;
    } else if (a === "--aspect-tol") {
      const n = Number(argv[++i] || Number.NaN);
      if (!Number.isFinite(n) || n < 0 || n >= 1) return null;
      out.aspectTol = n;
    } else if (a.startsWith("-")) return null;
    else out.paths.push(a);
  }
  return out.paths.length === 2 ? out : null;
}

function report(r) {
  const p = `[${TOOL}]`;
  const cell = (w) => `${w.delta} at ${where(w)}`;
  const lines = [
    `${p} measured (${r.mode === "grid" ? `${r.grid}x${r.grid} grid` : `${r.regions} regions`}) — advisory only, read the flags`,
    `${p} saturation mean delta ${r.saturation.meanDelta} (worst cell ${cell(r.saturation.worstCell)})`,
    `${p} brightness mean delta ${r.brightness.meanDelta} (worst cell ${cell(r.brightness.worstCell)})`,
  ];
  const flags = r.flags.length ? r.flags.map((f) => `${p} flag: ${f}`) : [`${p} no flags`];
  return [...lines, ...flags].join("\n");
}

/** CLI body; returns the exit code. */
export function main(argv) {
  const args = parseArgs(argv);
  if (!args) {
    process.stderr.write(`${USAGE}\n`);
    return EXIT.unverifiable;
  }
  const r = colorCheckFiles(args.paths[0], args.paths[1], args);
  if (args.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  else if (r.verdict === "measured") process.stdout.write(`${report(r)}\n`);
  else process.stderr.write(`[${TOOL}] unavailable: ${r.reason}\n`);
  if (r.verdict === "measured") return EXIT.pass;
  return r.status === "absent" ? EXIT.absent : EXIT.unverifiable;
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
