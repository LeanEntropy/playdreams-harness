// jen-frames-atlas — pack a numbered frame sequence into ONE grid sprite sheet
// plus a machine-readable `<name>.sheet.json` contract.
//
// This is the ENGINE-FORK point of the video-to-frames pipeline. Everything
// before it (extract, matte, downscale, palette, registration) is engine-
// agnostic and operates on `f_001.png …`. Godot consumes that folder directly
// (load-until-missing, `sprite_loop.gd` / `sprite_death.gd`). Unity does NOT
// want 70 loose textures: its native unit is a sliced sprite SHEET driven by an
// AnimationClip, so the Unity branch packs here first.
//
// The grid is uniform and row-major from the top-left — exactly what Unity's
// grid slicer and every other sheet consumer expect. Frames must all be the same
// size (the cleaner's per-clip crop guarantees it); differing sizes are a hard
// error rather than a silent centre-pad, because padding would shift the subject
// between frames and destroy the registration the whole pipeline exists to keep.
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { cliWritePath } from "./art-write-root.mjs";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { orderCheck } from "./jen-frames-seam.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

export const SHEET_FORMAT_VERSION = 1;

// Near-square grid, so a long clip doesn't become a 70-cell-wide strip that
// blows past a mobile GPU's max texture dimension.
export function gridFor(count, { maxColumns = 0 } = {}) {
  if (!(count > 0)) throw new Error("atlas: no frames");
  let cols = Math.ceil(Math.sqrt(count));
  if (maxColumns > 0) cols = Math.min(cols, maxColumns);
  return { columns: cols, rows: Math.ceil(count / cols) };
}

// Blit a frame's RGBA into the sheet buffer at a cell origin. Straight copy —
// no resample, no re-encode, so a cleaned pixel survives the pack unchanged.
export function blit(dst, dstW, src, srcW, srcH, x0, y0) {
  for (let y = 0; y < srcH; y++) {
    const from = y * srcW * 4;
    const to = ((y0 + y) * dstW + x0) * 4;
    src.copy(dst, to, from, from + srcW * 4);
  }
}

// Repeat a cell's edge pixels outward `e` pixels on every side, corners included, so an engine that
// filters or mipmaps the sheet samples the frame's own edge instead of its neighbour.
export function extrudeCell(buf, sheetW, x0, y0, w, h, e) {
  const at = (x, y) => (y * sheetW + x) * 4;
  const copyPx = (fx, fy, tx, ty) => buf.copy(buf, at(tx, ty), at(fx, fy), at(fx, fy) + 4);
  for (let k = 1; k <= e; k++)
    for (let x = 0; x < w; x++) {
      copyPx(x0 + x, y0, x0 + x, y0 - k);
      copyPx(x0 + x, y0 + h - 1, x0 + x, y0 + h - 1 + k);
    }
  for (let k = 1; k <= e; k++)
    for (let y = -e; y < h + e; y++) {
      copyPx(x0, y0 + y, x0 - k, y0 + y);
      copyPx(x0 + w - 1, y0 + y, x0 + w - 1 + k, y0 + y);
    }
}

// Pure: decoded frames -> { sheet: {data,width,height}, contract, rects }.
export function packSheet(
  frames,
  { name, fps = 12, loop = true, eventFrame = null, maxColumns = 0, padding = 0, extrude = 0 },
) {
  if (frames.length === 0) throw new Error("atlas: no frames");
  const { width: cellW, height: cellH } = frames[0];
  for (const [i, f] of frames.entries()) {
    if (f.width !== cellW || f.height !== cellH)
      throw new Error(
        `atlas: frame ${i + 1} is ${f.width}x${f.height}, expected ${cellW}x${cellH} — all frames of a clip must share one size (re-run the cleaner on the whole clip so the letterbox crop is taken once)`,
      );
  }
  const { columns, rows } = gridFor(frames.length, { maxColumns });
  // Padding separates cells and borders the sheet; extrusion widens each cell's footprint. Both
  // default to 0, which is exactly the tight grid every existing caller gets.
  const pitchW = cellW + 2 * extrude + padding;
  const pitchH = cellH + 2 * extrude + padding;
  const width = columns * pitchW + padding;
  const height = rows * pitchH + padding;
  const data = Buffer.alloc(width * height * 4);
  const rects = frames.map((f, i) => {
    const x = padding + (i % columns) * pitchW + extrude;
    const y = padding + Math.floor(i / columns) * pitchH + extrude;
    blit(data, width, f.data, cellW, cellH, x, y);
    if (extrude > 0) extrudeCell(data, width, x, y, cellW, cellH, extrude);
    return { x, y, w: cellW, h: cellH };
  });
  const contract = {
    version: SHEET_FORMAT_VERSION,
    name,
    sheet: `${name}.png`,
    frameCount: frames.length,
    columns,
    rows,
    cellWidth: cellW,
    cellHeight: cellH,
    sheetWidth: width,
    sheetHeight: height,
    fps,
    loop,
    // Centre pivot keeps every frame registered to the same point, which is what
    // the offsets from jen-frames-register.mjs are measured against.
    pivot: { x: 0.5, y: 0.5 },
    ...(Number.isInteger(eventFrame) ? { eventFrame } : {}),
    source: "video-to-frames",
  };
  return { sheet: { data, width, height }, contract, rects };
}

// Read `f_*.png` from `framesDir`, pack, and write `<outDir>/<name>.png` +
// `<outDir>/<name>.sheet.json`. Returns both paths and the contract.
export function buildAtlas({ framesDir, outDir, name, fps, loop, eventFrame, maxColumns } = {}) {
  const paths = listFrames(framesDir);
  if (paths.length === 0) throw new Error(`atlas: no PNG frames in ${framesDir}`);
  // A gap, a duplicate or a stray PNG would be packed as a frame and loop silently (jen-frames-check).
  const order = orderCheck(paths);
  if (!order.ok)
    throw new Error(
      `atlas: ${framesDir} is not one clean sequence — gaps ${JSON.stringify(order.gaps)}, duplicates ${JSON.stringify(order.duplicates)}, unnumbered ${JSON.stringify(order.nonNumeric.map((p) => basename(p)))}; renumber or remove, then re-run (node .playdreams/scripts/jen-frames-check.mjs --frames <dir>)`,
    );
  const frames = paths.map((p) => {
    const png = decodePng(readFileSync(p));
    return { data: png.data, width: png.width, height: png.height };
  });
  const clipName = name || basename(framesDir);
  const { sheet, contract } = packSheet(frames, {
    name: clipName,
    fps,
    loop,
    eventFrame,
    maxColumns,
  });
  // write-root: buildAtlas's outDir is cliWritePath-checked at the CLI entry (its only caller)
  mkdirSync(outDir, { recursive: true });
  const pngPath = join(outDir, `${clipName}.png`);
  const jsonPath = join(outDir, `${clipName}.sheet.json`);
  writeFileSync(pngPath, encodePng(sheet)); // write-root: under outDir (above)
  writeFileSync(jsonPath, `${JSON.stringify(contract, null, 2)}\n`); // write-root: under outDir
  return { pngPath, jsonPath, contract };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const a = process.argv.slice(2);
  const opt = (f, d) => (a.indexOf(f) >= 0 ? a[a.indexOf(f) + 1] : d);
  const framesDir = opt("--frames");
  if (!framesDir) {
    console.error(
      "usage: node jen-frames-atlas.mjs --frames <dir> --out <dir> [--name <id>]\n" +
        "  [--fps 12] [--one-shot] [--event-frame N] [--max-columns N]",
    );
    process.exit(1);
  } else {
    try {
      const r = buildAtlas({
        framesDir,
        // The cwd's checkout only (art-write-root.mjs): refused anywhere else.
        outDir: cliWritePath(opt("--out", dirname(framesDir))),
        name: opt("--name"),
        fps: Number(opt("--fps", "12")),
        loop: !a.includes("--one-shot"),
        eventFrame: a.includes("--event-frame") ? Number(opt("--event-frame")) : null,
        maxColumns: Number(opt("--max-columns", "0")),
      });
      console.log(`[jen-frames-atlas] sheet    -> ${r.pngPath}`);
      console.log(`[jen-frames-atlas] contract -> ${r.jsonPath}`);
      console.log(
        `[jen-frames-atlas] ${r.contract.frameCount} frames, ${r.contract.columns}x${r.contract.rows} grid of ${r.contract.cellWidth}x${r.contract.cellHeight}`,
      );
    } catch (e) {
      console.error(`[jen-frames-atlas] ERROR: ${e.message}`);
      process.exit(1);
    }
  }
}
