/**
 * Draws a rounded box (solid and gradient fills, one inside stroke) into a PNG. Used where an engine
 * has no native equivalent: every gradient, and Unity's rounded or outlined boxes as 9-slices.
 * Figma's own image export cannot do this for a frame, because it would include the children.
 */

import { encodePng } from "../png-codec.mjs";

const MAX_2X_PIXELS = 1_000_000; // beyond this a background is baked at 1x; gradients stay smooth

const clamp01 = (v) => Math.max(0, Math.min(1, v));

export function parseHex(hex) {
  const n = (i) => Number.parseInt(hex.slice(i, i + 2), 16);
  return [n(1), n(3), n(5), hex.length > 7 ? n(7) / 255 : 1];
}

/** Coverage (0..1) of a rounded box at a point; `aa` is one output pixel in box units. */
function coverage(x, y, w, h, radii, aa) {
  const right = x > w / 2;
  const lower = y > h / 2;
  const r = radii[lower ? (right ? 2 : 3) : right ? 1 : 0];
  const dx = Math.abs(x - w / 2) - w / 2 + r;
  const dy = Math.abs(y - h / 2) - h / 2 + r;
  const d = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
  return clamp01(0.5 - d / aa);
}

function stopColor(stops, t) {
  if (t <= stops[0].at) return stops[0].rgba;
  for (let i = 1; i < stops.length; i++) {
    if (t > stops[i].at) continue;
    const a = stops[i - 1];
    const b = stops[i];
    const k = b.at === a.at ? 1 : (t - a.at) / (b.at - a.at);
    return a.rgba.map((v, c) => v + (b.rgba[c] - v) * k);
  }
  return stops.at(-1).rgba;
}

/**
 * Figma gives three handles in 0..1 box space: start, end (position 1) and the width handle. A point
 * is expressed in that (possibly skewed) frame as t along the axis and s across it.
 */
function gradientSampler(fill) {
  const [a, b, c] = fill.handles;
  const u = [b[0] - a[0], b[1] - a[1]];
  const v = [c[0] - a[0], c[1] - a[1]];
  const det = u[0] * v[1] - u[1] * v[0] || 1e-9;
  const stops = fill.stops.map((s) => ({ at: s.at, rgba: parseHex(s.color) }));
  return (nx, ny) => {
    const px = nx - a[0];
    const py = ny - a[1];
    const t = (px * v[1] - py * v[0]) / det;
    const s = (py * u[0] - px * u[1]) / det;
    if (fill.shape === "radial") return stopColor(stops, Math.hypot(t, s));
    if (fill.shape === "diamond") return stopColor(stops, Math.abs(t) + Math.abs(s));
    if (fill.shape === "angular")
      return stopColor(stops, (Math.atan2(s, t) / (Math.PI * 2) + 1) % 1);
    return stopColor(stops, clamp01(t));
  };
}

const sampler = (fill) => {
  if (fill.type === "gradient") return gradientSampler(fill);
  const rgba = parseHex(fill.color);
  return () => rgba;
};

/**
 * @param {{ w, h, radii?: number[], fills: object[], stroke?: { color, widths: number[] } }} shape
 * @returns {{ png: Buffer, scale: number }} scale = image pixels per design pixel
 */
export function bakeBox({ w, h, radii = [0, 0, 0, 0], fills, stroke }) {
  const scale = w * h * 4 > MAX_2X_PIXELS ? 1 : 2;
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  const data = Buffer.alloc(width * height * 4);
  const layers = fills.map(sampler);
  const [sl, st, sr, sb] = stroke?.widths ?? [0, 0, 0, 0];
  const line = stroke && parseHex(stroke.color);
  const iw = Math.max(0, w - sl - sr);
  const ih = Math.max(0, h - st - sb);
  const near = [Math.max(sl, st), Math.max(sr, st), Math.max(sr, sb), Math.max(sl, sb)];
  const innerRadii = radii.map((r, i) => Math.max(0, r - near[i]));
  const px = [0, 0, 0, 0]; // premultiplied
  const over = (rgba, cover) => {
    const a = rgba[3] * cover;
    for (let c = 0; c < 3; c++) px[c] = rgba[c] * a + px[c] * (1 - a);
    px[3] = a + px[3] * (1 - a);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bx = ((x + 0.5) * w) / width;
      const by = ((y + 0.5) * h) / height;
      const shape = coverage(bx, by, w, h, radii, 1 / scale);
      if (shape === 0) continue;
      px.fill(0);
      for (const layer of layers) over(layer(bx / w, by / h), 1);
      if (line) {
        const hole = iw && ih ? coverage(bx - sl, by - st, iw, ih, innerRadii, 1 / scale) : 0;
        if (hole < 1) over(line, 1 - hole);
      }
      const i = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) data[i + c] = px[3] ? Math.round(px[c] / px[3]) : 0;
      data[i + 3] = Math.round(px[3] * shape * 255);
    }
  }
  return { png: encodePng({ width, height, data }), scale };
}

/** The smallest stretchable version of a solid box, with the 9-slice border in design pixels. */
export function nineSlice({ radii = [0, 0, 0, 0], fills, stroke }) {
  const [sl, st, sr, sb] = stroke?.widths ?? [0, 0, 0, 0];
  const [tl, tr, br, bl] = radii;
  const border = {
    l: Math.ceil(Math.max(tl, bl, sl)),
    t: Math.ceil(Math.max(tl, tr, st)),
    r: Math.ceil(Math.max(tr, br, sr)),
    b: Math.ceil(Math.max(bl, br, sb)),
  };
  // Each corner is drawn in its own quarter of the box, so a quarter must fit the largest one.
  const w = 2 * Math.max(border.l, border.r) + 2;
  const h = 2 * Math.max(border.t, border.b) + 2;
  return { ...bakeBox({ w, h, radii, fills, stroke }), border };
}
