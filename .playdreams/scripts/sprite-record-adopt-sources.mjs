// Where an existing sheet's frames and states are RECORDED, for adopting it into a sprite record
// (plan 2026-11-20 §6.4). Each reader takes the sheet (root-relative `rel`, its pixel `size`) and
// an fs, and returns { source, from, rects, states } or null; sprite-record-adopt.mjs tries them in
// the plan's order (the Godot readers live in sprite-record-adopt-godot.mjs). The Unity and atlas
// parsing is sprite-studio-grid-sources.mjs; this module adds what a record needs beyond the grid:
// states, loop, direction and per-frame time.
import { basename, dirname, extname } from "node:path";
import { atlasJsonRects, unityMetaRects } from "./sprite-studio-grid-sources.mjs";
import { rectsFromMeta } from "./sprite-studio-open-sheet.mjs";

export const DEFAULT_FPS = 12;
const MAX_TEXT = 4 * 1024 * 1024;
const DIRS = ["forward", "reverse", "pingpong", "pingpong_reverse"];
const posNum = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
const posInt = (v) => Number.isInteger(v) && v > 0;
export const join2 = (dir, name) => (dir && dir !== "." ? `${dir}/${name}` : name);
export const ms = (v) => Math.min(60_000, Math.max(1, Math.round(v)));
export const stemOf = (rel) => basename(rel, extname(rel));

export function readText(fs, root, rel) {
  try {
    const abs = `${root}/${rel}`;
    return fs.statSync(abs).size <= MAX_TEXT ? fs.readFileSync(abs, "utf8") : null;
  } catch {
    return null;
  }
}
const readJson = (fs, root, rel) => {
  const text = readText(fs, root, rel);
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
};

/** One state over `frames` (rect indices) at `fps`, each frame lasting 1000 / fps. */
export function evenState(name, frames, fps, loop = true) {
  const f = posNum(fps) ? fps : DEFAULT_FPS;
  const durations = frames.map(() => ms(1000 / f));
  return { name, frames, fps: f, loop, direction: "forward", repeat: null, durations };
}
export const allOf = (n) => Array.from({ length: n }, (_, i) => i);

/** Cells of a declared grid ({ cols, rows, frameW, frameH, frames }) inside `size`, or null. */
export function gridCells(size, g) {
  const fw = posInt(g.frameW) ? g.frameW : posInt(g.cols) ? Math.floor(size.width / g.cols) : 0;
  const fh = posInt(g.frameH) ? g.frameH : posInt(g.rows) ? Math.floor(size.height / g.rows) : 0;
  if (!(fw > 0 && fh > 0)) return null;
  const cols = posInt(g.cols) ? g.cols : Math.floor(size.width / fw);
  const rows = posInt(g.rows)
    ? g.rows
    : posInt(g.frames)
      ? Math.ceil(g.frames / cols)
      : Math.floor(size.height / fh);
  if (!(cols > 0 && rows > 0) || cols * fw > size.width || rows * fh > size.height) return null;
  const n = posInt(g.frames) ? Math.min(g.frames, cols * rows) : cols * rows;
  return allOf(n).map((i) => ({ x: (i % cols) * fw, y: Math.floor(i / cols) * fh, w: fw, h: fh }));
}

/** `<stem>.sheet.json` / `<stem>.neutral.json`: the studio's own sheet contracts. */
export function sheetJson(fs, root, rel, size) {
  for (const suffix of [".sheet.json", ".neutral.json"]) {
    const from = join2(dirname(rel), `${stemOf(rel)}${suffix}`);
    const meta = readJson(fs, root, from);
    if (!meta) continue;
    let rects;
    try {
      rects = rectsFromMeta(meta, size);
    } catch {
      rects = null;
    }
    if (!rects?.length) continue;
    let order = Array.isArray(meta.order) ? meta.order : allOf(rects.length);
    // A neutral sheet bakes ping-pong into `order` (n forward, then n-2 back): keep the forward leg.
    const n = meta.pingpong && order.length > 2 ? (order.length + 2) / 2 : order.length;
    order = order.slice(0, n);
    const st = evenState(
      meta.actionId ?? meta.name ?? "default",
      order,
      meta.fps,
      meta.loop !== false,
    );
    if (meta.pingpong) st.direction = "pingpong";
    if (Array.isArray(meta.durationsMs)) st.durations = meta.durationsMs.slice(0, n);
    return { source: "sheet-json", from, rects, states: [st] };
  }
  return null;
}

/** The JSON files beside the sheet that name it (same stem first): [{ from, json, same }]. */
export function besideJson(fs, root, rel) {
  const dir = dirname(rel);
  let names = [];
  try {
    names = fs.readdirSync(`${root}/${dir}`).filter((n) => /\.json$/i.test(n));
  } catch {
    return [];
  }
  const own = `${stemOf(rel)}.json`;
  names = names.filter((n) => !/\.(sheet|neutral)\.json$/i.test(n)).sort();
  names = [...names.filter((n) => n === own), ...names.filter((n) => n !== own)].slice(0, 64);
  const base = basename(rel);
  const out = [];
  for (const name of names) {
    const json = readJson(fs, root, join2(dir, name));
    if (!json || typeof json !== "object") continue;
    const images = [json.image, json.meta?.image, ...(json.textures ?? []).map((t) => t?.image)];
    const same = name === own;
    if (same || images.includes(base)) out.push({ from: join2(dir, name), json, same });
  }
  return out;
}

/** Aseprite JSON (hash or array): frameTags become states with ms durations. */
export function asepriteHint(cands) {
  for (const { from, json } of cands) {
    const meta = json.meta ?? {};
    if (!Array.isArray(meta.frameTags) && !/aseprite/i.test(String(meta.app ?? ""))) continue;
    const list = Array.isArray(json.frames) ? json.frames : Object.values(json.frames ?? {});
    const rects = list.map((f) => f?.frame).map((r) => r && { x: r.x, y: r.y, w: r.w, h: r.h });
    if (!rects.length || rects.some((r) => !r)) continue;
    const dur = list.map((f) => ms(posNum(f.duration) ? f.duration : 100));
    const state = (name, from_, to, direction = "forward", repeat = null) => {
      const frames = allOf(to - from_ + 1).map((i) => from_ + i);
      const durations = frames.map((i) => dur[i]);
      const mean = durations.reduce((a, b) => a + b, 0) / durations.length;
      const rep = Number(repeat);
      const loop = !(rep > 0);
      const dir = DIRS.includes(direction) ? direction : "forward";
      const fps = Math.max(1, Math.round(1000 / mean));
      return { name, frames, fps, loop, direction: dir, repeat: loop ? null : rep, durations };
    };
    const tags = (meta.frameTags ?? []).filter(
      (t) => Number.isInteger(t?.from) && Number.isInteger(t?.to) && t.from <= t.to,
    );
    const states = tags.length
      ? tags
          .filter((t) => t.to < rects.length)
          .map((t) => state(String(t.name || "default"), t.from, t.to, t.direction, t.repeat))
      : [state("default", 0, rects.length - 1)];
    if (states.length) return { source: "aseprite", from, rects, states };
  }
  return null;
}

/** TexturePacker hash/array or Phaser multiatlas naming the sheet: one state over its frames. */
export function atlasHint(cands, rel) {
  for (const { from, json } of cands) {
    const page = atlasJsonRects(json).find((p) => p.image === basename(rel));
    const states = [evenState("default", allOf(page?.rects.length ?? 0), DEFAULT_FPS)];
    if (page) return { source: "atlas", from, rects: page.rects, states };
  }
  return null;
}

/** A same-stem JSON with frameWidth / frameHeight / frames / columns / fps / loop. */
export function gridJsonHint(cands, size) {
  for (const { from, json } of cands) {
    if (!posInt(json.frameWidth) || !posInt(json.frameHeight)) continue;
    const rects = gridCells(size, {
      frameW: json.frameWidth,
      frameH: json.frameHeight,
      cols: json.columns,
      rows: json.rows,
      frames: typeof json.frames === "number" ? json.frames : null,
    });
    if (!rects) continue;
    const st = evenState("default", allOf(rects.length), json.fps, json.loop !== false);
    return { source: "grid-json", from, rects, states: [st] };
  }
  return null;
}

/** A Unity `.meta` slicing the sheet (spriteMode Multiple). */
export function unityHint(fs, root, rel, size) {
  const from = `${rel}.meta`;
  const text = readText(fs, root, from);
  const rects = text ? unityMetaRects(text, size.height) : null;
  return rects
    ? {
        source: "unity-meta",
        from,
        rects,
        states: [evenState("default", allOf(rects.length), DEFAULT_FPS)],
      }
    : null;
}
