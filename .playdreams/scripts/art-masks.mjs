// art-masks — turning a cross-instance SPREAD MAP into PIECES.
//
// art-decompose.mjs measures how much each pixel moves across instances. This
// file answers the question that measurement was taken for: which pixels belong
// to a piece the instances SHARE, which belong to a piece that VARIES, and how
// many separable pieces there are. Every threshold here is derived from the data
// (Otsu) and floored by the video's own measured compression noise, because a
// hand-picked cutoff would decide the piece count by itself.
//
// Pure: no I/O, no dependency beyond the stack statistics it is fed.
import { stackStats } from "./art-decompose.mjs";

// Otsu split of a value distribution. Used to separate "pixels that never move"
// from "pixels that do" without a hand-picked threshold — the threshold has to be
// earned from the data or it is just a number someone liked.
export function otsuThreshold(values, bins = 64) {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!(hi > lo)) return lo;
  const hist = new Float64Array(bins);
  const scale = (bins - 1) / (hi - lo);
  for (const v of values) hist[Math.round((v - lo) * scale)] += 1;
  const total = values.length;
  let sum = 0;
  for (let b = 0; b < bins; b += 1) sum += b * hist[b];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let bestVar = -1;
  for (let b = 0; b < bins; b += 1) {
    wB += hist[b];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += b * hist[b];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > bestVar) {
      bestVar = between;
      best = b;
    }
  }
  // The upper EDGE of the winning bin, not its floor: the threshold must fall
  // between the two classes, and a bimodal set whose low class is a single value
  // would otherwise return that value itself and read as no split at all.
  return lo + (best + 0.5) / scale;
}

// The invariant/variant split. `noiseFloor` is the video's own compression noise:
// below it, "varies" is not a signal, so the threshold is never allowed to sink
// under it. Returns a mask where true == INVARIANT across instances.
export function invariantMask(spread, { noiseFloor = 0 } = {}) {
  const t = Math.max(noiseFloor, otsuThreshold(Array.from(spread)));
  const mask = new Uint8Array(spread.length);
  let invariant = 0;
  for (let i = 0; i < spread.length; i += 1) {
    if (spread[i] <= t) {
      mask[i] = 1;
      invariant += 1;
    }
  }
  return { mask, threshold: t, invariantFraction: invariant / spread.length };
}

// Is the VARIANT set a compact blob sitting inside the INVARIANT set — i.e. does
// the entity read as "a shared body with something drawn into its middle"? That
// shape is the whole reason to expect a separate face asset, so it is measured
// rather than eyeballed: the variant bounding box, its inset from every edge, and
// how much of the box it actually fills.
export function variantGeometry(mask, w, h) {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  let count = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (mask[y * w + x]) continue;
      count += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (count === 0) return { present: false, count: 0 };
  const box = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  const inset = { left: x0, top: y0, right: w - 1 - x1, bottom: h - 1 - y1 };
  return {
    present: true,
    count,
    box,
    inset,
    // Normalized so it survives the fact that absolute device pixels are not
    // recoverable from a screen recording.
    boxNorm: { x: box.x / w, y: box.y / h, w: box.w / w, h: box.h / h },
    fill: count / (box.w * box.h),
    touchesEdge: x0 === 0 || y0 === 0 || x1 === w - 1 || y1 === h - 1,
  };
}

// Morphological open (erode then dilate) on a 0/1 mask. Cross-instance spread is
// speckly at every edge in the frame — a one-pixel misregistration lights up every
// outline — so the raw variant set is a real blob buried in confetti. Opening
// removes the confetti without moving the blob's boundary.
export function openMask(mask, w, h, r = 1) {
  const pass = (src, keepIfAll) => {
    const dst = new Uint8Array(src.length);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        let all = true;
        let any = false;
        for (let dy = -r; dy <= r && (all || !any); dy += 1) {
          for (let dx = -r; dx <= r; dx += 1) {
            const nx = Math.min(w - 1, Math.max(0, x + dx));
            const ny = Math.min(h - 1, Math.max(0, y + dy));
            if (src[ny * w + nx]) any = true;
            else all = false;
          }
        }
        dst[y * w + x] = keepIfAll ? (all ? 1 : 0) : any ? 1 : 0;
      }
    }
    return dst;
  };
  return pass(pass(mask, true), false);
}

// The largest 4-connected component of a 0/1 mask. "How many pieces" has to be
// answered on a dominant region, not on whatever stray pixel sits furthest out.
export function largestComponent(mask, w, h) {
  const seen = new Uint8Array(mask.length);
  let best = null;
  const stack = [];
  for (let s = 0; s < mask.length; s += 1) {
    if (!mask[s] || seen[s]) continue;
    stack.length = 0;
    stack.push(s);
    seen[s] = 1;
    const cells = [];
    while (stack.length) {
      const p = stack.pop();
      cells.push(p);
      const x = p % w;
      const y = (p - x) / w;
      if (x > 0 && mask[p - 1] && !seen[p - 1]) {
        seen[p - 1] = 1;
        stack.push(p - 1);
      }
      if (x < w - 1 && mask[p + 1] && !seen[p + 1]) {
        seen[p + 1] = 1;
        stack.push(p + 1);
      }
      if (y > 0 && mask[p - w] && !seen[p - w]) {
        seen[p - w] = 1;
        stack.push(p - w);
      }
      if (y < h - 1 && mask[p + w] && !seen[p + w]) {
        seen[p + w] = 1;
        stack.push(p + w);
      }
    }
    if (!best || cells.length > best.length) best = cells;
  }
  const out = new Uint8Array(mask.length);
  for (const p of best ?? []) out[p] = 1;
  return { mask: out, size: best?.length ?? 0, components: countComponents(mask, w, h) };
}

export function countComponents(mask, w, h, minSize = 1) {
  const seen = new Uint8Array(mask.length);
  const sizes = [];
  const stack = [];
  for (let s = 0; s < mask.length; s += 1) {
    if (!mask[s] || seen[s]) continue;
    stack.length = 0;
    stack.push(s);
    seen[s] = 1;
    let n = 0;
    while (stack.length) {
      const p = stack.pop();
      n += 1;
      const x = p % w;
      const y = (p - x) / w;
      if (x > 0 && mask[p - 1] && !seen[p - 1]) {
        seen[p - 1] = 1;
        stack.push(p - 1);
      }
      if (x < w - 1 && mask[p + 1] && !seen[p + 1]) {
        seen[p + 1] = 1;
        stack.push(p + 1);
      }
      if (y > 0 && mask[p - w] && !seen[p - w]) {
        seen[p - w] = 1;
        stack.push(p - w);
      }
      if (y < h - 1 && mask[p + w] && !seen[p + w]) {
        seen[p + w] = 1;
        stack.push(p + w);
      }
    }
    if (n >= minSize) sizes.push(n);
  }
  return sizes.sort((a, b) => b - a);
}

// The video's own noise floor, measured rather than assumed: the cross-instance
// spread of a region the game never changes. Anything at or under it is
// compression, not art.
export function noiseFloor(staticCrops, w, h, { percentile = 0.9 } = {}) {
  const { spread } = stackStats(staticCrops, w, h);
  const sorted = Array.from(spread).sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * percentile))];
}
