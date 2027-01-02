#!/usr/bin/env node
// ui-node-rects — THE NODE-RECT DUMP, and the reason `rendered` is no longer a number somebody
// types.
//
// THE DEPENDENCY THIS CLOSES. The comparison ledger derives `deltaPx` from `rendered` versus the
// measured `box`, scaled by the two resolutions — but `rendered` itself was a rect the author wrote
// down, so the derivation stood on an assertion. With 107 measured elements about to need
// comparisons, the two options without this file are "type 107 rects by hand" and "do not do it",
// and the first is the exact defect the derivation was built to remove, at scale.
//
// WHAT IT IS. `Game/autoloads/screenshot.gd` walks the tree ON THE SAME FRAME AS THE PNG and writes
// `<label>.rects.json` beside it: every Control/Sprite2D's axis-aligned on-screen rect, its
// visibility, and the pixel space the rects are in. A rect read on a different frame is a rect of a
// different picture, which is why it is dumped at capture time and not by a second run.
//
// THE PIXEL SPACE IS THE WHOLE PROBLEM, so nothing here infers it. The dump DECLARES `space:
// "image"` and its own `image` dimensions; this module refuses a dump that does not, and refuses
// one whose image size disagrees with the comparison's `captureResolution`. Source measurements are
// at 1170x2532 and this project's viewport is 720x1280 — note those are not the same ASPECT
// (0.462 vs 0.5625), so the scale is genuinely per-axis and a single "0.615x" would be wrong on y.
// ui-comparison.mjs applies sx and sy separately for exactly that reason.
//
// FAIL CLOSED, AND ON EVERY STEP: no dump, an unparseable dump, a dump of a different picture, a
// node the dump does not carry, a node NAME the dump carries twice, and a node that is not visible
// are each a refusal. A hidden node still has a rect, and comparing a build against the rect of
// something nobody can see is a false pass with coordinates attached.
//
// ENGINE SCOPE, STATED. The dump FORMAT is engine-neutral (lib/capture-rects.mjs). Producers:
// Godot (autoloads/capture_rects.gd, via the Screenshot autoload) and web (run-web-capture.mjs, DOM
// text only). No Unity producer has been written, and none is stubbed — a stub would look like support.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SCHEMA_VERSION = 1;
/** The one pixel space a dump may declare: the same pixels as the PNG beside it. */
export const SPACE = "image";

const finite = (n) => typeof n === "number" && Number.isFinite(n);
const rect = (b) => b && typeof b === "object" && ["x", "y", "w", "h"].every((k) => finite(b[k]));

/**
 * Load and validate a node-rect dump. `{ ok, doc, why }` — never throws, never half-loads.
 * An invalid dump backs nothing, exactly as an invalid measurement ledger does.
 */
export function loadRects(path) {
  if (!existsSync(path))
    return {
      ok: false,
      why: `no node-rect dump at ${path} — the capture that produced it either predates the dump or was never taken`,
    };
  let doc;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { ok: false, why: `${path} is not valid JSON (${e.message})` };
  }
  if (doc?.schemaVersion !== SCHEMA_VERSION)
    return {
      ok: false,
      why: `${path} declares schemaVersion ${JSON.stringify(doc?.schemaVersion)}, expected ${SCHEMA_VERSION}`,
    };
  if (doc?.space !== SPACE)
    return {
      ok: false,
      why: `${path} declares space ${JSON.stringify(doc?.space)} — a dump must state that its rects are in "${SPACE}" pixels, the same space as the PNG. An unstated pixel space is the assumption this whole mechanism exists to remove.`,
    };
  if (!finite(doc?.image?.w) || !finite(doc?.image?.h))
    return { ok: false, why: `${path} does not record the image dimensions its rects are in` };
  if (!Array.isArray(doc?.nodes)) return { ok: false, why: `${path} carries no nodes[]` };
  const bad = doc.nodes.findIndex(
    (n) => typeof n?.name !== "string" || !n.name.trim() || !rect(n?.rect),
  );
  if (bad >= 0)
    return { ok: false, why: `${path} nodes[${bad}] has no name or no finite {x,y,w,h} rect` };
  return { ok: true, doc };
}

/**
 * The rect the named node ACTUALLY occupied, or why it cannot be used.
 *
 * `which` is matched against the node's `path` FIRST and its `name` second — a scene legitimately
 * carries several `Icon`s and several `Caption`s (this project's home screen has three of each),
 * and a name that resolves to more than one node addresses none of them. That is the same
 * one-to-one rule the element matcher enforces, one layer down.
 */
export function nodeRect(doc, which) {
  const want = String(which ?? "").trim();
  if (!want)
    return {
      ok: false,
      why: "no `node` named — a rendered rect must say WHICH node it is the rect of",
    };
  const byPath = doc.nodes.filter((n) => n.path === want);
  const hits = byPath.length ? byPath : doc.nodes.filter((n) => n.name === want);
  if (!hits.length)
    return {
      ok: false,
      why: `the capture's node-rect dump carries no node "${want}" — the scene rendered ${doc.nodes.length} addressable node(s) and none of them is that one`,
    };
  if (hits.length > 1)
    return {
      ok: false,
      why: `"${want}" names ${hits.length} nodes in the captured scene (${hits.map((n) => n.path).join(", ")}) — one name cannot be two rects. Name the node by its PATH.`,
    };
  const hit = hits[0];
  if (hit.visible === false)
    return {
      ok: false,
      why: `"${want}" was NOT VISIBLE in the captured frame — a hidden node still has a rect, and comparing a build against the rect of something nobody can see is a false pass with coordinates attached`,
    };
  return {
    ok: true,
    rect: { x: hit.rect.x, y: hit.rect.y, w: hit.rect.w, h: hit.rect.h },
    node: hit,
  };
}

/**
 * The whole resolution, from a comparison record's `renderedFrom` + `node` to a rect in image
 * pixels — with the dump's own image size checked against the resolution the comparison declares,
 * so a dump of a DIFFERENT picture cannot supply a rect for this one.
 */
export function resolveRendered(c, { root = ".", captureResolution } = {}) {
  const from = typeof c?.renderedFrom === "string" ? c.renderedFrom.trim() : "";
  if (!from)
    return {
      ok: false,
      why:
        "no `renderedFrom` — the rendered rect must come from a capture-time node-rect dump " +
        "(`<label>.rects.json`, written beside the PNG by the Screenshot autoload). A rect that came from nowhere is a number somebody typed, and a delta derived from a typed rect is not a measurement.",
    };
  const loaded = loadRects(join(root, from));
  if (!loaded.ok) return { ok: false, why: loaded.why };
  if (
    captureResolution &&
    (loaded.doc.image.w !== captureResolution.w || loaded.doc.image.h !== captureResolution.h)
  )
    return {
      ok: false,
      why: `\`renderedFrom\` "${from}" is a dump of a ${loaded.doc.image.w}x${loaded.doc.image.h} image while the comparison declares captureResolution ${captureResolution.w}x${captureResolution.h} — the rects and the capture are two different pictures`,
    };
  const r = nodeRect(loaded.doc, c.node);
  return r.ok
    ? { ok: true, rect: r.rect, node: r.node, doc: loaded.doc }
    : { ok: false, why: `\`renderedFrom\` "${from}": ${r.why}` };
}
