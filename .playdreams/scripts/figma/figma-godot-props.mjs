/** `.tscn` building blocks for figma-emit-godot: the resource table, style boxes and label props. */

import { hexToGodotColor as color, sanitizeTscnString } from "./figma-sanitize.mjs";

const HALIGN = { LEFT: 0, CENTER: 1, RIGHT: 2, JUSTIFIED: 3 };
const VALIGN = { TOP: 0, CENTER: 1, BOTTOM: 2 };
const OUTLINE = 4; // Godot draws an outline a quarter of outline_size wide (measured in 4.8)
const px = (n) => Math.max(1, Math.round(n));

export function makeResources() {
  const ext = [];
  const sub = [];
  const ids = new Map();
  const once = (key, make) => {
    if (!ids.has(key)) ids.set(key, make());
    return ids.get(key);
  };
  return {
    lines: () => [...ext, ...(ext.length ? [""] : []), ...sub],
    count: () => ids.size,
    file: (type, path) =>
      once(`${type}:${path}`, () => {
        const id = `${ids.size + 1}`;
        ext.push(`[ext_resource type="${type}" path="${sanitizeTscnString(path)}" id="${id}"]`);
        return `ExtResource("${id}")`;
      }),
    sub: (type, props) =>
      once(`${type}:${props.join("\n")}`, () => {
        const id = `${type}_${ids.size + 1}`;
        sub.push(`[sub_resource type="${type}" id="${id}"]`, ...props, "");
        return `SubResource("${id}")`;
      }),
  };
}

export function styleBox(res, draw, pad) {
  const margins = pad
    ? Object.entries({ left: pad.l, top: pad.t, right: pad.r, bottom: pad.b }).map(
        ([side, v]) => `content_margin_${side} = ${v}`,
      )
    : [];
  if (draw.as !== "box") return res.sub("StyleBoxEmpty", margins);
  const p = [...margins];
  p.push(draw.fill ? `bg_color = ${color(draw.fill)}` : "draw_center = false");
  const { stroke, radii, shadow } = draw;
  const out = stroke ? { INSIDE: 0, CENTER: 0.5, OUTSIDE: 1 }[stroke.align] : 0;
  const sides = ["left", "top", "right", "bottom"];
  if (stroke) {
    sides.forEach((side, i) => {
      if (stroke.widths[i]) p.push(`border_width_${side} = ${px(stroke.widths[i])}`);
    });
    p.push(`border_color = ${color(stroke.color)}`);
    if (out)
      sides.forEach((side, i) => {
        if (stroke.widths[i]) p.push(`expand_margin_${side} = ${stroke.widths[i] * out}`);
      });
  }
  if (radii.some((r) => r > 0)) {
    const more = out * Math.max(...(stroke?.widths ?? [0]));
    ["top_left", "top_right", "bottom_right", "bottom_left"].forEach((corner, i) => {
      if (radii[i]) p.push(`corner_radius_${corner} = ${px(radii[i] + more)}`);
    });
    p.push(`corner_detail = ${Math.min(20, Math.max(8, Math.ceil(Math.max(...radii) / 4)))}`);
  }
  if (shadow) {
    p.push(`shadow_color = ${color(shadow.color)}`);
    p.push(`shadow_size = ${px(shadow.radius + (shadow.spread ?? 0))}`);
    p.push(`shadow_offset = Vector2(${shadow.x ?? 0}, ${shadow.y ?? 0})`);
  }
  return res.sub("StyleBoxFlat", p);
}

export function textProps(node, res, fonts) {
  const { text, draw } = node;
  const p = [`text = "${sanitizeTscnString(text.value)}"`];
  const hugging = text.resize !== "NONE" && text.resize !== "TRUNCATE";
  p.push(`horizontal_alignment = ${HALIGN[text.alignH] ?? 0}`);
  // A box that hugs its text is centred: Figma splits spare line height above and below the glyphs.
  p.push(`vertical_alignment = ${hugging ? 1 : (VALIGN[text.alignV] ?? 0)}`);
  if (text.resize !== "WIDTH_AND_HEIGHT") p.push("autowrap_mode = 3");
  if (text.ellipsis) p.push("text_overrun_behavior = 3");
  const file = fonts.get(`${text.family}/${text.style}`);
  let font = file && res.file("FontFile", file);
  if (text.letterSpacing) {
    const spacing = [`spacing_glyph = ${Math.round(text.letterSpacing)}`];
    font = res.sub("FontVariation", font ? [`base_font = ${font}`, ...spacing] : spacing);
  }
  if (font) p.push(`theme_override_fonts/font = ${font}`);
  p.push(`theme_override_font_sizes/font_size = ${px(text.size)}`);
  p.push(`theme_override_colors/font_color = ${color(draw.color)}`);
  p.push(`theme_override_constants/line_spacing = ${Math.round(text.extraLeading ?? 0)}`);
  if (draw.outline) {
    p.push(`theme_override_constants/outline_size = ${px(draw.outline.width * OUTLINE)}`);
    p.push(`theme_override_colors/font_outline_color = ${color(draw.outline.color)}`);
  }
  if (draw.shadow) {
    p.push(`theme_override_colors/font_shadow_color = ${color(draw.shadow.color)}`);
    p.push(`theme_override_constants/shadow_offset_x = ${Math.round(draw.shadow.x ?? 0)}`);
    p.push(`theme_override_constants/shadow_offset_y = ${Math.round(draw.shadow.y ?? 0)}`);
    if (draw.outline)
      p.push(`theme_override_constants/shadow_outline_size = ${px(draw.outline.width * OUTLINE)}`);
  }
  return p;
}
