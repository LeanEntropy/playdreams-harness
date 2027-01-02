// Deterministic, TILEABLE noise primitives for the offline procedural surface bake
// (jen-bake-surfaces.mjs). Pure functions, no module state, no RNG object — every
// value is a pure function of (coordinate, period, seed), so any texel can be
// evaluated in any order and the result is identical.
//
// TILEABILITY is structural, not sampled: every lattice/cell index is wrapped with
// `imod(i, period)` before it is hashed, so the field is exactly periodic on the unit
// square. There is no "blend the edges" fudge — u=0 and u=1 hash the same lattice row.
//
// DETERMINISM CONTRACT (this is why the bake is CPU, not GPU): every function here
// uses only 32-bit integer ops, +, -, *, /, Math.floor, Math.abs, Math.min/max and
// Math.sqrt. All of those are IEEE-754 exact and identical on every platform and every
// JS engine. There is deliberately NO Math.sin/cos/pow/exp/log in this file — those are
// the library functions whose last-ulp result is allowed to differ between builds, and
// one ulp is enough to flip an 8-bit quantization boundary. (The single transcendental
// in the whole pipeline is the sRGB transfer curve, and it is a frozen constant table
// in surface-maps.mjs for exactly this reason.)

// Positive modulo. `a % n` is negative for negative `a` in JS; lattice wrapping needs
// the mathematical modulo or the tile seams at u<0 / the left edge.
export function imod(a, n) {
  const r = a % n;
  return r < 0 ? r + n : r;
}

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const lerp = (a, b, t) => a + (b - a) * t;

// Quintic smoothstep (Perlin's improved fade): C2-continuous, so a normal map derived
// from the height field has no lattice-aligned creases. Polynomial — exact everywhere.
export const quintic = (t) => t * t * t * (t * (t * 6 - 15) + 10);

// Smoothstep between two edges, clamped.
export function smoothstep(e0, e1, x) {
  if (e1 === e0) return x < e0 ? 0 : 1;
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

// 32-bit avalanche (murmur3 finalizer). Math.imul is exact 32-bit multiply on every engine.
export function mix32(h) {
  let x = h | 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

// Hash a wrapped lattice coordinate + a domain salt into a uint32.
export function hash2(x, y, seed) {
  return mix32(
    Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1),
  );
}

// Hash -> [0,1). Exact: a uint32 divided by 2^32 is representable in float64.
export const rand01 = (x, y, seed) => hash2(x, y, seed) / 4294967296;

// A second, decorrelated stream from the same lattice cell (per-cell colour jitter etc).
export const rand01b = (x, y, seed) => mix32(hash2(x, y, seed) ^ 0x5bf03635) / 4294967296;

// --- value noise --------------------------------------------------------------

// Tileable value noise on [0,1)^2 with an integer `period` (lattice cells per tile).
// Returns [0,1).
export function valueNoise2D(u, v, period, seed) {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const sx = quintic(x - x0);
  const sy = quintic(y - y0);
  const xa = imod(x0, period);
  const ya = imod(y0, period);
  const xb = imod(x0 + 1, period);
  const yb = imod(y0 + 1, period);
  const n00 = rand01(xa, ya, seed);
  const n10 = rand01(xb, ya, seed);
  const n01 = rand01(xa, yb, seed);
  const n11 = rand01(xb, yb, seed);
  return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
}

// Anisotropic tileable value noise: independent integer periods per axis. Each axis
// wraps on its own period, so the field is still exactly periodic on the unit square.
// This is what makes a brushed-metal streak (slow in u, fast in v) tile.
export function valueNoiseAniso2D(u, v, px, py, seed) {
  const x = u * px;
  const y = v * py;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const sx = quintic(x - x0);
  const sy = quintic(y - y0);
  const xa = imod(x0, px);
  const ya = imod(y0, py);
  const xb = imod(x0 + 1, px);
  const yb = imod(y0 + 1, py);
  const n00 = rand01(xa, ya, seed);
  const n10 = rand01(xb, ya, seed);
  const n01 = rand01(xa, yb, seed);
  const n11 = rand01(xb, yb, seed);
  return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
}

// --- gradient (Perlin) noise --------------------------------------------------

// Eight unit directions. SQRT1_2 is a float64 constant, not a computed transcendental.
const S = Math.SQRT1_2;
const GRAD = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [S, S],
  [S, -S],
  [-S, S],
  [-S, -S],
];

// Tileable gradient noise on [0,1)^2. Returns roughly [-1,1] (normalized by sqrt(2),
// the theoretical 2D Perlin bound); values are clamped by the caller when needed.
export function gradNoise2D(u, v, period, seed) {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = quintic(fx);
  const sy = quintic(fy);
  const xa = imod(x0, period);
  const ya = imod(y0, period);
  const xb = imod(x0 + 1, period);
  const yb = imod(y0 + 1, period);
  const g = (ix, iy, dx, dy) => {
    const gr = GRAD[hash2(ix, iy, seed) & 7];
    return gr[0] * dx + gr[1] * dy;
  };
  const n00 = g(xa, ya, fx, fy);
  const n10 = g(xb, ya, fx - 1, fy);
  const n01 = g(xa, yb, fx, fy - 1);
  const n11 = g(xb, yb, fx - 1, fy - 1);
  return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy) * Math.SQRT2;
}

// --- fbm ----------------------------------------------------------------------

// The highest octave a `size`-texel bake may carry before it aliases. `minTexels` is the
// Nyquist-plus-headroom floor: a lattice cell narrower than 4 texels cannot survive one
// mip level, which is the defect a baked normal map dies of at distance. Mirrors the
// upstream forge's detail-band cap, computed instead of hand-tuned.
export function octavesFor(basePeriod, size, wanted, minTexels = 4) {
  let n = 0;
  for (let o = 0; o < wanted; o++) {
    if (size / (basePeriod * 2 ** o) < minTexels) break;
    n = o + 1;
  }
  return Math.max(1, n);
}

// Fractal sum of `kind` noise. Octave periods double, so every octave stays an integer
// lattice on the same tile and the sum is exactly periodic. Returns [0,1] for
// kind:"value" and roughly [-1,1] for kind:"grad".
export function fbm2D(u, v, opts) {
  const { period, octaves, gain = 0.5, seed, kind = "value" } = opts;
  const fn = kind === "grad" ? gradNoise2D : valueNoise2D;
  let sum = 0;
  let amp = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * fn(u, v, period * 2 ** o, seed + o * 1013);
    norm += amp;
    amp *= gain;
  }
  return sum / norm;
}

// Anisotropic fbm (value kind only). Both axis periods double per octave, so both
// stay integer lattices and the sum stays exactly periodic. Returns [0,1].
export function fbmAniso2D(u, v, opts) {
  const { px, py, octaves, gain = 0.5, seed } = opts;
  let sum = 0;
  let amp = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoiseAniso2D(u, v, px * 2 ** o, py * 2 ** o, seed + o * 3301);
    norm += amp;
    amp *= gain;
  }
  return sum / norm;
}

// Ridged fbm over gradient noise — the sharp-crested variant used for brushed metal
// streaks and gravel creases. Returns [0,1].
export function ridged2D(u, v, opts) {
  const { period, octaves, gain = 0.5, seed } = opts;
  let sum = 0;
  let amp = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    const n = 1 - Math.abs(gradNoise2D(u, v, period * 2 ** o, seed + o * 7717));
    sum += amp * n * n;
    norm += amp;
    amp *= gain;
  }
  return sum / norm;
}

// --- worley / cellular --------------------------------------------------------

// Tileable Worley noise. `period` cells across the tile; each cell holds one feature
// point jittered inside it. Returns the two nearest distances (in cell units) and the
// hash id of the nearest cell, so a caller can tint per pebble/fleck.
export function worley2D(u, v, period, seed, jitter = 1) {
  const x = u * period;
  const y = v * period;
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  let f1 = 1e9;
  let f2 = 1e9;
  let id = 0;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const gx = cx + ox;
      const gy = cy + oy;
      const wx = imod(gx, period);
      const wy = imod(gy, period);
      const px = gx + 0.5 + (rand01(wx, wy, seed) - 0.5) * jitter;
      const py = gy + 0.5 + (rand01b(wx, wy, seed) - 0.5) * jitter;
      const dx = px - x;
      const dy = py - y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < f1) {
        f2 = f1;
        f1 = d;
        id = hash2(wx, wy, seed ^ 0x1f83d9ab);
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  return { f1, f2, id };
}
