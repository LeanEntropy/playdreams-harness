// jen-composite — one labelled review sheet: reference on the left, render on the right, a row per pair.
//
// A picture for judging by eye, never a score: nothing here computes, prints or returns a
// similarity number. Every image is scaled to one row height with its aspect kept (no stretch, no
// padding), outlined and labelled. The PNG carries a tEXt mark (jen-color-check's
// COMPOSITE_KEYWORD) listing the inputs, so jen-color-check refuses to measure the sheet itself.
//
// Inputs: an even number of PNG/JPEG paths, reference first in each pair (JPEG needs ffmpeg).
// --height is the row image height in px (integer 64..1080, default 360); --labels is one
// comma-separated pair of words (default REFERENCE,RENDER); --title adds a heading band.
// Exit codes: 0 written, 2 bad usage or undecodable input, 3 an input file is absent.
// usage: node .playdreams/scripts/jen-composite.mjs --out compare.png <ref1> <render1> [<ref2> <render2> ...]
//          [--height 360] [--labels "REFERENCE,RENDER"] [--title "<text>"]
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { COMPOSITE_KEYWORD } from "./jen-color-check.mjs";
import { decodeImage } from "./jen-value-map.mjs";
import { embedTextChunk } from "./png-text-chunk.mjs";
import { blit, canvas, INK, rectOutline, text, toPng } from "./reference-evidence.mjs";
import { EXIT } from "./verdict.mjs";

const USAGE =
  'usage: node .playdreams/scripts/jen-composite.mjs --out compare.png <ref1> <render1> [<ref2> <render2> ...] [--height 360] [--labels "REFERENCE,RENDER"] [--title "<text>"]';
const BACKGROUND = canvas(1, 1).data.slice(0, 3);
const PAD = 12; // outer margin on every side
const GAP = 8; // between reference and render in a row
const LABEL_BAND = 24; // under each row's images
const ROW_GAP = 12; // between rows
const TITLE_BAND = 30; // above the first row when a title is given
const TEXT_SCALE = 2;

/** Rescale to height `h`, aspect kept; opaque output with transparency flattened onto the background. */
export function scaleToHeight(img, h) {
  const w = Math.max(1, Math.round((img.width * h) / img.height));
  const out = { width: w, height: h, data: new Uint8Array(w * h * 4) };
  const fx = img.width / w;
  const fy = img.height / h;
  for (let oy = 0; oy < h; oy++) {
    const y0 = Math.min(img.height - 1, Math.floor(oy * fy));
    const y1 = Math.max(y0 + 1, Math.min(img.height, Math.floor((oy + 1) * fy)));
    for (let ox = 0; ox < w; ox++) {
      const x0 = Math.min(img.width - 1, Math.floor(ox * fx));
      const x1 = Math.max(x0 + 1, Math.min(img.width, Math.floor((ox + 1) * fx)));
      const acc = [0, 0, 0];
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = (y * img.width + x) * 4;
          const a = img.data[i + 3] / 255;
          for (let ch = 0; ch < 3; ch++) acc[ch] += img.data[i + ch] * a + BACKGROUND[ch] * (1 - a);
        }
      const n = (y1 - y0) * (x1 - x0);
      const o = (oy * w + ox) * 4;
      for (let ch = 0; ch < 3; ch++) out.data[o + ch] = Math.round(acc[ch] / n);
      out.data[o + 3] = 255;
    }
  }
  return out;
}

/** Lay the pairs out on one canvas; throws on an empty list. */
export function buildComposite(pairs, opts = {}) {
  if (!Array.isArray(pairs) || pairs.length === 0)
    throw new Error("buildComposite needs at least one [reference, render] pair");
  const h = opts.height ?? 360;
  const [refLabel, renderLabel] = (opts.labels ?? ["REFERENCE", "RENDER"]).map((s) =>
    String(s).toUpperCase(),
  );
  const rows = pairs.map(([a, b]) => [scaleToHeight(a, h), scaleToHeight(b, h)]);
  const inner = Math.max(...rows.map(([a, b]) => a.width + GAP + b.width));
  const titleBand = opts.title ? TITLE_BAND : 0;
  const rowsHeight = rows.length * (h + LABEL_BAND) + (rows.length - 1) * ROW_GAP;
  const c = canvas(PAD + inner + PAD, PAD + titleBand + rowsHeight + PAD);
  if (opts.title) text(c, String(opts.title).toUpperCase(), PAD, PAD, INK.head, TEXT_SCALE);
  const numbered = rows.length > 1;
  rows.forEach(([a, b], i) => {
    const y = PAD + titleBand + i * (h + LABEL_BAND + ROW_GAP);
    const placed = [
      [a, PAD, refLabel, INK.mark],
      [b, PAD + a.width + GAP, renderLabel, INK.mark2],
    ];
    for (const [img, x, label, ink] of placed) {
      blit(c, img, x, y);
      rectOutline(c, x - 1, y - 1, img.width + 2, img.height + 2, INK.dim, 1);
      text(c, numbered ? `${label} ${i + 1}` : label, x, y + h + 6, ink, TEXT_SCALE);
    }
  });
  return c;
}

const refuse = (status, reason) => ({ status, reason });

/** File-level entry: never throws. Paths come in pairs, reference first. */
export function compositeFiles(inputs, opts = {}) {
  try {
    if (!opts.out) return refuse("unverifiable", `--out is required. ${USAGE}`);
    const list = Array.isArray(inputs) ? inputs : [];
    if (list.length < 2 || list.length % 2 !== 0)
      return refuse(
        "unverifiable",
        `give the images in pairs, reference first then render (got ${list.length})`,
      );
    const height = opts.height ?? 360;
    if (!Number.isInteger(height) || height < 64 || height > 1080)
      return refuse("unverifiable", `--height must be an integer from 64 to 1080 (got ${height})`);
    if (opts.labels !== undefined && (!Array.isArray(opts.labels) || opts.labels.length !== 2))
      return refuse("unverifiable", "--labels needs exactly two comma-separated words");
    const abs = list.map((p) => resolve(String(p)));
    const missing = abs.filter((p) => !existsSync(p));
    if (missing.length) return refuse("absent", `input not found: ${missing.join(", ")}`);
    const images = [];
    for (const p of abs) {
      try {
        images.push(decodeImage(readFileSync(p), p));
      } catch (e) {
        return refuse("unverifiable", `cannot decode ${p}: ${e.message}`);
      }
    }
    const pairs = [];
    for (let i = 0; i < images.length; i += 2) pairs.push([images[i], images[i + 1]]);
    const sheet = buildComposite(pairs, { height, labels: opts.labels, title: opts.title });
    const png = embedTextChunk(toPng(sheet), COMPOSITE_KEYWORD, {
      pairs: pairs.length,
      inputs: abs,
    });
    const out = resolve(opts.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, png);
    return { status: "pass", out, width: sheet.width, height: sheet.height, pairs: pairs.length };
  } catch (e) {
    return refuse("unverifiable", `could not write the composite: ${e.message}`);
  }
}

function parseArgs(argv) {
  const opts = {};
  const inputs = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") opts.out = argv[++i];
    else if (a === "--height") opts.height = Number(argv[++i]);
    else if (a === "--labels")
      opts.labels = String(argv[++i] ?? "")
        .split(",")
        .map((s) => s.trim());
    else if (a === "--title") opts.title = argv[++i];
    else if (a.startsWith("--")) return { bad: a };
    else inputs.push(a);
  }
  return { inputs, opts };
}

/** CLI body; returns the exit code. */
export function main(argv) {
  const { inputs, opts, bad } = parseArgs(argv);
  if (bad) {
    process.stderr.write(`[jen-composite] unknown option ${bad}. ${USAGE}\n`);
    return EXIT.unverifiable;
  }
  const r = compositeFiles(inputs, opts);
  if (r.status === "pass") {
    process.stdout.write(
      `[jen-composite] wrote ${r.out} (${r.pairs} row${r.pairs === 1 ? "" : "s"}, ${r.width}x${r.height}; reference left, render right)\n`,
    );
    return EXIT.pass;
  }
  process.stderr.write(`[jen-composite] ${r.reason}\n`);
  return r.status === "absent" ? EXIT.absent : EXIT.unverifiable;
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
