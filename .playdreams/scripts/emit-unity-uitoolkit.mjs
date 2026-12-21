#!/usr/bin/env node
// emit-unity-uitoolkit — DETERMINISTIC emitter: a resolved, engine-tailored ui-spec.json (from
// ui-resolve --engine unity --ui-system uitoolkit) -> a Unity UI Toolkit screen: a .uxml (structure) +
// .uss (styles) + a C# controller MonoBehaviour that wires interactive elements via root.Q<T>("id").
// Same spec in -> byte-identical files out (golden-file testable). UI Toolkit's clean XML/CSS makes a
// pure emitter straightforward (no editor round-trip needed, unlike the UGUI prefab path).
//
// Contract: every element's NAME is its id (so the controller queries + wires it, and USS keys on #id);
// the emitter SCANS the spec for interactive elements and wires each — never depends on needsHandler.
// `sem_node` (set by ui-resolve) recovers intent the UXML tag loses: hstack -> flex-direction row,
// image -> background-image. UITK has no box-shadow, so token shadows are dropped here (documented).
import "./lib/script-run.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { sanitizeClassName, sanitizeGdscriptIdentifier } from "./figma/figma-sanitize.mjs";
import { readJson } from "./paths.mjs";

const TEXT_TAGS = new Set(["Label", "Button", "Toggle", "TextField"]);
const UNITY_TEXT_ALIGN = { left: "middle-left", center: "middle-center", right: "middle-right" };
// node_type -> { query type, screen-event suffix, kind }. Defines "interactive".
const UITK_SIGNALS = {
  Button: { q: "Button", sig: "clicked", kind: "event" },
  Toggle: { q: "Toggle", sig: "changed", kind: "value" },
  Slider: { q: "Slider", sig: "changed", kind: "value" },
  SliderInt: { q: "SliderInt", sig: "changed", kind: "value" },
  DropdownField: { q: "DropdownField", sig: "changed", kind: "value" },
  TextField: { q: "TextField", sig: "changed", kind: "value" },
};

const xml = (x) =>
  String(x ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const ident = (id) => sanitizeGdscriptIdentifier(id) || "n";
const isText = (el) => TEXT_TAGS.has(el.node_type) || el.node_type === "Label";
// On a TEXT node, color_key is the FOREGROUND (text) color; on a non-text node it's the fill/background.
const textColorOf = (el, spec) => {
  if (!isText(el)) return null;
  return (
    (el.color_key ? spec.palette?.[el.color_key] : null) ??
    (el.style ? spec.styles?.[el.style]?.font_color : null)
  );
};
const bgOf = (el, spec) => {
  if (el.sem_node === "image") return null; // -> background-image instead
  const fromKey = !isText(el) && el.color_key ? spec.palette?.[el.color_key] : null;
  return fromKey ?? (el.style ? spec.styles?.[el.style]?.bg_color : null);
};

// --- UXML ---
function emitUxmlNode(el, depth, lines) {
  const pad = "    ".repeat(depth);
  const tag = el.node_type;
  const attrs = [`name="${xml(el.id)}"`];
  if (TEXT_TAGS.has(tag) && el.text != null) attrs.push(`text="${xml(el.text)}"`);
  const kids = el.children ?? [];
  if (!kids.length) {
    lines.push(`${pad}<ui:${tag} ${attrs.join(" ")} />`);
  } else {
    lines.push(`${pad}<ui:${tag} ${attrs.join(" ")}>`);
    for (const c of kids) emitUxmlNode(c, depth + 1, lines);
    lines.push(`${pad}</ui:${tag}>`);
  }
}

// --- USS ---
function ussRule(el, spec) {
  const props = [];
  const push = (k, v) => props.push(`    ${k}: ${v};`);
  // layout
  if (el.anchor) {
    push("position", "absolute");
    push("left", `${el.anchor.offset_x ?? 0}px`);
    push("top", `${el.anchor.offset_y ?? 0}px`);
  }
  if (el.min_size) {
    push("width", `${el.min_size[0]}px`);
    push("height", `${el.min_size[1]}px`);
  }
  if (el.sem_node === "hstack") push("flex-direction", "row");
  if (el.sem_node === "grid") {
    push("flex-direction", "row");
    push("flex-wrap", "wrap");
  }
  // visuals
  const def = el.style ? spec.styles?.[el.style] : null;
  const bg = bgOf(el, spec);
  if (el.sem_node === "image" && el.asset) push("background-image", `url("${el.asset}")`);
  else if (bg) push("background-color", bg);
  const fg = textColorOf(el, spec);
  if (fg) push("color", fg);
  const roleEntry = el.font_key ? spec.typography?.[el.font_key] : null;
  const size = el.font_size ?? roleEntry?.size;
  if (size != null) push("font-size", `${size}px`);
  if (roleEntry?.font) push("-unity-font-definition", `url("${roleEntry.font}")`);
  if (el.h_align && UNITY_TEXT_ALIGN[el.h_align])
    push("-unity-text-align", UNITY_TEXT_ALIGN[el.h_align]);
  if (def?.corner_radius != null && typeof def.corner_radius === "number")
    push("border-radius", `${def.corner_radius}px`);
  if (def?.border_width != null && typeof def.border_width === "number") {
    push("border-top-width", `${def.border_width}px`);
    push("border-right-width", `${def.border_width}px`);
    push("border-bottom-width", `${def.border_width}px`);
    push("border-left-width", `${def.border_width}px`);
    if (def.border_color) push("border-color", def.border_color);
  }
  if (!props.length) return null;
  return `#${el.id} {\n${props.join("\n")}\n}`;
}

function collectUss(elements, spec, acc = []) {
  for (const el of elements ?? []) {
    const rule = ussRule(el, spec);
    if (rule) acc.push(rule);
    collectUss(el.children, spec, acc);
  }
  return acc;
}

function collectInteractive(elements, acc = []) {
  for (const e of elements ?? []) {
    if (UITK_SIGNALS[e.node_type]) acc.push(e);
    collectInteractive(e.children, acc);
  }
  return acc;
}

// Resolved ui-spec -> { uxml, uss, controller }. Pure.
export function emitUnityUitoolkit(spec) {
  const cls = sanitizeClassName(spec.screen) || "Screen";
  const slug = (sanitizeGdscriptIdentifier(spec.screen) || "screen").toLowerCase();

  const uxmlLines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<ui:UXML xmlns:ui="UnityEngine.UIElements">',
    `    <Style src="${slug}.uss" />`,
  ];
  for (const el of spec.elements ?? []) emitUxmlNode(el, 1, uxmlLines);
  uxmlLines.push("</ui:UXML>", "");
  const uxml = uxmlLines.join("\n");

  const rules = collectUss(spec.elements, spec);
  const uss = rules.length
    ? `/* GENERATED by emit-unity-uitoolkit.mjs -- re-emit from the ui-spec. */\n${rules.join("\n\n")}\n`
    : "/* GENERATED by emit-unity-uitoolkit.mjs -- re-emit from the ui-spec. */\n";

  return { uxml, uss, controller: emitUitkController(spec, cls, slug) };
}

// Resolved ui-spec -> the UIDocument controller that wires interactive elements via root.Q<T>("id").
export function emitUitkController(spec, cls, slug) {
  const interactive = collectInteractive(spec.elements);
  const evt = (el) => `${ident(el.id)}_${UITK_SIGNALS[el.node_type].sig}`;
  const L = [
    "// GENERATED by emit-unity-uitoolkit.mjs -- do not hand-edit; re-emit from the ui-spec.",
    `// UIDocument controller for "${xml(spec.screen)}": a C# event per interactive element, wired via`,
    "// root.Q<T>(name) where name == element id, so add/remove/reorder never breaks behavior.",
    "using System;",
    "using UnityEngine;",
    "using UnityEngine.UIElements;",
    "",
    "[RequireComponent(typeof(UIDocument))]",
    `public class ${cls}Controller : MonoBehaviour`,
    "{",
  ];
  for (const el of interactive) L.push(`    public event Action ${evt(el)};`);
  L.push(
    "",
    "    void OnEnable()",
    "    {",
    "        var root = GetComponent<UIDocument>().rootVisualElement;",
  );
  for (const el of interactive) {
    const sig = UITK_SIGNALS[el.node_type];
    const cv = ident(el.id);
    L.push(`        var ${cv} = root.Q<${sig.q}>(${JSON.stringify(el.id)});`);
    if (sig.kind === "event")
      L.push(`        if (${cv} != null) ${cv}.clicked += () => ${evt(el)}?.Invoke();`);
    else
      L.push(
        `        if (${cv} != null) ${cv}.RegisterValueChangedCallback(_ => ${evt(el)}?.Invoke());`,
      );
  }
  L.push("    }", "}", "");
  return L.join("\n");
}

// --- CLI: emit-unity-uitoolkit.mjs <spec.json> [--root <dir>] [--unity-dir <dir>] ---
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
      "usage: emit-unity-uitoolkit.mjs <ui-spec.json> [--root <dir>] [--unity-dir <dir>]",
    );
    process.exit(2);
  }
  const root = opt("--root", ".");
  let unityDir = opt("--unity-dir", null);
  if (unityDir == null) {
    try {
      const c = readJson(join(root, ".playdreams", "config.json"));
      unityDir = c.unityProjectDir || c.gameDir || ".";
    } catch {
      unityDir = ".";
    }
  }
  const spec = readJson(specPath);
  const cls = sanitizeClassName(spec.screen) || "Screen";
  const slug = (sanitizeGdscriptIdentifier(spec.screen) || "screen").toLowerCase();
  const { uxml, uss, controller } = emitUnityUitoolkit(spec);
  const unityRoot = join(root, unityDir);
  const uiDir = join(unityRoot, "Assets", "UI", "PlayDreams");
  mkdirSync(uiDir, { recursive: true });
  writeFileSync(join(uiDir, `${slug}.uxml`), uxml);
  writeFileSync(join(uiDir, `${slug}.uss`), uss);
  writeFileSync(join(uiDir, `${cls}Controller.cs`), controller);
  console.log(`[emit-unity-uitoolkit] wrote ${join(uiDir, `${slug}.uxml`)}`);
  console.log(`[emit-unity-uitoolkit] wrote ${join(uiDir, `${slug}.uss`)}`);
  console.log(`[emit-unity-uitoolkit] wrote ${join(uiDir, `${cls}Controller.cs`)}`);
  console.log(
    `[emit-unity-uitoolkit] add a UIDocument to a GameObject with sourceAsset=${slug}.uxml + ${cls}Controller, then unity-validate + unity-capture.`,
  );
}
