/**
 * Planned Figma tree -> Godot 4 `.tscn` text. Pure. One node per Figma layer, named after it, plus
 * one inner "Layout" box container per auto-layout frame. The scene root is the exported frame.
 */

import { anchorsFor } from "./figma-geometry.mjs";
import { makeResources, styleBox, textProps } from "./figma-godot-props.mjs";
import { hexToGodotColor, sanitizeNodeName } from "./figma-sanitize.mjs";

export const GODOT_CAPS = { nativeBox: true, boxShadow: true, textDecoration: false };

const IGNORE_MOUSE = "mouse_filter = 2"; // plain artwork must not swallow clicks meant for buttons
const PACK = { MIN: 0, CENTER: 1, MAX: 2 };
const SHRINK = { MIN: 0, CENTER: 4, MAX: 8 };
const GROW = { MIN: 1, MAX: 0, CENTER: 2, STRETCH: 1, SCALE: 1 };
const TEXT_GROW = { LEFT: 1, CENTER: 2, RIGHT: 0, JUSTIFIED: 1 };
const STRETCH = { FILL: 6, FIT: 5, STRETCH: 0, TILE: 1 };
const SCREEN_TYPES = new Set(["FRAME", "SECTION", "GROUP"]);

function anchorProps(a, fullRect = false) {
  const plain = ![a.h.near, a.h.far, a.v.near, a.v.far].some(Boolean);
  const p = plain ? ["layout_mode = 0"] : ["layout_mode = 1"];
  if (!plain) p.push(`anchors_preset = ${fullRect ? 15 : -1}`);
  const put = (key, v) => v && p.push(`${key} = ${v}`);
  put("anchor_left", a.h.near);
  put("anchor_top", a.v.near);
  put("anchor_right", a.h.far);
  put("anchor_bottom", a.v.far);
  put("offset_left", a.h.from);
  put("offset_top", a.v.from);
  put("offset_right", a.h.to);
  put("offset_bottom", a.v.to);
  return p;
}

function placement(node, parent) {
  const { rect } = node;
  if (parent.layout && node.sizing) {
    const { dir, cross } = parent.layout;
    const p = ["layout_mode = 2"];
    const fill = { h: node.sizing.h === "FILL", v: node.sizing.v === "FILL" };
    p.push(`custom_minimum_size = Vector2(${fill.h ? 0 : rect.w}, ${fill.v ? 0 : rect.h})`);
    for (const [axis, key, main] of [
      ["h", "size_flags_horizontal", dir === "H"],
      ["v", "size_flags_vertical", dir === "V"],
    ])
      p.push(`${key} = ${fill[axis] ? (main ? 3 : 1) : main ? 0 : (SHRINK[cross] ?? 0)}`);
    return p;
  }
  const p = anchorProps(
    anchorsFor(rect, node.constraints, parent.rect, node.rotation || node.flip),
  );
  const free = node.text?.resize === "WIDTH_AND_HEIGHT";
  const h = free ? TEXT_GROW[node.text.alignH] : GROW[node.constraints.h];
  const v = node.text && node.text.resize !== "NONE" ? 2 : GROW[node.constraints.v];
  if (h !== 1) p.push(`grow_horizontal = ${h}`);
  if (v !== 1) p.push(`grow_vertical = ${v}`);
  if (node.rotation) p.push(`rotation = ${((node.rotation * Math.PI) / 180).toFixed(6)}`);
  if (node.flip) p.push("scale = Vector2(1, -1)");
  return p;
}

/**
 * @param {{ nodes: Array<object>, notes: Array<object> }} plan From planTree(tree, GODOT_CAPS).
 * @param {{ sceneName: string, files?: Map<string,string>, fonts?: Map<string,string> }} opts
 *   files: asset key -> res:// path; fonts: "Family/Style" -> res:// path.
 */
export function emitTscn(plan, { sceneName, files = new Map(), fonts = new Map() }) {
  const res = makeResources();
  const body = [];
  const children = new Map();
  for (const n of plan.nodes) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n]);

  const uniqueName = (used, raw) => {
    const base = sanitizeNodeName(raw);
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    return name;
  };
  const push = (name, type, path, props) =>
    body.push(
      `[node name="${name}" type="${type}"${path === null ? "" : ` parent="${path}"`}]`,
      ...props,
      "",
    );

  const visit = (node, parent, path, used, inRoundClip) => {
    const { draw } = node;
    const isRoot = !parent;
    const kids = children.get(node.id) ?? [];
    const flow = node.layout ? kids.filter((k) => k.sizing) : [];
    // A frame can be a real container (it then grows with its content) only when all its layers
    // are in the flow; floating layers need a plain parent they can be anchored to.
    const out = draw.shadow || (draw.stroke && draw.stroke.align !== "INSIDE");
    // Clipping would also cut the frame's own shadow or outer stroke, so it moves to an inner node.
    const innerClip = Boolean(node.clip && draw.as === "box" && out);
    const container =
      flow.length > 0 &&
      flow.length === kids.length &&
      !innerClip &&
      (draw.as === "none" || draw.as === "box");
    const props = [];
    let type = "Control";
    if (draw.as === "text") type = "Label";
    else if (draw.as === "image") type = "TextureRect";
    else if (container) type = "PanelContainer";
    else if (draw.as === "box") {
      const flat = !draw.stroke && !draw.shadow && !draw.radii.some(Boolean);
      type = flat ? "ColorRect" : "Panel";
    }

    if (node.visible === false) props.push("visible = false");
    if (node.opacity !== undefined) props.push(`modulate = Color(1, 1, 1, ${node.opacity})`);
    // clip_children clips to what the frame draws, so rounded corners cut too; it cannot be nested
    // and needs an opaque fill. Otherwise children are clipped to the square box.
    const rounded = node.clip && node.radii;
    const roundClip =
      rounded && !inRoundClip && draw.as === "box" && /^#.{6}$/.test(draw.fill ?? "");
    const clip = roundClip ? "clip_children = 2" : "clip_contents = true";
    if (node.clip && !innerClip) props.push(clip);
    if (rounded && !roundClip) {
      const what = "rounded clipping: clips to the square box";
      plan.notes.push({ id: node.id, name: node.name, how: "approximated", what });
    }
    if (!isRoot) props.push(...placement(node, parent));
    else if (SCREEN_TYPES.has(node.type))
      props.push(
        "layout_mode = 3",
        "anchors_preset = 15",
        "anchor_right = 1.0",
        "anchor_bottom = 1.0",
      );
    else
      props.push(
        "layout_mode = 3",
        "anchors_preset = 0",
        `custom_minimum_size = Vector2(${node.rect.w}, ${node.rect.h})`,
        `offset_right = ${node.rect.w}`,
        `offset_bottom = ${node.rect.h}`,
      );
    props.push(IGNORE_MOUSE);

    if (type === "Label") props.push(...textProps(node, res, fonts));
    else if (type === "ColorRect") props.push(`color = ${hexToGodotColor(draw.fill)}`);
    else if (type === "Panel" || type === "PanelContainer")
      props.push(
        `theme_override_styles/panel = ${styleBox(res, draw, container && node.layout.pad)}`,
      );
    else if (type === "TextureRect") {
      const file = files.get(draw.asset);
      if (file) props.push(`texture = ${res.file("Texture2D", file)}`);
      props.push("expand_mode = 1", `stretch_mode = ${STRETCH[draw.fit] ?? 0}`);
      if (draw.opacity < 1) props.push(`self_modulate = Color(1, 1, 1, ${draw.opacity})`);
    }

    const name = isRoot ? sanitizeNodeName(sceneName) : uniqueName(used, node.name);
    push(name, type, isRoot ? null : path, props);
    let own = isRoot ? "." : path === "." ? name : `${path}/${name}`;
    const names = new Set();
    const under = (child) => (own === "." ? child : `${own}/${child}`);
    if (innerClip) {
      const fullRect = {
        h: { near: 0, far: 1, from: 0, to: 0 },
        v: { near: 0, far: 1, from: 0, to: 0 },
      };
      const face = {
        ...draw,
        shadow: null,
        stroke: draw.stroke?.align === "INSIDE" && draw.stroke,
      };
      const look = roundClip ? [`theme_override_styles/panel = ${styleBox(res, face)}`] : [];
      push("Clip", roundClip ? "Panel" : "Control", own, [
        ...anchorProps(fullRect, true),
        clip,
        IGNORE_MOUSE,
        ...look,
      ]);
      own = under("Clip");
    }
    const nested = inRoundClip || roundClip;
    if (!flow.length) {
      for (const k of kids) visit(k, node, own, names, nested);
      return;
    }
    const { dir, gap, pad, main } = node.layout;
    const start = kids.indexOf(flow[0]);
    const floating = kids.filter((k) => !k.sizing);
    for (const k of floating.filter((f) => kids.indexOf(f) < start))
      visit(k, node, own, names, nested);
    const inner = uniqueName(names, "Layout");
    const full = { h: { near: 0, far: 1, from: pad.l, to: -pad.r } };
    full.v = { near: 0, far: 1, from: pad.t, to: -pad.b };
    push(inner, dir === "H" ? "HBoxContainer" : "VBoxContainer", own, [
      ...(container ? ["layout_mode = 2"] : anchorProps(full, true)),
      IGNORE_MOUSE,
      `alignment = ${PACK[main]}`,
      `theme_override_constants/separation = ${Math.round(gap)}`,
    ]);
    const flowNames = new Set();
    for (const k of flow) visit(k, node, under(inner), flowNames, nested);
    for (const k of floating.filter((f) => kids.indexOf(f) > start))
      visit(k, node, own, names, nested);
  };

  visit(plan.nodes[0], null, null, new Set(), false);
  const head = `[gd_scene load_steps=${res.count() + 1} format=3]`;
  return `${[head, "", ...res.lines(), ...body].join("\n").replace(/\n+$/, "")}\n`;
}
