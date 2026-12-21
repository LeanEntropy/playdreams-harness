// jen-contact-sheet — N candidate images on one labelled sheet, at the sizes they will be played at, over dark, light and (optionally) a real game capture.
//
// A picture for choosing by eye, never a score. One block per candidate: a header with its id and
// pixel size (and its intent, when given), then one row per background (DARK, LIGHT, CAPTURE) with
// the candidate drawn at each play size (--at, a box in px; `full` = its own size, capped at 256),
// each cell labelled with the pixel size actually shown. --mode logo adds the small sizes a logo
// or icon must survive (16 and 24 px). Pure image code (png-codec + the reference-evidence
// layout helpers jen-composite.mjs draws with), no browser. The PNG carries jen-color-check's
// COMPOSITE_KEYWORD mark, so the sheet itself is never measured as art.
//
// Inputs: candidate PNG/JPEG paths, or --manifest <json> [{ path, id?, intent? }]. --intent gives
// every positional candidate the same intent line.
// Exit codes: 0 written, 2 bad usage or undecodable input, 3 an input file is absent.
// usage: node .playdreams/scripts/jen-contact-sheet.mjs --out sheet.png <a.png> [<b.png> ...]
//          [--at 32,64,full] [--capture game.png] [--mode logo] [--intent "<text>"] [--manifest m.json]
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, resolve } from "node:path";
import { cliWritePath } from "./art-write-root.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { COMPOSITE_KEYWORD } from "./jen-color-check.mjs";
import { decodeImage } from "./jen-value-map.mjs";
import { cover, fitBox, over, resample } from "./lib/image-fit.mjs";
import { embedTextChunk } from "./png-text-chunk.mjs";
import { canvas, fillRect, INK, rectOutline, text, toPng } from "./reference-evidence.mjs";
import { EXIT } from "./verdict.mjs";

const USAGE =
  'usage: node .playdreams/scripts/jen-contact-sheet.mjs --out sheet.png <a.png> [<b.png> ...] [--at 32,64,full] [--capture game.png] [--mode logo] [--intent "<text>"] [--manifest m.json]';
export const BACKGROUNDS = [
  { name: "DARK", rgb: [22, 22, 26] },
  { name: "LIGHT", rgb: [236, 236, 236] },
];
export const LOGO_SIZES = [16, 24];
export const FULL_CAP = 256;
const PAD = 12;
const GAP = 10;
const ROW_LABEL_W = 60; // the background name column
const CELL_LABEL_H = 14; // under each cell
const HEAD_H = 20; // id + pixel size line (scale 2)
const INTENT_H = 12; // intent line (scale 1)
const BLOCK_GAP = 16;
const SHEET_BG = [40, 40, 46];

/** "32,64,full" -> [32, 64, "full"]; throws on anything else. Logo mode prepends 16 and 24. */
export function parseSizes(at = "32,64,full", mode) {
  const sizes = String(at)
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((s) => {
      if (s === "full") return "full";
      const n = Number(s);
      if (!Number.isInteger(n) || n < 8 || n > 1024)
        throw new Error(`--at sizes are integers 8..1024 or "full" (got "${s}")`);
      return n;
    });
  if (!sizes.length) throw new Error("--at needs at least one size");
  const all = mode === "logo" ? [...LOGO_SIZES, ...sizes] : sizes;
  return [...new Set(all)];
}

const boxFor = (img, size) =>
  size === "full" ? Math.min(FULL_CAP, Math.max(img.width, img.height)) : size;

/**
 * candidates = [{ id, image, intent? }] -> { sheet, labels }. `labels` lists every text drawn
 * (headers, intents, cell sizes) in order, so a caller can check what the sheet says.
 */
export function buildContactSheet(candidates, { sizes = [32, 64, "full"], capture } = {}) {
  if (!Array.isArray(candidates) || !candidates.length)
    throw new Error("buildContactSheet needs at least one candidate");
  const bgs = capture ? [...BACKGROUNDS, { name: "CAPTURE", image: capture }] : BACKGROUNDS;
  const blocks = candidates.map((c) => {
    const boxes = sizes.map((s) => boxFor(c.image, s));
    const rowH = Math.max(...boxes) + CELL_LABEL_H;
    const width = ROW_LABEL_W + boxes.reduce((s, b) => s + b + GAP, 0);
    const head = HEAD_H + (c.intent ? INTENT_H : 0);
    return { c, boxes, rowH, width, height: head + bgs.length * (rowH + GAP) };
  });
  const width = PAD * 2 + Math.max(...blocks.map((b) => b.width));
  const height =
    PAD * 2 + blocks.reduce((s, b) => s + b.height, 0) + BLOCK_GAP * (blocks.length - 1);
  const sheet = canvas(width, height, SHEET_BG);
  const labels = [];
  const say = (s, x, y, ink, scale) => {
    labels.push(s);
    text(sheet, s, x, y, ink, scale);
  };
  let y = PAD;
  for (const b of blocks) {
    const { c } = b;
    say(`${c.id}  ${c.image.width}X${c.image.height}`, PAD, y, INK.head, 2);
    let rowY = y + HEAD_H;
    if (c.intent) {
      const room = Math.floor((width - PAD * 2) / 6) - 8;
      const line = String(c.intent).replace(/\s+/g, " ").trim();
      say(
        `INTENT: ${line.length > room ? `${line.slice(0, room - 3)}...` : line}`,
        PAD,
        rowY,
        INK.mark2,
        1,
      );
      rowY += INTENT_H;
    }
    for (const bg of bgs) {
      text(sheet, bg.name, PAD, rowY + 2, INK.dim, 1);
      let x = PAD + ROW_LABEL_W;
      for (const box of b.boxes) {
        const fit = fitBox(c.image, box);
        const cellY = rowY + (b.rowH - CELL_LABEL_H - box);
        if (bg.image) over(sheet, cover(bg.image, box, box), x, cellY);
        else fillRect(sheet, x, cellY, box, box, bg.rgb);
        const shown = resample(c.image, fit.w, fit.h);
        over(
          sheet,
          shown,
          x + Math.floor((box - fit.w) / 2),
          cellY + Math.floor((box - fit.h) / 2),
        );
        rectOutline(sheet, x - 1, cellY - 1, box + 2, box + 2, INK.dim, 1);
        say(`${fit.w}X${fit.h}`, x, cellY + box + 4, INK.head, 1);
        x += box + GAP;
      }
      rowY += b.rowH + GAP;
    }
    y += b.height + BLOCK_GAP;
  }
  return { sheet, labels };
}

const refuse = (status, reason) => ({ status, reason });
const idOf = (p) => basename(p, extname(p));

function readCandidates(inputs, opts) {
  const list = inputs.map((p) => ({ path: p, intent: opts.intent }));
  if (opts.manifest) {
    const m = JSON.parse(readFileSync(resolve(opts.manifest), "utf8"));
    if (!Array.isArray(m))
      throw new Error("--manifest must be a JSON array of { path, id?, intent? }");
    for (const e of m) list.push({ path: e.path, id: e.id, intent: e.intent });
  }
  return list.map((e) => ({ ...e, path: resolve(String(e.path ?? "")) }));
}

/** File-level entry: never throws. */
export function contactSheetFiles(inputs, opts = {}) {
  try {
    if (!opts.out) return refuse("unverifiable", `--out is required. ${USAGE}`);
    let sizes;
    try {
      sizes = parseSizes(opts.at, opts.mode);
    } catch (e) {
      return refuse("unverifiable", e.message);
    }
    if (opts.mode !== undefined && opts.mode !== "logo")
      return refuse("unverifiable", `--mode takes only "logo" (got "${opts.mode}")`);
    const list = readCandidates(Array.isArray(inputs) ? inputs : [], opts);
    if (!list.length) return refuse("unverifiable", `give at least one candidate image. ${USAGE}`);
    const paths = [...list.map((e) => e.path), ...(opts.capture ? [resolve(opts.capture)] : [])];
    const missing = paths.filter((p) => !existsSync(p));
    if (missing.length) return refuse("absent", `input not found: ${missing.join(", ")}`);
    const decode = (p) => decodeImage(readFileSync(p), p);
    const candidates = [];
    for (const e of list) {
      try {
        candidates.push({ id: e.id ?? idOf(e.path), image: decode(e.path), intent: e.intent });
      } catch (err) {
        return refuse("unverifiable", `cannot decode ${e.path}: ${err.message}`);
      }
    }
    const capture = opts.capture ? decode(resolve(opts.capture)) : undefined;
    const { sheet, labels } = buildContactSheet(candidates, { sizes, capture });
    const png = embedTextChunk(toPng(sheet), COMPOSITE_KEYWORD, {
      contactSheet: candidates.length,
      inputs: list.map((e) => e.path),
    });
    const out = resolve(opts.out);
    // write-root: the CLI entry (main) passes a cliWritePath-checked --out
    mkdirSync(dirname(out), { recursive: true });
    // write-root: as above
    writeFileSync(out, png);
    return {
      status: "pass",
      out,
      width: sheet.width,
      height: sheet.height,
      labels,
      count: candidates.length,
    };
  } catch (e) {
    return refuse("unverifiable", `could not write the contact sheet: ${e.message}`);
  }
}

const VALUE_FLAGS = {
  "--out": "out",
  "--at": "at",
  "--capture": "capture",
  "--mode": "mode",
  "--intent": "intent",
  "--manifest": "manifest",
};

function parseArgs(argv) {
  const opts = {};
  const inputs = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (VALUE_FLAGS[a]) {
      if (argv[i + 1] === undefined) return { bad: `${a} needs a value` };
      opts[VALUE_FLAGS[a]] = argv[++i];
    } else if (a.startsWith("--")) return { bad: `unknown option ${a}` };
    else inputs.push(a);
  }
  return { inputs, opts };
}

/** CLI body; returns the exit code. */
export function main(argv) {
  const { inputs, opts, bad } = parseArgs(argv);
  if (bad) {
    process.stderr.write(`[jen-contact-sheet] ${bad}. ${USAGE}\n`);
    return EXIT.unverifiable;
  }
  let out;
  try {
    out = opts.out ? cliWritePath(opts.out) : undefined; // the cwd's checkout only
  } catch (e) {
    process.stderr.write(`[jen-contact-sheet] ${e.code ?? "REFUSED"}: ${e.message}\n`);
    return EXIT.unverifiable;
  }
  const r = contactSheetFiles(inputs, { ...opts, out });
  if (r.status === "pass") {
    process.stdout.write(
      `[jen-contact-sheet] wrote ${r.out} (${r.count} candidate${r.count === 1 ? "" : "s"}, ${r.width}x${r.height})\n`,
    );
    return EXIT.pass;
  }
  process.stderr.write(`[jen-contact-sheet] ${r.reason}\n`);
  return r.status === "absent" ? EXIT.absent : EXIT.unverifiable;
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
