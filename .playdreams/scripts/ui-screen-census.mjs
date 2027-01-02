#!/usr/bin/env node
// ui-screen-census — count DISTINCT UI screens in a game project, the cheap detector behind Jen's
// proactive consolidation nudge. Unions four sources (engine-agnostic instances, authored/resolved
// ui-specs, Godot scenes/ui/*.tscn, code-built *_screen.gd that extend a UI root) and de-dupes by a
// CANONICAL id so `pause`, `pause_screen`, `PauseScreen`, and `scenes/ui/pause_screen.tscn` collapse to
// one (otherwise the count double-counts across naming conventions). Read-only, no scene-internal
// parsing beyond a one-line `extends` probe. Pure-ish (fsLike injectable) + node:test-covered.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveRead, SCOPE_STATE } from "./paths.mjs";

// Collapse a raw id/path/filename to a canonical screen id: basename, strip known extensions,
// camelCase/Pascal -> snake_case, lowercase, then drop ONE trailing UI-surface suffix.
export function canonicalScreenId(raw) {
  let s =
    String(raw ?? "")
      .replace(/\\/g, "/")
      .split("/")
      .pop() ?? "";
  s = s.replace(/\.(instance|template)\.json$/i, "").replace(/\.(tscn|gd|json)$/i, "");
  s = s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2");
  s = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  s = s.replace(/_(screen|popup|dialog|overlay)$/, "");
  return s;
}

function walk(dir, pred, fsLike) {
  const out = [];
  if (!fsLike.existsSync(dir)) return out;
  for (const name of fsLike.readdirSync(dir)) {
    const p = join(dir, name);
    let st;
    try {
      st = fsLike.statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...walk(p, pred, fsLike));
    else if (pred(name)) out.push(p);
  }
  return out;
}

export function census({ root = ".", fsLike = nodeFs } = {}) {
  const screens = new Map(); // canonical id -> { id, sources: [] }
  const add = (rawId, source) => {
    const id = canonicalScreenId(rawId);
    if (!id) return;
    const e = screens.get(id) ?? { id, sources: [] };
    if (!e.sources.includes(source)) e.sources.push(source);
    screens.set(id, e);
  };
  const J = (...p) => join(root, ...p);
  const readJson = (p) => {
    try {
      return JSON.parse(fsLike.readFileSync(p, "utf8"));
    } catch {
      return null;
    }
  };

  // 1) engine-agnostic instances
  const instDir = J("docs", "ui", "instances");
  if (fsLike.existsSync(instDir))
    for (const f of fsLike.readdirSync(instDir).filter((f) => f.endsWith(".instance.json"))) {
      add(readJson(join(instDir, f))?.screen ?? f, "instance");
    }
  // 2) authored / resolved ui-specs
  for (const sd of [["docs", "ui", "specs"], ["ui_specs"]]) {
    const d = J(...sd);
    if (fsLike.existsSync(d))
      for (const f of fsLike.readdirSync(d).filter((f) => f.endsWith(".json"))) {
        add(readJson(join(d, f))?.screen ?? f, "spec");
      }
  }
  // 3) Godot scenes under scenes/ui
  for (const p of walk(J("scenes", "ui"), (n) => n.endsWith(".tscn"), fsLike))
    add(basename(p), "scene");
  // 4) code-built *_screen.gd that extend a UI root (Control/CanvasLayer) — filters out non-UI screens
  for (const p of walk(J("scripts"), (n) => /_screen\.gd$/i.test(n), fsLike)) {
    let src = "";
    try {
      src = fsLike.readFileSync(p, "utf8");
    } catch {
      /* unreadable */
    }
    if (/extends\s+(CanvasLayer|Control)/.test(src)) add(basename(p), "code");
  }
  return { count: screens.size, screens: [...screens.values()] };
}

// The consolidation offer's readiness (pattern: economy-readiness.mjs): ≥3 distinct screens in the
// production lane. Prototype-lane projects are NOT armed — the offer belongs at /promote.
export const UI_CONSOLIDATION_MIN = 3;
export function uiConsolidationReadyVerdict({ count = 0, lane = "production" } = {}) {
  if (lane === "prototype")
    return {
      ready: false,
      count,
      reason: "prototype lane — UI-template consolidation is offered at /promote (or on request)",
    };
  if (count < UI_CONSOLIDATION_MIN)
    return { ready: false, count, reason: `${count} UI screen(s) — under ${UI_CONSOLIDATION_MIN}` };
  return { ready: true, count, reason: `${count} UI screens — offer template consolidation` };
}

export function uiConsolidationReady({ root = ".", fsLike = nodeFs } = {}) {
  let state = null;
  try {
    state = JSON.parse(fsLike.readFileSync(resolveRead(join(root, SCOPE_STATE)), "utf8"));
  } catch {
    /* no ledger yet -> production-lane default */
  }
  const { count } = census({ root, fsLike });
  return uiConsolidationReadyVerdict({ count, lane: state?.lane ?? "production" });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  const r = census({ root: i >= 0 ? argv[i + 1] : "." });
  console.log(JSON.stringify(r, null, 2));
}
