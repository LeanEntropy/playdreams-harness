// art-plate-emit — turning a decided plate into files, and the ONE invariant that
// governs every plate this harness writes:
//
//   A TRANSPARENT PIXEL CARRIES NO COLOUR.
//
// Alpha is only a hint. An alpha-blind viewer, a flatten, a JPEG re-export, or an
// engine importing without a straight-alpha path all read the RGB underneath and
// resurrect whatever was hidden there. A plate whose holes are transparent but
// still carry the furniture's colour LOOKS clean while the furniture is still in
// the data — the exact failure the reconstruction stage exists to prevent, one
// layer below where anyone was looking. So holes are zeroed in all four channels,
// and `encodePlatePng` refuses to write a plate that breaks the rule.
//
// The invariant is structural, not remembered: `gateAlpha` builds its output by
// COPYING ONLY KEPT PIXELS into a zeroed buffer, so a hole can never inherit
// colour in the first place, and the encoder re-checks before every write.
import { MASK_LEVELS } from "./art-plate.mjs";
import { encodePng } from "./png-codec.mjs";

export const DEFAULT_REJECT_DILATION = 2;

// 1 = this pixel may stay opaque, 0 = rejected.
export function keepMaskFromClasses(classes, pixels, keep) {
  const m = new Uint8Array(pixels);
  for (let p = 0; p < pixels; p++) m[p] = keep.has(classes[p]) ? 1 : 0;
  return m;
}

// Grow the REJECTED set by `radius`, because a rejection boundary is not a clean
// edge. At the outline of any glyph or sprite the pixel is a BLEND of occluder and
// background, so the two screen states differ there by less than they do over the
// solid core — and the blend slips under the corroboration threshold and survives
// as opaque. The result is a readable antialiased ghost of whatever was rejected:
// on this footage the words "Level" and "Matches" persisted as a halo ~10 luma
// above the surrounding plate while their glyph cores were correctly punched out.
//
// So every pixel touching a rejected one is rejected too. This spends real
// background to remove a ghost, which is the right trade: a hole is honest, a
// halo is furniture the plate is claiming as backdrop. Separable min over a
// square window — two O(n*radius) passes, no allocation per pixel.
export function dilateRejected(keepMask, width, height, radius = DEFAULT_REJECT_DILATION) {
  if (radius <= 0) return Uint8Array.from(keepMask);
  const rowPass = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let keep = 1;
      const lo = Math.max(0, x - radius);
      const hi = Math.min(width - 1, x + radius);
      for (let i = lo; i <= hi && keep; i++) if (!keepMask[row + i]) keep = 0;
      rowPass[row + x] = keep;
    }
  }
  const out = new Uint8Array(width * height);
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      let keep = 1;
      const lo = Math.max(0, y - radius);
      const hi = Math.min(height - 1, y + radius);
      for (let i = lo; i <= hi && keep; i++) if (!rowPass[i * width + x]) keep = 0;
      out[y * width + x] = keep;
    }
  }
  return out;
}

// DETERMINISTIC SUBTRACTION, and the reason it outranks every statistical test
// here: a pixel inside the bounds of a known UI element cannot be background, by
// definition. That is a lookup, not a threshold.
//
// It exists because corroboration has one blind spot that no tuning fixes. Where
// an element sits on a soft GLOW, the glow's outer falloff is nearly the same in
// both screen states, so it corroborates and survives — and edge-growing cannot
// reach it, because the glow extends far past any radius small enough to be safe.
// The measured boxes cut it out regardless of what the pixel statistics concluded.
//
// `margin` widens every box: the regions resolve from proportional coordinates and
// carry rounding error, and a box that is a few px small leaves a rim of furniture.
export function subtractRegions(keepMask, width, height, regions, margin = 0) {
  const out = Uint8Array.from(keepMask);
  for (const r of regions) {
    const x0 = Math.max(0, Math.floor(r.x - margin));
    const y0 = Math.max(0, Math.floor(r.y - margin));
    const x1 = Math.min(width, Math.ceil(r.x + r.w + margin));
    const y1 = Math.min(height, Math.ceil(r.y + r.h + margin));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out[y * width + x] = 0;
  }
  return out;
}

// Alpha from a keep mask. Built from a zeroed buffer on purpose — see the header.
export function gateAlphaByMask(rgba, keepMask, pixels) {
  const out = Buffer.alloc(pixels * 4);
  for (let p = 0; p < pixels; p++) {
    if (!keepMask[p]) continue;
    const o = p * 4;
    out[o] = rgba[o];
    out[o + 1] = rgba[o + 1];
    out[o + 2] = rgba[o + 2];
    out[o + 3] = 255;
  }
  return out;
}

// Classes -> known-UI subtraction -> dilated keep mask -> gated RGBA. The
// subtraction runs FIRST so the dilation also grows the boxes' boundaries.
export function gateAlpha(rgba, classes, pixels, keep, opts = {}) {
  const { width, height, radius = 0, exclude = [], excludeMargin = 0 } = opts;
  const fromClasses = keepMaskFromClasses(classes, pixels, keep);
  const afterBoxes = exclude.length
    ? subtractRegions(fromClasses, width, height, exclude, excludeMargin)
    : fromClasses;
  const mask = radius > 0 ? dilateRejected(afterBoxes, width, height, radius) : afterBoxes;
  const sum = (m) => m.reduce((a, b) => a + b, 0);
  return {
    data: gateAlphaByMask(rgba, mask, pixels),
    opaque: sum(mask),
    opaqueFromClasses: sum(fromClasses),
    opaqueAfterBoxes: sum(afterBoxes),
  };
}

// A fully opaque RGBA buffer from a packed RGB plane — the diagnostic emission,
// where nothing is hidden and so nothing needs zeroing.
export function opaquePlane(plane, pixels) {
  const out = Buffer.alloc(pixels * 4);
  for (let p = 0; p < pixels; p++) {
    out[p * 4] = plane[p * 3];
    out[p * 4 + 1] = plane[p * 3 + 1];
    out[p * 4 + 2] = plane[p * 3 + 2];
    out[p * 4 + 3] = 255;
  }
  return out;
}

// How many transparent pixels still carry colour. Must be 0 for every plate.
export function countColourUnderTransparent(rgba, pixels) {
  let n = 0;
  for (let p = 0; p < pixels; p++) {
    const o = p * 4;
    if (rgba[o + 3] !== 0) continue;
    if (rgba[o] || rgba[o + 1] || rgba[o + 2]) n++;
  }
  return n;
}

// The ONLY way a plate reaches disk. Enforcing the invariant at the write is what
// makes it impossible to forget in a future emitter — a gate, not a convention.
export function encodePlatePng({ width, height, data }) {
  const dirty = countColourUnderTransparent(data, width * height);
  if (dirty)
    throw new Error(
      `refusing to write a plate with ${dirty} transparent pixel(s) carrying colour — ` +
        "zero the RGB wherever alpha is 0 (see gateAlpha)",
    );
  return encodePng({ width, height, data });
}

export const OUTPUT_MEANING = {
  plate:
    "SHIPPING ASSET. Opaque ONLY where two screen states corroborate the pixel; every other " +
    "pixel is transparent AND zeroed in RGB. Transparent means unknown — nothing is " +
    "inpainted, feathered or filled, and nothing is hidden under the alpha.",
  recovered:
    "Secondary. Also opaque where a single state supplied the pixel (the darker-candidate " +
    "rule). Larger, weaker evidence — read holeDiagnosis before using.",
  rawMedian:
    "DIAGNOSTIC ONLY — NOT AN ASSET. The estimator's raw output, fully opaque, static " +
    "furniture included. It exists to show what corroboration removed.",
  coverageMask:
    "The class map: white corroborated, 170 state-A-only, 110 state-B-only, black unrecoverable.",
};

// What each grey level in the coverage mask means, carried into the sidecar so the
// mask is readable without this source file.
export const MASK_MEANING = {
  corroborated:
    "both screen states independently produced this value — background, high confidence",
  "a-only": "states disagree; state A's value is the darker one, so state B was covered here",
  "b-only": "states disagree; state B's value is the darker one, so state A was covered here",
  conflict:
    "both candidates are brighter than the measured backdrop ceiling — BOTH states were " +
    "covered. UNRECOVERABLE: transparent AND zeroed in RGB.",
};

// The two-state plate's sidecar, assembled in one place so the numbers and the
// prose that qualifies them cannot drift apart.
export function buildRunSidecar(a) {
  const { spec, pixels, strict, coverage, holes, dilation, files, tone, ceiling, bands } = a;
  return buildPlateSidecar({
    ...spec,
    headline: {
      metric: "corroboratedFraction",
      value: +(strict.opaque / pixels).toFixed(6),
      meaning:
        "the fraction of this plate that is actually OPAQUE: two independent screen states " +
        "agreed it is background, it is not inside the bounds of any known UI element, and " +
        "it survived the rejection-edge dilation. The only number that says how much is real.",
    },
    coverage,
    coverageIsDiagnostic:
      "coverageFraction counts single-witness pixels too and therefore OVERSTATES the plate. " +
      "A pixel can be fully sampled and still be furniture: a temporal quantile rejects " +
      "TRANSIENT occluders and cannot reject a STATIC one, so where every sample is occluder " +
      "the estimator faithfully returns the occluder. Corroboration catches most of that, and " +
      "the known-UI box subtraction catches what corroboration cannot — a soft glow, whose " +
      "falloff looks the same in both states and so corroborates while still being furniture.",
    holeDiagnosis: holes,
    rejectDilation: dilation,
    outputs: OUTPUT_MEANING,
    files,
    toneGain: tone,
    backdropLumaCeiling: ceiling,
    coverageMask: { file: files.coverageMask, levels: MASK_LEVELS, meaning: MASK_MEANING },
    unrecoverableBands: bands,
  });
}

// Same sidecar shape as the art-extract-frame batch, plus the plate-specific
// coverage block. Consistency matters more than minimality — one reader.
export function buildPlateSidecar(spec) {
  return {
    schemaVersion: 1,
    label: spec.label,
    element: spec.element,
    provenance: "extracted-from-reference-footage",
    rights: spec.rights,
    sourceVideo: spec.sourceVideo,
    sourceMode: spec.sourceMode ?? "two-state-corroborated-plate",
    screenState: spec.screenState,
    sourceFrames: spec.sourceFrames,
    sourceRegion: {
      proportional: { x: 0, y: 0, w: 1, h: 1 },
      resolvedPx: { x: 0, y: 0, w: spec.width, h: spec.height },
      ofCaptureSize: { width: spec.width, height: spec.height },
    },
    output: {
      width: spec.width,
      height: spec.height,
      capturedWidth: spec.width,
      capturedHeight: spec.height,
      upscaleFactor: 1,
      upscaleMethod: "none",
    },
    separation: "rectangular",
    separationMeasured: null,
    separationNotes: spec.separationNotes ?? [
      "a full-screen backdrop IS the rectangle; there is nothing behind it to key against",
    ],
    headline: spec.headline ?? null,
    coverage: spec.coverage,
    coverageIsDiagnostic: spec.coverageIsDiagnostic ?? null,
    holeDiagnosis: spec.holeDiagnosis ?? null,
    rejectDilation: spec.rejectDilation ?? null,
    outputs: spec.outputs ?? null,
    files: spec.files ?? null,
    toneGain: spec.toneGain ?? null,
    backdropLumaCeiling: spec.backdropLumaCeiling ?? null,
    coverageMask: spec.coverageMask ?? null,
    screenPlate: spec.screenPlate ?? null,
    unrecoverableBands: spec.unrecoverableBands ?? [],
    note: spec.note,
  };
}
