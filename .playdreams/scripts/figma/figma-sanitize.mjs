/**
 * Sanitization utilities for the UI generation pipeline.
 *
 * All external input (Figma layer names, PSD text, user-provided strings) must be
 * sanitized before entering generated code files (.tscn, .gd, .tres). Ported 1:1
 * from the maintainer's earlier Python UI sanitizer (2026-06-04).
 */

/**
 * Sanitize a string for use as a Godot node name. Restricts to alphanumeric,
 * underscore, and hyphen for safety in generated .tscn files.
 * @param {string} name Raw input (e.g. a Figma layer name)
 * @returns {string} Safe node name
 */
export function sanitizeNodeName(name) {
  if (!name) {
    return "unnamed_node";
  }
  // Replace any non-alphanumeric/underscore/hyphen with underscore
  let sanitized = String(name).replace(/[^a-zA-Z0-9_-]/g, "_");
  // Collapse multiple underscores
  sanitized = sanitized.replace(/_+/g, "_");
  // Strip leading/trailing underscores
  sanitized = sanitized.replace(/^_+|_+$/g, "");
  // Ensure doesn't start with digit (invalid identifier)
  if (sanitized && /[0-9]/.test(sanitized[0])) {
    sanitized = "_" + sanitized;
  }
  return sanitized || "unnamed_node";
}

/**
 * Sanitize a string for use as a GDScript identifier (variable, class, function
 * name). More restrictive than node names — no hyphens allowed.
 * @param {string} name Raw input
 * @returns {string} Safe identifier
 */
export function sanitizeGdscriptIdentifier(name) {
  if (!name) {
    return "unnamed";
  }
  let sanitized = String(name).replace(/[^a-zA-Z0-9_]/g, "_");
  sanitized = sanitized.replace(/_+/g, "_");
  sanitized = sanitized.replace(/^_+|_+$/g, "");
  if (sanitized && /[0-9]/.test(sanitized[0])) {
    sanitized = "_" + sanitized;
  }
  return sanitized || "unnamed";
}

/**
 * Escape a string for safe inclusion in .tscn double-quoted string values.
 * Escapes backslashes, quotes, and control characters.
 * @param {string} text Raw input
 * @returns {string} Escaped string
 */
export function sanitizeTscnString(text) {
  if (!text) {
    return "";
  }
  return String(text)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
}

/**
 * Escape a string for a C# double-quoted string literal, so Figma text, names and colors cannot
 * break out of the generated C#. Beyond quotes and backslashes, C# also ends a literal at U+0085,
 * U+2028 and U+2029 (Figma's soft line break), so those and control characters become \\uXXXX.
 * @param {string} text Raw input
 * @returns {string} Escaped string
 */
export function sanitizeCsharpString(text) {
  return sanitizeTscnString(text).replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
    /[\u0000-\u001f\u007f\u0085\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * Convert a screen_id (snake_case) to a valid PascalCase class name.
 * Example: "main_menu" -> "MainMenu", "game_over_screen" -> "GameOverScreen".
 * @param {string} name Raw input
 * @returns {string} PascalCase class name
 */
export function sanitizeClassName(name) {
  if (!name) {
    return "UnnamedScreen";
  }
  // First sanitize as identifier
  const clean = sanitizeGdscriptIdentifier(name);
  // Convert to PascalCase
  return clean
    .split("_")
    .map((word) => (word ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : ""))
    .join("");
}

/**
 * Convert a hex color string to Godot Color() format.
 * @param {string} hexColor "#RRGGBB" or "#RRGGBBAA"
 * @returns {string} "Color(r, g, b, a)" with 0.0-1.0 floats, 3 decimal places
 */
export function hexToGodotColor(hexColor) {
  const hex = String(hexColor).replace(/^#/, "");
  let r;
  let g;
  let b;
  let a;
  if (hex.length === 6) {
    r = parseInt(hex.slice(0, 2), 16) / 255.0;
    g = parseInt(hex.slice(2, 4), 16) / 255.0;
    b = parseInt(hex.slice(4, 6), 16) / 255.0;
    a = 1.0;
  } else if (hex.length === 8) {
    r = parseInt(hex.slice(0, 2), 16) / 255.0;
    g = parseInt(hex.slice(2, 4), 16) / 255.0;
    b = parseInt(hex.slice(4, 6), 16) / 255.0;
    a = parseInt(hex.slice(6, 8), 16) / 255.0;
  } else {
    return "Color(1, 1, 1, 1)";
  }
  return `Color(${r.toFixed(3)}, ${g.toFixed(3)}, ${b.toFixed(3)}, ${a.toFixed(3)})`;
}

/**
 * Convert a Figma RGBA color (0-1 floats) to a hex string.
 * @param {{ r?: number, g?: number, b?: number, a?: number }} color
 * @returns {string} "#RRGGBB" or "#RRGGBBAA"
 */
export function figmaColorToHex(color) {
  // Figma stores colors as floats just below n/255, so truncating would darken them by one step.
  const r = Math.round((color.r ?? 0) * 255);
  const g = Math.round((color.g ?? 0) * 255);
  const b = Math.round((color.b ?? 0) * 255);
  const a = color.a ?? 1.0;
  const h2 = (n) => n.toString(16).padStart(2, "0");
  if (a >= 0.99) {
    return `#${h2(r)}${h2(g)}${h2(b)}`;
  }
  return `#${h2(r)}${h2(g)}${h2(b)}${h2(Math.round(a * 255))}`;
}

/** Anchor preset constants matching Godot's internal values. */
export const ANCHOR_PRESETS = {
  top_left: 0,
  top_right: 1,
  bottom_left: 2,
  bottom_right: 3,
  center_left: 4,
  center_top: 5,
  center_right: 6,
  center_bottom: 7,
  center: 8,
  left_wide: 9,
  top_wide: 10,
  right_wide: 11,
  bottom_wide: 12,
  full_rect: 15,
};
