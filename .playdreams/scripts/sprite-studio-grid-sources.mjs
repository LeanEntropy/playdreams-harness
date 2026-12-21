// Where a sprite sheet's frame grid is RECORDED, as pure parsers over file text (no fs). Each
// returns hints keyed by the texture they describe; sprite-studio-grid-detect.mjs scans the project,
// resolves the paths (contained) and ranks the hints. A hint names its `rule` and its `from` file.
//   Godot .tscn/.tres  Sprite2D/Sprite3D hframes/vframes ("sprite"), a CanvasItemMaterial's
//                      particles_anim_h/v_frames on a node drawing the texture ("particles"),
//                      SpriteFrames animations whose frames are AtlasTexture regions ("spriteframes"),
//                      an AtlasTexture region at the origin ("atlas region"), and any custom resource
//                      with h/v frame or cell fields that references the texture, or is referenced by
//                      a node drawing it, or whose `<stem>_cols/_rows` keys name it ("config").
//   Unity .meta        spriteMode Multiple and its sprite rects ("unity meta"; origin bottom-left).
//   Web atlas JSON     TexturePacker hash/array and Phaser multiatlas frames ("atlas json").
// Adapted from a field project's studio-assets grid reader (its dev/tools/studio-assets).

const HEADER = /^\[(\w+)([^\]]*)\]\s*$/;
const ATTR = /(\w+)="([^"]*)"/g;
const PROP = /^([A-Za-z_][\w/]*) = (.*)$/;
const REF = /^(ExtResource|SubResource)\("([^"]+)"\)$/;
const RECT = /^Rect2\(\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+)\s*\)$/;
const num = (v) => {
  const s = String(v ?? "").trim();
  const n = s === "" ? Number.NaN : Number(s);
  return Number.isFinite(n) ? n : null;
};
const pos = (v) => Number.isInteger(v) && v > 0;

/** The sections of a .tscn / .tres. */
export function parseGodot(text) {
  const ext = new Map();
  const subs = new Map();
  const nodes = [];
  let resource = null;
  let current = null;
  let last = null;
  for (const line of String(text).split(/\r?\n/)) {
    const h = line.match(HEADER);
    if (h) {
      const attrs = Object.fromEntries([...h[2].matchAll(ATTR)].map((m) => [m[1], m[2]]));
      current = { props: {} };
      last = null;
      if (h[1] === "ext_resource") ext.set(attrs.id, attrs.path);
      else if (h[1] === "sub_resource")
        subs.set(attrs.id, { type: attrs.type, props: current.props });
      else if (h[1] === "node")
        nodes.push({ name: attrs.name, type: attrs.type, props: current.props });
      else if (h[1] === "resource") resource = current.props;
      continue;
    }
    if (!current) continue;
    const p = line.match(PROP);
    if (p) {
      current.props[p[1]] = p[2];
      last = p[1];
    } else if (last && line.trim()) current.props[last] += `\n${line}`;
  }
  return { ext, subs, nodes, resource };
}

const refOf = (v) => {
  const m = String(v ?? "")
    .trim()
    .match(REF);
  return m ? { kind: m[1], id: m[2] } : null;
};
const rectOf = (v) => {
  const m = String(v ?? "")
    .trim()
    .match(RECT);
  return m ? { x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) } : null;
};

// The res:// path a value draws, directly or through an AtlasTexture: { res, region }.
function textureOf(doc, value) {
  const r = refOf(value);
  if (r?.kind === "ExtResource") return { res: doc.ext.get(r.id) ?? null, region: null };
  const sub = r ? doc.subs.get(r.id) : null;
  if (sub?.type !== "AtlasTexture") return null;
  const atlas = refOf(sub.props.atlas);
  return atlas?.kind === "ExtResource"
    ? { res: doc.ext.get(atlas.id) ?? null, region: rectOf(sub.props.region) }
    : null;
}

// A custom resource's grid fields, whatever its script calls them.
const COLS = ["hframes", "h_frames", "columns", "cols"];
const ROWS = ["vframes", "v_frames", "rows"];
function configGrid(props) {
  const pick = (keys) => keys.map((k) => num(props[k])).find((n) => pos(n)) ?? null;
  const g = {
    cols: pick(COLS),
    rows: pick(ROWS),
    frameW: pick(["frame_w", "frame_width", "cell_w", "cell_width"]),
    frameH: pick(["frame_h", "frame_height", "cell_h", "cell_height"]),
    frames: pick(["frames", "frame_count"]),
    fps: num(props.fps) > 0 ? num(props.fps) : null,
  };
  return g.cols || (g.frameW && g.frameH) ? g : null;
}

/** `<prefix>_cols/_rows/_frames/_fps` groups in a config resource: [{ prefix, cols, rows, ... }]. */
export function prefixGrids(props) {
  const groups = new Map();
  for (const [key, value] of Object.entries(props ?? {})) {
    const m = key.match(/^(.+)_(cols|columns|hframes|rows|vframes|frames|fps)$/);
    if (!m || num(value) == null) continue;
    const g = groups.get(m[1]) ?? { prefix: m[1] };
    const field =
      { cols: "cols", columns: "cols", hframes: "cols", rows: "rows", vframes: "rows" }[m[2]] ??
      m[2];
    g[field] = num(value);
    groups.set(m[1], g);
  }
  return [...groups.values()].filter((g) => pos(g.cols) && pos(g.rows));
}

// The top-level {...} items of a SpriteFrames `animations` array literal (strings respected).
function animationItems(text) {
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
    else if (c === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (c === "}" && --depth === 0 && start >= 0) out.push(text.slice(start, i + 1));
  }
  return out;
}

/**
 * Hints from one Godot document: [{ res, hint }] (res:// paths; the caller maps them). `configs`
 * maps a res:// config path to its grid, so a node naming a config and a texture links the two.
 */
export function godotHints(doc, from, configs = new Map()) {
  const out = [];
  const add = (res, hint) => res && out.push({ res, hint: { ...hint, from } });
  if (doc.resource) {
    const g = configGrid(doc.resource);
    for (const v of Object.values(doc.resource)) {
      const t = textureOf(doc, v);
      if (g && t?.res) add(t.res, { rule: "config", ...g });
    }
  }
  const sets = [...doc.subs.values()].filter((s) => s.type === "SpriteFrames");
  if (doc.resource?.animations) sets.push({ props: doc.resource });
  for (const s of sets)
    for (const item of animationItems(String(s.props.animations ?? ""))) {
      const rects = new Map();
      for (const m of item.matchAll(/"texture":\s*(SubResource\("[^"]+"\))/g)) {
        const t = textureOf(doc, m[1]);
        if (t?.res && t.region) rects.set(t.res, [...(rects.get(t.res) ?? []), t.region]);
      }
      const fps = num(item.match(/"speed":\s*([-\d.]+)/)?.[1]);
      const name = item.match(/"name":\s*&?"([^"]*)"/)?.[1] ?? "default";
      for (const [res, list] of rects)
        if (list.length > 1) add(res, { rule: "spriteframes", anim: name, rects: list, fps });
    }
  for (const sub of doc.subs.values()) {
    if (sub.type !== "AtlasTexture") continue;
    const atlas = refOf(sub.props.atlas);
    const region = rectOf(sub.props.region);
    if (atlas?.kind === "ExtResource" && region && region.x === 0 && region.y === 0)
      add(doc.ext.get(atlas.id), { rule: "atlas region", frameW: region.w, frameH: region.h });
  }
  for (const node of doc.nodes) {
    const t = textureOf(doc, node.props.texture);
    if (!t?.res) continue;
    const h = num(node.props.hframes);
    const v = num(node.props.vframes);
    if ((pos(h) || pos(v)) && (h ?? 1) * (v ?? 1) > 1)
      add(t.res, { rule: "sprite", cols: h ?? 1, rows: v ?? 1, frames: (h ?? 1) * (v ?? 1) });
    const mat = refOf(node.props.material ?? node.props.process_material);
    const m = mat?.kind === "SubResource" ? doc.subs.get(mat.id) : null;
    const ph = num(m?.props.particles_anim_h_frames);
    const pv = num(m?.props.particles_anim_v_frames);
    if (m && (pos(ph) || pos(pv)) && (ph ?? 1) * (pv ?? 1) > 1)
      add(t.res, {
        rule: "particles",
        cols: ph ?? 1,
        rows: pv ?? 1,
        frames: (ph ?? 1) * (pv ?? 1),
      });
    for (const value of Object.values(node.props)) {
      const r = refOf(value);
      const cfg = r?.kind === "ExtResource" ? configs.get(doc.ext.get(r.id)) : null;
      if (cfg) add(t.res, { rule: "config", ...cfg.grid, from: cfg.from });
    }
  }
  return out;
}

/** The config grid a .tres carries (for node links), or null. */
export const godotConfig = (doc) => (doc.resource ? configGrid(doc.resource) : null);

/** Unity sprite slicing: rects (top-left origin) when spriteMode is Multiple (2), else null. */
export function unityMetaRects(text, imageHeight) {
  const t = String(text);
  if (!/^\s*spriteMode:\s*2\s*$/m.test(t)) return null;
  const rects = [];
  const re =
    /rect:\s*\n\s*serializedVersion:\s*\d+\s*\n\s*x:\s*([-\d.]+)\s*\n\s*y:\s*([-\d.]+)\s*\n\s*width:\s*([-\d.]+)\s*\n\s*height:\s*([-\d.]+)/g;
  const sheet = t.indexOf("sprites:");
  for (const m of t.slice(Math.max(0, sheet)).matchAll(re)) {
    const [x, y, w, h] = m.slice(1, 5).map(Number);
    rects.push({ x, y: imageHeight - y - h, w, h });
  }
  return rects.length > 1 ? rects : null;
}

/** Atlas JSON (TexturePacker hash/array, Phaser multiatlas): [{ image, rects }] in listed order. */
export function atlasJsonRects(json) {
  const pages = Array.isArray(json?.textures) ? json.textures : [json];
  const out = [];
  for (const page of pages) {
    const image = page?.image ?? page?.meta?.image ?? json?.meta?.image;
    const frames = Array.isArray(page?.frames) ? page.frames : Object.values(page?.frames ?? {});
    const rects = frames
      .map((f) => f?.frame)
      .filter((r) => r && [r.x, r.y, r.w, r.h].every((n) => Number.isFinite(n)))
      .map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }));
    if (typeof image === "string" && rects.length > 1) out.push({ image, rects });
  }
  return out;
}
