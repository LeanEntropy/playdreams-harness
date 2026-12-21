#!/usr/bin/env node
// mockup-parse — turn READINGS extracted from an edited HTML/CSS mockup into the normalized diff
// shape ui-diff-apply consumes. The HTML round-trip works like this: ui-mockup-edit renders the
// resolved screen to a mockup where every editable element carries provenance (data-spec-id /
// data-owner=token|template|instance / data-token-ref); the user hand-edits the HTML/CSS; then the
// AGENT reads it back through the Playwright MCP (browser_evaluate -> getComputedStyle) producing
// `readings`. A node SCRIPT cannot call the MCP, so this module is a PURE differ: readings -> diffs.
//
// Value changes are annotated known-element props — text / bg_color / font_color / font_size /
// corner_radius / min_size. STRUCTURAL changes (add / remove / reorder) are emitted ONLY when the
// reading carries an EXPLICIT `op` (+ element identity) — a surface that knows element identity (Figma
// node add/remove carrying elementId+owner). INFERRED structure (`structural:true` with NO op) stays
// DEFERRED (skipped): never auto-apply a guessed change.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const V1_PROPS = new Set([
  "text",
  "bg_color",
  "font_color",
  "font_size",
  "corner_radius",
  "min_size",
]);
export const STRUCTURAL_OPS = new Set(["add", "remove", "reorder"]);

// An EXPLICIT structural reading -> the ui-diff-apply structural diff. owner must be template|instance
// (a token has no structure). add needs element{id,node}; remove needs an element id; reorder needs
// order[]. Shared by both the Figma pull-back and HTML mockup surfaces so they can't drift.
export function structuralDiff(r) {
  if (r.owner !== "template" && r.owner !== "instance")
    return { ok: false, reason: `structural op needs owner template|instance (got "${r.owner}")` };
  const d = { owner: r.owner, op: r.op };
  if (r.owner === "template") d.template = r.template;
  else d.screen = r.screen;
  if (r.op === "add") {
    if (!r.element || !r.element.id || !r.element.node)
      return { ok: false, reason: "add reading needs element {id, node, ...}" };
    d.element = r.element;
    if (r.parent != null) d.parent = r.parent;
    if (r.index != null) d.index = r.index;
  } else if (r.op === "remove") {
    const id = typeof r.element === "string" ? r.element : r.element?.id;
    if (!id) return { ok: false, reason: "remove reading needs element id" };
    d.element = id;
  } else if (r.op === "reorder") {
    if (!Array.isArray(r.order)) return { ok: false, reason: "reorder reading needs order[]" };
    d.order = r.order;
    if (r.parent != null) d.parent = r.parent;
  }
  return { ok: true, diff: d };
}

// readings[] -> { diffs, skipped }. Each reading: { owner, value, ... }
//   owner:"token"    -> { ref:"palette.primary" | path:[...] }
//   owner:"template" -> { template, element, prop }
//   owner:"instance" -> { screen, element, prop }
// An explicit op (add/remove/reorder) => structural diff. `structural:true`/prop "children" with no op
// => deferred.
export function readingsToDiffs(readings = []) {
  const diffs = [];
  const skipped = [];
  for (const r of readings) {
    // EXPLICIT structural intent — emit it. (INFERRED/ambiguous structure stays deferred below.)
    if (STRUCTURAL_OPS.has(r.op)) {
      const sd = structuralDiff(r);
      if (sd.ok) diffs.push(sd.diff);
      else skipped.push({ reading: r, reason: sd.reason });
      continue;
    }
    if (r.structural || r.prop === "children") {
      skipped.push({
        reading: r,
        reason:
          "structural change deferred — confirm manually, never auto-applied (no explicit op)",
      });
      continue;
    }
    if (r.prop && !V1_PROPS.has(r.prop)) {
      skipped.push({
        reading: r,
        reason: `prop "${r.prop}" is out of v1 mockup-edit scope (${[...V1_PROPS].join("/")})`,
      });
      continue;
    }
    if (r.owner === "token") {
      const path = Array.isArray(r.path)
        ? r.path
        : String(r.ref ?? "")
            .split(".")
            .filter(Boolean);
      if (!path.length) {
        skipped.push({ reading: r, reason: "token reading missing ref/path" });
        continue;
      }
      diffs.push({ owner: "token", path, value: r.value });
    } else if (r.owner === "template") {
      diffs.push({
        owner: "template",
        template: r.template,
        element: r.element ?? r.specId,
        prop: r.prop,
        value: r.value,
      });
    } else if (r.owner === "instance") {
      diffs.push({
        owner: "instance",
        screen: r.screen,
        element: r.element ?? r.specId,
        prop: r.prop,
        value: r.value,
      });
    } else {
      skipped.push({
        reading: r,
        reason: `unknown owner "${r.owner}" (expected token|template|instance)`,
      });
    }
  }
  return { diffs, skipped };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--readings");
  if (i < 0) {
    console.error(
      "usage: mockup-parse.mjs --readings <readings.json>  (readings = MCP-extracted edits; emits a diff array on stdout)",
    );
    process.exit(2);
  }
  const readings = JSON.parse(readFileSync(argv[i + 1], "utf8"));
  const { diffs, skipped } = readingsToDiffs(readings);
  for (const s of skipped) console.warn(`[mockup-parse] skipped: ${s.reason}`);
  console.log(JSON.stringify(diffs, null, 2));
}
