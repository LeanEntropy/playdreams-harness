// The Godot readers for adopting a sheet (plan 2026-11-20 §6.4): a SpriteFrames resource drawing
// the sheet (each animation a state, speed, loop, per-frame duration) and a config resource grid
// (referenced by the sheet's resource, linked by a node that draws it, or keyed by its stem). The
// .tscn/.tres parsing is sprite-studio-grid-sources.mjs; the walk never follows a link.
import { dirname } from "node:path";
import {
  allOf,
  evenState,
  gridCells,
  join2,
  ms,
  readText,
  stemOf,
} from "./sprite-record-adopt-sources.mjs";
import { godotConfig, godotHints, parseGodot, prefixGrids } from "./sprite-studio-grid-sources.mjs";

const MAX_FILES = 20_000;
const SKIP_DIRS = new Set([".git", ".playdreams", ".claude", ".godot", ".import", "node_modules"]);

/** The Godot project holding `rel`: { resRoot, sheetRes, docs: [{ rel, doc }] } or null. */
export function godotDocs(fs, root, rel) {
  let dir = dirname(rel);
  while (!fs.existsSync(`${root}/${join2(dir, "project.godot")}`)) {
    if (dir === "." || dir === "") return null;
    dir = dirname(dir);
  }
  const resRoot = dir === "" ? "." : dir;
  const prefix = resRoot === "." ? "" : `${resRoot}/`;
  const files = [];
  const visit = (d, depth) => {
    if (depth > 12 || files.length >= MAX_FILES) return;
    let entries;
    try {
      entries = fs.readdirSync(`${root}/${d}`, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const r = join2(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) visit(r, depth + 1);
      } else if (/\.(tscn|tres)$/i.test(e.name)) files.push(r);
    }
  };
  visit(resRoot, 0);
  const docs = [];
  for (const f of files.sort()) {
    const text = readText(fs, root, f);
    if (text !== null)
      docs.push({ rel: f, res: `res://${f.slice(prefix.length)}`, doc: parseGodot(text) });
  }
  return { sheetRes: `res://${rel.slice(prefix.length)}`, docs };
}

// The top-level {...} items of a SpriteFrames `animations` array literal (strings respected).
function items(text) {
  const out = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{" && depth++ === 0) start = i;
    else if (c === "}" && --depth === 0 && start >= 0) out.push(text.slice(start, i + 1));
  }
  return out;
}

const RECT = /Rect2\(\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+)\s*\)/;

/** A Godot SpriteFrames drawing the sheet: each animation a state, speed, loop, per-frame duration. */
export function spriteFramesHint(g) {
  for (const { rel, doc } of g?.docs ?? []) {
    const sets = [...doc.subs.values()]
      .filter((s) => s.type === "SpriteFrames")
      .map((s) => s.props);
    if (doc.resource?.animations) sets.push(doc.resource);
    const rects = [];
    const key = new Map();
    const states = [];
    for (const props of sets)
      for (const item of items(String(props.animations ?? ""))) {
        const speed = Number(item.match(/"speed":\s*([-\d.]+)/)?.[1]);
        const fps = speed > 0 ? speed : 5;
        const frames = [];
        const durations = [];
        for (const m of item.slice(1, -1).matchAll(/\{([^{}]*)\}/g)) {
          const id = m[1].match(/"texture":\s*SubResource\("([^"]+)"\)/)?.[1];
          const sub = id ? doc.subs.get(id) : null;
          const atlas = String(sub?.props.atlas ?? "").match(/ExtResource\("([^"]+)"\)/)?.[1];
          const r = String(sub?.props.region ?? "").match(RECT);
          if (sub?.type !== "AtlasTexture" || doc.ext.get(atlas) !== g.sheetRes || !r) continue;
          const [x, y, w, h] = r.slice(1, 5).map(Number);
          const k = `${x},${y},${w},${h}`;
          if (!key.has(k)) key.set(k, rects.push({ x, y, w, h }) - 1);
          const d = Number(m[1].match(/"duration":\s*([-\d.]+)/)?.[1]);
          frames.push(key.get(k));
          durations.push(ms(((d > 0 ? d : 1) * 1000) / fps));
        }
        if (!frames.length) continue;
        const name = item.match(/"name":\s*&?"([^"]*)"/)?.[1] || "default";
        const loop = !/"loop":\s*false/.test(item);
        states.push({ name, frames, fps, loop, direction: "forward", repeat: null, durations });
      }
    if (states.length) return { source: "spriteframes", from: rel, rects, states };
  }
  return null;
}

/** A Godot config resource grid for the sheet: referenced by it, linked by a node, or by stem. */
export function configHint(g, rel, size) {
  if (!g) return null;
  const configs = new Map();
  for (const d of g.docs) {
    const grid = godotConfig(d.doc);
    if (grid) configs.set(d.res, { grid, from: d.rel });
  }
  const stem = stemOf(rel)
    .replace(/[_-](sheet|strip|atlas|frames|spritesheet)$/i, "")
    .toLowerCase();
  for (const d of g.docs) {
    const found = godotHints(d.doc, d.rel, configs).find(
      (x) => x.res === g.sheetRes && x.hint.rule === "config",
    )?.hint;
    const prefix = prefixGrids(d.doc.resource).find((p) => p.prefix.toLowerCase() === stem);
    // A node-linked grid comes back named after the scene; name the config resource that holds it.
    const cfg =
      found &&
      [...configs.values()].find((c) => Object.entries(c.grid).every(([k, v]) => found[k] === v));
    const grid = found
      ? { ...found, from: cfg?.from ?? found.from }
      : prefix
        ? { ...prefix, from: d.rel }
        : null;
    const rects = grid && gridCells(size, grid);
    if (rects)
      return {
        source: "config",
        from: grid.from,
        rects,
        states: [evenState("default", allOf(rects.length), grid.fps)],
      };
  }
  return null;
}
