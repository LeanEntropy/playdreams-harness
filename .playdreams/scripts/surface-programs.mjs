// The three MVP surface programs — the CPU analog of the upstream forge's
// `void owSurface(vec2 uv, out vec3 alb, out float h, out float rough, out float metal, out float ao)`.
//
// A program is a PURE function of (u, v, params) writing into a reused `out` record:
//   out.r/g/b  LINEAR reflectance (never sRGB — the encoder applies the transfer curve)
//   out.h      height 0..1 (scaled to metres by bake.reliefM downstream)
//   out.rough  perceptual roughness 0..1
//   out.metal  metallic 0..1
//   out.ao     BASE ambient occlusion 0..1 (multiplied by the height-derived cavity AO)
//
// The catalog (.playdreams/art-surfaces/*.json) supplies `params`; this file supplies the
// program bodies and their defaults. That split is deliberate: the catalog is the asset,
// the program is the knowledge. Adding a surface variant is a JSON file, not code.
//
// Every field is a function of tileable noise only (see surface-noise.mjs), so a program
// is seamless by construction — there is no seam repair pass anywhere in the pipeline.
import {
  clamp01,
  fbm2D,
  fbmAniso2D,
  hash2,
  imod,
  lerp,
  octavesFor,
  rand01,
  ridged2D,
  smoothstep,
  worley2D,
} from "./surface-noise.mjs";

const u32 = (h) => h / 4294967296;
// Re-mix a cell id into a decorrelated stream (per-pebble tint from the same cell hash).
const remix = (h) => hash2(h & 0xffff, h >>> 16, 0x2545f491);

// --- ground: packed dirt with embedded gravel ---------------------------------

export const GROUND_DEFAULTS = {
  dirtPeriod: 5,
  dirtOctaves: 7,
  dirtGain: 0.58,
  dirtAmp: 0.34,
  grainPeriod: 48,
  grainOctaves: 3,
  grainAmp: 0.3,
  pebblePeriod: 13,
  pebbleRadius: 0.62,
  pebbleRadiusVar: 0.55,
  pebbleCover: 0.78,
  pebbleHeight: 0.5,
  warpPeriod: 26,
  warpAmp: 0.035,
  dirtColorA: [0.025, 0.017, 0.011],
  dirtColorB: [0.115, 0.086, 0.055],
  pebbleColorA: [0.035, 0.033, 0.031],
  pebbleColorB: [0.175, 0.168, 0.152],
  roughDirt: 0.96,
  roughPebble: 0.6,
  speckle: 0.11,
};

function ground(u, v, p, size, seed, out) {
  const doct = octavesFor(p.dirtPeriod, size, p.dirtOctaves);
  const dirt = fbm2D(u, v, { period: p.dirtPeriod, octaves: doct, gain: p.dirtGain, seed });
  const goct = octavesFor(p.grainPeriod, size, p.grainOctaves);
  const grain = fbm2D(u, v, { period: p.grainPeriod, octaves: goct, seed: seed + 613 });

  // Pebbles: one per Worley cell, but only `pebbleCover` of the cells are occupied, each
  // occupied cell gets its OWN radius, and the lookup is DOMAIN-WARPED by a tileable noise
  // field so the outlines are irregular. All three matter: constant radius on every cell
  // with an unwarped lookup is exactly what makes naive cellular gravel read as polka dots.
  // (Warping by a periodic field keeps the composition periodic, so tileability survives.)
  const wp = p.warpPeriod;
  const wu = u + (fbm2D(u, v, { period: wp, octaves: 2, seed: seed + 2207 }) - 0.5) * p.warpAmp;
  const wv = v + (fbm2D(u, v, { period: wp, octaves: 2, seed: seed + 3301 }) - 0.5) * p.warpAmp;
  const w = worley2D(wu, wv, p.pebblePeriod, seed + 811, 0.95);
  const occupied = u32(w.id) < p.pebbleCover;
  const radius = p.pebbleRadius * (1 - p.pebbleRadiusVar * u32(remix(w.id)));
  const inside = w.f1 / radius;
  const cover = occupied ? smoothstep(1.0, 0.88, inside) : 0;
  const dome = inside < 1 ? Math.sqrt(1 - inside * inside) : 0;

  out.h = clamp01(
    dirt * p.dirtAmp + (grain - 0.5) * p.grainAmp * 0.35 + cover * dome * p.pebbleHeight,
  );

  const spk = (rand01(Math.floor(u * size), Math.floor(v * size), seed ^ 0x51ed) - 0.5) * p.speckle;
  const dt = clamp01(dirt * 0.7 + grain * 0.45 + spk);
  const pt = clamp01(u32(remix(w.id ^ 0x9e37)) * 0.7 + (grain - 0.5) * 0.5 + dome * 0.18 + spk);
  for (let c = 0; c < 3; c++) {
    const d = lerp(p.dirtColorA[c], p.dirtColorB[c], dt);
    const g = lerp(p.pebbleColorA[c], p.pebbleColorB[c], pt);
    out.rgb[c] = clamp01(lerp(d, g, cover));
  }
  out.rough = clamp01(lerp(p.roughDirt, p.roughPebble, cover) - (grain - 0.5) * 0.12);
  out.metal = 0;
  out.ao = 1;
}

// --- masonry: running-bond brick with recessed mortar -------------------------

export const MASONRY_DEFAULTS = {
  // 6 x 18 bricks on a 1.35 m tile = 225 x 75 mm courses, i.e. a real brick. `mortar` and
  // `bevel` are in TILE units and are converted per axis, so a 12 mm joint stays 12 mm on
  // both axes instead of scaling with the (very different) brick width and height.
  rows: 18,
  cols: 6,
  mortar: 0.009,
  bevel: 0.009,
  brickColorA: [0.055, 0.019, 0.013],
  brickColorB: [0.235, 0.095, 0.056],
  mortarColorA: [0.185, 0.178, 0.165],
  mortarColorB: [0.4, 0.392, 0.37],
  grainPeriod: 24,
  grainOctaves: 5,
  grainAmp: 0.16,
  mortarDepth: 0.24,
  roughBrick: 0.74,
  roughMortar: 0.95,
};

function masonry(u, v, p, size, seed, out) {
  const fy = v * p.rows;
  const row = Math.floor(fy);
  const ty = fy - row;
  const fx = u * p.cols + (imod(row, 2) === 1 ? 0.5 : 0);
  const col = Math.floor(fx);
  const tx = fx - col;
  const brick = hash2(imod(col, p.cols), imod(row, p.rows), seed);

  // Mortar joint width converted from tile units into brick-local units per axis.
  const mu = p.mortar * p.cols;
  const mv = p.mortar * p.rows;
  const bu = p.bevel * p.cols;
  const bv = p.bevel * p.rows;
  const face =
    smoothstep(mu, mu + bu, Math.min(tx, 1 - tx)) * smoothstep(mv, mv + bv, Math.min(ty, 1 - ty));

  const oct = octavesFor(p.grainPeriod, size, p.grainOctaves);
  const grain = fbm2D(u, v, { period: p.grainPeriod, octaves: oct, seed: seed + 97 });
  const jitter = u32(brick);
  const brickH = 0.86 + 0.14 * jitter;

  out.h = clamp01(lerp(p.mortarDepth, brickH, face) + (grain - 0.5) * p.grainAmp * face);

  const bt = clamp01(jitter * 0.62 + grain * 0.55 - 0.08);
  const mt = clamp01(grain * 1.15 - 0.05);
  for (let c = 0; c < 3; c++) {
    const b = lerp(p.brickColorA[c], p.brickColorB[c], bt);
    const m = lerp(p.mortarColorA[c], p.mortarColorB[c], mt);
    out.rgb[c] = clamp01(lerp(m, b, face));
  }
  out.rough = lerp(p.roughMortar, p.roughBrick, face) - grain * 0.06;
  out.metal = 0;
  // Contact darkening in the joint that a cavity pass alone would under-read.
  out.ao = lerp(0.72, 1, face);
}

// --- metal: brushed steel panel, riveted, with rust bloom ---------------------

export const METAL_DEFAULTS = {
  brushPeriodU: 5,
  brushPeriodV: 40,
  brushOctaves: 3,
  brushAmp: 0.16,
  scratchPeriod: 6,
  scratchOctaves: 4,
  rustPeriod: 3,
  rustOctaves: 6,
  rustThreshold: 0.6,
  rustSoft: 0.17,
  rustSpeckle: 0.035,
  rustSeamBias: 0.13,
  rivetGrid: 3,
  rivetRadius: 0.1,
  rivetHeight: 0.42,
  grooveWidth: 0.012,
  grooveDepth: 0.42,
  steelColorA: [0.4, 0.412, 0.43],
  steelColorB: [0.55, 0.562, 0.578],
  rustColorA: [0.055, 0.03, 0.019],
  rustColorB: [0.155, 0.082, 0.044],
  roughSteel: 0.24,
  roughRust: 0.9,
};

function metal(u, v, p, size, seed, out) {
  const boct = octavesFor(Math.max(p.brushPeriodU, p.brushPeriodV), size, p.brushOctaves);
  const brush = fbmAniso2D(u, v, {
    px: p.brushPeriodU,
    py: p.brushPeriodV,
    octaves: boct,
    seed: seed + 41,
  });
  // Fine ridged scratches over the brush — the thing that stops a metal panel reading as
  // a flat grey card under a moving light.
  const soct = octavesFor(p.scratchPeriod, size, p.scratchOctaves);
  const scratch = ridged2D(u, v, { period: p.scratchPeriod, octaves: soct, seed: seed + 7 });
  // Rivets on a wrapped grid; the panel groove sits on the tile border so two tiles meet
  // in ONE seam line rather than two parallel ones.
  const rx = u * p.rivetGrid;
  const ry = v * p.rivetGrid;
  const dx = rx - Math.floor(rx) - 0.5;
  const dy = ry - Math.floor(ry) - 0.5;
  const d = Math.sqrt(dx * dx + dy * dy) / p.rivetRadius;
  const rivet = smoothstep(1, 0.82, d);
  const dome = d < 1 ? Math.sqrt(1 - d * d) : 0;
  const gd = Math.min(Math.min(u, 1 - u), Math.min(v, 1 - v));
  const groove = 1 - smoothstep(p.grooveWidth, p.grooveWidth * 2.4, gd);

  // Rust is biased toward the seam and the rivet heads: water collects at a joint and a
  // fastener, so that is where oxide starts. Weathering that ignores the geometry reads as
  // spray paint.
  const roct = octavesFor(p.rustPeriod, size, p.rustOctaves);
  const rustN = fbm2D(u, v, { period: p.rustPeriod, octaves: roct, gain: 0.55, seed: seed + 5501 });
  const spk = rand01(Math.floor(u * size), Math.floor(v * size), seed ^ 0x2b7e) - 0.5;
  const rustRaw = rustN + (groove + rivet) * p.rustSeamBias + spk * p.rustSpeckle;
  const rustT = smoothstep(p.rustThreshold, p.rustThreshold + p.rustSoft, rustRaw);

  out.h = clamp01(
    0.6 +
      (brush - 0.5) * p.brushAmp +
      (scratch - 0.5) * 0.12 +
      rivet * dome * p.rivetHeight -
      groove * p.grooveDepth +
      (rustT - 0.5) * 0.05,
  );

  const st = clamp01(0.34 + (brush - 0.5) * 0.9 + (scratch - 0.5) * 0.45 + rivet * 0.12);
  const rt = clamp01((rustRaw - p.rustThreshold) * 2.6 + 0.4 + spk * 0.3);
  for (let c = 0; c < 3; c++) {
    const s = lerp(p.steelColorA[c], p.steelColorB[c], st);
    const r = lerp(p.rustColorA[c], p.rustColorB[c], rt);
    out.rgb[c] = clamp01(lerp(s, r, rustT) * (1 - groove * 0.3));
  }
  out.rough = clamp01(
    lerp(p.roughSteel + (1 - brush) * 0.14 + (1 - scratch) * 0.1, p.roughRust, rustT),
  );
  out.metal = 1 - rustT; // rust is a dielectric oxide, not a conductor
  out.ao = lerp(1, 0.78, groove);
}

// --- registry -----------------------------------------------------------------

// `minFeature(params)` is the smallest STRUCTURAL feature the program draws, as a fraction
// of the tile. Noise octaves are Nyquist-capped by octavesFor, but a mortar joint or a panel
// groove is not noise — bake masonry at 64px and the 12 mm joint lands on half a texel, the
// bevel aliases, and the normal map picks up a seam. The bake refuses that rather than
// shipping it (surface-validate would catch it, but a clear error beats a failed check).
export const PROGRAMS = {
  ground: {
    fn: ground,
    defaults: GROUND_DEFAULTS,
    minFeature: (p) => (p.pebbleRadius * (1 - p.pebbleRadiusVar)) / p.pebblePeriod,
  },
  masonry: {
    fn: masonry,
    defaults: MASONRY_DEFAULTS,
    minFeature: (p) => Math.min(p.mortar, p.bevel),
  },
  metal: { fn: metal, defaults: METAL_DEFAULTS, minFeature: (p) => p.grooveWidth },
};

// Texels the finest structural feature occupies at `size`. Below ~3 it aliases.
export const MIN_FEATURE_TEXELS = 3;
export function featureTexels(programId, params, size) {
  return PROGRAMS[programId].minFeature(resolveParams(programId, params)) * size;
}

export const PROGRAM_IDS = Object.keys(PROGRAMS);

// Resolve a catalog entry's params against its program defaults. Unknown keys are a
// hard error: a typo'd param that silently does nothing is the whole failure mode of
// a data-driven catalog.
export function resolveParams(programId, params = {}) {
  const prog = PROGRAMS[programId];
  if (!prog) throw new Error(`unknown surface program "${programId}" (have: ${PROGRAM_IDS})`);
  const unknown = Object.keys(params).filter((k) => !(k in prog.defaults));
  if (unknown.length) throw new Error(`unknown params for "${programId}": ${unknown.join(", ")}`);
  return { ...prog.defaults, ...params };
}
