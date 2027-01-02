// art-decompose — the pure primitives for deriving an entity's ART STRUCTURE from
// footage: how many distinct art pieces it is composed of, where each sits, and
// whether a visual state is separate art or a tint on the same art.
//
// THE MEASUREMENT, AND ITS HONEST CEILING. Every function here works by holding
// one thing fixed and letting another vary. Crop N instances of the same entity
// (N board tiles in one frame, or one tray slot across N frames), align them, and
// look at the per-pixel spread ACROSS instances. Pixels that never move are a
// piece the instances SHARE; pixels that move are a piece that VARIES per
// instance. That is a real, decidable decomposition of the rendered result.
//
// What it can NEVER decide: whether a shared region is one asset reused, or the
// same content baked into N composites. Footage sees the composite, not the
// authoring. So the layer count derived here is a LOWER BOUND on the piece count
// — stated as such, never rounded up into a claim. The bound is still the load-
// bearing number, because an entity with fewer slots than independently-varying
// regions cannot accept the real art without being rewritten.
//
// No I/O, no ffmpeg, no dependency: every function takes plain
// `{ width, height, data }` RGB(A) frames, so a test can synthesize one.

export const CHANNELS = 3;

export function pixelIndex(frame, x, y) {
  const stride = frame.channels ?? frame.data.length / (frame.width * frame.height);
  return (y * frame.width + x) * Math.round(stride);
}

export function lumaAt(frame, x, y) {
  const i = pixelIndex(frame, x, y);
  const d = frame.data;
  return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
}

// Crop a WxH window as a compact RGB Float32 stack entry. Out-of-frame reads
// clamp rather than throw: a lattice cell may sit one pixel past the edge and
// dropping the whole instance for that would bias the sample.
export function cropRgb(frame, { x, y, w, h }) {
  const out = new Float32Array(w * h * CHANNELS);
  for (let j = 0; j < h; j += 1) {
    const sy = Math.min(frame.height - 1, Math.max(0, y + j));
    for (let i = 0; i < w; i += 1) {
      const sx = Math.min(frame.width - 1, Math.max(0, x + i));
      const s = pixelIndex(frame, sx, sy);
      const o = (j * w + i) * CHANNELS;
      out[o] = frame.data[s];
      out[o + 1] = frame.data[s + 1];
      out[o + 2] = frame.data[s + 2];
    }
  }
  return out;
}

// Per-pixel mean and cross-instance spread over N equally-shaped crops.
// `spread` is the mean per-channel standard deviation, in 0..255 units, which is
// directly comparable to a compression-noise floor.
export function stackStats(crops, w, h) {
  const n = crops.length;
  if (!n) throw new Error("stackStats needs at least one crop");
  const px = w * h;
  const mean = new Float32Array(px * CHANNELS);
  const spread = new Float32Array(px);
  for (const c of crops) {
    if (c.length !== px * CHANNELS) throw new Error("stackStats: crop size mismatch");
    for (let i = 0; i < px * CHANNELS; i += 1) mean[i] += c[i];
  }
  for (let i = 0; i < px * CHANNELS; i += 1) mean[i] /= n;
  for (let p = 0; p < px; p += 1) {
    let acc = 0;
    for (let ch = 0; ch < CHANNELS; ch += 1) {
      let v = 0;
      const m = mean[p * CHANNELS + ch];
      for (const c of crops) {
        const d = c[p * CHANNELS + ch] - m;
        v += d * d;
      }
      acc += Math.sqrt(v / n);
    }
    spread[p] = acc / CHANNELS;
  }
  return { mean, spread, count: n, w, h };
}

// Least-squares y = a*x + b with r2. The state-variant test: if a dimmed instance
// is the SAME art under a tint, its pixels are an affine map of the bright one
// with ONE (a,b) for the whole region and a near-1 r2. Separate art leaves
// structured residual and r2 collapses.
export function affineFit(xs, ys) {
  const n = xs.length;
  if (n < 2 || ys.length !== n) return { ok: false, reason: "need >=2 paired samples" };
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i += 1) {
    sx += xs[i];
    sy += ys[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return { ok: false, reason: "degenerate: no variation" };
  const a = sxy / sxx;
  const b = my - a * mx;
  const r2 = (sxy * sxy) / (sxx * syy);
  let maxResid = 0;
  for (let i = 0; i < n; i += 1) {
    const r = Math.abs(ys[i] - (a * xs[i] + b));
    if (r > maxResid) maxResid = r;
  }
  return { ok: true, a, b, r2, maxResid, n };
}

// Does a per-instance metric drift with the instance's position on screen? A flat
// sprite renders identically wherever it sits; real 3D geometry under a
// perspective camera does not, so its bevel/thickness reading trends with screen
// position. Slope is reported per unit of normalized position so the two axes are
// comparable.
export function positionTrend(metrics, positions) {
  const fit = affineFit(positions, metrics);
  if (!fit.ok) return { decidable: false, reason: fit.reason };
  const spread = Math.sqrt(
    metrics.reduce(
      (a, m) => a + (m - metrics.reduce((s, v) => s + v, 0) / metrics.length) ** 2,
      0,
    ) / metrics.length,
  );
  return { decidable: true, slope: fit.a, r2: fit.r2, spread, n: fit.n };
}

// Normalized autocorrelation of a 1-D profile, for the "is this one full-screen
// asset or a tiled texture" question. A tiled surface repeats at a lag well short
// of the region; a single painted backdrop does not.
export function autocorrPeak(signal, { minLag = 4, maxLag, epsilon = 1e-6 } = {}) {
  const n = signal.length;
  const top = Math.min(maxLag ?? Math.floor(n / 2), Math.floor(n / 2));
  if (top <= minLag) return { decidable: false, reason: "region too small to test repetition" };
  const mean = signal.reduce((a, v) => a + v, 0) / n;
  const dev = Array.from(signal, (v) => v - mean);
  const energy = dev.reduce((a, v) => a + v * v, 0);
  // NOT `energy === 0`. A profile that is uniform up to floating-point residue
  // still carries an energy of ~1e-28, and dividing by it manufactures a
  // correlation of 0.97 out of nothing — a fabricated repeat pitch for a surface
  // that has no pattern at all. The flatness test must have a tolerance.
  if (!(Math.sqrt(energy / n) > epsilon)) {
    return { decidable: false, reason: "flat profile: nothing to correlate" };
  }
  let bestLag = 0;
  let best = -Infinity;
  for (let lag = minLag; lag <= top; lag += 1) {
    let acc = 0;
    for (let i = 0; i + lag < n; i += 1) acc += dev[i] * dev[i + lag];
    const norm = acc / energy;
    if (norm > best) {
      best = norm;
      bestLag = lag;
    }
  }
  return {
    decidable: true,
    lag: bestLag,
    correlation: best,
    // A SMOOTH signal correlates best with itself at the shortest lag offered,
    // so a peak sitting on the minimum is the tell that there is no pitch here —
    // only smoothness. Reported as a flag rather than left for a reader to spot,
    // because that is the difference between "tiled texture" and "painted image".
    pinnedToMinLag: bestLag === minLag,
  };
}

// Column-wise mean luma of a box: the profile the lattice and repetition tests
// run on.
export function columnProfile(frame, box) {
  const out = new Float64Array(box.w);
  for (let i = 0; i < box.w; i += 1) {
    let acc = 0;
    for (let j = 0; j < box.h; j += 1) acc += lumaAt(frame, box.x + i, box.y + j);
    out[i] = acc / box.h;
  }
  return out;
}

export function rowProfile(frame, box) {
  const out = new Float64Array(box.h);
  for (let j = 0; j < box.h; j += 1) {
    let acc = 0;
    for (let i = 0; i < box.w; i += 1) acc += lumaAt(frame, box.x + i, box.y + j);
    out[j] = acc / box.w;
  }
  return out;
}

// Mean absolute first difference of a profile — a cheap "how much edge energy is
// here" reading used to locate a lattice and to tell a textured backdrop from a
// smooth gradient.
export function edgeEnergy(profile) {
  let acc = 0;
  for (let i = 1; i < profile.length; i += 1) acc += Math.abs(profile[i] - profile[i - 1]);
  return profile.length > 1 ? acc / (profile.length - 1) : 0;
}
