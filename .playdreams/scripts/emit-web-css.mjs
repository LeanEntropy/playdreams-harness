// emit-web-css — every CSS emit-web.mjs writes, split out to keep both under the line cap: the
// per-element placement declarations (anchor presets, the full-bleed vs safe-area split) and the
// shared ui.css (tokens as CSS custom properties, named styles as classes, base layout, the safe-area
// root). Pure and byte-stable: same spec in -> same CSS out.
import { basename } from "node:path";
import { ANCHOR_PRESETS, sanitizeNodeName } from "./figma/figma-sanitize.mjs";
import { contentMargin } from "./ui-style-normalise.mjs";

export const cssStr = (s) =>
  String(s ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
export const cssName = (s) => sanitizeNodeName(s).toLowerCase();

// --- per-element placement (inline styles) ---
// anchor.preset -> where its point sits in the containing block, as [x, y] fractions; null = the
// preset STRETCHES on that axis. Same points mobile-ui-check measures with: the element's top-left
// is the anchor point + (offset_x, offset_y), sized by min_size.
const ANCHOR_POINT = {
  top_left: [0, 0],
  top_right: [1, 0],
  bottom_left: [0, 1],
  bottom_right: [1, 1],
  center_left: [0, 0.5],
  center_top: [0.5, 0],
  center_right: [1, 0.5],
  center_bottom: [0.5, 1],
  center: [0.5, 0.5],
  left_wide: [0, null],
  top_wide: [null, 0],
  right_wide: [1, null],
  bottom_wide: [null, 1],
  full_rect: [null, null],
};
const PRESET_BY_NUM = Object.fromEntries(Object.entries(ANCHOR_PRESETS).map(([k, v]) => [v, k]));
const presetName = (p) => (typeof p === "number" ? PRESET_BY_NUM[p] : p);

// One axis of a point anchor: fraction of the containing block + a px offset.
function axisPos(frac, off) {
  if (frac === 0) return `${off}px`;
  const pct = `${frac * 100}%`;
  if (off === 0) return pct;
  return off < 0 ? `calc(${pct} - ${-off}px)` : `calc(${pct} + ${off}px)`;
}

// Full-bleed art: drawn edge-to-edge, under cutouts. Only decorative kinds — text and controls
// always stay in the safe area, whatever their anchor.
const BLEED_KINDS = new Set(["image", "fill", "panel", "box"]);
const isFullRect = (el) =>
  el.anchor ? presetName(el.anchor.preset) === "full_rect" : el.anchor_preset === "full_rect";
export const isBleed = (el) => BLEED_KINDS.has(el.sem_node) && isFullRect(el);

// anchor -> absolute placement (point or stretch per axis); anchor_preset "full_rect" -> absolute
// fill; a bare min_size (no anchor) -> explicit box size, left to normal flow (a flex/grid item if the
// parent is one — CSS gives that for free, no parent-type tracking needed here).
export function layoutStyles(el) {
  const out = [];
  if (el.anchor) {
    const [ax, ay] = ANCHOR_POINT[presetName(el.anchor.preset)] ?? ANCHOR_POINT.top_left;
    const [w, h] = el.min_size ?? [];
    out.push("position: absolute");
    if (ax === null) out.push("left: 0", "right: 0");
    else out.push(`left: ${axisPos(ax, el.anchor.offset_x ?? 0)}`);
    if (ay === null) out.push("top: 0", "bottom: 0");
    else out.push(`top: ${axisPos(ay, el.anchor.offset_y ?? 0)}`);
    if (ax !== null && w != null) out.push(`width: ${w}px`);
    if (ay !== null && h != null) out.push(`height: ${h}px`);
  } else if (el.anchor_preset === "full_rect") {
    out.push("position: absolute", "inset: 0", "width: 100%", "height: 100%");
  } else if (el.min_size) {
    const [w, h] = el.min_size;
    out.push(`width: ${w}px`, `height: ${h}px`);
  }
  return out;
}

// --- ui.css: project-wide tokens + named styles + base layout scaffolding ---
// Safe area: the screen root is edge-to-edge (full-bleed art lives there); every other element sits
// under a `.pd-safe` box inset by env(safe-area-inset-*). It is POSITIONED, so it is the containing
// block of every anchored (position: absolute) descendant — padding on the root would move flow
// content only. The insets read 0 unless the host page's viewport meta has `viewport-fit=cover`.
const BASE_RULES = [
  `.pd-screen {
  position: relative;
  box-sizing: border-box;
  overflow: hidden;
  font-family: sans-serif;
}
.pd-safe {
  position: absolute;
  inset: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
}`,
  `.pd-vstack { display: flex; flex-direction: column; }
.pd-hstack { display: flex; flex-direction: row; }
.pd-grid { display: grid; }`,
  `.pd-scroll { overflow: auto; }
.pd-spacer { flex: 1 1 auto; }`,
  `.pd-button { font: inherit; cursor: pointer; }
.pd-image { object-fit: cover; }
.pd-vslider { writing-mode: vertical-lr; }`,
  `.pd-el-wrap { display: inline-flex; align-items: center; gap: 6px; }`,
];

// A generic style_definition (already token-resolved to hex by ui-resolve) -> CSS declaration lines.
function styleDeclLines(def) {
  const out = [];
  if (def.bg_color) out.push(`background-color: ${def.bg_color};`);
  if (def.font_color) out.push(`color: ${def.font_color};`);
  if (def.corner_radius != null) {
    if (typeof def.corner_radius === "number") out.push(`border-radius: ${def.corner_radius}px;`);
    else {
      const c = def.corner_radius;
      if (c.top_left != null) out.push(`border-top-left-radius: ${c.top_left}px;`);
      if (c.top_right != null) out.push(`border-top-right-radius: ${c.top_right}px;`);
      if (c.bottom_right != null) out.push(`border-bottom-right-radius: ${c.bottom_right}px;`);
      if (c.bottom_left != null) out.push(`border-bottom-left-radius: ${c.bottom_left}px;`);
    }
  }
  if (def.border_width != null) {
    const bw = def.border_width;
    const color = def.border_color ?? "transparent";
    if (typeof bw === "number") out.push(`border: ${bw}px solid ${color};`);
    else {
      for (const side of ["left", "top", "right", "bottom"])
        if (bw[side] != null) out.push(`border-${side}-width: ${bw[side]}px;`);
      out.push("border-style: solid;", `border-color: ${color};`);
    }
  }
  // Same normaliser emit-godot uses: the two emitters must read one spec the same way, and an
  // array-only guard silently dropped every scalar `content_margin` (10 spec files use scalars).
  const cm = contentMargin(def.content_margin);
  if (cm) out.push(`padding: ${cm.top}px ${cm.right}px ${cm.bottom}px ${cm.left}px;`);
  if (def.shadow_color) {
    const [ox, oy] = Array.isArray(def.shadow_offset) ? def.shadow_offset : [0, 0];
    out.push(`box-shadow: ${ox}px ${oy}px ${def.shadow_size ?? 0}px ${def.shadow_color};`);
  }
  return out;
}

const PSEUDO_BY_STATE = { hover: ":hover", pressed: ":active", disabled: ":disabled" };

// A named tokens.styles entry -> its shared `.pd-style--<name>` rule + state pseudo-class rules.
function styleClassBlock(name, def) {
  const blocks = [];
  const base = styleDeclLines(def);
  if (base.length) blocks.push(`.pd-style--${cssName(name)} {\n  ${base.join("\n  ")}\n}`);
  for (const [state, pseudo] of Object.entries(PSEUDO_BY_STATE)) {
    if (!def[state]) continue;
    const decls = styleDeclLines(def[state]);
    if (decls.length)
      blocks.push(`.pd-style--${cssName(name)}${pseudo} {\n  ${decls.join("\n  ")}\n}`);
  }
  return blocks.join("\n\n");
}

// Register (deduped by path) an @font-face for a configured font; null -> the sans-serif fallback
// (built-in-default policy — never a broken @font-face).
function fontFamilyFor(fontPath, seen, faces) {
  if (!fontPath) return "sans-serif";
  if (seen.has(fontPath)) return seen.get(fontPath);
  const base = basename(String(fontPath)).replace(/\.[^.]+$/, "");
  const family = sanitizeNodeName(base) || `font-${seen.size + 1}`;
  const value = `"${family}", sans-serif`;
  seen.set(fontPath, value);
  faces.push(`@font-face {\n  font-family: "${family}";\n  src: url("${cssStr(fontPath)}");\n}`);
  return value;
}

export function buildCss(spec) {
  const lines = [
    "/* GENERATED by emit-web.mjs -- do not hand-edit; re-emit from the ui-spec. */",
    "",
    ":root {",
  ];
  for (const [name, hex] of Object.entries(spec.palette ?? {}))
    lines.push(`  --palette-${cssName(name)}: ${hex};`);
  const faces = [];
  const seenFonts = new Map();
  for (const [role, entry] of Object.entries(spec.typography ?? {})) {
    lines.push(`  --font-${cssName(role)}: ${fontFamilyFor(entry.font, seenFonts, faces)};`);
  }
  lines.push("}", "");
  if (faces.length) lines.push(faces.join("\n\n"), "");
  lines.push(BASE_RULES.join("\n"), "");
  const styleBlocks = Object.entries(spec.styles ?? {})
    .map(([name, def]) => styleClassBlock(name, def))
    .filter(Boolean);
  if (styleBlocks.length) lines.push(styleBlocks.join("\n\n"), "");
  return `${lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\s+$/, "")}\n`;
}
