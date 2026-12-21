#!/usr/bin/env node
// emit-web — DETERMINISTIC emitter: a resolved ui-spec.json (ui-resolve --engine web) -> a
// self-contained DOM overlay bundle a web (Phaser/three.js) prototype drops in: a semantic HTML
// fragment per screen (ui/<screen>.html), a shared stylesheet (ui/ui.css: tokens as CSS custom
// properties, named styles as classes, safe-area-aware screen roots), and a standalone preview page
// (ui/ui-preview.html) inlining every screen behind a tiny switcher — the ONLY JS this emitter writes.
// Same spec in -> byte-identical files out (no LLM, golden-file testable).
//
// Contract: an element's HTML `id` is "<screen>-<element id>" (unique so ui.css/ui-preview can host
// every screen at once); the semantic id is ALSO `data-id`, for app/test code to query by. Per-element
// specifics (position, size, font-size/color) are INLINE styles — screen-scoped by construction, so
// ui.css never needs cross-screen merge logic; ui.css holds only PROJECT-WIDE things (tokens, named
// style classes, base layout) which are identical regardless of which screen produced them (ui-resolve
// embeds the FULL project tokens/styles into every resolved screen), so re-running on any one screen
// safely regenerates the same shared stylesheet. Wiring interactive elements is left to the prototype's
// own code, keyed by `data-id` — unlike Godot/Unity this emitter does NOT generate a behavior script.
//
// Gaps (node-kind table: engine-maps/web.json): richtext collapses to plain <span> (no markup, like
// both Unity systems); vslider rotates a horizontal range via CSS `writing-mode: vertical-lr` (no native
// vertical track); dropdown has no per-option data, so <select> is EMPTY with an aria-label;
// toggle/checkbox get a synthetic wrapping <label> for text (mirrors emit-unity-ugui's synthetic button
// label); slider/progress never get a value/min/max (matches Godot/Unity); Godot's `stretch_mode` is
// ignored (images always use a fixed `object-fit: cover`).
//
// Safe area: top-level elements are split into FULL-BLEED art (isBleed — a full_rect image/fill/
// panel/box: edge-to-edge in the screen root, under the notch) and everything else, which goes in a
// `.pd-safe` box (ui.css) — the positioned containing block every anchored element resolves against,
// so no anchor mode lands under a cutout. A bleed element's own children get their own `.pd-safe`.
// Document order (paint order) is kept: consecutive non-bleed elements share one `.pd-safe` run.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildCss, cssName, cssStr, isBleed, layoutStyles } from "./emit-web-css.mjs";
import { sanitizeNodeName } from "./figma/figma-sanitize.mjs";
import { readJson } from "./paths.mjs";

// A semantic kind whose color_key means TEXT (foreground) rather than background — mirrors
// emit-unity-uitoolkit's isText() split (Label/Button/Toggle/TextField are "text-like" there).
const TEXT_LIKE_FOR_COLOR = new Set(["text", "richtext", "button", "toggle", "checkbox", "input"]);

const escText = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
const escAttr = (s) => escText(s).replace(/"/g, "&quot;");

// --- element style helpers (placement + safe-area split: emit-web-css.mjs) ---
// A container's OWN child layout (gap/columns) — dispatched on sem_node since vstack/hstack/grid all
// collapse to the same <div> tag; base flex/grid `display` lives in the shared ui.css class.
function containerStyles(el) {
  const out = [];
  if (el.sem_node === "vstack" || el.sem_node === "hstack") {
    if (el.separation != null) out.push(`gap: ${el.separation}px`);
  } else if (el.sem_node === "grid") {
    if (el.columns != null) out.push(`grid-template-columns: repeat(${el.columns}, 1fr)`);
    if (el.separation != null) out.push(`gap: ${el.separation}px`);
  }
  return out;
}

function fontAndColorStyles(el, spec) {
  const out = [];
  const roleEntry = el.font_key ? spec.typography?.[el.font_key] : null;
  const size = el.font_size ?? roleEntry?.size;
  if (size != null) out.push(`font-size: ${size}px`);
  if (el.font_key) out.push(`font-family: var(--font-${cssName(el.font_key)})`);
  if (el.color_key) {
    const prop = TEXT_LIKE_FOR_COLOR.has(el.sem_node) ? "color" : "background-color";
    out.push(`${prop}: var(--palette-${cssName(el.color_key)})`);
  }
  if (el.h_align) out.push(`text-align: ${el.h_align}`);
  return out;
}

function baseAttrs(el, screenSlug) {
  const domId = `${screenSlug}-${sanitizeNodeName(el.id)}`;
  const classes = ["pd-el", `pd-${el.sem_node}`];
  if (el.style) classes.push(`pd-style--${cssName(el.style)}`);
  return { domId, classes };
}

// One resolved element -> its HTML fragment. Pure, recursive. `bleed`: a top-level full-bleed
// element, whose children are wrapped in their own safe-area box.
function renderElement(el, spec, screenSlug, bleed = false) {
  const tag = el.node_type;
  const sem = el.sem_node;
  const { domId, classes } = baseAttrs(el, screenSlug);
  const styles = [...layoutStyles(el), ...containerStyles(el), ...fontAndColorStyles(el, spec)];
  if (sem === "texturebutton" && el.asset) {
    styles.push(
      `background-image: url("${cssStr(el.asset)}")`,
      "background-size: cover",
      "background-position: center",
    );
  }

  const attrs = [
    `id="${escAttr(domId)}"`,
    `data-id="${escAttr(el.id)}"`,
    `class="${classes.join(" ")}"`,
  ];
  if (styles.length) attrs.push(`style="${escAttr(styles.join("; "))}"`);
  const open = attrs.join(" ");
  const kids = () => {
    const inner = (el.children ?? []).map((c) => renderElement(c, spec, screenSlug)).join("");
    return bleed && inner ? `<div class="pd-safe">${inner}</div>` : inner;
  };

  if (sem === "image")
    return `<${tag} ${open}${el.asset ? ` src="${escAttr(el.asset)}"` : ""} alt="" />`;
  if (sem === "progress") return `<${tag} ${open}></${tag}>`;
  if (sem === "input")
    return `<${tag} type="text" ${open}${el.text != null ? ` placeholder="${escAttr(el.text)}"` : ""} />`;
  if (sem === "slider" || sem === "vslider") return `<${tag} type="range" ${open} />`;
  if (sem === "toggle" || sem === "checkbox") {
    const input = `<${tag} type="checkbox" ${open} />`;
    const label = el.text != null ? `<span class="pd-toggle-text">${escText(el.text)}</span>` : "";
    return `<label class="pd-el-wrap pd-${sem}-wrap">${input}${label}</label>`;
  }
  if (sem === "dropdown")
    return `<${tag} ${open}${el.text != null ? ` aria-label="${escAttr(el.text)}"` : ""}></${tag}>`;
  if (sem === "texturebutton") return `<${tag} type="button" ${open}>${kids()}</${tag}>`;
  if (sem === "button")
    return `<${tag} type="button" ${open}>${el.text != null ? escText(el.text) : ""}${kids()}</${tag}>`;
  if (sem === "text" || sem === "richtext")
    return `<${tag} ${open}>${el.text != null ? escText(el.text) : ""}</${tag}>`;
  // containers: vstack/hstack/grid/panel/box/scroll/spacer/fill
  return `<${tag} ${open}>${kids()}</${tag}>`;
}

// Top-level elements in document (paint) order: bleed art straight into the screen root, each run of
// consecutive non-bleed elements in one `.pd-safe` box.
function renderScreenBody(elements, spec, slug) {
  let out = "";
  let run = "";
  const flush = () => {
    if (run) out += `<div class="pd-safe">${run}</div>`;
    run = "";
  };
  for (const el of elements) {
    if (isBleed(el)) {
      flush();
      out += renderElement(el, spec, slug, true);
    } else run += renderElement(el, spec, slug);
  }
  flush();
  return out;
}

// Resolved ui-spec -> { html, css }. Pure.
export function emitWebUi(spec) {
  const screen = spec.screen;
  const slug = sanitizeNodeName(screen).toLowerCase() || "screen";
  const screenType = spec.screen_type ?? "fullscreen";
  const vw = spec.viewport?.width ?? 0;
  const vh = spec.viewport?.height ?? 0;
  const body = renderScreenBody(spec.elements ?? [], spec, slug);
  const html = `<section id="${slug}-screen" class="pd-screen pd-screen--${escAttr(screenType)}" data-screen="${escAttr(screen)}" style="width: ${vw}px; height: ${vh}px">${body}</section>\n`;
  return { html, css: buildCss(spec) };
}

// --- ui-preview.html: every emitted screen fragment inlined behind a tiny screen-switcher ---
export function buildPreviewHtml(screens) {
  const sorted = screens.slice().sort((a, b) => a.screen.localeCompare(b.screen));
  const nav = sorted
    .map(
      (s, i) =>
        `      <button type="button" data-target="${escAttr(s.screen)}"${i === 0 ? ' class="pd-preview-active"' : ""}>${escText(s.screen)}</button>`,
    )
    .join("\n");
  const stage = sorted
    .map(
      (s, i) =>
        `    <div class="pd-preview-screen${i === 0 ? " pd-preview-active" : ""}" data-preview-screen="${escAttr(s.screen)}">\n${s.html}    </div>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>PlayDreams UI Preview</title>
<link rel="stylesheet" href="./ui.css" />
<style>
  body { margin: 0; font-family: sans-serif; background: #222; color: #eee; }
  #pd-preview-nav { display: flex; gap: 8px; padding: 8px; background: #111; flex-wrap: wrap; }
  #pd-preview-nav button { cursor: pointer; }
  #pd-preview-nav button.pd-preview-active { outline: 2px solid #6cf; }
  .pd-preview-stage { position: relative; margin: 16px; }
  .pd-preview-screen { display: none; }
  .pd-preview-screen.pd-preview-active { display: block; }
</style>
</head>
<body>
  <nav id="pd-preview-nav">
${nav}
  </nav>
  <div class="pd-preview-stage">
${stage}
  </div>
  <script>
    document.getElementById("pd-preview-nav").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-target]");
      if (!btn) return;
      document.querySelectorAll(".pd-preview-screen").forEach((el) => {
        el.classList.toggle("pd-preview-active", el.dataset.previewScreen === btn.dataset.target);
      });
      document.querySelectorAll("#pd-preview-nav button").forEach((b) => b.classList.toggle("pd-preview-active", b === btn));
    });
  </script>
</body>
</html>
`;
}

// --- CLI: emit-web.mjs <spec.json> [--root <dir>] [--ui-dir ui] ---
function collectFragments(uiDirPath) {
  if (!existsSync(uiDirPath)) return [];
  return readdirSync(uiDirPath)
    .filter((f) => f.endsWith(".html") && f !== "ui-preview.html")
    .sort()
    .map((f) => ({
      screen: f.replace(/\.html$/, ""),
      html: readFileSync(join(uiDirPath, f), "utf8"),
    }));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : d;
  };
  const specPath = argv.find((a) => !a.startsWith("--") && a.endsWith(".json"));
  if (!specPath) {
    console.error("usage: emit-web.mjs <ui-spec.json> [--root <dir>] [--ui-dir <dir>]");
    process.exit(2);
  }
  const root = opt("--root", ".");
  const uiDir = opt("--ui-dir", "ui");
  const spec = readJson(specPath);
  const slug = sanitizeNodeName(spec.screen).toLowerCase() || "screen";
  const { html, css } = emitWebUi(spec);
  const uiDirPath = join(root, uiDir);
  mkdirSync(uiDirPath, { recursive: true });
  const htmlPath = join(uiDirPath, `${slug}.html`);
  const cssPath = join(uiDirPath, "ui.css");
  const previewPath = join(uiDirPath, "ui-preview.html");
  writeFileSync(htmlPath, html);
  writeFileSync(cssPath, css);
  writeFileSync(previewPath, buildPreviewHtml(collectFragments(uiDirPath)));
  console.log(`[emit-web] wrote ${htmlPath}`);
  console.log(`[emit-web] wrote ${cssPath}`);
  console.log(`[emit-web] wrote ${previewPath}`);
}
