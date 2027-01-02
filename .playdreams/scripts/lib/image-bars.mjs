// image-bars — detect letterbox (top/bottom) and pillarbox (left/right) bars on a decoded RGBA image.
// A bar is a run of uniform rows (or columns) from an edge. Only SYMMETRIC bars count (both edges,
// similar colour and thickness), so a flat sky at the top of a game frame is not mistaken for one.
// Used by jen-color-check.mjs, which refuses to measure a letterboxed frame.

// One row (or column) is "uniform" when every sampled channel spans at most UNIFORM.
const UNIFORM = 12;
const r3 = (v) => Math.round(v * 1000) / 1000;

function lineColor(img, idx, horizontal) {
  const len = horizontal ? img.width : img.height;
  const step = Math.max(1, Math.floor(len / 256));
  const lo = [255, 255, 255];
  const hi = [0, 0, 0];
  for (let k = 0; k < len; k += step) {
    const i = (horizontal ? idx * img.width + k : k * img.width + idx) * 4;
    for (let ch = 0; ch < 3; ch++) {
      const val = img.data[i + ch];
      if (val < lo[ch]) lo[ch] = val;
      if (val > hi[ch]) hi[ch] = val;
    }
  }
  if (hi.some((h, ch) => h - lo[ch] > UNIFORM)) return null;
  return lo.map((l, ch) => (l + hi[ch]) / 2);
}
const near = (a, b, tol) => a && b && a.every((v, i) => Math.abs(v - b[i]) <= tol);

function barDepth(img, horizontal, fromEnd) {
  const len = horizontal ? img.height : img.width;
  const at = (k) => lineColor(img, fromEnd ? len - 1 - k : k, horizontal);
  const edge = at(0);
  if (!edge) return { depth: 0 };
  let k = 1;
  while (k < len && near(at(k), edge, UNIFORM)) k++;
  return { depth: k, color: edge };
}

/** Symmetric uniform bars (letterbox top/bottom, pillarbox left/right) as fractions, else 0. */
export function detectBars(img) {
  const out = { top: 0, bottom: 0, left: 0, right: 0 };
  for (const [horizontal, a, b, len] of [
    [true, "top", "bottom", img.height],
    [false, "left", "right", img.width],
  ]) {
    const p = barDepth(img, horizontal, false);
    const q = barDepth(img, horizontal, true);
    const min = Math.max(2, 0.015 * len);
    const lo = Math.min(p.depth, q.depth);
    const hi = Math.max(p.depth, q.depth);
    const isBar =
      lo >= min && hi < 0.45 * len && hi <= 2 * lo + 2 && near(p.color, q.color, 2 * UNIFORM);
    if (isBar) {
      out[a] = r3(p.depth / len);
      out[b] = r3(q.depth / len);
    }
  }
  return out;
}

export const hasBars = (b) => b.top + b.bottom + b.left + b.right > 0;

/** Does a normalized box {x,y,w,h} reach into any detected bar? */
export const overlapsBars = (box, b) =>
  box.y < b.top || box.y + box.h > 1 - b.bottom || box.x < b.left || box.x + box.w > 1 - b.right;
