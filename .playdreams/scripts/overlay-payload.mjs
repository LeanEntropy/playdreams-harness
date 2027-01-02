// overlay-payload — validate a text-overlay payload and apply its defaults. Throws PayloadError
// naming the field at fault; never coerces a bad value into a plausible one. font_path (a local
// font file, inlined as a data: URI at render time) is a harness addition.
// Ported from scenario-labs/skills skills/scenario-text-overlay/scripts/overlay.py (MIT, (c) 2026 Scenario).
export class PayloadError extends Error {}

const HEX = /^#[0-9A-Fa-f]{6}$/;
const FAMILY = /^[A-Za-z0-9 +-]{1,64}$/;
const FONT_FILE = /\.(ttf|otf|woff2?)$/i;
const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

const fail = (message) => {
  throw new PayloadError(message);
};

function int(v, field, lo, hi) {
  if (!Number.isInteger(v) || v < lo || v > hi)
    fail(`${field} must be an integer in [${lo}, ${hi}]`);
  return v;
}

function num(v, field, lo, hi) {
  if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi)
    fail(`${field} must be a number in [${lo}, ${hi}]`);
  return v;
}

function choice(v, field, options) {
  if (!options.includes(v)) fail(`${field} must be one of ${options.join(", ")}`);
  return v;
}

function text(v, field) {
  if (typeof v !== "string") fail(`${field} must be a string`);
  if (!v.isWellFormed()) fail(`${field} contains an unpaired surrogate escape`);
  return v;
}

function value(v, field) {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return text(v, field);
  if (Array.isArray(v)) {
    for (const [i, item] of v.entries()) value(item, `${field}[${i}]`);
    return v;
  }
  if (v === null || typeof v !== "object")
    fail(`${field} must be a string (stringify numbers), boolean, list, or object`);
  for (const [k, item] of Object.entries(v)) {
    if (!k) fail(`${field} needs non-empty string keys`);
    value(item, `${field}.${k}`);
  }
  return v;
}

function variables(payload) {
  const list = payload.variables ?? [];
  if (!Array.isArray(list)) fail("variables must be a list of {key, value} objects");
  for (const e of list) {
    if (!e || typeof e !== "object" || typeof e.key !== "string" || !e.key)
      fail("each variable needs a non-empty string key");
    text(e.key, "variable key");
    if (!("value" in e)) fail(`variable ${e.key} needs a value`);
    value(e.value, `variable ${e.key}`);
  }
  return list;
}

function rich(d) {
  if (typeof d.html_template !== "string" || !d.html_template)
    fail("html_template must be a non-empty string");
  text(d.html_template, "html_template");
  if (d.css !== undefined) text(d.css, "css");
  d.device_scale_factor = num(d.device_scale_factor ?? 1, "device_scale_factor", 0.5, 4);
  const prefixes = d.allowed_url_prefixes ?? [];
  if (!Array.isArray(prefixes)) fail("allowed_url_prefixes must be a list of strings");
  for (const p of prefixes) {
    if (typeof p !== "string" || !p.startsWith("https://"))
      fail(`allowed_url_prefixes entries must start with https:// (${p})`);
    if (p.includes("@") || p.includes(".."))
      fail(`allowed_url_prefixes entries must not contain '@' or '..' (${p})`);
  }
  d.allowed_url_prefixes = prefixes;
  return d;
}

function fonts(d) {
  const given = ["font_family", "font_url", "font_path"].filter((k) => d[k] !== undefined);
  if (given.length !== 1) fail("provide exactly one of font_family, font_url or font_path");
  const f = d.font_family;
  if (f !== undefined && (typeof f !== "string" || !FAMILY.test(f)))
    fail("font_family may only contain letters, digits, spaces, '+' and '-' (max 64 chars)");
  const u = d.font_url;
  if (u !== undefined && (typeof u !== "string" || !u.startsWith("https://")))
    fail("font_url must be an https:// URL");
  const p = d.font_path;
  if (p !== undefined && (typeof p !== "string" || !FONT_FILE.test(p)))
    fail("font_path must name a .ttf, .otf, .woff or .woff2 file");
  d.font_weight = choice(d.font_weight ?? 400, "font_weight", WEIGHTS);
  d.font_style = choice(d.font_style ?? "normal", "font_style", ["normal", "italic"]);
}

function box(d) {
  if (!Array.isArray(d.bbox) || d.bbox.length !== 1 || !d.bbox[0] || typeof d.bbox[0] !== "object")
    fail("bbox must be a list holding exactly one {x, y, w, h} object");
  const b = d.bbox[0];
  const out = {
    x: int(b.x, "bbox.x", 0, 8192),
    y: int(b.y, "bbox.y", 0, 8192),
    w: int(b.w, "bbox.w", 1, 8192),
    h: int(b.h, "bbox.h", 1, 8192),
  };
  if (out.x + out.w > d.canvas_width || out.y + out.h > d.canvas_height)
    fail(
      `bbox (${out.x}, ${out.y}, ${out.w}, ${out.h}) does not fit inside canvas ${d.canvas_width}x${d.canvas_height}`,
    );
  return [out];
}

function textLayer(d) {
  if (typeof d.text_template !== "string" || !d.text_template)
    fail("text_template must be a non-empty string");
  text(d.text_template, "text_template");
  fonts(d);
  d.size = int(d.size, "size", 4, 2048);
  const color = d.color ?? "#000000";
  if (typeof color !== "string" || !HEX.test(color)) fail("color must be #RRGGBB hex");
  d.color = color;
  d.align = choice(d.align ?? "left", "align", ["left", "center", "right"]);
  d.bbox = box(d);
  d.line_height = num(d.line_height ?? 1.2, "line_height", 0.5, 4);
  d.letter_spacing = num(d.letter_spacing ?? 0, "letter_spacing", -1000, 1000);
  d.overflow = choice(d.overflow ?? "wrap", "overflow", ["clip", "wrap", "shrink"]);
  return d;
}

export function validatePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    fail("payload must be a JSON object");
  const hasText = "text_template" in payload;
  const hasRich = "html_template" in payload;
  if (hasText === hasRich)
    fail("provide exactly one of text_template (text layer) or html_template (rich layer)");
  const d = structuredClone(payload);
  d.variables = variables(payload);
  int(d.canvas_width, "canvas_width", 1, 8192);
  int(d.canvas_height, "canvas_height", 1, 8192);
  return hasRich ? { kind: "rich", data: rich(d) } : { kind: "text", data: textLayer(d) };
}
