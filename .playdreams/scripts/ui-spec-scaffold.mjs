#!/usr/bin/env node
// ui-spec-scaffold — a BEST-EFFORT .tscn -> engine-agnostic SEMANTIC skeleton, to reduce toil when
// capturing an EXISTING Godot screen into the design system. It is NOT a decompiler: it reverse-maps
// the node tree (Godot type -> semantic node via the engine map) and pulls obvious props (text), and
// Jen then corrects it against a screenshot capture. It deliberately does NOT handle code-built *.gd
// screens (those use the screenshot-only path) and always labels its output "scaffold — verify".
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

function snakeId(name) {
  return (
    String(name ?? "")
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "node"
  );
}

// Parse the [node ...] headers (+ a couple of obvious props) from .tscn text. Ignores
// sub_resource/connection sections.
function parseNodes(text) {
  const lines = String(text).split(/\r?\n/);
  const nodes = [];
  let cur = null;
  for (const line of lines) {
    const h = line.match(/^\[node\s+(.*)\]\s*$/);
    if (h) {
      const a = h[1];
      cur = {
        name: (a.match(/name="([^"]*)"/) || [])[1],
        type: (a.match(/type="([^"]*)"/) || [])[1],
        parent: (a.match(/parent="([^"]*)"/) || [])[1],
        props: {},
      };
      nodes.push(cur);
    } else if (line.startsWith("[")) {
      cur = null;
    } else if (cur) {
      const t = line.match(/^text\s*=\s*"((?:[^"\\]|\\.)*)"/);
      if (t) cur.props.text = t[1].replace(/\\"/g, '"').replace(/\\n/g, "\n");
      const c = line.match(/^columns\s*=\s*(\d+)/);
      if (c) cur.props.columns = Number(c[1]);
    }
  }
  return nodes;
}

function reverseNodeMap(engineMap) {
  const rev = {};
  for (const [sem, godot] of Object.entries(engineMap.nodes ?? {}))
    if (!(godot in rev)) rev[godot] = sem;
  return rev;
}

// .tscn text -> { type, elements, warnings }. The root (CanvasLayer/Control) becomes a screen `type`
// hint, NOT an element (matching the compile contract); its children become the top-level elements.
export function scaffoldFromTscn(text, engineMap) {
  const nodes = parseNodes(text);
  const rev = reverseNodeMap(engineMap);
  const warnings = [
    "scaffold — verify against a screenshot capture; this is a best-effort reverse-map, not a faithful decompile",
  ];
  if (!nodes.length) return { type: "fullscreen", elements: [], warnings };

  const root = nodes.find((n) => !n.parent) ?? nodes[0];
  const type = root.type === "Control" ? "fullscreen" : "overlay";

  // path -> semantic element. Root path is "." (Godot's self-ref for children).
  const byPath = new Map();
  const pathOf = (n) => (n === root ? "." : n.parent === "." ? n.name : `${n.parent}/${n.name}`);
  for (const n of nodes) {
    if (n === root) continue;
    const sem = rev[n.type];
    if (!sem)
      warnings.push(
        `unmapped Godot type "${n.type}" (node "${n.name}") -> defaulted to "box"; set the right semantic node`,
      );
    const el = { id: snakeId(n.name), node: sem ?? "box" };
    if (n.props.text != null) el.text = n.props.text;
    if (n.props.columns != null) el.columns = n.props.columns;
    el.children = [];
    byPath.set(pathOf(n), el);
  }
  // attach to parents; root's direct children (parent ".") are top-level
  const elements = [];
  for (const n of nodes) {
    if (n === root) continue;
    const el = byPath.get(pathOf(n));
    const parentEl = byPath.get(n.parent);
    if (n.parent === "." || !parentEl) elements.push(el);
    else parentEl.children.push(el);
  }
  // drop empty children arrays for cleanliness
  const tidy = (e) => {
    if (e.children && !e.children.length) delete e.children;
    else (e.children ?? []).forEach(tidy);
  };
  elements.forEach(tidy);
  return { type, elements, warnings };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const tscnPath = argv.find((a) => !a.startsWith("--"));
  if (!tscnPath) {
    console.error("usage: ui-spec-scaffold.mjs <scene.tscn> [--engine godot]");
    process.exit(2);
  }
  const ei = argv.indexOf("--engine");
  const engine = ei >= 0 ? argv[ei + 1] : "godot";
  const engineMap = JSON.parse(readFileSync(`${HERE}/../engine-maps/${engine}.json`, "utf8"));
  const out = scaffoldFromTscn(readFileSync(tscnPath, "utf8"), engineMap);
  for (const w of out.warnings) console.warn(`[ui-spec-scaffold] ${w}`);
  out.screen = snakeId(basename(tscnPath).replace(/\.tscn$/i, ""));
  console.log(
    JSON.stringify({ screen: out.screen, type: out.type, elements: out.elements }, null, 2),
  );
}
