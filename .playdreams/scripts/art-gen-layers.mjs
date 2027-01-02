// A layered scene as ONE recorded art-gen job: the full composite, a background plate with the
// animated elements removed, and each element isolated on a transparent canvas the size of the
// composite. The composite runs first; every derived layer is an edit that takes the stored
// composite as its source (its lineage parent on the Images page), so placement is measured in
// composite pixel space from the element's own alpha. Pure: no fs, no network.
//
// Transparency, said plainly: the gpt-image-2.5 family returns real alpha (NATIVE_ALPHA_MODELS);
// every other model gets the flat-key path (paint one exact colour, jen-remove-bg keys it out).
// Each layer records which method made it (`alphaMethod`). Placement is MEASURED (the alpha
// bounding box), never assumed: an element the model moved shows up as a moved bbox, and an
// element with no opaque pixel records `bbox: null`.
import { alphaStrategyFor } from "./transparency.mjs";

export const LAYER_NAME_RE = /^[a-z][a-z0-9-]{0,40}$/;
export const MAX_LAYERS = 7; // composite + background + 7 elements stays within one 8+1 job
const ALPHA_FLOOR = 8; // a pixel this faint or fainter is fringe, not the element

const ALPHA_METHOD = {
  native: "native-alpha",
  "flat-key": "flat-key+jen-remove-bg",
  none: "opaque",
};

/** `art/lobby/lobby.png` + "sky" -> `art/lobby/lobby.sky.png`; no out stays no out. */
export function siblingOut(out, name) {
  if (!out) return undefined;
  const dot = out.lastIndexOf(".");
  return dot > out.lastIndexOf("/")
    ? `${out.slice(0, dot)}.${name}${out.slice(dot)}`
    : `${out}.${name}`;
}

/** `--layer name:prompt` -> { name, prompt }; a bad spelling throws before anything is recorded. */
export function parseLayerFlag(v) {
  const s = String(v ?? "");
  const i = s.indexOf(":");
  const name = i > 0 ? s.slice(0, i) : "";
  const prompt = i > 0 ? s.slice(i + 1).trim() : "";
  if (!LAYER_NAME_RE.test(name) || !prompt)
    throw new Error(
      `--layer must be <name>:<what the element is> (name ${LAYER_NAME_RE.source}); got "${s}"`,
    );
  return { name, prompt };
}

function checkLayers(layers) {
  if (!Array.isArray(layers) || layers.length < 1 || layers.length > MAX_LAYERS)
    throw new Error(`a layered scene takes 1-${MAX_LAYERS} elements`);
  const seen = new Set(["composite", "background"]);
  for (const l of layers) {
    if (!LAYER_NAME_RE.test(l?.name ?? "") || !String(l?.prompt ?? "").trim())
      throw new Error("each layer needs a name and a prompt");
    if (seen.has(l.name)) throw new Error(`layer name "${l.name}" is used twice or is reserved`);
    seen.add(l.name);
  }
}

const backgroundPrompt = (scene, names) =>
  `${scene}. Background plate only: the same scene, same camera, framing and lighting as the reference image, with ${names} removed and the space behind them filled in naturally. Nothing else changes.`;
const elementPrompt = (name, what) =>
  `Isolate only the ${name} (${what}) from the reference image, exactly as it appears there: same size, same position on the same canvas. Everything else is fully transparent. No background, no ground shadow.`;

/**
 * The job items for one layered scene. `base` is the single-image item (prompt = the scene); its
 * refs stay on the composite only, since every derived layer is conditioned on the composite.
 */
export function layerItems(base, layers) {
  checkLayers(layers);
  const names = layers.map((l) => `the ${l.name}`).join(", ");
  const { refs = [], character: _c, ...shared } = base;
  const stem = base.label || "scene";
  return [
    {
      ...base,
      refs,
      background: "opaque",
      assetType: base.assetType ?? "background",
      label: `${stem}:composite`,
      layer: { role: "composite", name: "composite", z: 0 },
    },
    {
      ...shared,
      refs: [],
      prompt: backgroundPrompt(base.prompt, names),
      background: "opaque",
      assetType: "background",
      label: `${stem}:background`,
      out: siblingOut(base.out, "background"),
      layer: { role: "background", name: "background", z: 0 },
    },
    ...layers.map((l, i) => ({
      ...shared,
      refs: [],
      prompt: elementPrompt(l.name, l.prompt),
      background: "transparent",
      assetType: "item",
      label: `${stem}:${l.name}`,
      out: siblingOut(base.out, l.name),
      layer: {
        role: "element",
        name: l.name,
        z: Number.isInteger(l.z) ? l.z : i + 1,
        element: l.prompt,
      },
    })),
  ];
}

/** How the layer's transparency was made, by the one resolver every path asks. */
export const alphaMethodOf = (item) =>
  ALPHA_METHOD[
    alphaStrategyFor({ backend: item.backend, model: item.model, background: item.background })
  ];

/** The tight box of pixels above the fringe floor, or null when none is. */
export function alphaBounds({ width, height, data }, floor = ALPHA_FLOOR) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (data[(y * width + x) * 4 + 3] > floor) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * The layer block an image record carries: name, role, z-order and, for an element, its measured
 * bbox and anchor (bottom centre, the usual pivot for an idle loop) in composite pixel space.
 */
export function placementOf(layer, decoded) {
  const canvas = { w: decoded.width, h: decoded.height };
  if (layer.role !== "element") return { ...layer, canvas };
  const bbox = alphaBounds(decoded);
  const anchor = bbox ? { x: bbox.x + Math.round(bbox.w / 2), y: bbox.y + bbox.h } : null;
  return { ...layer, canvas, bbox, anchor, placement: "alpha-bbox" };
}

/** The engine-facing manifest: one entry per stored layer, repo-relative paths only. */
export function layerManifest({ operationId, planDigest, items, results }) {
  const entry = (i) => ({
    imageId: results[i]?.imageId ?? null,
    ok: Boolean(results[i]?.ok),
    path: results[i]?.ok ? (items[i].out ?? null) : null,
    ...(results[i]?.layer ?? items[i].layer),
    alphaMethod: alphaMethodOf(items[i]),
    error: results[i]?.ok ? null : (results[i]?.error ?? "not run"),
  });
  const at = (role) => items.findIndex((it) => it.layer?.role === role);
  return {
    v: 1,
    operationId,
    planDigest,
    composite: entry(at("composite")),
    background: entry(at("background")),
    elements: items.flatMap((it, i) => (it.layer?.role === "element" ? [entry(i)] : [])),
  };
}
