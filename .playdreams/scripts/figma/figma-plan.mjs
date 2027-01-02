/**
 * Decides, per canonical node, how an engine draws it: natively, as a locally baked box, or as a
 * picture rendered by Figma. Nothing is lost quietly: each compromise becomes a note
 * { id, name, how: "picture" | "approximated" | "dropped", what }.
 */

import { createHash } from "node:crypto";
import { sanitizeNodeName } from "./figma-sanitize.mjs";

const NONE = [0, 0, 0, 0];
const bakeKey = (spec) =>
  `box_${createHash("sha256").update(JSON.stringify(spec)).digest("hex").slice(0, 12)}`;

/** Everything about a box that the engine cannot draw natively. `hard` parts need a picture. */
function difficulties(node, caps) {
  const hard = [];
  const fills = node.fills ?? [];
  const stroke = node.stroke;
  const image = fills.find((f) => f.type === "image");
  for (const f of fills)
    if (!["solid", "gradient", "image"].includes(f.type)) hard.push(`${f.type} fill`);
  if (image) {
    if (fills.length > 1) hard.push("other fills under or over an image fill");
    if (node.radii) hard.push("rounded corners on an image fill");
    if (stroke) hard.push("stroke on an image fill");
    if (image.fit === "TILE") hard.push("tiled image fill");
    if (image.cropped) hard.push("cropped image fill");
    if (image.turned) hard.push("rotated image fill");
    if (image.filtered) hard.push("image colour adjustments");
  }
  if (stroke) {
    if (stroke.paints.length > 1) hard.push("several strokes on one layer");
    if (stroke.paints[0].type !== "solid") hard.push(`${stroke.paints[0].type} stroke`);
    if (stroke.dashed) hard.push("dashed stroke");
    if (stroke.align !== "INSIDE" && fills.some((f) => f.type === "gradient"))
      hard.push("outside or centred stroke on a gradient fill");
  }
  const effects = node.effects ?? [];
  const drops = effects.filter((e) => e.type === "DROP_SHADOW");
  for (const e of effects)
    if (e.type !== "DROP_SHADOW") hard.push(e.type.toLowerCase().replaceAll("_", " "));
  const plain = fills.length === 1 && fills[0].type === "solid";
  if (drops.length > 1) hard.push("several drop shadows");
  else if (drops.length && !(caps.boxShadow && plain)) hard.push("drop shadow");
  return hard;
}

function boxDraw(node, caps, assets) {
  const fills = (node.fills ?? []).filter((f) => ["solid", "gradient"].includes(f.type));
  const image = (node.fills ?? []).find((f) => f.type === "image");
  const line = node.stroke?.paints[0];
  const stroke = line?.type === "solid" && {
    color: line.color,
    widths: node.stroke.widths,
    align: node.stroke.align,
  };
  if (image) {
    const key = `fill:${image.ref}`;
    assets.set(key, { kind: "fill", ref: image.ref, name: sanitizeNodeName(image.ref) });
    return { as: "image", asset: key, fit: image.fit, opacity: image.opacity ?? 1 };
  }
  if (!fills.length && !stroke) return { as: "none" };
  const radii = node.radii ?? NONE;
  if (fills.some((f) => f.type === "gradient") || fills.length > 1) {
    const { w, h } = node.rect;
    const spec = { w, h, radii, fills, ...(stroke && { stroke }) };
    const key = bakeKey(spec);
    assets.set(key, { kind: "box", spec, name: key });
    return { as: "image", asset: key, fit: "STRETCH", opacity: 1, baked: true };
  }
  const drop = caps.boxShadow && (node.effects ?? []).find((e) => e.type === "DROP_SHADOW");
  const box = { as: "box", fill: fills[0]?.color ?? null, radii, stroke: stroke || null };
  if (drop && fills.length) box.shadow = drop;
  if (!caps.nativeBox && (node.radii || stroke)) {
    // Grow the slice so outside and centred strokes keep their position around the layer.
    const out = { INSIDE: 0, CENTER: 0.5, OUTSIDE: 1 }[stroke?.align ?? "INSIDE"];
    const grow = stroke ? stroke.widths.map((v) => v * out) : NONE;
    const more = stroke ? Math.max(...stroke.widths) * out : 0;
    const spec = { radii: radii.map((r) => (r ? r + more : 0)), fills };
    if (stroke) spec.stroke = { color: stroke.color, widths: stroke.widths };
    const key = bakeKey({ slice: spec });
    assets.set(key, { kind: "slice", spec, name: key });
    return { as: "slice", asset: key, grow };
  }
  return box;
}

function textDraw(node, caps, say) {
  const fills = node.fills ?? [];
  const solid = fills.filter((f) => f.type === "solid").at(-1);
  const gradient = fills.find((f) => f.type === "gradient");
  if (gradient) say("approximated", "gradient text: uses its first colour");
  else if (fills.length && !solid) say("dropped", `${fills[0].type} fill on text`);
  const draw = { as: "text", color: solid?.color ?? gradient?.stops[0]?.color ?? "#00000000" };
  const line = node.stroke?.paints.find((p) => p.type === "solid");
  if (line) {
    // Figma's outside stroke is all visible; a centred one hides half behind the glyph.
    const width = Math.max(...node.stroke.widths);
    if (node.stroke.align === "INSIDE") say("approximated", "inside stroke on text: drawn outside");
    draw.outline = { color: line.color, width: node.stroke.align === "CENTER" ? width / 2 : width };
  } else if (node.stroke) say("dropped", `${node.stroke.paints[0].type} stroke on text`);
  const effects = node.effects ?? [];
  draw.shadow = effects.find((e) => e.type === "DROP_SHADOW") ?? null;
  if (draw.shadow?.radius) say("approximated", "blurred text shadow");
  for (const e of effects)
    if (e !== draw.shadow) say("dropped", `${e.type.toLowerCase().replaceAll("_", " ")} on text`);
  for (const what of node.text.lost ?? []) say("dropped", what);
  if (node.text.decoration && !caps.textDecoration)
    say("dropped", `${node.text.decoration.toLowerCase()} text`);
  return draw;
}

/**
 * @param {Array<object>} tree Canonical nodes.
 * @param {{ nativeBox: boolean, boxShadow: boolean, textDecoration: boolean }} caps
 * @returns {{ nodes: Array<object>, assets: Map<string, object>, notes: Array<object> }}
 */
export function planTree(tree, caps) {
  const assets = new Map();
  const notes = [];
  const parents = new Set(tree.filter((n) => n.visible !== false).map((n) => n.parentId));
  const boxed = new Set(tree.filter((n) => n.layout).map((n) => n.id));
  const turned = new Set();
  const nodes = tree.map((node) => {
    const say = (how, what) => notes.push({ id: node.id, name: node.name, how, what });
    if (turned.has(node.parentId) || node.rotation || node.flip) turned.add(node.id);
    for (const n of node.notes ?? [])
      say(/smoothing|stacking|position|size/.test(n) ? "approximated" : "dropped", n);
    if (node.layoutSkipped) say("approximated", `${node.layoutSkipped}: placed by position`);
    if (node.mask && !node.picture) return { ...node, draw: { as: "none" } };
    if (node.text) return { ...node, draw: textDraw(node, caps, say) };

    const hard = node.picture ? [node.picture] : difficulties(node, caps);
    const leaf = !parents.has(node.id) && node.parentId !== null;
    if (node.picture || (hard.length && leaf)) {
      say("picture", hard.join(", "));
      if (turned.has(node.parentId)) say("approximated", "picture inside a rotated layer");
      // Figma renders the layer already rotated, so it is placed by its drawn bounds.
      const flowing = Boolean(node.sizing) && boxed.has(node.parentId);
      const rect = (flowing ? node.boxRect : (node.drawnRect ?? node.boxRect)) ?? node.rect;
      const bounds = rect !== node.drawnRect;
      const key = `node:${node.id}`;
      const name = `node_${node.id.replace(/[^A-Za-z0-9]+/g, "_")}`;
      assets.set(key, { kind: "render", id: node.id, name, bounds });
      const draw = { as: "image", asset: key, fit: "STRETCH", opacity: 1 };
      return { ...node, rect, rotation: 0, flip: false, opacity: undefined, clip: false, draw };
    }
    for (const what of hard) say("dropped", `${what} (the layer has children)`);
    const draw = boxDraw(node, caps, assets);
    if (node.clip && node.stroke && node.stroke.align !== "INSIDE")
      say("approximated", "outside stroke on a clipping frame may be cut");
    return { ...node, draw };
  });
  return { nodes, assets, notes };
}
