#!/usr/bin/env node
// emit-godot — DETERMINISTIC emitter: a resolved, engine-tailored ui-spec.json (from ui-resolve
// --engine godot) -> a Godot 4.6 scene (.tscn) + a behavior script (.gd). Same spec in -> byte-identical
// files out (no LLM, golden-file testable, runs headless). Replaces the prose rules that lived in
// godot-ui-generation/SKILL.md + _ui-generation.md.
//
// Contract: every node's NAME is the element id (so the .gd wires by id via find_child); the emitter
// SCANS the spec for interactive elements and generates idempotent handler stubs — wiring never depends
// on ui-diff-apply's needsHandler report. Styles compile to inline StyleBoxFlat sub_resources
// (shadow/border/corner/margin); `anchor`+`min_size` => absolute placement; per-element `font_size`
// overrides the role size; an unconfigured font is omitted (engine built-in theme font).
import "./lib/script-run.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ANCHOR_PRESETS,
  hexToGodotColor,
  sanitizeClassName,
  sanitizeNodeName,
  sanitizeTscnString,
} from "./figma/figma-sanitize.mjs";
import { readJson } from "./paths.mjs";
import { contentMargin } from "./ui-style-normalise.mjs";

const ROOT_BY_SCREEN_TYPE = {
  menu: "CanvasLayer",
  overlay: "CanvasLayer",
  dialog: "CanvasLayer",
  hud: "CanvasLayer",
  fullscreen: "Control",
};
const CONTAINER_TYPES = new Set([
  "VBoxContainer",
  "HBoxContainer",
  "GridContainer",
  "MarginContainer",
  "PanelContainer",
  "ScrollContainer",
]);
const PANEL_TYPES = new Set(["PanelContainer", "Panel"]);
const BUTTON_TYPES = new Set(["Button", "CheckButton", "CheckBox", "OptionButton", "MenuButton"]);
const LABEL_TYPES = new Set(["Label", "RichTextLabel"]);
const HALIGN = { left: 0, center: 1, right: 2 };
const VALIGN = { top: 0, center: 1, bottom: 2 };
// node_type -> the signal the .gd wires (and the screen signal it re-emits). Defines "interactive".
const SIGNAL_BY_TYPE = {
  Button: "pressed",
  TextureButton: "pressed",
  CheckButton: "toggled",
  CheckBox: "toggled",
  OptionButton: "item_selected",
  HSlider: "value_changed",
  VSlider: "value_changed",
  LineEdit: "text_submitted",
};

// Deterministic uid (no Math.random — that would break golden tests). djb2 over the screen id -> base36.
function stableUid(screen) {
  let h = 5381;
  for (const ch of `pd:${screen}`) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
  return `uid://pd${h.toString(36)}`;
}

const ssz = (s) => sanitizeTscnString(s);
const presetVal = (p) => (typeof p === "number" ? p : (ANCHOR_PRESETS[p] ?? 0));
const num = (n) => (Number.isInteger(n) ? String(n) : String(n));

// A registry for ext_resources (script/fonts/textures) and sub_resources (styleboxes), assembled into
// the file header once node lines are built.
function makeRegistry(screenSlug) {
  const ext = []; // lines
  const sub = []; // lines
  const fontByPath = new Map();
  const texByPath = new Map();
  const subById = new Set();
  const scriptId = `1_${screenSlug}`;
  ext.push(
    `[ext_resource type="Script" path="res://scripts/ui/${screenSlug}.gd" id="${scriptId}"]`,
  );
  return {
    scriptId,
    extLines: ext,
    subLines: sub,
    font(path) {
      if (fontByPath.has(path)) return fontByPath.get(path);
      const id = `f_${fontByPath.size + 1}`;
      fontByPath.set(path, id);
      ext.push(`[ext_resource type="FontFile" path="${ssz(path)}" id="${id}"]`);
      return id;
    },
    texture(path) {
      if (texByPath.has(path)) return texByPath.get(path);
      const id = `tex_${texByPath.size + 1}`;
      texByPath.set(path, id);
      ext.push(`[ext_resource type="Texture2D" path="${ssz(path)}" id="${id}"]`);
      return id;
    },
    styleBox(name, def, palette) {
      const id = `StyleBoxFlat_${sanitizeNodeName(name)}`;
      if (subById.has(id)) return id;
      subById.add(id);
      sub.push(...styleBoxLines(id, def, palette));
      return id;
    },
  };
}

function pushColor(lines, key, hex) {
  if (hex) lines.push(`${key} = ${hexToGodotColor(hex)}`);
}

// A style_definition -> StyleBoxFlat sub_resource lines (+ nested state styleboxes are emitted by the
// caller; here we render the flat box). Colors in a resolved spec are already hex.
function styleBoxLines(id, def, _palette) {
  const out = [`[sub_resource type="StyleBoxFlat" id="${id}"]`];
  pushColor(out, "bg_color", def.bg_color);
  if (def.border_width != null) {
    const b = def.border_width;
    const sides = typeof b === "object" ? b : { left: b, top: b, right: b, bottom: b };
    for (const s of ["left", "top", "right", "bottom"])
      if (sides[s] != null) out.push(`border_width_${s} = ${num(sides[s])}`);
    pushColor(out, "border_color", def.border_color);
  }
  if (def.corner_radius != null) {
    const c = def.corner_radius;
    const corners =
      typeof c === "object" ? c : { top_left: c, top_right: c, bottom_right: c, bottom_left: c };
    for (const k of ["top_left", "top_right", "bottom_right", "bottom_left"])
      if (corners[k] != null) out.push(`corner_radius_${k} = ${num(corners[k])}`);
  }
  // Scalar AND [l,t,r,b] AND per-side, normalised in ONE shared place (emit-web imports the
  // same function) — an array-only guard silently dropped every scalar margin in the spec set.
  const cm = contentMargin(def.content_margin);
  if (cm)
    out.push(
      `content_margin_left = ${num(cm.left)}`,
      `content_margin_top = ${num(cm.top)}`,
      `content_margin_right = ${num(cm.right)}`,
      `content_margin_bottom = ${num(cm.bottom)}`,
    );
  pushColor(out, "shadow_color", def.shadow_color);
  if (def.shadow_size != null) out.push(`shadow_size = ${num(def.shadow_size)}`);
  if (Array.isArray(def.shadow_offset))
    out.push(`shadow_offset = Vector2(${def.shadow_offset[0]}, ${def.shadow_offset[1]})`);
  out.push("");
  return out;
}

// Apply font SIZE and font_color to a Label/Button node. (The font FILE ext_resource is registered by
// emitElement before this runs, so the lines read in natural order.)
function applyFontAndColor(el, lines, spec) {
  const roleEntry = el.font_key ? spec.typography?.[el.font_key] : null;
  const size = el.font_size ?? roleEntry?.size;
  if (size != null) lines.push(`theme_override_font_sizes/font_size = ${num(size)}`);
  const hex = el.color_key ? spec.palette?.[el.color_key] : null;
  pushColor(lines, "theme_override_colors/font_color", hex);
}

function emitElement(el, parentPath, parentType, spec, reg, lines) {
  const type = el.node_type;
  const name = sanitizeNodeName(el.id) || "n";
  lines.push(`[node name="${ssz(name)}" type="${type}" parent="${parentPath}"]`);

  // --- layout ---
  if (el.anchor) {
    lines.push("layout_mode = 0", `anchors_preset = ${presetVal(el.anchor.preset)}`);
    const [w, h] = el.min_size ?? [0, 0];
    const ox = el.anchor.offset_x ?? 0,
      oy = el.anchor.offset_y ?? 0;
    lines.push(
      `offset_left = ${ox}`,
      `offset_top = ${oy}`,
      `offset_right = ${ox + w}`,
      `offset_bottom = ${oy + h}`,
    );
  } else if (CONTAINER_TYPES.has(parentType)) {
    lines.push("layout_mode = 2");
    if (el.min_size)
      lines.push(`custom_minimum_size = Vector2(${el.min_size[0]}, ${el.min_size[1]})`);
  } else {
    lines.push("layout_mode = 0");
    const p = el.anchor_preset != null ? presetVal(el.anchor_preset) : 15;
    lines.push(`anchors_preset = ${p}`);
    if (p === 15)
      lines.push(
        "anchor_right = 1.0",
        "anchor_bottom = 1.0",
        "grow_horizontal = 2",
        "grow_vertical = 2",
      );
    if (el.min_size)
      lines.push(`custom_minimum_size = Vector2(${el.min_size[0]}, ${el.min_size[1]})`);
  }

  // --- font ext_resource (registered before per-type props so it reads naturally) ---
  const roleEntry = el.font_key ? spec.typography?.[el.font_key] : null;
  if ((LABEL_TYPES.has(type) || BUTTON_TYPES.has(type)) && roleEntry?.font) {
    lines.push(`theme_override_fonts/font = ExtResource("${reg.font(roleEntry.font)}")`);
  }

  // --- per-type properties ---
  if (LABEL_TYPES.has(type)) {
    if (el.text != null) lines.push(`text = "${ssz(el.text)}"`);
    if (el.h_align && HALIGN[el.h_align] != null)
      lines.push(`horizontal_alignment = ${HALIGN[el.h_align]}`);
    if (el.v_align && VALIGN[el.v_align] != null)
      lines.push(`vertical_alignment = ${VALIGN[el.v_align]}`);
    applyFontAndColor(el, lines, spec);
  } else if (BUTTON_TYPES.has(type)) {
    if (el.text != null) lines.push(`text = "${ssz(el.text)}"`);
    applyFontAndColor(el, lines, spec);
    if (el.style && spec.styles?.[el.style]) {
      lines.push(
        `theme_override_styles/normal = SubResource("${reg.styleBox(el.style, spec.styles[el.style], spec.palette)}")`,
      );
      pushColor(lines, "theme_override_colors/font_color", spec.styles[el.style].font_color);
    }
  } else if (type === "ColorRect") {
    const hex = el.color_key
      ? spec.palette?.[el.color_key]
      : el.style && spec.styles?.[el.style]?.bg_color;
    pushColor(lines, "color", hex);
  } else if (type === "TextureRect" || type === "TextureButton") {
    if (el.asset)
      lines.push(
        `texture = ExtResource("${reg.texture(el.asset)}")`,
        "expand_mode = 1",
        "stretch_mode = 5",
      );
  } else if (PANEL_TYPES.has(type)) {
    if (el.style && spec.styles?.[el.style])
      lines.push(
        `theme_override_styles/panel = SubResource("${reg.styleBox(el.style, spec.styles[el.style], spec.palette)}")`,
      );
  } else if (type === "VBoxContainer" || type === "HBoxContainer") {
    if (el.separation != null)
      lines.push(`theme_override_constants/separation = ${num(el.separation)}`);
  } else if (type === "GridContainer") {
    if (el.columns != null) lines.push(`columns = ${num(el.columns)}`);
    if (el.separation != null)
      lines.push(
        `theme_override_constants/h_separation = ${num(el.separation)}`,
        `theme_override_constants/v_separation = ${num(el.separation)}`,
      );
  } else if (type === "LineEdit" || type === "TextEdit") {
    if (el.text != null) lines.push(`placeholder_text = "${ssz(el.text)}"`);
  }
  lines.push("");

  const ownPath = parentPath === "." ? name : `${parentPath}/${name}`;
  for (const child of el.children ?? []) emitElement(child, ownPath, type, spec, reg, lines);
}

// Collect interactive elements (node_type in SIGNAL_BY_TYPE) in tree order — the .gd wiring source.
function collectInteractive(elements, acc = []) {
  for (const e of elements ?? []) {
    if (SIGNAL_BY_TYPE[e.node_type]) acc.push(e);
    collectInteractive(e.children, acc);
  }
  return acc;
}

// Resolved ui-spec -> { tscn, gd }. Pure.
export function emitGodotScene(spec) {
  const screen = spec.screen;
  const slug = sanitizeNodeName(screen).toLowerCase() || "screen";
  const rootType = ROOT_BY_SCREEN_TYPE[spec.screen_type] ?? "Control";
  const reg = makeRegistry(slug);

  const nodeLines = [];
  const rootName = sanitizeClassName(screen) || "Screen";
  nodeLines.push(`[node name="${ssz(rootName)}" type="${rootType}"]`);
  nodeLines.push(`script = ExtResource("${reg.scriptId}")`, "");
  for (const el of spec.elements ?? []) emitElement(el, ".", rootType, spec, reg, nodeLines);

  const loadSteps =
    1 + reg.extLines.length + reg.subLines.filter((l) => l.startsWith("[sub_resource")).length;
  const head = [`[gd_scene load_steps=${loadSteps} format=3 uid="${stableUid(screen)}"]`, ""];
  const tscn = [...head, ...reg.extLines, "", ...reg.subLines, ...nodeLines]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n+$/, "\n");

  return { tscn, gd: emitGodotScript(spec, rootType) };
}

// Resolved ui-spec -> the behavior .gd: a signal + wire-by-id stub per interactive element. Tabs (Godot).
export function emitGodotScript(spec, rootType) {
  const cls = sanitizeClassName(spec.screen) || "Screen";
  const interactive = collectInteractive(spec.elements);
  const L = [`extends ${rootType}`, `class_name ${cls}`, ""];
  for (const el of interactive)
    L.push(`signal ${sanitizeNodeName(el.id)}_${SIGNAL_BY_TYPE[el.node_type]}`);
  if (interactive.length) L.push("");
  L.push("func _ready() -> void:", "\t_wire_handlers()", "");
  L.push("func _wire_handlers() -> void:");
  if (!interactive.length) {
    L.push("\tpass");
  } else {
    L.push("\tvar n: Node");
    for (const el of interactive) {
      const id = sanitizeNodeName(el.id);
      const sig = SIGNAL_BY_TYPE[el.node_type];
      L.push(`\tn = find_child(${JSON.stringify(id)}, true, false)`);
      L.push(`\tif n and n.has_signal(${JSON.stringify(sig)}):`);
      L.push(`\t\tn.${sig}.connect(func(_a = null) -> void: ${id}_${sig}.emit())`);
    }
  }
  L.push(
    "",
    "func show_screen() -> void:",
    "\tvisible = true",
    "",
    "func hide_screen() -> void:",
    "\tvisible = false",
    "",
  );
  return L.join("\n");
}

// --- CLI: emit-godot.mjs <spec.json> [--root <dir>] [--scenes-dir scenes/ui] [--scripts-dir scripts/ui] ---
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : d;
  };
  const specPath = argv.find((a) => !a.startsWith("--") && a.endsWith(".json"));
  if (!specPath) {
    console.error(
      "usage: emit-godot.mjs <ui-spec.json> [--root <dir>] [--scenes-dir <dir>] [--scripts-dir <dir>]",
    );
    process.exit(2);
  }
  const root = opt("--root", ".");
  const scenesDir = opt("--scenes-dir", "scenes/ui");
  const scriptsDir = opt("--scripts-dir", "scripts/ui");
  const spec = readJson(specPath);
  const slug = sanitizeNodeName(spec.screen).toLowerCase() || "screen";
  const { tscn, gd } = emitGodotScene(spec);
  const tscnPath = join(root, scenesDir, `${slug}.tscn`);
  const gdPath = join(root, scriptsDir, `${slug}.gd`);
  mkdirSync(dirname(tscnPath), { recursive: true });
  mkdirSync(dirname(gdPath), { recursive: true });
  writeFileSync(tscnPath, tscn);
  writeFileSync(gdPath, gd);
  console.log(`[emit-godot] wrote ${tscnPath}`);
  console.log(`[emit-godot] wrote ${gdPath}`);
}
