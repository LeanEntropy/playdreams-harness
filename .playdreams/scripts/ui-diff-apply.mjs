#!/usr/bin/env node
// ui-diff-apply — the SINGLE applier both review surfaces (Figma pull-back, HTML mockup edit) route
// their normalized diffs through, so the two surfaces can't drift. Each diff item carries explicit
// PROVENANCE (owner = token | template | instance) — not a heuristic — that decides which design-system
// file the change lands in:
//   owner:"token"    -> tokens.json by `path` (propagates to every screen using that token)
//   owner:"template" -> templates/<template>.template.json element `prop` (shared structural change)
//   owner:"instance" -> instances/<screen>.instance.json overrides[element][prop] (one screen only)
// Each diff has an `op` (default "set"); structural ops add|remove|reorder mutate an element's children
// (template-owned = shared; instance-owned structural => needs-variant). applyDiffs also returns
// needsHandler[] — newly-added interactive elements, an agent-facing wiring hint.
// Pure (operates on in-memory objects); the CLI reads/writes docs/ui/*. node:test-covered.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readJson } from "./paths.mjs";

function setPath(obj, path, value) {
  let cur = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i];
    if (cur[k] == null || typeof cur[k] !== "object") cur[k] = {};
    cur = cur[k];
  }
  cur[path[path.length - 1]] = value;
}

function findById(elements, id) {
  for (const e of elements ?? []) {
    if (e.id === id) return e;
    const f = findById(e.children, id);
    if (f) return f;
  }
  return null;
}

// Semantic nodes that have behavior — a newly-ADDED one is reported in needsHandler so the agent wires
// a handler stub in the screen's behavior script. (The emitters ALSO scan the resolved spec for these,
// so wiring never depends on this report — it just tells the agent what's NEW.)
const INTERACTIVE = new Set([
  "button",
  "texturebutton",
  "toggle",
  "checkbox",
  "dropdown",
  "slider",
  "vslider",
  "input",
]);

// Insert `element` into parent.children at `index` (clamped; appends when index is null/out-of-range).
function insertChild(parent, element, index) {
  parent.children ??= [];
  const n = parent.children.length;
  const i = index == null || index < 0 || index > n ? n : index;
  parent.children.splice(i, 0, element);
}

// Remove (and return) the first element with `id` anywhere in the tree; null if not found.
function removeById(elements, id) {
  if (!Array.isArray(elements)) return null;
  for (let i = 0; i < elements.length; i++) {
    if (elements[i].id === id) return elements.splice(i, 1)[0];
    const r = removeById(elements[i].children, id);
    if (r) return r;
  }
  return null;
}

// Apply one normalized diff onto the in-memory ctx { tokens, templates:{id->t}, instances:{screen->i} }.
// Each diff carries an `op` (default "set"); structural ops (add/remove/reorder) mutate an element's
// children tree, routed by PROVENANCE: a structural change is a SHARED change so it lands on the
// template; an instance-scoped structural change is refused as "needs-variant" (fork a template variant
// rather than bloat the instance). Returns { ok, reason?, needsHandler? }.
export function applyDiff(d, ctx) {
  const op = d.op ?? "set";
  if (d.owner === "token") {
    if (op !== "set")
      return { ok: false, reason: `token diffs are value-only (op "${op}" unsupported)` };
    if (!Array.isArray(d.path) || !d.path.length)
      return { ok: false, reason: "token diff missing path" };
    if (!ctx.tokens) ctx.tokens = {};
    setPath(ctx.tokens, d.path, d.value);
    return { ok: true };
  }
  if (d.owner === "template") {
    const t = ctx.templates?.[d.template];
    if (!t) return { ok: false, reason: `unknown template "${d.template}"` };
    // A synthetic root so a parent-less structural op targets the top-level elements array.
    const parentOf = (pid) => (pid ? findById(t.elements, pid) : { children: t.elements });
    if (op === "set") {
      const el = findById(t.elements, d.element);
      if (!el)
        return { ok: false, reason: `template "${d.template}" has no element "${d.element}"` };
      el[d.prop] = d.value;
      return { ok: true };
    }
    if (op === "add") {
      if (!d.element || !d.element.id || !d.element.node)
        return { ok: false, reason: "add diff needs element {id, node, ...}" };
      if (findById(t.elements, d.element.id))
        return {
          ok: false,
          reason: `template "${d.template}" already has element "${d.element.id}"`,
        };
      const parent = parentOf(d.parent);
      if (!parent)
        return { ok: false, reason: `template "${d.template}" has no parent "${d.parent}"` };
      insertChild(parent, d.element, d.index);
      const needsHandler = INTERACTIVE.has(d.element.node)
        ? [
            {
              template: d.template,
              element: d.element.id,
              node: d.element.node,
              signals: d.element.signals ?? ["pressed"],
            },
          ]
        : [];
      return { ok: true, needsHandler };
    }
    if (op === "remove") {
      const removed = removeById(t.elements, d.element);
      return removed
        ? { ok: true }
        : { ok: false, reason: `template "${d.template}" has no element "${d.element}"` };
    }
    if (op === "reorder") {
      const parent = parentOf(d.parent);
      if (!parent?.children)
        return {
          ok: false,
          reason: `template "${d.template}": no children under "${d.parent ?? "root"}"`,
        };
      const order = Array.isArray(d.order) ? d.order : [];
      parent.children.sort((a, b) => {
        const ia = order.indexOf(a.id),
          ib = order.indexOf(b.id);
        return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib);
      });
      return { ok: true };
    }
    return { ok: false, reason: `unknown op "${op}"` };
  }
  if (d.owner === "instance") {
    const inst = ctx.instances?.[d.screen];
    if (!inst) return { ok: false, reason: `unknown screen "${d.screen}"` };
    if (op === "set") {
      inst.overrides ??= {};
      inst.overrides[d.element] ??= {};
      inst.overrides[d.element][d.prop] = d.value;
      return { ok: true };
    }
    // Structural change scoped to one screen -> escalate to a template variant, don't bloat the instance.
    return {
      ok: false,
      reason: `needs-variant: instance "${d.screen}" structural ${op} — apply to the template, or fork a template variant`,
    };
  }
  return { ok: false, reason: `unknown owner "${d.owner}"` };
}

// Apply a list of diffs; never throws on a bad item. Returns
// { tokens, templates, instances, applied, skipped, needsHandler }. `needsHandler` reports newly-added
// interactive elements (an agent-facing wiring hint, NOT consumed by the emitters).
export function applyDiffs(diffs, ctx) {
  const applied = [];
  const skipped = [];
  const needsHandler = [];
  for (const d of diffs ?? []) {
    const r = applyDiff(d, ctx);
    if (r.ok) {
      applied.push(d);
      if (r.needsHandler?.length) needsHandler.push(...r.needsHandler);
    } else {
      skipped.push({ diff: d, reason: r.reason });
    }
  }
  return {
    tokens: ctx.tokens,
    templates: ctx.templates,
    instances: ctx.instances,
    applied,
    skipped,
    needsHandler,
  };
}

// --- CLI: read docs/ui, apply a diff file (JSON array), write changed files back ---
export function loadUiContext(root = ".", uiDir = "docs/ui") {
  const J = (...p) => join(root, uiDir, ...p);
  const tokens = existsSync(J("tokens.json")) ? readJson(J("tokens.json")) : {};
  const templates = {};
  const tmplDir = J("templates");
  if (existsSync(tmplDir))
    for (const f of readdirSync(tmplDir).filter((f) => f.endsWith(".template.json"))) {
      const t = readJson(join(tmplDir, f));
      templates[t.template] = { ...t, _file: join(tmplDir, f) };
    }
  const instances = {};
  const instDir = J("instances");
  if (existsSync(instDir))
    for (const f of readdirSync(instDir).filter((f) => f.endsWith(".instance.json"))) {
      const i = readJson(join(instDir, f));
      instances[i.screen] = { ...i, _file: join(instDir, f) };
    }
  return { tokens, templates, instances, _root: root, _uiDir: uiDir };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : d;
  };
  const root = opt("--root", ".");
  const diffPath = opt("--diff", null);
  if (!diffPath) {
    console.error("usage: ui-diff-apply.mjs --diff <diff.json> [--root <dir>] [--dry-run]");
    process.exit(2);
  }
  const dryRun = argv.includes("--dry-run");
  const ctx = loadUiContext(root);
  const { applied, skipped, needsHandler } = applyDiffs(readJson(diffPath), ctx);
  if (!dryRun) {
    const J = (...p) => join(root, ctx._uiDir, ...p);
    mkdirSync(J(), { recursive: true });
    writeFileSync(J("tokens.json"), JSON.stringify(stripMeta(ctx.tokens), null, 2) + "\n");
    for (const t of Object.values(ctx.templates))
      writeFileSync(t._file, JSON.stringify(stripMeta(t), null, 2) + "\n");
    for (const i of Object.values(ctx.instances))
      writeFileSync(i._file, JSON.stringify(stripMeta(i), null, 2) + "\n");
  }
  console.log(
    `[ui-diff-apply] applied ${applied.length}, skipped ${skipped.length}, needs-handler ${needsHandler.length}`,
  );
  for (const s of skipped) console.warn(`[ui-diff-apply] skipped: ${s.reason}`);
  for (const h of needsHandler)
    console.warn(
      `[ui-diff-apply] needs-handler: wire ${h.node} "${h.element}" in template "${h.template}" (signals: ${(h.signals ?? []).join(",")})`,
    );
  process.exit(0);
}

function stripMeta(o) {
  const { _file, ...rest } = o ?? {};
  return rest;
}
