// The Sprites sheet editor's server half: read a sheet's frames (or a frame set's files), then save
// the kept frames, in the owner's order, as a NEW sheet with lineage to its source. The pack is
// jen-frames-atlas packSheet, the same sheet assembly the studio's own export uses. The source is
// never written: the new sheet takes the next free `<stem>-edit-N.png` beside it (or under
// art/sheets/ when the source sits in harness state), checked by the art-gen --out rule. The source
// is read where the studio reads it; the new files and their record land in the caller's resolved
// checkout only (`target`, art-write-root.mjs; plan 2026-11-18 §9.3), under that asset's lock.
//
// Frame rectangles come from where they are recorded: the `<stem>.sheet.json` / `.neutral.json`
// beside the PNG, then every project source sprite-studio-grid-detect.mjs reads (Godot, Unity,
// atlas JSON), then a pixel guess. Only when all fail does the owner give `columns` and `rows`;
// an owner-given grid always wins, and the cells are then the sheet split evenly.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname } from "node:path";
import { pathKey } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import {
  resolveWritePath,
  targetForRoot,
  WriteTargetError,
  withAssetLock,
} from "./art-write-root.mjs";
import { packSheet } from "./jen-frames-atlas.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { detectSheetGrid } from "./sprite-studio-grid-detect.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { resolvePick, sheetMetaPath } from "./sprite-studio-open.mjs";

export const MAX_GRID = 64;
export const MAX_FRAMES = 1024;
const refuse = (code, message) => {
  throw new StoreError(code, message);
};
const nat = (v) => Number.isInteger(v) && v >= 0;
const pos = (v) => Number.isInteger(v) && v > 0;

function gridInt(v, what) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MAX_GRID)
    refuse("BAD_FIELD", `${what} must be 1-${MAX_GRID}`);
  return n;
}

/** Rects from recorded metadata, or null when it names neither rects nor a grid. */
export function rectsFromMeta(meta, size) {
  const inside = (r) => r.x + r.w <= size.width && r.y + r.h <= size.height;
  if (Array.isArray(meta?.frames) && meta.frames.length) {
    const rects = meta.frames.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }));
    if (rects.every((r) => nat(r.x) && nat(r.y) && pos(r.w) && pos(r.h) && inside(r))) return rects;
    refuse("BAD_SHEET", "the sheet metadata's frame rectangles do not fit the sheet");
  }
  const { columns, rows, cellWidth, cellHeight } = meta ?? {};
  if (![columns, rows, cellWidth, cellHeight].every(pos)) return null;
  const pad = nat(meta.texture?.padding) ? meta.texture.padding : 0;
  const ext = nat(meta.texture?.extrude) ? meta.texture.extrude : 0;
  const count = pos(meta.frameCount) ? Math.min(meta.frameCount, columns * rows) : columns * rows;
  const rects = [];
  for (let i = 0; i < count; i++) {
    const x = pad + (i % columns) * (cellWidth + 2 * ext + pad) + ext;
    const y = pad + Math.floor(i / columns) * (cellHeight + 2 * ext + pad) + ext;
    rects.push({ x, y, w: cellWidth, h: cellHeight });
  }
  if (!rects.every(inside)) refuse("BAD_SHEET", "the sheet metadata's grid does not fit the sheet");
  return rects;
}

/** An even split of the sheet into columns x rows cells (the first `frames` of them). */
export function gridRects(size, columns, rows, frames = null) {
  const w = Math.floor(size.width / columns);
  const h = Math.floor(size.height / rows);
  if (w < 1 || h < 1) refuse("BAD_FIELD", "that grid is finer than the sheet");
  const n = frames == null ? columns * rows : Math.min(frames, columns * rows);
  return Array.from({ length: n }, (_, i) => ({
    x: (i % columns) * w,
    y: Math.floor(i / columns) * h,
    w,
    h,
  }));
}

function readMeta(abs) {
  const p = sheetMetaPath(abs);
  if (!p) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    refuse("BAD_SHEET", `${basename(p)} is not readable JSON`);
  }
}

/**
 * The frames of a picked sheet or frame set: { source, width, height, frames: [{index,x,y,w,h}],
 * fps, needsGrid, grid }. `opts` = { columns, rows, frames } from the load form; a recorded
 * grid/rects wins unless the owner names a grid. needsGrid = no metadata and no grid given.
 */
export function inspectSheet(studio, sel, opts = {}) {
  const pick = resolvePick(studio, sel, "sheet");
  const source = { artId: pick.artId, path: pick.rel, sha256: pick.sha256 };
  if (pick.kind === "sequence") {
    const frames = pick.frames.map((f, index) => {
      const img = decodePng(readFileSync(f.abs));
      return { index, path: f.rel, x: 0, y: 0, w: img.width, h: img.height };
    });
    return { source, kind: "sequence", frames, needsGrid: false, fps: 12 };
  }
  const img = decodePng(readFileSync(pick.abs));
  const size = { width: img.width, height: img.height };
  const columns = gridInt(opts.columns, "columns");
  const rows = gridInt(opts.rows, "rows");
  const count = opts.frames == null || opts.frames === "" ? null : Number(opts.frames);
  if (count !== null && (!Number.isInteger(count) || count < 1))
    refuse("BAD_FIELD", "frames must be a whole number from 1");
  if (Boolean(columns) !== Boolean(rows)) refuse("BAD_FIELD", "name both columns and rows");
  const meta = readMeta(pick.abs);
  const metaRects = meta ? rectsFromMeta(meta, size) : null;
  // Every recorded source, ranked (sprite-studio-grid-detect.mjs); the owner's grid overrides it.
  const detected = detectSheetGrid(studio.repoRoot, pick.rel, { sheetMeta: metaRects, image: img });
  let rects = null;
  if (columns) rects = gridRects(size, columns, rows, count);
  else if (detected?.rects) rects = detected.rects;
  else if (detected) rects = gridRects(size, detected.columns, detected.rows, detected.frames);
  const fps = pos(meta?.fps) ? meta.fps : (detected?.fps ?? 12);
  const base = { source, kind: "sheet", width: size.width, height: size.height, fps, detected };
  if (!rects) return { ...base, frames: [], needsGrid: true };
  const frames = rects.slice(0, MAX_FRAMES).map((r, index) => ({ index, ...r }));
  return { ...base, frames, needsGrid: false, fromMeta: !columns };
}

function crop(img, r) {
  const data = Buffer.alloc(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const from = ((r.y + y) * img.width + r.x) * 4;
    img.data.copy(data, y * r.w * 4, from, from + r.w * 4);
  }
  return { data, width: r.w, height: r.h };
}

/** One frame of a picked sheet or frame set as PNG bytes (the editor's tiles). */
export function frameBytes(studio, sel, opts = {}, index = 0) {
  const view = inspectSheet(studio, sel, opts);
  if (!Number.isInteger(index) || index < 0 || index >= view.frames.length)
    refuse("NOT_FOUND", "no such frame");
  const pick = resolvePick(studio, sel, "sheet");
  if (view.kind === "sequence") return readFileSync(pick.frames[index].abs);
  return encodePng(crop(decodePng(readFileSync(pick.abs)), view.frames[index]));
}

/**
 * The next free `<stem>-edit-N` beside the source, inside `where` (a resolved target, or a bare
 * root): art/sheets/ for a source in harness state; a destination owned by another checkout is
 * refused (PATH_OTHER_CHECKOUT), never moved.
 */
export function editTarget(where, sourceRel) {
  const target = typeof where === "string" ? targetForRoot(where) : where;
  const stem = basename(sourceRel, extname(sourceRel)).replace(/-edit-\d+$/, "");
  let dir = dirname(sourceRel).split("\\").join("/");
  try {
    resolveWritePath(target, `${dir}/${stem}-edit-1.png`);
  } catch (e) {
    if (e?.code === "PATH_OTHER_CHECKOUT") throw e;
    dir = "art/sheets";
  }
  for (let n = 1; n < 10000; n++) {
    const rel = `${dir}/${stem}-edit-${n}.png`;
    const abs = resolveWritePath(target, rel);
    if (!existsSync(abs) && !existsSync(resolveWritePath(target, sheetJsonOf(rel)))) return rel;
  }
  refuse("BAD_PATH", "no free name for the edited sheet");
}
const sheetJsonOf = (rel) => rel.replace(/\.png$/, ".sheet.json");

/**
 * Save the kept frames as a NEW sheet. `keep` lists frame indices (from inspectSheet) in play
 * order. Writes `<new>.png` + `<new>.sheet.json` (with `lineage`), registers it as derived from
 * the source, and returns { path, json, artId, frameCount, lineage }. The source is never touched.
 */
export function saveSheetEdit(
  studio,
  sel,
  { keep, columns, rows, frames, fps, now = () => new Date() } = {},
  target,
) {
  if (!target?.root)
    throw new WriteTargetError(
      "WORKDIR_REQUIRED",
      "a sheet save needs the checkout it writes into",
    );
  const view = inspectSheet(studio, sel, { columns, rows, frames });
  if (view.needsGrid)
    refuse("NEEDS_GRID", "this sheet records no frame grid: give columns and rows");
  if (!Array.isArray(keep) || keep.length === 0) refuse("BAD_FIELD", "keep at least one frame");
  if (
    keep.length > MAX_FRAMES ||
    !keep.every((i) => Number.isInteger(i) && i >= 0 && i < view.frames.length)
  )
    refuse("BAD_FIELD", `keep lists frame indices 0-${view.frames.length - 1}`);
  const rate = fps === undefined ? view.fps : Number(fps);
  if (!Number.isInteger(rate) || rate < 1 || rate > 120) refuse("BAD_FIELD", "fps must be 1-120");
  const pick = resolvePick(studio, sel, "sheet");
  const sheetImg = view.kind === "sheet" ? decodePng(readFileSync(pick.abs)) : null;
  const cells = keep.map((i) =>
    view.kind === "sheet"
      ? crop(sheetImg, view.frames[i])
      : decodePng(readFileSync(pick.frames[i].abs)),
  );
  const rel = editTarget(target, view.source.path);
  const name = basename(rel, ".png");
  let packed;
  try {
    packed = packSheet(cells, { name, fps: rate, loop: true });
  } catch (e) {
    refuse("BAD_FIELD", e.message.replace(/^atlas: /, ""));
  }
  const lineage = {
    op: "sheet-edit",
    source: view.source,
    kept: keep,
    sourceFrames: view.frames.length,
  };
  const abs = resolveWritePath(target, rel);
  const jsonRel = sheetJsonOf(rel);
  const jsonAbs = resolveWritePath(target, jsonRel);
  const contract = {
    ...packed.contract,
    frames: packed.rects.map((r, index) => ({ index, ...r })),
    lineage,
  };
  withAssetLock(target.root, target, pathKey(rel), () => {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, encodePng(packed.sheet), { flag: "wx" });
    writeFileSync(jsonAbs, `${JSON.stringify(contract, null, 2)}\n`, { flag: "wx" });
  });
  const rec = recordArt(target.root, {
    files: [abs],
    origin: "derived",
    label: name,
    parents: view.source.artId ? [view.source.artId] : [],
    generator: {
      tool: "sprite-studio-sheet-edit",
      op: "sheet-edit",
      params: { kept: keep, fps: rate },
    },
    now,
  });
  return { path: rel, json: jsonRel, artId: rec.artId ?? null, frameCount: keep.length, lineage };
}
