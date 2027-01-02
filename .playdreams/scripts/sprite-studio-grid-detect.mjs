// Automatic grid and frame detection for "Open from gallery": the picker's load form opens
// pre-filled and the owner only confirms. A PURE, read-only scan of the project's own files: the
// walk never follows a link, skips harness state and build caches, and every texture a hint names
// must pass the art-gen containment rule (safeRepoPath) or the hint is dropped.
//
// Order of trust for one sheet: the studio's own .sheet.json/.neutral.json rects, then explicit
// rects (Godot SpriteFrames, a Unity .meta, an atlas JSON), then declared grids (a config resource,
// Sprite2D hframes/vframes, particles), then a frame size (an AtlasTexture region). The most
// specific source wins and every OTHER source that disagrees is listed. With none, a cheap pixel
// heuristic (transparent gutters, else a strip of square cells) answers, marked `guessed`. (Clip
// timing comes from the container: sprite-studio-open-detect.mjs detectClip.) The scan is cached per repo
// and invalidated on Rescan (clearGridCache) or when any scanned file's size or mtime moves.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { safeRepoPath } from "./art-gen-paths.mjs";
import { decodePng } from "./png-codec.mjs";
import {
  atlasJsonRects,
  godotConfig,
  godotHints,
  parseGodot,
  prefixGrids,
  unityMetaRects,
} from "./sprite-studio-grid-sources.mjs";

const SKIP_DIRS = new Set([
  ".git",
  ".playdreams",
  ".claude",
  "node_modules",
  ".godot",
  ".import",
  "Library",
  "Temp",
  "obj",
  "Logs",
]);
const RANK = {
  "sheet json": 9,
  spriteframes: 7,
  "unity meta": 7,
  "atlas json": 7,
  config: 6,
  sprite: 5,
  particles: 5,
  "atlas region": 3,
  "file names": 8,
  guessed: 1,
};
const MAX_TEXT = 4 * 1024 * 1024;
const fwd = (p) => String(p).split("\\").join("/");
const cache = new Map();

/** Drop the cached scan (the picker's Rescan). */
export const clearGridCache = (repoRoot) => (repoRoot ? cache.delete(repoRoot) : cache.clear());

function walk(repoRoot) {
  const files = [];
  const visit = (dir, depth) => {
    if (depth > 12) return;
    let entries;
    try {
      entries = readdirSync(join(repoRoot, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue; // never follow a link out of the repo
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) visit(rel, depth + 1);
      } else if (/\.(tscn|tres|json)$/i.test(e.name) || e.name === "project.godot") files.push(rel);
    }
  };
  visit("", 0);
  return files;
}

function signature(repoRoot, files) {
  return files
    .map((f) => {
      try {
        const s = statSync(join(repoRoot, f));
        return `${f}:${s.size}:${s.mtimeMs}`;
      } catch {
        return `${f}:gone`;
      }
    })
    .join("|");
}

const readText = (repoRoot, rel) => {
  try {
    const abs = join(repoRoot, rel);
    return statSync(abs).size <= MAX_TEXT ? readFileSync(abs, "utf8") : null;
  } catch {
    return null;
  }
};

/** A hint target as a checked repo path, or null (escapes, links, outside the repo). */
function contained(repoRoot, rel) {
  try {
    return safeRepoPath(repoRoot, rel, "a grid source").toLowerCase();
  } catch {
    return null;
  }
}

function scan(repoRoot) {
  const files = walk(repoRoot);
  const sig = signature(repoRoot, files);
  const hit = cache.get(repoRoot);
  if (hit && hit.sig === sig) return hit;
  const roots = files.filter((f) => basename(f) === "project.godot").map((f) => fwd(dirname(f)));
  const resToRel = (res, fromRel) => {
    if (typeof res !== "string" || !res.startsWith("res://")) return null;
    const root = roots
      .filter((r) => r === "." || fromRel.startsWith(`${r}/`))
      .sort((a, b) => b.length - a.length)[0];
    if (root === undefined) return null;
    return root === "." ? res.slice(6) : `${root}/${res.slice(6)}`;
  };
  const hints = new Map();
  const add = (rel, hint) => {
    const key = rel && contained(repoRoot, rel);
    if (key) hints.set(key, [...(hints.get(key) ?? []), hint]);
  };
  const docs = [];
  const configs = new Map();
  const prefixes = [];
  for (const rel of files.filter((f) => /\.(tscn|tres)$/i.test(f))) {
    const text = readText(repoRoot, rel);
    if (text === null) continue;
    const doc = parseGodot(text);
    docs.push({ rel, doc });
    const grid = godotConfig(doc);
    const resPath = roots.length
      ? `res://${relative(roots.find((r) => rel.startsWith(`${r}/`)) ?? ".", rel)
          .split("\\")
          .join("/")}`
      : null;
    if (grid && resPath) configs.set(resPath, { grid, from: basename(rel) });
    for (const g of prefixGrids(doc.resource)) prefixes.push({ ...g, from: basename(rel) });
  }
  for (const { rel, doc } of docs)
    for (const { res, hint } of godotHints(doc, basename(rel), configs))
      add(resToRel(res, rel), hint);
  for (const rel of files.filter((f) => /\.json$/i.test(f))) {
    const text = readText(repoRoot, rel);
    if (!text?.includes('"frames"')) continue;
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      continue;
    }
    for (const page of atlasJsonRects(json))
      add(fwd(join(dirname(rel), page.image)), {
        rule: "atlas json",
        rects: page.rects,
        from: basename(rel),
      });
  }
  const out = { sig, hints, prefixes };
  cache.set(repoRoot, out);
  return out;
}

const sheetStem = (s) =>
  s.replace(/[_-](sheet|strip|atlas|frames|spritesheet)$/i, "").toLowerCase();

// A hint against the sheet's real pixels: { columns, rows, frames, rects, fps } or null.
function resolve(hint, w, h) {
  if (hint.rects) {
    const rects = hint.rects.filter(
      (r) => r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 && r.x + r.w <= w && r.y + r.h <= h,
    );
    return rects.length > 1
      ? { columns: null, rows: null, frames: rects.length, rects, fps: hint.fps ?? null }
      : null;
  }
  let { cols, rows } = hint;
  if (hint.frameW > 0 && hint.frameH > 0) {
    cols = cols > 0 ? cols : Math.floor(w / hint.frameW);
    rows =
      rows > 0
        ? rows
        : hint.frames > 0
          ? Math.ceil(hint.frames / cols)
          : Math.floor(h / hint.frameH);
    if (cols * hint.frameW > w || rows * hint.frameH > h) return null;
  } else if (!(cols > 0 && rows > 0) || w % cols !== 0 || h % rows !== 0) return null;
  if (cols * rows < 2) return null;
  const frames = hint.frames > 0 ? Math.min(hint.frames, cols * rows) : cols * rows;
  return { columns: cols, rows, frames, rects: null, fps: hint.fps ?? null };
}

/** Columns of all-transparent pixels split the sheet into cells; else a strip of square cells. */
export function guessGrid({ width: w, height: h, data }) {
  const empty = (len, at) => {
    for (let i = 0; i < len; i++) if (data[at(i) + 3] !== 0) return false;
    return true;
  };
  const runs = (n, isGap) => {
    let count = 0;
    let inCell = false;
    for (let i = 0; i < n; i++) {
      const gap = isGap(i);
      if (!gap && !inCell) count++;
      inCell = !gap;
    }
    return count;
  };
  const cols = runs(w, (x) => empty(h, (y) => (y * w + x) * 4));
  const rows = runs(h, (y) => empty(w, (x) => (y * w + x) * 4));
  if (cols * rows > 1 && w % cols === 0 && h % rows === 0)
    return { columns: cols, rows, frames: cols * rows, how: "transparent gutters" };
  if (w > h && w % h === 0) return { columns: w / h, rows: 1, frames: w / h, how: "square cells" };
  if (h > w && h % w === 0) return { columns: 1, rows: h / w, frames: h / w, how: "square cells" };
  return null;
}

const label = (g, from, rule) =>
  `${g.columns ? `${g.columns}x${g.rows} · ` : ""}${g.frames} frames · from ${from} (${rule})`;
const same = (a, b) => a.frames === b.frames && a.columns === b.columns && a.rows === b.rows;

/**
 * The detected grid of one PNG: { columns, rows, frames, rects, fps, rule, from, label, guessed,
 * others: [label] } or null (manual entry). `sheetMeta` = rects already read from .sheet.json.
 */
export function detectSheetGrid(
  repoRoot,
  rel,
  { sheetMeta = null, image = null, size = null, guess = true } = {},
) {
  const abs = join(repoRoot, rel);
  // A catalog card passes the recorded size and no guess, so listing never decodes every PNG.
  const img = image ?? (size && !guess ? size : decodePng(readFileSync(abs)));
  const found = [];
  if (sheetMeta?.length > 1)
    found.push({
      rule: "sheet json",
      from: `${basename(rel, extname(rel))}.sheet.json`,
      g: { columns: null, rows: null, frames: sheetMeta.length, rects: sheetMeta, fps: null },
    });
  const { hints, prefixes } = scan(repoRoot);
  const key = contained(repoRoot, rel);
  const metaText = existsSync(`${abs}.meta`) ? readText(repoRoot, `${rel}.meta`) : null;
  const unity = metaText ? unityMetaRects(metaText, img.height) : null;
  const all = [...(hints.get(key) ?? [])];
  if (unity) all.push({ rule: "unity meta", rects: unity, from: `${basename(rel)}.meta` });
  const stem = sheetStem(basename(rel, extname(rel)));
  for (const p of prefixes) if (p.prefix.toLowerCase() === stem) all.push({ rule: "config", ...p });
  for (const hint of all) {
    const g = resolve(hint, img.width, img.height);
    if (g)
      found.push({
        rule: hint.anim ? `${hint.rule} "${hint.anim}"` : hint.rule,
        base: hint.rule,
        from: hint.from,
        g,
      });
  }
  const rankOf = (f) => RANK[f.base ?? f.rule] ?? 0;
  found.sort((a, b) => rankOf(b) - rankOf(a));
  if (!found.length) {
    if (!guess || !img.data) return null;
    const g = guessGrid(img);
    if (!g) return null;
    return {
      ...g,
      rects: null,
      fps: null,
      rule: "guessed",
      from: g.how,
      label: `${g.columns}x${g.rows} · ${g.frames} frames · guessed from ${g.how}`,
      guessed: true,
      others: [],
    };
  }
  const best = found[0];
  const others = found
    .slice(1)
    .filter((f) => !same(f.g, best.g))
    .map((f) => label(f.g, f.from, f.rule));
  return {
    ...best.g,
    rule: best.rule,
    from: best.from,
    label: label(best.g, best.from, best.rule),
    guessed: false,
    others: [...new Set(others)],
  };
}
