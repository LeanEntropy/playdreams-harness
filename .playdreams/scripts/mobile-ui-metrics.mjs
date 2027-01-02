// mobile-ui-metrics — the pure, sourced numbers and maths behind mobile-ui-check.mjs. No I/O
// except pngSize (reads 24 bytes). Every threshold names its source so a reviewer can re-check it;
// the doctrine that explains them is agent-extensions/_mobile-ui.md.
import { closeSync, openSync, readSync } from "node:fs";

// ── Thresholds (device-independent units: iOS pt == Android dp == CSS px at 1x) ───────────────
export const LIMITS = Object.freeze({
  // Apple HIG (Designing for games, Accessibility): buttons at least 44x44 pt (28 pt is the
  // absolute floor). Android accessibility help: at least 48x48 dp.
  touchFailPt: 44,
  touchWarnPt: 48,
  // Android accessibility help: targets separated by 8 dp or more.
  spacingWarnPt: 8,
  // Apple HIG (Designing for games, Typography): iOS minimum text 11 pt, default 17 pt.
  textFailPt: 11,
  // Heuristic, not a platform rule: below 14 pt is legal but strains casual (older) players.
  textWarnPt: 14,
  // WCAG 2.2 SC 1.4.3: 4.5:1 normal text, 3:1 large text (>= 18pt = 24 CSS px; bold not modelled).
  contrastText: 4.5,
  contrastLarge: 3,
  largeTextPt: 24,
});

// Worst-case PHONE logical sizes (pt/dp, portrait). The smallest common phone width is 360 dp
// (Android baseline); 16:9 and 20:9 bracket today's phone aspects. A design is checked against
// whichever maps one design unit to the FEWEST points — the device where things are smallest.
export const WORST_PHONES = Object.freeze([
  { id: "360x640 (16:9)", w: 360, h: 640 },
  { id: "360x800 (20:9)", w: 360, h: 800 },
]);

// Unsafe edge bands (pt), worst case across iOS and Android, per orientation (useyourloaf
// iPhone 16/17 inset tables; AOSP navigation_bar_height):
//   portrait top 68: iPhone Air (62 on 16/17 Pro, 59 on 16/16 Plus).
//   portrait bottom 48: Android 3-button navigation bar (iOS home indicator is 34).
//   landscape left/right 68 (iPhone Air), top 20 (iPhone 17 series), bottom 29 (iPhone Air).
export const UNSAFE_BANDS_PT = Object.freeze({
  portrait: { top: 68, bottom: 48, left: 0, right: 0 },
  landscape: { top: 20, bottom: 29, left: 68, right: 68 },
});

// Aspect classes (long side / short side). Matches the capture matrix in
// engines/godot/agent-extensions/_godot-responsive-layout.md plus 20:9, the commonest Android.
export const ASPECTS = Object.freeze({
  "9x21": 21 / 9,
  "9x20": 20 / 9,
  "9x19.5": 19.5 / 9,
  "9x16": 16 / 9,
  "2x3": 3 / 2,
  "3x4": 4 / 3,
  fold: 1.15,
});
export const DEFAULT_REQUIRED_ASPECTS = Object.freeze(["9x21", "9x19.5", "9x16", "2x3", "3x4"]);
const ASPECT_TOLERANCE = 0.02;

export const orientationOf = (vp) => (vp.height >= vp.width ? "portrait" : "landscape");

/** pt per design unit on the worst-case phone, for a viewport {width,height}. */
export function worstScale(vp, phones = WORST_PHONES) {
  const portrait = orientationOf(vp) === "portrait";
  let best = null;
  for (const p of phones) {
    const dw = portrait ? p.w : p.h;
    const dh = portrait ? p.h : p.w;
    const s = Math.min(dw / vp.width, dh / vp.height);
    if (!best || s < best.scale) best = { scale: s, device: p.id };
  }
  return best;
}

/** Unsafe bands as design-unit rects for a viewport at a given pt-per-unit scale. */
export function unsafeRects(vp, scale) {
  const b = UNSAFE_BANDS_PT[orientationOf(vp)];
  const u = (pt) => pt / scale;
  const out = [];
  if (b.top) out.push({ edge: "top", rect: { x: 0, y: 0, w: vp.width, h: u(b.top) } });
  if (b.bottom)
    out.push({
      edge: "bottom",
      rect: { x: 0, y: vp.height - u(b.bottom), w: vp.width, h: u(b.bottom) },
    });
  if (b.left) out.push({ edge: "left", rect: { x: 0, y: 0, w: u(b.left), h: vp.height } });
  if (b.right)
    out.push({
      edge: "right",
      rect: { x: vp.width - u(b.right), y: 0, w: u(b.right), h: vp.height },
    });
  return out;
}

// ── Colour ────────────────────────────────────────────────────────────────────────────────────
/** "#RGB" | "#RRGGBB" | "#RRGGBBAA" -> {r,g,b,a} in 0..1, or null. */
export function parseHex(hex) {
  if (typeof hex !== "string") return null;
  let h = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3,4}$/i.test(h)) h = [...h].map((c) => c + c).join("");
  if (!/^([0-9a-f]{6}|[0-9a-f]{8})$/i.test(h)) return null;
  const n = (i) => Number.parseInt(h.slice(i, i + 2), 16) / 255;
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) : 1 };
}

const channel = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** WCAG 2.x relative luminance of an opaque {r,g,b}. */
export const luminance = ({ r, g, b }) =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** Source-over composite of fg (may be translucent) onto an opaque bg. */
export const over = (fg, bg) => ({
  r: fg.r * fg.a + bg.r * (1 - fg.a),
  g: fg.g * fg.a + bg.g * (1 - fg.a),
  b: fg.b * fg.a + bg.b * (1 - fg.a),
  a: 1,
});

/** WCAG contrast ratio of fg on bg (hex). null when bg is translucent: the backdrop is unknown. */
export function contrastRatio(fgHex, bgHex) {
  const fg = parseHex(fgHex);
  const bg = parseHex(bgHex);
  if (!fg || !bg || bg.a < 1) return null;
  const a = luminance(over(fg, bg));
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// ── Captures ──────────────────────────────────────────────────────────────────────────────────
const PNG_SIG = "89504e470d0a1a0a";

/** {width,height} from a PNG's IHDR, without decoding. Throws on a non-PNG. */
export function pngSize(path) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(24);
    readSync(fd, buf, 0, 24, 0);
    if (buf.subarray(0, 8).toString("hex") !== PNG_SIG || buf.toString("ascii", 12, 16) !== "IHDR")
      throw new Error(`${path}: not a PNG`);
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } finally {
    closeSync(fd);
  }
}

/** Nearest aspect class within tolerance, or null. */
export function classifyAspect({ width, height }) {
  if (!(width > 0 && height > 0)) return null;
  const ratio = Math.max(width, height) / Math.min(width, height);
  let best = null;
  for (const [id, r] of Object.entries(ASPECTS)) {
    const err = Math.abs(ratio - r) / r;
    if (err <= ASPECT_TOLERANCE && (!best || err < best.err)) best = { id, err };
  }
  return best ? best.id : null;
}

// ── Element classes (a ui-spec element is a touch target / carries text) ─────────────────────
const INTERACTIVE_SEM = new Set([
  "button",
  "texturebutton",
  "slider",
  "vslider",
  "toggle",
  "checkbox",
  "dropdown",
  "input",
]);
// node_type fallback for hand-authored specs (no sem_node) — Godot, Unity UGUI/UITK, web DOM.
const INTERACTIVE_NODE = new Set(
  "Button TextureButton CheckBox CheckButton OptionButton HSlider VSlider LineEdit TextEdit SpinBox Toggle Slider TMP_Dropdown TMP_InputField Dropdown DropdownField TextField button select input textarea".split(
    " ",
  ),
);
const TEXT_SEM = new Set(["text", "richtext", "button", "dropdown", "input"]);
const TEXT_NODE = new Set(
  "Label RichTextLabel Button OptionButton LineEdit TextMeshProUGUI Text span p label button".split(
    " ",
  ),
);

export const isInteractive = (el) =>
  el.sem_node ? INTERACTIVE_SEM.has(el.sem_node) : INTERACTIVE_NODE.has(el.node_type);
export const isText = (el) =>
  typeof el.text === "string" && el.text.trim() !== ""
    ? true
    : el.sem_node
      ? TEXT_SEM.has(el.sem_node) && Boolean(el.font_key || el.font_size)
      : TEXT_NODE.has(el.node_type) && Boolean(el.font_key || el.font_size);
