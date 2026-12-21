import "./lib/script-run.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { encodePng } from "./png-codec.mjs";
import { loadSlots, validateSlots } from "./slots.mjs";

// Greybox emitter for the slot contract (plan v2 I3). Structural replaceability
// is the whole art deliverable of the slice: a coloured box at the correct size
// with the correct pivot beats a beautiful extraction at the wrong proportions,
// because dropping real art in later must be mechanical and must shift nothing.
//
// The output is deliberately measurable, not decorative. Opaque pixels appear
// ONLY inside contentBounds, so a replacement asset's alpha content bounds can
// be compared against the declaration by slot-validate — which is the check that
// catches "identical canvas dimensions, shifted silhouette".

const DEFAULT_FILL = [0x6b, 0x72, 0x80, 0xff]; // neutral grey — greybox, not art
const PIVOT_MARK = [0xff, 0x2d, 0x55, 0xff]; // one saturated crosshair, easy to spot
const BORDER = [0x2f, 0x34, 0x3d, 0xff];

const put = (data, w, x, y, rgba) => {
  const o = (y * w + x) * 4;
  data[o] = rgba[0];
  data[o + 1] = rgba[1];
  data[o + 2] = rgba[2];
  data[o + 3] = rgba[3];
};

// Pure: flat RGBA for one slot. Transparent everywhere outside contentBounds so
// the content bounds are recoverable from the file itself.
export function renderGreybox(slot, { fill = DEFAULT_FILL } = {}) {
  const { w, h } = slot.canvas;
  const b = slot.contentBounds ?? { x: 0, y: 0, w, h };
  const data = new Uint8Array(w * h * 4); // zeroed == fully transparent
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) {
      const edge = x === b.x || y === b.y || x === b.x + b.w - 1 || y === b.y + b.h - 1;
      put(data, w, x, y, edge ? BORDER : fill);
    }
  }
  // Pivot crosshair, clamped into the canvas: the pivot must survive the round
  // trip into engine metadata, and an eyeball check is worth one drawn pixel row.
  const px = Math.min(w - 1, Math.max(0, Math.round(slot.pivot.x * w)));
  const py = Math.min(h - 1, Math.max(0, Math.round(slot.pivot.y * h)));
  for (let x = Math.max(b.x, px - 3); x <= Math.min(b.x + b.w - 1, px + 3); x++)
    put(data, w, x, py, PIVOT_MARK);
  for (let y = Math.max(b.y, py - 3); y <= Math.min(b.y + b.h - 1, py + 3); y++)
    put(data, w, px, y, PIVOT_MARK);
  return { width: w, height: h, data };
}

// A `frames` slot emits one file per frame; a slot with VARIANTS emits one file
// per variant; every other representation emits one. The representation is NOT
// inferred from the file count — that inversion is how a tween gets a frame count
// it never agreed to.
//
// Variants are not frames and the distinction is load-bearing. A mahjong symbol
// slot takes forty-two DIFFERENT images that are alternatives to each other; an
// animation takes N images that are a sequence. Emitting one greybox for a
// forty-two-variant slot is what makes a build look replaceable while having
// nowhere to put forty-one of the real files.
export function greyboxFileNames(slot) {
  if (slot.representation === "frames") {
    const n = slot.frameCount ?? 1;
    return Array.from({ length: n }, (_, i) => `${slot.id}_${String(i).padStart(2, "0")}.png`);
  }
  const variants = slot.variantCount ?? 1;
  if (variants > 1) {
    return Array.from(
      { length: variants },
      (_, i) => `${slot.id}_${String(i).padStart(2, "0")}.png`,
    );
  }
  return [`${slot.id}.png`];
}

export function emitGreybox(doc, outDir, { writeFn = writeFileSync, mkdirFn = mkdirSync } = {}) {
  const { ok, errors } = validateSlots(doc);
  if (!ok)
    throw new Error(
      `refusing to emit greybox for an invalid slots document:\n  ${errors.join("\n  ")}`,
    );
  mkdirFn(outDir, { recursive: true });
  const written = [];
  for (const slot of doc.slots) {
    const img = renderGreybox(slot);
    const png = encodePng(img);
    for (const name of greyboxFileNames(slot)) {
      writeFn(join(outDir, name), png);
      written.push({ slot: slot.id, file: name, w: img.width, h: img.height, state: slot.state });
    }
  }
  return written;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const arg = (flag) => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv[i + 1];
  };
  const slotsPath = arg("--slots");
  const outDir = arg("--out");
  if (!slotsPath || !outDir) {
    console.error("usage: slot-greybox.mjs --slots <slots.json> --out <dir>");
    process.exit(1);
  }
  try {
    const doc = loadSlots(slotsPath);
    const written = emitGreybox(doc, outDir);
    for (const w of written) console.log(`[V] ${w.file}  ${w.w}x${w.h}  (${w.slot}, ${w.state})`);
    console.log(`greybox: ${written.length} file(s) -> ${outDir}`);
    process.exit(0);
  } catch (err) {
    console.error(String(err?.message || err));
    process.exit(1);
  }
}

export const HERE = dirname(fileURLToPath(import.meta.url));
