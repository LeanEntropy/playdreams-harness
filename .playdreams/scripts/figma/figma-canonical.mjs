/**
 * Figma frame JSON -> canonical UI tree, the engine-neutral file (.playdreams/figma/<screen>.
 * canonical.json) that both exporters read and that people may edit by hand. A flat list, parents
 * before children, in draw order; every `rect` is relative to the parent. It records what the
 * design says; figma-plan.mjs decides how an engine draws it.
 */

import { boundsOf, localTransform, multiply, resolveAutoLayout, round } from "./figma-geometry.mjs";
import { figmaColorToHex } from "./figma-sanitize.mjs";

export const CANONICAL_VERSION = 2;

const VECTOR_TYPES = new Set([
  "VECTOR",
  "LINE",
  "STAR",
  "REGULAR_POLYGON",
  "ELLIPSE",
  "BOOLEAN_OPERATION",
  "WASHI_TAPE",
]);
// Figma's constraint names, for either axis.
const MODES = {
  LEFT: "MIN",
  TOP: "MIN",
  RIGHT: "MAX",
  BOTTOM: "MAX",
  LEFT_RIGHT: "STRETCH",
  TOP_BOTTOM: "STRETCH",
  CENTER: "CENTER",
  SCALE: "SCALE",
};
const SQUARE = [
  [1, 0, 0],
  [0, 1, 0],
];

const shown = (x) => x.visible !== false;
const kidsOf = (n) =>
  n.type === "BOOLEAN_OPERATION" ? [] : (n.children ?? []).filter((c) => c.type !== "SLICE");

const hex = (color = {}, opacity = 1) =>
  figmaColorToHex({ ...color, a: (color.a ?? 1) * (opacity ?? 1) });

function paint(p) {
  if (p.type === "SOLID") return { type: "solid", color: hex(p.color, p.opacity) };
  if (p.type?.startsWith("GRADIENT_")) {
    return {
      type: "gradient",
      shape: p.type.slice("GRADIENT_".length).toLowerCase(),
      handles: (p.gradientHandlePositions ?? []).map((v) => [round(v.x, 5), round(v.y, 5)]),
      stops: (p.gradientStops ?? []).map((s) => ({
        at: round(s.position, 5),
        color: hex(s.color, p.opacity),
      })),
    };
  }
  if (p.type === "IMAGE" && p.imageRef) {
    const out = { type: "image", ref: p.imageRef, fit: p.scaleMode ?? "FILL" };
    if ((p.opacity ?? 1) < 1) out.opacity = round(p.opacity);
    const t = p.imageTransform;
    if (t?.some((row, r) => row.some((v, c) => Math.abs(v - SQUARE[r][c]) > 1e-3)))
      out.cropped = true;
    if (p.rotation) out.turned = true;
    if (Object.values(p.filters ?? {}).some(Boolean)) out.filtered = true;
    return out;
  }
  return { type: String(p.type ?? "unknown").toLowerCase() };
}

function strokeOf(node) {
  const paints = (node.strokes ?? []).filter(shown).map(paint);
  const s = node.individualStrokeWeights;
  const w = node.strokeWeight ?? 0;
  const widths = s ? [s.left, s.top, s.right, s.bottom].map((v) => v ?? 0) : [w, w, w, w];
  if (!paints.length || !widths.some((v) => v > 0)) return null;
  const out = { paints, widths, align: node.strokeAlign ?? "INSIDE" };
  if (node.strokeDashes?.length) out.dashed = true;
  return out;
}

function radiiOf(node, rect) {
  const full = Math.min(rect.w, rect.h) / 2;
  if (node.type === "ELLIPSE") return [full, full, full, full];
  const r = node.cornerRadius ?? 0;
  const radii = (node.rectangleCornerRadii ?? [r, r, r, r]).map((v) => round(Math.min(v, full)));
  return radii.some((v) => v > 0) ? radii : null;
}

// A plain circle is just a fully rounded box, so it stays native instead of becoming a picture.
function isPlainCircle(node, rect) {
  const arc = node.arcData;
  const whole =
    !arc ||
    (!arc.innerRadius && Math.abs(arc.endingAngle - arc.startingAngle) > Math.PI * 2 - 1e-3);
  return node.type === "ELLIPSE" && whole && Math.abs(rect.w - rect.h) < 0.5;
}

function textOf(node) {
  const s = node.style ?? {};
  const size = s.fontSize ?? 16;
  // Figma uses U+2028 / U+2029 for soft line breaks.
  let value = String(node.characters ?? "").replace(/[\u2028\u2029]/g, "\n");
  if (s.textCase === "UPPER") value = value.toUpperCase();
  if (s.textCase === "LOWER") value = value.toLowerCase();
  if (s.textCase === "TITLE")
    value = value.replace(/(^|\s)(\S)/g, (_, a, b) => a + b.toUpperCase());
  const out = {
    value,
    size: round(size, 2),
    family: (s.fontFamily ?? "Inter").trim(),
    style: s.fontStyle ?? (s.fontWeight >= 600 ? "Bold" : "Regular"),
    alignH: s.textAlignHorizontal ?? "LEFT",
    alignV: s.textAlignVertical ?? "TOP",
    resize: s.textAutoResize ?? "NONE",
  };
  if (s.letterSpacing) out.letterSpacing = round(s.letterSpacing, 2);
  // Extra leading against the font's own line height (lineHeightPercent is relative to that).
  if (s.lineHeightPx && s.lineHeightPercent && Math.abs(s.lineHeightPercent - 100) > 0.5)
    out.extraLeading = round(s.lineHeightPx - s.lineHeightPx / (s.lineHeightPercent / 100), 2);
  if (s.textTruncation === "ENDING" || s.textAutoResize === "TRUNCATE") out.ellipsis = true;
  if (s.textDecoration && s.textDecoration !== "NONE") out.decoration = s.textDecoration;
  const plain = [
    ["paragraph spacing", s.paragraphSpacing],
    ["paragraph indent", s.paragraphIndent],
    ["list spacing", s.listSpacing],
    ["maximum line count", s.maxLines],
    ["hyperlink", s.hyperlink],
    ["cap-height trim", s.leadingTrim && s.leadingTrim !== "NONE"],
    ["small caps", /SMALL_CAPS/.test(s.textCase ?? "")],
    ["mixed styles inside one text", (node.characterStyleOverrides ?? []).some(Boolean)],
    ["list bullets", (node.lineTypes ?? []).some((t) => t !== "NONE")],
  ];
  const lost = plain.filter(([, v]) => v).map(([label]) => label);
  if (lost.length) out.lost = lost;
  return out;
}

function autoLayoutOf(node) {
  if (!node.layoutMode || node.layoutMode === "NONE") return null;
  const edge = node.strokesIncludedInLayout ? (node.strokeWeight ?? 0) : 0;
  return {
    mode: node.layoutMode,
    wrap: node.layoutWrap === "WRAP",
    gap: node.itemSpacing ?? 0,
    pad: {
      l: (node.paddingLeft ?? 0) + edge,
      t: (node.paddingTop ?? 0) + edge,
      r: (node.paddingRight ?? 0) + edge,
      b: (node.paddingBottom ?? 0) + edge,
    },
    main: node.primaryAxisAlignItems ?? "MIN",
    cross: node.counterAxisAlignItems ?? "MIN",
    reversed: Boolean(node.itemReverseZIndex),
  };
}

function sizingOf(node, axis) {
  const s = node[`layoutSizing${axis === "h" ? "Horizontal" : "Vertical"}`];
  return s ?? "FIXED";
}

/** Vector-only descendants: an icon drawn from several paths, better kept as one picture. */
function vectorCount(node) {
  if (VECTOR_TYPES.has(node.type)) return 1;
  if (node.type === "TEXT" || node.type === "RECTANGLE") return Number.NaN;
  const painted = [...(node.fills ?? []), ...(node.strokes ?? [])].some(shown);
  const kids = kidsOf(node).filter(shown);
  if (!kids.length || painted) return Number.NaN;
  return kids.reduce((n, c) => n + vectorCount(c), 0);
}

const hasText = (n) => n.type === "TEXT" || kidsOf(n).some(hasText);

/**
 * @param {object} frame The frame node's document JSON (fetched with geometry=paths).
 * @returns {Array<object>} Flat canonical nodes; the first is the frame itself.
 */
export function buildCanonicalTree(frame) {
  const out = [];
  const origin = frame.absoluteBoundingBox ?? { x: 0, y: 0, width: 0, height: 0 };

  const walk = (node, parent, parentRaw, parentMatrix) => {
    const isRoot = !parent;
    const local = localTransform(node, parentRaw?.absoluteBoundingBox);
    const notes = [];
    if (isRoot) {
      if (local.rotation || local.flip) notes.push("rotation of the exported frame itself");
      Object.assign(local, { rotation: 0, flip: false, matrix: SQUARE });
      local.rect.x = 0;
      local.rect.y = 0;
    } else if (!local.exact) notes.push("rotation or skew without a usable transform");
    const { rect } = local;
    const matrix = isRoot ? SQUARE : multiply(parentMatrix, local.matrix);

    const box = node.absoluteBoundingBox;
    if (box && !isRoot && local.exact) {
      const at = boundsOf(matrix, rect.w, rect.h);
      if (Math.abs(at.x + origin.x - box.x) > 1 || Math.abs(at.y + origin.y - box.y) > 1)
        notes.push("position differs from Figma's bounding box");
    }

    const kids = kidsOf(node);
    const entry = {
      id: node.id,
      parentId: parent?.id ?? null,
      name: node.name || "Node",
      type: node.type,
      rect,
    };
    out.push(entry);
    if (local.rotation) entry.rotation = local.rotation;
    if (local.flip) entry.flip = true;
    if ((node.opacity ?? 1) < 1) entry.opacity = round(node.opacity);
    if (node.visible === false) entry.visible = false;
    if (node.clipsContent) entry.clip = true;
    const c = node.constraints;
    entry.constraints = { h: MODES[c?.horizontal] ?? "MIN", v: MODES[c?.vertical] ?? "MIN" };
    // A group has no resize rule for its layers: they follow it only when the group stretches.
    if (parent?.type === "GROUP") {
      const follow = (m) => (m === "STRETCH" || m === "SCALE" ? "SCALE" : "MIN");
      const up = parent.constraints;
      entry.constraints = { h: follow(up.h), v: follow(up.v) };
    }

    // What Figma would draw outside or inside the box, for layers exported as pictures.
    const drawn = node.absoluteRenderBounds;
    if (box && drawn && parent) {
      const p = parentRaw.absoluteBoundingBox ?? box;
      entry.drawnRect = {
        x: round(drawn.x - p.x),
        y: round(drawn.y - p.y),
        w: round(drawn.width),
        h: round(drawn.height),
      };
      entry.boxRect = { x: round(box.x - p.x), y: round(box.y - p.y) };
      Object.assign(entry.boxRect, { w: round(box.width), h: round(box.height) });
    }

    const fills = (node.fills ?? []).filter(shown).map(paint);
    if (fills.length) entry.fills = fills;
    const stroke = strokeOf(node);
    if (stroke) entry.stroke = stroke;
    if (node.type === "TEXT") entry.text = textOf(node);
    else {
      const radii = radiiOf(node, rect);
      if (radii) entry.radii = radii;
      if (node.cornerSmoothing > 0 && radii) notes.push("corner smoothing");
    }
    const effects = (node.effects ?? []).filter(shown);
    if (effects.length)
      entry.effects = effects.map((e) => ({
        type: e.type,
        ...(e.color && { color: hex(e.color) }),
        ...(e.offset && { x: e.offset.x, y: e.offset.y }),
        radius: e.radius ?? 0,
        ...(e.spread && { spread: e.spread }),
      }));
    if (node.blendMode && !["NORMAL", "PASS_THROUGH"].includes(node.blendMode))
      notes.push(`${node.blendMode.toLowerCase().replaceAll("_", " ")} blend mode`);
    if (node.isMask) entry.mask = true;

    const masked = kids.some((k) => k.isMask && shown(k));
    const vectors = kids.length ? vectorCount(node) : 0;
    if (VECTOR_TYPES.has(node.type) && !isPlainCircle(node, rect)) {
      entry.picture = `${node.type.toLowerCase().replaceAll("_", " ")} shape`;
    } else if (!isRoot && masked && !hasText(node)) entry.picture = "masked group";
    else if (!isRoot && vectors > 1 && Math.max(rect.w, rect.h) <= 256)
      entry.picture = `icon made of ${vectors} vector layers`;
    if (masked && !entry.picture) notes.push("masking");

    // Placement inside an auto-layout parent.
    if (parentRaw?.layoutMode && parentRaw.layoutMode !== "NONE") {
      if (node.layoutPositioning === "ABSOLUTE") entry.floating = true;
      else entry.sizing = { h: sizingOf(node, "h"), v: sizingOf(node, "v") };
      if (node.maxWidth || node.maxHeight) notes.push("maximum size in auto-layout");
    }
    if (notes.length) entry.notes = notes;
    if (entry.picture) return entry;

    const built = kids.map((k) => walk(k, entry, node, matrix));
    const raw = autoLayoutOf(node);
    if (raw) {
      const flow = built.filter((k) => !k.floating && k.visible !== false);
      const layout = flow.length ? resolveAutoLayout(raw, rect, flow) : { reason: null };
      if (!layout.reason && flow.length) {
        entry.layout = { ...layout, hug: { h: sizingOf(node, "h"), v: sizingOf(node, "v") } };
        for (const k of ["h", "v"]) entry.layout.hug[k] = entry.layout.hug[k] === "HUG";
        if (raw.reversed && raw.gap < 0) entry.notes = [...notes, "first-on-top stacking order"];
      } else if (layout.reason) entry.layoutSkipped = layout.reason;
    }
    return entry;
  };

  walk(frame, null, null, SQUARE);
  return out;
}
