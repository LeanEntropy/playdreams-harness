// art-plate-alpha — make a reconstructed plate's ALPHA tell the truth.
//
// art-plate-run emits every pixel it decided, opaque, including the ones it only
// reached by the weaker darker-candidate tie-break. That is fine as a diagnostic
// and wrong as an asset: a temporal median rejects a TRANSIENT occluder and cannot
// reject a STATIC one. At a fixed HUD, tray or button position every sample IS the
// occluder, so the median faithfully returns the occluder — and the pixel still
// scores as fully covered, because coverage measures whether a pixel had samples,
// not whether those samples were background. Only the two-state corroboration test
// catches that, and it did.
//
// So the shipped plate keeps ONLY the corroborated pixels. Everything else —
// a-only, b-only, conflict — goes fully transparent AND has its RGB zeroed, so no
// viewer that ignores alpha can resurrect the furniture. An honest hole beats a
// filled pixel.
//
// The class map is not re-derived: the coverage mask art-plate-run already wrote IS
// the per-pixel class, at four levels far enough apart to be lossless. Re-emitting
// from it is bit-identical to re-running the plate under the new alpha policy, and
// does not need the raw frame cache to still exist.
import { MASK_LEVELS, PIXEL_CLASSES } from "./art-plate.mjs";

export const LEVEL_TO_CLASS = Object.fromEntries(
  Object.entries(MASK_LEVELS).map(([cls, lvl]) => [lvl, cls]),
);

// The one class that two independent screen states both witnessed.
export const KEPT_CLASS = "corroborated";

// Why a non-corroborated region is missing, which is the thing the director acts on.
// The two need DIFFERENT work, so they are never merged into one "unrecoverable".
export const REGION_KINDS = {
  "static-occluded":
    "no frame in the whole recording ever exposes the backdrop here — " +
    "a static element sits on it in every state, so more frames cannot help; " +
    "needs a fresh capture with that element hidden, or a generated fill",
  undersampled:
    "the backdrop IS exposed here in some frames, just not enough of them " +
    "(or not in both screen states) to corroborate — more footage of this region fixes it",
};

// Coverage mask PNG -> per-pixel class index into PIXEL_CLASSES.
// An unexpected grey level means the mask was resaved by something lossy; that would
// silently mislabel pixels, so it throws rather than guessing the nearest class.
export function classesFromMask(rgba, pixels) {
  if (rgba.length < pixels * 4) throw new Error(`mask too small: ${rgba.length} < ${pixels * 4}`);
  const classes = new Uint8Array(pixels);
  for (let p = 0; p < pixels; p++) {
    const lvl = rgba[p * 4];
    const cls = LEVEL_TO_CLASS[lvl];
    if (cls === undefined) throw new Error(`mask level ${lvl} at pixel ${p} is not a plate class`);
    classes[p] = PIXEL_CLASSES.indexOf(cls);
  }
  return classes;
}

// The alpha policy itself. Corroborated pixels keep their colour and go opaque;
// every other class is zeroed in all four channels.
export function applyCorroboratedAlpha(rgba, classes) {
  const keep = PIXEL_CLASSES.indexOf(KEPT_CLASS);
  const out = Buffer.alloc(classes.length * 4);
  let opaque = 0;
  for (let p = 0; p < classes.length; p++) {
    if (classes[p] !== keep) continue;
    const o = p * 4;
    out[o] = rgba[o];
    out[o + 1] = rgba[o + 1];
    out[o + 2] = rgba[o + 2];
    out[o + 3] = 255;
    opaque += 1;
  }
  return { data: out, opaque };
}

// Per-pixel verdict on WHY a hole is a hole, from the exposure count measured over
// the whole recording (art-plate-exposure.mjs): how many sampled frames showed a
// value dark enough to be this backdrop at all.
//
// Zero such frames is the strong, unambiguous case — nothing in this footage ever
// exposed the pixel. A nonzero count is the weaker one: the pixel was PROBABLY
// exposed (a dark chrome element can also sit under the ceiling), so "undersampled"
// is the optimistic label and is reported as such.
export function regionKindForPixel(exposureCount, minFrames = 1) {
  return exposureCount < minFrames ? "static-occluded" : "undersampled";
}

// Row bands of a predicate, so the report can NAME the missing regions instead of
// quoting a percentage. Same shape as art-plate's conflictBands, but over any mask.
export function bandsOf(flags, width, height, minFraction = 0.02) {
  const bands = [];
  let run = null;
  for (let y = 0; y < height; y++) {
    let hits = 0;
    for (let x = 0; x < width; x++) if (flags[y * width + x]) hits++;
    const frac = hits / width;
    if (frac >= minFraction) {
      if (!run) run = { y0: y, y1: y, peak: frac, sum: frac };
      else {
        run.y1 = y;
        run.peak = Math.max(run.peak, frac);
        run.sum += frac;
      }
    } else if (run) {
      bands.push(finishBand(run));
      run = null;
    }
  }
  if (run) bands.push(finishBand(run));
  return bands;
}

function finishBand(run) {
  const rows = run.y1 - run.y0 + 1;
  return {
    y0: run.y0,
    y1: run.y1,
    rows,
    peakRowFraction: +run.peak.toFixed(4),
    meanRowFraction: +(run.sum / rows).toFixed(4),
  };
}

// Split every non-corroborated pixel into the two kinds and band each kind separately.
export function classifyHoles(classes, exposure, width, height, opts = {}) {
  const keep = PIXEL_CLASSES.indexOf(KEPT_CLASS);
  const minFrames = opts.minFrames ?? 1;
  const flags = {
    "static-occluded": new Uint8Array(classes.length),
    undersampled: new Uint8Array(classes.length),
  };
  const counts = { "static-occluded": 0, undersampled: 0 };
  for (let p = 0; p < classes.length; p++) {
    if (classes[p] === keep) continue;
    const kind = regionKindForPixel(exposure[p], minFrames);
    flags[kind][p] = 1;
    counts[kind] += 1;
  }
  const total = classes.length;
  return {
    counts,
    fractions: {
      "static-occluded": +(counts["static-occluded"] / total).toFixed(6),
      undersampled: +(counts.undersampled / total).toFixed(6),
    },
    bands: {
      "static-occluded": bandsOf(flags["static-occluded"], width, height, opts.minFraction),
      undersampled: bandsOf(flags.undersampled, width, height, opts.minFraction),
    },
  };
}

// Rewrite the sidecar so the number that answers "how much of this plate is real"
// is the FIRST one a reader meets. coverageFraction counted a-only and b-only as
// recovered, and the a-only fraction is exactly where the static-occluder
// contamination lives, so it is demoted to a diagnostic and labelled as such.
export function promoteCorroborated(sidecar, extra) {
  const cov = sidecar.coverage;
  const out = { ...sidecar };
  out.realFraction = cov.corroboratedFraction;
  out.realFractionMeaning =
    "fraction of the plate that two independent screen states corroborated — the ONLY " +
    "opaque pixels in the emitted PNG. This is the headline number.";
  out.alphaPolicy = {
    kept: KEPT_CLASS,
    transparent: PIXEL_CLASSES.filter((c) => c !== KEPT_CLASS),
    rgbUnderTransparent: "zeroed",
    rule: "an honest hole beats a filled pixel; transparent means unknown, never inpainted",
  };
  out.coverage = {
    ...cov,
    coverageFractionIsDiagnostic:
      "coverageFraction counts a-only and b-only as recovered. A temporal median cannot " +
      "reject a STATIC occluder, so the a-only fraction is where HUD/tray/button furniture " +
      "was baked in as if it were backdrop. Do not read it as plate quality.",
  };
  out.holes = extra.holes;
  out.holeKinds = REGION_KINDS;
  out.diagnosticSiblings = extra.diagnosticSiblings ?? [];
  out.note = extra.note ?? sidecar.note;
  return out;
}

// Colours for the hole map, which exists so the two kinds can be SEEN. A percentage
// cannot tell you that the missing pixels are shaped exactly like the button row.
export const HOLE_MAP_COLOURS = {
  corroborated: [255, 255, 255],
  undersampled: [90, 90, 90],
  "static-occluded": [220, 40, 40],
};

export function holeMap(classes, exposure, minFrames = 1) {
  const keep = PIXEL_CLASSES.indexOf(KEPT_CLASS);
  const out = Buffer.alloc(classes.length * 4);
  for (let p = 0; p < classes.length; p++) {
    const kind = classes[p] === keep ? "corroborated" : regionKindForPixel(exposure[p], minFrames);
    const c = HOLE_MAP_COLOURS[kind];
    out[p * 4] = c[0];
    out[p * 4 + 1] = c[1];
    out[p * 4 + 2] = c[2];
    out[p * 4 + 3] = 255;
  }
  return out;
}

// Exposure counts land as a sparse index/count pair; corroborated pixels are not
// holes and get a sentinel that can never be read as "never exposed".
export function expandExposure(indices, counts, pixels) {
  const out = new Uint32Array(pixels).fill(0xffffffff);
  for (let i = 0; i < indices.length; i++) out[indices[i]] = counts[i];
  return out;
}
