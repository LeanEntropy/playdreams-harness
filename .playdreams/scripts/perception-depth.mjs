// Depth decoding for Nano Banana 3 perception maps: project each RGB onto the cookbook's rounded
// "Hilbert" colour path (black, red, yellow, green, cyan, blue, magenta, white), turn the path
// parameter into metres, classify every pixel valid / far / invalid, and export a finite 16-bit
// inverse-depth texture plus its encoding metadata.
//
// Portions adapted from google-gemini/cookbook quickstarts/Promptable_visual_perception.ipynb
// @ c065aec9cf13abd603b2208d3f3f2ed590446c3e. Copyright 2026 Google LLC. Licensed under the Apache
// License, Version 2.0 (LICENSES/google-gemini-cookbook.txt).
// Modified by PlayDreams, 2026: ported from Python/NumPy (float32) to JavaScript (float64, with the
// cookbook's float32 clamp of w to 1 - 2^-24 kept so white decodes to the same 40,950 m ceiling);
// the path geometry, arc parameterisation r*(1 + sin - cos) and the inverse Barron transform are
// unchanged; added: valid / far / invalid classes, a log-depth flying-pixel filter, a finite
// inverse-linear 16-bit export range that excludes far pixels, and constant / all-invalid handling.
// Pure: no I/O.

const R = 10 / 255;
const CONTROLS = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 1, 1],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
];
export const FAR_M = 50; // the prompt's last finite anchor (pale pink); beyond it is "far"
export const PROJ_MAX = 0.06; // projection distance above which a colour is off the path
const W_MAX = 1 - 2 ** -24; // numpy nextafter(float32(1), 0)

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function buildGeometry() {
  const dirs = CONTROLS.slice(1).map((c, i) => sub(c, CONTROLS[i]));
  const starts = CONTROLS.slice(0, -1).map((c, i) => (i ? add(c, mul(dirs[i], R)) : c));
  const ends = CONTROLS.slice(1).map((c, i) => (i < 6 ? sub(c, mul(dirs[i], R)) : c));
  const segs = starts.map((s, i) => {
    const v = sub(ends[i], s);
    const len = Math.hypot(...v);
    return { start: s, len, dir: len > 0 ? mul(v, 1 / len) : [0, 0, 0] };
  });
  const arcs = CONTROLS.slice(1, -1).map((corner, i) => ({
    centre: add(sub(corner, mul(dirs[i], R)), mul(dirs[i + 1], R)),
    u: mul(dirs[i + 1], -1),
    v: dirs[i],
  }));
  const pieces = [segs[0].len];
  for (let i = 1; i < 7; i++) pieces.push(2 * R, segs[i].len);
  const cum = [0];
  for (let i = 0; i < pieces.length - 1; i++) cum.push(cum[i] + pieces[i]);
  segs.forEach((s, i) => {
    s.cum = cum[2 * i];
  });
  arcs.forEach((a, i) => {
    a.cum = cum[2 * i + 1];
  });
  return { segs, arcs };
}
const GEOM = buildGeometry();

/** Project an RGB in [0,1]^3 onto the path: { w in [0,1], dist }. */
export function projectPath(p) {
  let best = Number.POSITIVE_INFINITY;
  let w = 0;
  for (const s of GEOM.segs) {
    const t = Math.max(0, Math.min(s.len, dot(sub(p, s.start), s.dir)));
    const q = add(s.start, mul(s.dir, t));
    const d = dot(sub(p, q), sub(p, q));
    if (d < best) {
      best = d;
      w = (s.cum + t) / 7;
    }
  }
  const half = Math.PI / 2;
  for (const a of GEOM.arcs) {
    const delta = sub(p, a.centre);
    const th = Math.atan2(dot(delta, a.v), dot(delta, a.u));
    const d0 = Math.min(Math.abs(th), Math.abs(th - 2 * Math.PI));
    const dHalf = Math.min(Math.abs(th - half), Math.abs(th + 1.5 * Math.PI));
    const bt = th >= 0 && th <= half ? th : d0 < dHalf ? 0 : half;
    const q = add(add(a.centre, mul(a.u, R * Math.cos(bt))), mul(a.v, R * Math.sin(bt)));
    const d = dot(sub(p, q), sub(p, q));
    if (d < best) {
      best = d;
      w = (a.cum + R * (1 + Math.sin(bt) - Math.cos(bt))) / 7;
    }
  }
  return { w: Math.max(0, Math.min(1, w)), dist: Math.sqrt(Math.max(0, best)) };
}

/** Path parameter -> metres (inverse Barron transform, scale 0.3, p = -3: 10((1-w)^-0.5 - 1)). */
export function metresFromW(w, { scale = 0.3, p = -3 } = {}) {
  const ws = Math.max(0, Math.min(W_MAX, w));
  return (-p / scale) * ((1 - ws) ** (1 / (p + 1)) - 1);
}

/** Depth, projection distance and class (0 invalid, 1 valid, 2 far) per map pixel. */
export function decodeDepthMap(map, { projMax = PROJ_MAX } = {}) {
  const n = map.width * map.height;
  const depth = new Float64Array(n);
  const dist = new Float32Array(n);
  const cls = new Uint8Array(n);
  const cache = new Map();
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const key = (map.data[o] << 16) | (map.data[o + 1] << 8) | map.data[o + 2];
    let hit = cache.get(key);
    if (!hit) {
      const pr = projectPath([map.data[o] / 255, map.data[o + 1] / 255, map.data[o + 2] / 255]);
      hit = { d: metresFromW(pr.w), dist: pr.dist };
      cache.set(key, hit);
    }
    depth[i] = hit.d;
    dist[i] = hit.dist;
    cls[i] = hit.dist > projMax ? 0 : hit.d > FAR_M ? 2 : 1;
  }
  flyingPixels(depth, cls, map.width, map.height);
  return { depth, dist, cls };
}

/**
 * Mark flying pixels invalid: along either axis, when the neighbours L and R form a step
 * (|ln L - ln R| > 0.10) and C sits between them (min distance to either > 0.25 of the step).
 * A clean step, where C equals one side, is kept.
 */
export function flyingPixels(depth, cls, w, h) {
  const ln = (i) => Math.log(Math.max(depth[i], 0.01));
  const flag = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = y * w + x;
      if (cls[c] !== 1) continue;
      for (const [a, b] of [
        [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1],
        [y > 0 ? c - w : -1, y < h - 1 ? c + w : -1],
      ]) {
        if (a < 0 || b < 0 || cls[a] !== 1 || cls[b] !== 1) continue;
        const step = Math.abs(ln(a) - ln(b));
        if (
          step > 0.1 &&
          Math.min(Math.abs(ln(c) - ln(a)), Math.abs(ln(c) - ln(b))) > 0.25 * step
        ) {
          flag.push(c);
          break;
        }
      }
    }
  for (const c of flag) cls[c] = 0;
}

const percentile = (sorted, q) =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))];

/**
 * Sample the decoded map at each source pixel centre (nearest; never averaged) and export:
 * depth16 (code 0 = no depth, 1 = far end of the range, 65535 = near), the class image
 * (255 valid / 128 far / 0 invalid), an 8-bit preview and the encoding metadata.
 */
export function exportDepth(decoded, centres, srcW, srcH) {
  const n = srcW * srcH;
  const d = new Float64Array(n);
  const c = new Uint8Array(n);
  for (let y = 0; y < srcH; y++)
    for (let x = 0; x < srcW; x++) {
      const m = centres.my[y] * centres.mw + centres.mx[x];
      d[y * srcW + x] = decoded.depth[m];
      c[y * srcW + x] = decoded.cls[m];
    }
  const vals = [];
  let far = 0;
  for (let i = 0; i < n; i++) {
    if (c[i] === 1) vals.push(d[i]);
    else if (c[i] === 2) far++;
  }
  const dists = Float32Array.from(decoded.dist).sort();
  const meta = {
    encoding: "inverse-linear-white-near-v1",
    nearCode: 65535,
    farCode: 1,
    noDepthCode: 0,
    validFrac: vals.length / n,
    farFrac: far / n,
    medianProjDist: dists.length ? dists[Math.floor(dists.length / 2)] : null,
  };
  const classes = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const g = c[i] === 1 ? 255 : c[i] === 2 ? 128 : 0;
    classes[i * 4] = classes[i * 4 + 1] = classes[i * 4 + 2] = g;
    classes[i * 4 + 3] = 255;
  }
  if (!vals.length || meta.validFrac < 0.5)
    return {
      depth16: null,
      classes,
      preview: null,
      meta: { ...meta, minM: null, maxM: null, constant: false },
    };
  vals.sort((a, b) => a - b);
  const minM = Math.max(0.05, percentile(vals, 0.01));
  const maxM = Math.max(minM, Math.min(FAR_M, percentile(vals, 0.99)));
  const constant = maxM - minM < 1e-6;
  const depth16 = new Uint16Array(n);
  const preview = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    let v = 0;
    if (c[i] === 1) {
      const dd = Math.max(minM, Math.min(maxM, d[i]));
      v = constant
        ? 65535
        : Math.max(
            1,
            Math.min(65535, Math.round(1 + (65534 * (1 / dd - 1 / maxM)) / (1 / minM - 1 / maxM))),
          );
    }
    depth16[i] = v;
    const g = Math.round(v / 257);
    preview[i * 4] = preview[i * 4 + 1] = preview[i * 4 + 2] = g;
    preview[i * 4 + 3] = 255;
  }
  return { depth16, classes, preview, meta: { ...meta, minM, maxM, constant } };
}
