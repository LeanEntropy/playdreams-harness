// jen-frames-matte — the matting half of the video-to-frames pipeline, as PURE
// functions over flat RGBA buffers (the shape png-codec.mjs decodes to).
//
// A zero-dependency implementation on the harness's own primitives, so nothing
// here needs pip. Connected-component labeling replaces
// `scipy.ndimage.label` (4-connectivity, matching its default structure).
//
// Stage order (each stage fixes exactly one visible failure — see
// `_video-to-frames.md`): chroma key -> matte -> premultiplied BOX downscale.
import { alphaBBox } from "./jen-remove-bg.mjs";
import { borderConnected, labelComponents } from "./lib/border-key.mjs";

export const DEFAULT_KEY = { rmin: 130, bmin: 100, gdiff: 30 };

// Stage 1 — generous magenta chroma key. Keys out the background AND its
// anti-aliased fringe; keying only the pure colour ships a pink halo. Magenta is
// high-R, high-B, low-G, which is far from skin/wood/foliage.
export function chromaKeyMagenta(rgba, { rmin, bmin, gdiff } = DEFAULT_KEY) {
  const out = Buffer.from(rgba);
  for (let i = 0; i < out.length; i += 4) {
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];
    if (b > bmin && r > rmin && Math.floor((r + b) / 2) - g > gdiff) out[i + 3] = 0;
  }
  return out;
}

// The longest possible straight-line distance between two RGB colours: black to white,
// sqrt(255² + 255² + 255²). It is the denominator the percentage tolerance maps onto.
export const MAX_RGB_DIST = Math.sqrt(3) * 255;

// Stage 1 (general) — key out ANY solid background colour, for clips whose ground is not the
// pipeline's magenta. A pixel goes transparent when its colour is within `tolerance` of the
// target (r, g, b). DISTANCE IS EUCLIDEAN in RGB (dr² + dg² + db²), compared squared so no
// sqrt runs per pixel. `tolerance` is ONE knob, a percentage 0..100 of MAX_RGB_DIST: 0 keys
// only the exact colour, 100 keys everything. This is a SEPARATE path from chromaKeyMagenta —
// that function and its byte output are untouched; cleanFrame runs this one ONLY when a caller
// supplies a key colour. Alpha is the only channel written, so a partially transparent source
// pixel inside the tolerance is fully cleared, matching the magenta key's behaviour.
export function chromaKeyColor(rgba, { r, g, b, tolerance }) {
  const out = Buffer.from(rgba);
  const threshold = (tolerance / 100) * MAX_RGB_DIST;
  const t2 = threshold * threshold;
  for (let i = 0; i < out.length; i += 4) {
    const dr = out[i] - r;
    const dg = out[i + 1] - g;
    const db = out[i + 2] - b;
    if (dr * dr + dg * dg + db * db <= t2) out[i + 3] = 0;
  }
  return out;
}

// 4-connected connected-component labeling lives in lib/border-key.mjs (shared with the
// border-connected keyer); re-exported here for its existing importers.
export { labelComponents } from "./lib/border-key.mjs";

// Stage 2a — `keep_main`: keep ONLY the largest connected opaque blob. Kills
// specks and a neutral-grey pillarbox no colour key can catch. Its trap: it also
// DROPS anything that keys apart from the body (a ladle on a thin handle, a gun,
// flung debris) — that silent failure is why keepAll() exists.
export function keepLargestComponent(rgba, width, height) {
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < mask.length; p++) mask[p] = rgba[p * 4 + 3] > 0 ? 1 : 0;
  const { labels, count, sizes } = labelComponents(mask, width, height);
  if (count === 0) return Buffer.from(rgba);
  let best = 1;
  for (let k = 2; k <= count; k++) if (sizes[k - 1] > sizes[best - 1]) best = k;
  const out = Buffer.from(rgba);
  for (let p = 0; p < labels.length; p++) if (labels[p] !== best) out[p * 4 + 3] = 0;
  return out;
}

// Stage 2b — `--keep-all`: remove the two background colours and keep literally
// everything else. Magenta is already gone (chromaKeyMagenta); this additionally
// zeroes the BORDER-CONNECTED near-black letterbox, flood-filled inward from the
// frame edge so the subject's own enclosed black outline survives. One dilation
// eats the anti-aliased bar<->magenta fringe.
export function keepAll(rgba, width, height, { blackSum = 46 } = {}) {
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < mask.length; p++) {
    const i = p * 4;
    mask[p] = rgba[i] + rgba[i + 1] + rgba[i + 2] < blackSum ? 1 : 0;
  }
  const bar = borderConnected(mask, width, height); // the shared flood (lib/border-key.mjs)
  const dilated = dilate1(bar, width, height);
  const out = Buffer.from(rgba);
  for (let p = 0; p < dilated.length; p++) if (dilated[p]) out[p * 4 + 3] = 0;
  return out;
}

// One-iteration 4-connected binary dilation.
export function dilate1(mask, width, height) {
  const out = new Uint8Array(mask);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (mask[p]) continue;
      if (
        (x > 0 && mask[p - 1]) ||
        (x < width - 1 && mask[p + 1]) ||
        (y > 0 && mask[p - width]) ||
        (y < height - 1 && mask[p + width])
      )
        out[p] = 1;
    }
  }
  return out;
}

// Stage 3 — PREMULTIPLIED box (area-average) downscale. Downscaling RGB without
// weighting by alpha bleeds background colour into the silhouette: that is the
// actual mechanism behind "edge boil". Area-average, never bicubic — bicubic
// overshoots and reintroduces the fringe. Fractional edge coverage matches
// PIL's BOX filter for non-integer ratios.
export function premultBoxDownscale(rgba, width, height, targetW, targetH) {
  const out = Buffer.alloc(targetW * targetH * 4);
  const sx = width / targetW;
  const sy = height / targetH;
  for (let ty = 0; ty < targetH; ty++) {
    const y0 = ty * sy;
    const y1 = (ty + 1) * sy;
    for (let tx = 0; tx < targetW; tx++) {
      const x0 = tx * sx;
      const x1 = (tx + 1) * sx;
      let ar = 0;
      let ag = 0;
      let ab = 0;
      let aa = 0;
      let wsum = 0;
      for (let y = Math.floor(y0); y < Math.min(height, Math.ceil(y1)); y++) {
        const wy = Math.min(y1, y + 1) - Math.max(y0, y);
        if (wy <= 0) continue;
        for (let x = Math.floor(x0); x < Math.min(width, Math.ceil(x1)); x++) {
          const wx = Math.min(x1, x + 1) - Math.max(x0, x);
          if (wx <= 0) continue;
          const w = wx * wy;
          const i = (y * width + x) * 4;
          const a = rgba[i + 3] / 255;
          ar += rgba[i] * a * w;
          ag += rgba[i + 1] * a * w;
          ab += rgba[i + 2] * a * w;
          aa += rgba[i + 3] * w;
          wsum += w;
        }
      }
      const o = (ty * targetW + tx) * 4;
      if (wsum <= 0) continue;
      const alpha = aa / wsum;
      const norm = alpha > 0 ? wsum * (alpha / 255) : 0; // un-premultiply
      out[o] = norm > 0 ? clamp255(ar / norm) : 0;
      out[o + 1] = norm > 0 ? clamp255(ag / norm) : 0;
      out[o + 2] = norm > 0 ? clamp255(ab / norm) : 0;
      out[o + 3] = clamp255(alpha);
    }
  }
  return out;
}

const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));

// Target size for `maxdim`, preserving aspect. Never upscales past the source.
export function fitTo(width, height, maxdim) {
  const scale = Math.min(1, maxdim / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// The letterbox autocrop box: the UNION bbox of non-(near-black) pixels across
// EVERY frame. Taken per-clip, not per-frame, so the crop is identical on all
// frames and registration within the clip survives it. `frames` is an array of
// { data, width, height } (all the same size).
export function letterboxCropBox(frames, { blackThreshold = 25 } = {}) {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = -1;
  let maxY = -1;
  for (const f of frames) {
    for (let y = 0; y < f.height; y++) {
      for (let x = 0; x < f.width; x++) {
        const i = (y * f.width + x) * 4;
        if (
          f.data[i] < blackThreshold &&
          f.data[i + 1] < blackThreshold &&
          f.data[i + 2] < blackThreshold
        )
          continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

// Re-exported so callers get the whole matte toolkit from one import.
export { alphaBBox };
