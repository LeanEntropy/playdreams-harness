// The frozen pixel transform between a source image and the canvas Nano Banana 3 paints its
// perception map on. The source is prepared AT Google's exact output size for the chosen aspect
// ratio and tier, letterboxed in neutral grey, so the input and the expected output share one
// raster; decoding maps every source pixel back through ONE inverse of the same transform.
// Pixel i covers the continuous interval [i, i+1); its centre is i + 0.5. Pure: no I/O.
//
// Output sizes per aspect ratio and tier: Gemini API image generation guide, "Aspect ratios and
// image size" (https://aistudio.google.com/docs/image-generation?generate-content=true), read
// 2026-12-09. A test pins this table.

export const TRANSFORM_VERSION = 1;
export const PAD_GREY = 128;

// ratio -> { 1K: [w, h], 2K: [w, h] }, in Google's aspectRatio enum order (ties resolve to the first).
export const NB3_SIZES = Object.freeze({
  "1:1": { "1K": [1024, 1024], "2K": [2048, 2048] },
  "1:4": { "1K": [512, 2048], "2K": [1024, 4096] },
  "4:1": { "1K": [2048, 512], "2K": [4096, 1024] },
  "1:8": { "1K": [352, 2816], "2K": [704, 5632] },
  "8:1": { "1K": [2816, 352], "2K": [5632, 704] },
  "2:3": { "1K": [832, 1248], "2K": [1664, 2496] },
  "3:2": { "1K": [1248, 832], "2K": [2496, 1664] },
  "3:4": { "1K": [864, 1152], "2K": [1752, 2336] },
  "4:3": { "1K": [1152, 864], "2K": [2336, 1752] },
  "4:5": { "1K": [895, 1120], "2K": [1817, 2272] },
  "5:4": { "1K": [1120, 895], "2K": [2272, 1817] },
  "9:16": { "1K": [756, 1344], "2K": [1530, 2720] },
  "16:9": { "1K": [1344, 756], "2K": [2720, 1530] },
  "21:9": { "1K": [1493, 640], "2K": [3061, 1312] },
});
export const TIERS = Object.freeze(["1K", "2K"]);

const ratioValue = (r) => {
  const [a, b] = r.split(":").map(Number);
  return a / b;
};

/** The ratio that minimises |ln((w/h) / ratio)|; ties go to the earlier enum entry. */
export function pickRatio(w, h) {
  let best = null;
  let bestErr = Number.POSITIVE_INFINITY;
  for (const r of Object.keys(NB3_SIZES)) {
    const err = Math.abs(Math.log(w / h / ratioValue(r)));
    if (err < bestErr - 1e-12) {
      best = r;
      bestErr = err;
    }
  }
  return best;
}

/** The transform frozen into the plan before any spend. */
export function freezeTransform(w, h, tier) {
  if (!(Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0))
    throw new Error("source dimensions must be positive integers");
  if (!TIERS.includes(tier)) throw new Error(`tier must be one of ${TIERS.join(" | ")}`);
  const ratio = pickRatio(w, h);
  const [PW, PH] = NB3_SIZES[ratio][tier];
  const s = Math.min(PW / w, PH / h);
  const cw = Math.max(1, Math.min(PW, Math.round(w * s)));
  const ch = Math.max(1, Math.min(PH, Math.round(h * s)));
  const x = Math.floor((PW - cw) / 2);
  const y = Math.floor((PH - ch) / 2);
  return {
    version: TRANSFORM_VERSION,
    source: { w, h },
    ratio,
    tier,
    prepared: { w: PW, h: PH },
    content: { x, y, w: cw, h: ch },
    sx: cw / w,
    sy: ch / h,
  };
}

/** Source continuous coords -> prepared continuous coords (the one forward map). */
export const toPrepared = (t, x, y) => [t.content.x + x * t.sx, t.content.y + y * t.sy];
/** Prepared continuous coords -> source continuous coords (the one inverse). */
export const toSource = (t, X, Y) => [(X - t.content.x) / t.sx, (Y - t.content.y) / t.sy];

const norm = (v, n) => Math.max(0, Math.min(1000, Math.round((v / n) * 1000)));

/** A source box {x, y, w, h} (source pixels) as the prompt's [ymin, xmin, ymax, xmax] in 0-1000. */
export function boxToPrompt(t, b) {
  const [X0, Y0] = toPrepared(t, b.x, b.y);
  const [X1, Y1] = toPrepared(t, b.x + b.w, b.y + b.h);
  return [
    norm(Y0, t.prepared.h),
    norm(X0, t.prepared.w),
    norm(Y1, t.prepared.h),
    norm(X1, t.prepared.w),
  ];
}

/** A source pixel {x, y} (its centre) as the prompt's [y, x] in 0-1000. */
export function pointToPrompt(t, p) {
  const [X, Y] = toPrepared(t, p.x + 0.5, p.y + 0.5);
  return [norm(Y, t.prepared.h), norm(X, t.prepared.w)];
}

/**
 * The returned raster against the prepared one: equal, or within 2 px per side with the aspect
 * within 0.5% (provider rounding). kx/ky turn prepared coordinates into map coordinates.
 */
export function checkReturned(t, mw, mh) {
  const { w: PW, h: PH } = t.prepared;
  const near = Math.abs(mw - PW) <= 2 && Math.abs(mh - PH) <= 2;
  const aspect = Math.abs(mw / mh / (PW / PH) - 1) <= 0.005;
  if (!(near && aspect))
    return {
      ok: false,
      reason: `returned ${mw}x${mh}, expected ${PW}x${PH} (${t.ratio} ${t.tier})`,
    };
  return { ok: true, kx: mw / PW, ky: mh / PH };
}

/**
 * Per destination index i, the source samples [index, weight] that the continuous interval
 * [start + i*step, start + (i+1)*step) covers, clipped to [0, srcN). `outside` is the uncovered
 * fraction (the part of the interval beyond the source), so a caller can fill it (grey pad).
 */
export function axisWeights(destN, start, step, srcN) {
  const out = new Array(destN);
  for (let i = 0; i < destN; i++) {
    const a = start + i * step;
    const b = a + step;
    const lo = Math.max(0, a);
    const hi = Math.min(srcN, b);
    const taps = [];
    for (let s = Math.floor(lo); s < hi; s++) {
      const wgt = Math.min(hi, s + 1) - Math.max(lo, s);
      if (wgt > 1e-12) taps.push([s, wgt / step]);
    }
    const covered = taps.reduce((n, [, wgt]) => n + wgt, 0);
    out[i] = { taps, outside: Math.max(0, 1 - covered) };
  }
  return out;
}

/**
 * The prepared input: the source composited over grey, area-resampled into the content rect, grey
 * outside it. Returns { rgba (alpha 255, encodes as RGB), alpha: Float32Array 0..1 per prepared
 * pixel (the source alpha carried into the prepared raster; 0 in the pad) }.
 */
export function prepareInput(t, src) {
  const { w: PW, h: PH } = t.prepared;
  const { w, h } = t.source;
  const xs = axisWeights(PW, -t.content.x / t.sx, 1 / t.sx, w);
  const ys = axisWeights(PH, -t.content.y / t.sy, 1 / t.sy, h);
  const rgba = Buffer.alloc(PW * PH * 4);
  const alpha = new Float32Array(PW * PH);
  for (let Y = 0; Y < PH; Y++) {
    const ry = ys[Y];
    for (let X = 0; X < PW; X++) {
      const rx = xs[X];
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let cov = 0;
      for (const [sy, wy] of ry.taps)
        for (const [sx, wx] of rx.taps) {
          const wgt = wx * wy;
          const o = (sy * w + sx) * 4;
          const al = src.data[o + 3] / 255;
          r += wgt * (src.data[o] * al + PAD_GREY * (1 - al));
          g += wgt * (src.data[o + 1] * al + PAD_GREY * (1 - al));
          b += wgt * (src.data[o + 2] * al + PAD_GREY * (1 - al));
          a += wgt * al;
          cov += wgt;
        }
      const pad = Math.max(0, 1 - cov);
      const d = (Y * PW + X) * 4;
      rgba[d] = Math.round(r + pad * PAD_GREY);
      rgba[d + 1] = Math.round(g + pad * PAD_GREY);
      rgba[d + 2] = Math.round(b + pad * PAD_GREY);
      rgba[d + 3] = 255;
      alpha[Y * PW + X] = a;
    }
  }
  return { rgba, alpha };
}

/** For decode-back: per source pixel, the map samples its footprint covers (area weights). */
export function sourceFootprints(t, check) {
  const { w, h } = t.source;
  const mw = Math.round(t.prepared.w * check.kx);
  const mh = Math.round(t.prepared.h * check.ky);
  return {
    xs: axisWeights(w, t.content.x * check.kx, t.sx * check.kx, mw),
    ys: axisWeights(h, t.content.y * check.ky, t.sy * check.ky, mh),
    mw,
    mh,
  };
}

/** For decode-back: per source pixel centre, the map pixel it lands in (nearest / majority). */
export function sourceCentres(t, check) {
  const mw = Math.round(t.prepared.w * check.kx);
  const mh = Math.round(t.prepared.h * check.ky);
  const clamp = (v, n) => Math.max(0, Math.min(n - 1, Math.floor(v)));
  const mx = Int32Array.from({ length: t.source.w }, (_, x) =>
    clamp((t.content.x + (x + 0.5) * t.sx) * check.kx, mw),
  );
  const my = Int32Array.from({ length: t.source.h }, (_, y) =>
    clamp((t.content.y + (y + 0.5) * t.sy) * check.ky, mh),
  );
  return { mx, my, mw, mh };
}
