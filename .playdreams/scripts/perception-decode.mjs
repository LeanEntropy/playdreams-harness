// Decoders for Nano Banana 3 perception maps: binary masks, palette (box/point) masks and surface
// normals, decoded at map resolution and carried back to the source raster through the frozen
// transform (perception-geometry.mjs), and the mask cutout built from a coverage plane.
//
// Portions adapted from google-gemini/cookbook quickstarts/Promptable_visual_perception.ipynb
// @ c065aec9cf13abd603b2208d3f3f2ed590446c3e. Copyright 2026 Google LLC. Licensed under the Apache
// License, Version 2.0 (LICENSES/google-gemini-cookbook.txt).
// Modified by PlayDreams, 2026: ported from Python/NumPy to JavaScript; the binary mask is
// thresholded at map resolution and then area-resampled (an anti-aliased alpha) instead of
// resized BILINEAR first; palette snapping runs at map resolution and each class is then
// area-resampled instead of resized NEAREST first; normals are resampled with validity- and
// alpha-weighted accumulation and a fallback for cancelling or empty footprints, instead of
// resampling raw channels and normalising; the legend-ambiguity margin is an addition. The quality
// checks live in perception-outputs.mjs. Pure: no I/O.

export const DECODER_VERSION = Object.freeze({ mask: 1, normals: 1, depth: 1 });
export const PALETTE_MAX_D2 = 140 * 140; // the cookbook's max_color_dist, compared squared
const EMPTY_TOL = 10;
const AMBIGUOUS_MARGIN = 2000;

/** True when every channel of every pixel is within EMPTY_TOL of black (cookbook _is_empty_mask). */
export function isEmptyMap({ data }) {
  for (let i = 0; i < data.length; i += 4)
    if (data[i] >= EMPTY_TOL || data[i + 1] >= EMPTY_TOL || data[i + 2] >= EMPTY_TOL) return false;
  return true;
}

/** The binary foreground: truncated channel mean > 127 (numpy mean().astype(uint8) parity). */
export function decodeBinary(map) {
  const n = map.width * map.height;
  const fg = new Uint8Array(n);
  if (isEmptyMap(map)) return { empty: true, fg };
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    fg[i] = Math.floor((map.data[o] + map.data[o + 1] + map.data[o + 2]) / 3) > 127 ? 1 : 0;
  }
  return { empty: false, fg };
}

/** Per source pixel, the area-weighted mean of a map plane (0..1) over its footprint. */
export function planeToSource(plane, fp, srcW, srcH) {
  const out = new Float32Array(srcW * srcH);
  for (let y = 0; y < srcH; y++)
    for (let x = 0; x < srcW; x++) {
      let s = 0;
      let wsum = 0;
      for (const [my, wy] of fp.ys[y].taps)
        for (const [mx, wx] of fp.xs[x].taps) {
          s += wx * wy * plane[my * fp.mw + mx];
          wsum += wx * wy;
        }
      out[y * srcW + x] = wsum > 0 ? s / wsum : 0;
    }
  return out;
}

/** Snap each map pixel to [black, ...legend] (squared distance <= 19,600), speckle, min area. */
export function decodePalette(map, legend) {
  const n = map.width * map.height;
  const palette = [[0, 0, 0], ...legend];
  const labels = new Uint8Array(n);
  const margin = new Float32Array(n);
  if (isEmptyMap(map)) return { labels, margin, ambiguity: 0 };
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    let best = 0;
    let d1 = Number.POSITIVE_INFINITY;
    let d2 = Number.POSITIVE_INFINITY;
    for (let k = 0; k < palette.length; k++) {
      const c = palette[k];
      const d =
        (map.data[o] - c[0]) ** 2 + (map.data[o + 1] - c[1]) ** 2 + (map.data[o + 2] - c[2]) ** 2;
      if (d < d1) {
        d2 = d1;
        d1 = d;
        best = k;
      } else if (d < d2) d2 = d;
    }
    labels[i] = d1 <= PALETTE_MAX_D2 ? best : 0;
    margin[i] = d2 - d1;
  }
  const cleaned = speckle(labels, map.width, map.height, 1);
  const minPx = Math.max(1, Math.floor(1e-4 * n));
  const area = new Map();
  for (const l of cleaned) if (l) area.set(l, (area.get(l) ?? 0) + 1);
  let ambiguous = 0;
  let classPx = 0;
  for (let i = 0; i < n; i++) {
    if (cleaned[i] && (area.get(cleaned[i]) ?? 0) < minPx) cleaned[i] = 0;
    if (cleaned[i]) {
      classPx++;
      if (margin[i] < AMBIGUOUS_MARGIN) ambiguous++;
    }
  }
  return { labels: cleaned, margin, ambiguity: classPx ? ambiguous / classPx : 0 };
}

/** Zero any label pixel with fewer than `min` equal-label 8-neighbours (edge-replicated border). */
export function speckle(labels, w, h, min) {
  const out = Uint8Array.from(labels);
  const at = (x, y) =>
    labels[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const l = labels[y * w + x];
      if (!l) continue;
      let same = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && at(x + dx, y + dy) === l) same++;
      if (same < min) out[y * w + x] = 0;
    }
  return out;
}

/**
 * Normals carried back to the source raster. Per map pixel (cookbook parity): raw = rgb/255*2-1,
 * valid when 0.5 <= |raw| <= 1.2, n = (-ux, uy, uz). Per source pixel: S = sum of weight * n with
 * weight = area x validity x prepared alpha; usable when sum(w) > 0 and |S| >= 0.25 sum(w), else the
 * valid tap nearest the footprint centre, else (0,0,1) and unusable.
 */
export function decodeNormals(map, fp, src, preparedAlpha, k) {
  const { width: mw, height: mh, data } = map;
  const n = mw * mh;
  const vec = new Float32Array(n * 3);
  const valid = new Uint8Array(n);
  let unit = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const rx = (data[o] / 255) * 2 - 1;
    const ry = (data[o + 1] / 255) * 2 - 1;
    const rz = (data[o + 2] / 255) * 2 - 1;
    const len = Math.hypot(rx, ry, rz);
    if (Math.abs(len - 1) < 0.2) unit++;
    if (len >= 0.5 && len <= 1.2) {
      valid[i] = 1;
      vec[i * 3] = -rx / len;
      vec[i * 3 + 1] = ry / len;
      vec[i * 3 + 2] = rz / len;
    }
  }
  const { width: w, height: h } = src;
  const PW = Math.round(mw / k.kx);
  const PH = Math.round(mh / k.ky);
  const pa = (mx, my) =>
    preparedAlpha[
      Math.min(PH - 1, Math.floor(my / k.ky)) * PW + Math.min(PW - 1, Math.floor(mx / k.kx))
    ];
  const rgba = Buffer.alloc(w * h * 4);
  const usable = new Uint8Array(w * h);
  let inAlpha = 0;
  let usableIn = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let wsum = 0;
      for (const [my, wy] of fp.ys[y].taps)
        for (const [mx, wx] of fp.xs[x].taps) {
          const i = my * mw + mx;
          if (!valid[i]) continue;
          const wgt = wx * wy * pa(mx, my);
          sx += wgt * vec[i * 3];
          sy += wgt * vec[i * 3 + 1];
          sz += wgt * vec[i * 3 + 2];
          wsum += wgt;
        }
      let len = Math.hypot(sx, sy, sz);
      let ok = wsum > 0 && len >= 0.25 * wsum;
      if (!ok) {
        const pick = nearestValid(fp, x, y, mw, valid);
        if (pick >= 0) {
          [sx, sy, sz] = [vec[pick * 3], vec[pick * 3 + 1], vec[pick * 3 + 2]];
          len = 1;
          ok = true;
        } else [sx, sy, sz, len] = [0, 0, 1, 1];
      }
      const o = (y * w + x) * 4;
      rgba[o] = Math.round(((sx / len + 1) / 2) * 255);
      rgba[o + 1] = Math.round(((sy / len + 1) / 2) * 255);
      rgba[o + 2] = Math.round(((sz / len + 1) / 2) * 255);
      rgba[o + 3] = src.data[o + 3];
      usable[y * w + x] = ok ? 255 : 0;
      if (src.data[o + 3] > 0) {
        inAlpha++;
        if (ok) usableIn++;
      }
    }
  return { rgba, usable, usableFrac: inAlpha ? usableIn / inAlpha : 0, unitNormFrac: unit / n };
}

function nearestValid(fp, x, y, mw, valid) {
  const xt = fp.xs[x].taps;
  const yt = fp.ys[y].taps;
  if (!xt.length || !yt.length) return -1;
  const cx = (xt[0][0] + xt[xt.length - 1][0]) / 2;
  const cy = (yt[0][0] + yt[yt.length - 1][0]) / 2;
  let best = -1;
  let bd = Number.POSITIVE_INFINITY;
  for (const [my] of yt)
    for (const [mx] of xt) {
      const i = my * mw + mx;
      const d = (mx - cx) ** 2 + (my - cy) ** 2;
      if (valid[i] && d < bd) {
        bd = d;
        best = i;
      }
    }
  return best;
}

/** A coverage plane (0..1) as a white mask PNG body and as a cutout of the source pixels. */
export function maskOutputs(cov, src) {
  const n = src.width * src.height;
  const mask = Buffer.alloc(n * 4);
  const cutout = Buffer.from(src.data);
  for (let i = 0; i < n; i++) {
    const a = Math.round(Math.max(0, Math.min(1, cov[i])) * 255);
    mask[i * 4] = mask[i * 4 + 1] = mask[i * 4 + 2] = 255;
    mask[i * 4 + 3] = a;
    cutout[i * 4 + 3] = Math.min(src.data[i * 4 + 3], a);
  }
  return { mask, cutout };
}
