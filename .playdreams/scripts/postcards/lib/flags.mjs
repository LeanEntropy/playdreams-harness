// Cheap auto flags (no model). Each function is self-contained so it can also run inside a browser page
// (serialised with toString). Input: RGBA8 pixels, top-left origin (canvas getImageData order).

/** Share of tile x tile blocks whose luma std is below stdMax: bare / flat patches. */
export function flatShare(rgba, w, h, opts) {
  const tile = opts?.tile || 32;
  const stdMax = opts && opts.stdMax != null ? opts.stdMax : 2;
  const rows = Math.floor(h / tile);
  const cols = Math.floor(w / tile);
  if (!rows || !cols) return 0;
  let flat = 0;
  for (let ty = 0; ty < rows; ty++)
    for (let tx = 0; tx < cols; tx++) {
      let s = 0;
      let s2 = 0;
      for (let y = ty * tile; y < (ty + 1) * tile; y++)
        for (let x = tx * tile; x < (tx + 1) * tile; x++) {
          const i = (y * w + x) * 4;
          const l = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
          s += l;
          s2 += l * l;
        }
      const n = tile * tile;
      const v = s2 / n - (s / n) * (s / n);
      if (Math.sqrt(Math.max(0, v)) < stdMax) flat++;
    }
  return flat / (rows * cols);
}

/**
 * Bright pixel-scale stipple (screen-door dither, sparkling far foliage) in the upper band of a frame.
 * Returns boxes [x0,y0,x1,y1] of contiguous patches. A sun disk lacks pixel-scale peaks; backlit leaves have dark gaps.
 */
export function farStipple(rgba, w, h, opts) {
  const o = Object.assign(
    {
      topFraction: 0.42,
      tile: 24,
      brightLuma: 184,
      minChannel: 153,
      peak: 6,
      hitShare: 0.08,
      meanMin: 165,
      stdMax: 34,
      minPatch: 6,
    },
    opts || {},
  );
  const H = Math.round(h * o.topFraction);
  const gray = new Float32Array(w * H);
  const minc = new Float32Array(w * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      gray[y * w + x] = (rgba[i] + rgba[i + 1] + rgba[i + 2]) / 3;
      minc[y * w + x] = Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
    }
  const mw = w - 2;
  const mh = H - 2;
  const n = o.tile;
  const rows = Math.floor(mh / n);
  const cols = Math.floor(mw / n);
  const hits = new Set();
  for (let ty = 0; ty < rows; ty++)
    for (let tx = 0; tx < cols; tx++) {
      let hit = 0;
      let s = 0;
      let s2 = 0;
      for (let y = ty * n; y < (ty + 1) * n; y++)
        for (let x = tx * n; x < (tx + 1) * n; x++) {
          const gx = x + 1;
          const gy = y + 1;
          const m = gray[gy * w + gx];
          const pk =
            m -
            (gray[(gy - 1) * w + gx] +
              gray[(gy + 1) * w + gx] +
              gray[gy * w + gx - 1] +
              gray[gy * w + gx + 1]) *
              0.25;
          if (m >= o.brightLuma && minc[gy * w + gx] > o.minChannel && pk > o.peak) hit++;
          s += m;
          s2 += m * m;
        }
      const N = n * n;
      const mean = s / N;
      const std = Math.sqrt(Math.max(0, s2 / N - mean * mean));
      if (hit / N > o.hitShare && mean > o.meanMin && std < o.stdMax) hits.add(`${ty},${tx}`);
    }
  const boxes = [];
  while (hits.size) {
    const first = hits.values().next().value;
    hits.delete(first);
    const patch = [first.split(",").map(Number)];
    for (let k = 0; k < patch.length; k++) {
      const [y, x] = patch[k];
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const key = `${y + dy},${x + dx}`;
          if (hits.has(key)) {
            hits.delete(key);
            patch.push([y + dy, x + dx]);
          }
        }
    }
    if (patch.length >= o.minPatch) {
      const ys = patch.map((p) => p[0]);
      const xs = patch.map((p) => p[1]);
      boxes.push([
        Math.min(...xs) * n + 1,
        Math.min(...ys) * n + 1,
        (Math.max(...xs) + 1) * n + 1,
        (Math.max(...ys) + 1) * n + 1,
      ]);
    }
  }
  return boxes.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

/** All pixel flags for one frame. cfg: { tile, flatStdMax, flatShareMax, stipple:{...} } */
export function frameFlags(rgba, w, h, cfg) {
  const c = cfg || {};
  const flat = flatShare(rgba, w, h, {
    tile: c.tile || 32,
    stdMax: c.flatStdMax != null ? c.flatStdMax : 2,
  });
  const stipple = farStipple(rgba, w, h, c.stipple);
  const flatMax = c.flatShareMax != null ? c.flatShareMax : 0.25;
  return {
    flat: Math.round(flat * 1000) / 1000,
    flatFail: flat > flatMax,
    stipple,
    stippleFail: stipple.length > 0,
  };
}

/** Merge pixel flags with the game's own probe results ({ flag: true } means flagged). */
export function combineFlags(pixel, probes) {
  const reasons = [];
  if (pixel?.flatFail) reasons.push(`flat ${Math.round(pixel.flat * 100)}% of tiles`);
  if (pixel?.stippleFail) reasons.push(`stipple x${pixel.stipple.length}`);
  for (const [name, r] of Object.entries(probes ?? {}))
    if (r && (r.flag || r.fail)) reasons.push(`probe ${name}`);
  return { flagged: reasons.length > 0, reasons };
}
