// jen-frames-palette — palette locking for a frame sequence. Stage 4 of the
// video-to-frames pipeline.
//
// Zero-dependency, with its own seeded PRNG, so the palette is byte-repeatable
// from the seed on any machine.
//
// WHY: a generative model re-tints the subject slightly on EVERY frame. In
// motion that reads as a shimmer that no amount of matting fixes. K-means a
// palette from one reference sprite, then snap every frame to it. Snapping
// several clips of one character to the SAME reference is also how they keep
// looking like the same character.

// Deterministic 32-bit PRNG (mulberry32). Same seed -> same centroids anywhere.
export function makeRng(seed = 7) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Opaque, non-key RGB samples from an RGBA buffer, as a flat [r,g,b,...] array.
export function samplePixels(rgba, { keyRgb = null, keyTol = 40, minAlpha = 8 } = {}) {
  const pts = [];
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] <= minAlpha) continue;
    if (keyRgb) {
      const dr = rgba[i] - keyRgb[0];
      const dg = rgba[i + 1] - keyRgb[1];
      const db = rgba[i + 2] - keyRgb[2];
      if (Math.sqrt(dr * dr + dg * dg + db * db) <= keyTol) continue;
    }
    pts.push(rgba[i], rgba[i + 1], rgba[i + 2]);
  }
  return pts;
}

// K-means (Lloyd) centroids over RGB. `pts` is the flat array from
// samplePixels. Returns an array of [r,g,b] integer triples, sorted so the
// output is stable regardless of the seed's centroid ordering.
export function kmeansPalette(pts, n, { seed = 7, iterations = 25, maxSamples = 60000 } = {}) {
  const total = pts.length / 3;
  if (total === 0) throw new Error("palette: reference has no opaque, non-key pixels to sample");
  const rng = makeRng(seed);
  let src = pts;
  if (total > maxSamples) {
    src = new Array(maxSamples * 3);
    for (let i = 0; i < maxSamples; i++) {
      const j = Math.floor(rng() * total) * 3;
      src[i * 3] = pts[j];
      src[i * 3 + 1] = pts[j + 1];
      src[i * 3 + 2] = pts[j + 2];
    }
  }
  const m = src.length / 3;
  const k = Math.max(1, Math.min(n, m));
  const cent = new Float64Array(k * 3);
  for (let c = 0; c < k; c++) {
    const j = Math.floor(rng() * m) * 3;
    cent[c * 3] = src[j];
    cent[c * 3 + 1] = src[j + 1];
    cent[c * 3 + 2] = src[j + 2];
  }
  const sum = new Float64Array(k * 3);
  const cnt = new Int32Array(k);
  for (let it = 0; it < iterations; it++) {
    sum.fill(0);
    cnt.fill(0);
    for (let p = 0; p < m; p++) {
      const c = nearestIndex(src[p * 3], src[p * 3 + 1], src[p * 3 + 2], cent, k);
      sum[c * 3] += src[p * 3];
      sum[c * 3 + 1] += src[p * 3 + 1];
      sum[c * 3 + 2] += src[p * 3 + 2];
      cnt[c] += 1;
    }
    let moved = 0;
    for (let c = 0; c < k; c++) {
      if (cnt[c] === 0) continue;
      for (let ch = 0; ch < 3; ch++) {
        const v = sum[c * 3 + ch] / cnt[c];
        moved = Math.max(moved, Math.abs(v - cent[c * 3 + ch]));
        cent[c * 3 + ch] = v;
      }
    }
    if (moved < 0.5) break;
  }
  const out = [];
  for (let c = 0; c < k; c++)
    out.push([
      Math.max(0, Math.min(255, Math.round(cent[c * 3]))),
      Math.max(0, Math.min(255, Math.round(cent[c * 3 + 1]))),
      Math.max(0, Math.min(255, Math.round(cent[c * 3 + 2]))),
    ]);
  out.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return out;
}

function nearestIndex(r, g, b, cent, k) {
  let best = 0;
  let bestD = Number.POSITIVE_INFINITY;
  for (let c = 0; c < k; c++) {
    const dr = r - cent[c * 3];
    const dg = g - cent[c * 3 + 1];
    const db = b - cent[c * 3 + 2];
    const d = dr * dr + dg * dg + db * db;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

// Extract a palette straight from a reference sprite's RGBA buffer.
export function extractPalette(
  rgba,
  { colors = 24, keyRgb = [255, 0, 255], keyTol = 40, seed = 7 } = {},
) {
  return kmeansPalette(samplePixels(rgba, { keyRgb, keyTol }), colors, { seed });
}

// Snap every opaque pixel to its nearest palette colour. Returns a NEW buffer;
// transparent pixels are untouched. Memoized per distinct RGB — a cleaned frame
// has far fewer distinct colours than pixels, so this is the hot-path win.
export function snapToPalette(rgba, palette, { minAlpha = 0 } = {}) {
  if (!palette || palette.length === 0) return Buffer.from(rgba);
  const flat = new Float64Array(palette.length * 3);
  for (let c = 0; c < palette.length; c++) {
    flat[c * 3] = palette[c][0];
    flat[c * 3 + 1] = palette[c][1];
    flat[c * 3 + 2] = palette[c][2];
  }
  const cache = new Map();
  const out = Buffer.from(rgba);
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] <= minAlpha) continue;
    const key = (out[i] << 16) | (out[i + 1] << 8) | out[i + 2];
    let hit = cache.get(key);
    if (hit === undefined) {
      hit = nearestIndex(out[i], out[i + 1], out[i + 2], flat, palette.length);
      cache.set(key, hit);
    }
    out[i] = palette[hit][0];
    out[i + 1] = palette[hit][1];
    out[i + 2] = palette[hit][2];
  }
  return out;
}
