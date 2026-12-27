// art-extract — the pure half of rung 1 of the art cost ladder: turning a region
// of reference footage into a REPLACEABLE asset, not a baked screenshot.
//
// Plain RGBA buffers in, plain numbers out — no I/O — so a test drives every
// decision on synthesized pixels. Rights are gated in art-extract-rights.mjs; the
// two decisions HERE are measured, never assumed: WHICH FRAME (the most neutral
// instance, with the reason recorded) and SEPARATION (rectangular, cleanly
// liftable, or only a baked crop).
//
// A DISQUALIFIED REGION IS REFUSED, NOT MARKED. This file used to say an unclean
// result was "REPORTED, never disguised" — and it was, in a sidecar nothing read,
// while the asset shipped. Reporting a disqualifier is not refusing one. See
// gradeSeparation below; the runner (art-extract-frame.mjs) exits nonzero and
// writes no promotable output.
import { countComponents, largestComponent, openMask } from "./art-masks.mjs";

// --- 1. regions in proportions -------------------------------------------------

// PROPORTIONS, because absolute device pixels are not recoverable from a 576-wide
// capture — so one region spec survives a re-capture at any other size.
export function resolveRegion(prop, size) {
  for (const k of ["x", "y", "w", "h"]) {
    const v = prop?.[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1)
      throw new Error(`region.${k} must be a proportion in 0..1 (got ${JSON.stringify(v)})`);
  }
  if (prop.w <= 0 || prop.h <= 0) throw new Error("region w/h must be > 0");
  const x = Math.round(prop.x * size.width);
  const y = Math.round(prop.y * size.height);
  const w = Math.max(1, Math.min(size.width - x, Math.round(prop.w * size.width)));
  const h = Math.max(1, Math.min(size.height - y, Math.round(prop.h * size.height)));
  return { x, y, w, h };
}

// --- 2. picking the source frame ----------------------------------------------

// Temporal median of already-cropped RGBA regions. Crop-first (not frame-first
// like art-entities' temporalPlate): 162 decoded 576x1280 frames would be ~480 MB.
export function medianPlate(crops, w, h) {
  const n = w * h * 4;
  const plate = new Uint8ClampedArray(n);
  const scratch = new Array(crops.length);
  for (let i = 0; i < n; i += 1) {
    for (let k = 0; k < crops.length; k += 1) scratch[k] = crops[k][i];
    scratch.sort((a, b) => a - b);
    plate[i] = scratch[crops.length >> 1];
  }
  return plate;
}

// Mean per-pixel RGB distance from the plate: LOW means the region looks as it usually does.
export function plateDistance(crop, plate) {
  let sum = 0;
  const px = crop.length / 4;
  for (let p = 0; p < px; p += 1)
    for (let c = 0; c < 3; c += 1) sum += Math.abs(crop[p * 4 + c] - plate[p * 4 + c]);
  return sum / (px * 3);
}

// Mean absolute luma gradient — a sharpness proxy: an element under a scrim, cross-faded or scaled small reads LOW.
export function localContrast(crop, w, h) {
  let sum = 0;
  let n = 0;
  const lum = (i) => 0.299 * crop[i] + 0.587 * crop[i + 1] + 0.114 * crop[i + 2];
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x + 1 < w; x += 1) {
      const i = (y * w + x) * 4;
      sum += Math.abs(lum(i) - lum(i + 4));
      n += 1;
    }
  return n ? sum / n : 0;
}

// Contrast gates first (an instance under a scrim is no master however "neutral"), then min plate distance.
export function pickBestFrame(candidates, { contrastFloorFrac = 0.6 } = {}) {
  if (!candidates.length) throw new Error("no candidate frames");
  const maxContrast = Math.max(...candidates.map((c) => c.contrast));
  const floor = maxContrast * contrastFloorFrac;
  const eligible = candidates.filter((c) => c.contrast >= floor);
  const pool = eligible.length ? eligible : candidates;
  const best = pool.reduce((a, b) => (b.plateDistance < a.plateDistance ? b : a));
  return {
    ...best,
    reason:
      `most-neutral of ${candidates.length} candidates: plate distance ${best.plateDistance.toFixed(2)}, ` +
      `lowest among the ${pool.length} whose edge contrast ${best.contrast.toFixed(2)} clears ` +
      `${(contrastFloorFrac * 100).toFixed(0)}% of the sharpest instance (${maxContrast.toFixed(2)})`,
    candidatesConsidered: candidates.length,
    eligibleAfterContrastGate: pool.length,
  };
}

// --- 3. separating the element from its background ------------------------------

// Mean and spread of the crop's outermost `ring` pixels — the background, if the element
// does not fill its box. SPREAD says flat plate (separable) vs painted detail (not).
export function borderStats(crop, w, h, ring = 2) {
  const vals = [[], [], []];
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      if (x >= ring && x < w - ring && y >= ring && y < h - ring) continue;
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c += 1) vals[c].push(crop[i + c]);
    }
  const avg = (v) => v.reduce((a, b) => a + b, 0) / v.length;
  const mean = vals.map(avg);
  const spread = avg(vals.map((v, c) => avg(v.map((b) => Math.abs(b - mean[c])))));
  return { mean, spread, samples: vals[0].length };
}

// Alpha out everything matching the border background. `tol` is a per-channel mean distance, not a hard chroma key.
// KEEPING ONLY THE LARGEST COMPONENT SILENTLY TRUNCATES MULTI-PART ART: the
// reference's shuffle glyph is two arrows, and largest-only shipped one while every
// other measurement still read "clean". Components down to `partFloor` are kept.
export const DEFAULT_TOL = 16;
export const DEFAULT_PART_FLOOR = 0.15;
// Below this a component is speckle: dropped silently, never reported as lost art.
export const SPECKLE_FLOOR = 0.05;

export function separateByBackground(crop, w, h, opts = {}) {
  const { tol = DEFAULT_TOL, ring = 2, partFloor = DEFAULT_PART_FLOOR } = opts;
  const bg = borderStats(crop, w, h, ring);
  const raw = new Uint8Array(w * h);
  const bgd = (i, c) => Math.abs(crop[i + c] - bg.mean[c]);
  for (let p = 0, i = 0; p < w * h; p += 1, i += 4)
    raw[p] = (bgd(i, 0) + bgd(i, 1) + bgd(i, 2)) / 3 > tol ? 1 : 0;
  const opened = openMask(raw, w, h, 1);
  const kept = keepParts(opened, w, h, partFloor);
  const out = new Uint8ClampedArray(crop.length);
  out.set(crop);
  let borderKept = 0;
  let borderTotal = 0;
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const p = y * w + x;
      if (!kept.mask[p]) out[p * 4 + 3] = 0;
      const onBorder = x < ring || x >= w - ring || y < ring || y >= h - ring;
      if (onBorder) {
        borderTotal += 1;
        if (kept.mask[p]) borderKept += 1;
      }
    }
  return {
    data: out,
    bgSpread: bg.spread,
    bgMean: bg.mean,
    keptFraction: kept.size / (w * h),
    keptParts: kept.parts,
    partsDropped: kept.dropped,
    borderRemovedFraction: borderTotal ? 1 - borderKept / borderTotal : 1,
  };
}

// Every component at least `floor` of the largest, unioned. `dropped` counts only components big enough to have been real art.
export function keepParts(mask, w, h, floor = DEFAULT_PART_FLOOR) {
  const sizes = countComponents(mask, w, h);
  if (!sizes.length) return { mask: new Uint8Array(w * h), size: 0, parts: 0, dropped: 0 };
  const min = sizes[0] * floor;
  const parts = sizes.filter((s) => s >= min);
  const dropped = sizes.filter((s) => s < min && s >= sizes[0] * SPECKLE_FLOOR).length;
  const out = new Uint8Array(w * h);
  let size = 0;
  let rest = mask;
  for (let k = 0; k < parts.length; k += 1) {
    const c = largestComponent(rest, w, h);
    if (!c.size) break;
    const next = new Uint8Array(w * h);
    for (let i = 0; i < out.length; i += 1) {
      if (c.mask[i]) {
        out[i] = 1;
        size += 1;
      } else if (rest[i]) next[i] = 1;
    }
    rest = next;
  }
  return { mask: out, size, parts: parts.length, dropped };
}

// A DISQUALIFIER IS NOT A NOTE. This distinction is the whole point of this block.
//
// The exercise that produced this method began with an extractor that MEASURED
// "background is not flat (border spread 69.2 > 14)" and "element runs to the crop
// edge (94% of the border survived the key)", wrote both into the asset's own
// sidecar, and emitted the asset anyway. 39 of 42 tile faces then shipped holding
// pixels belonging to another slot. The values were never the problem; their being
// advisory was. So the three findings that say THE KEY ITSELF IS WRONG are now
// `disqualifiers`, and a disqualified region is not an extracted isolated element
// at any exit code — it is a `baked-region`, classified and named differently, and
// the runner refuses to emit it at all unless the operator asks for the lower rung
// explicitly.
//
// `partsDropped` stays a NOTE and deliberately so: it means the key kept too
// LITTLE, not that it keyed the wrong thing, and condemning an otherwise-correct
// separation for it would throw away good art. That reasoning predates this change
// and survives it.
export const BG_SPREAD_LIMIT = 14;
export const BORDER_REMOVAL_FLOOR = 0.9;
export const KEPT_FRACTION_FLOOR = 0.02;

// Stable codes, so a caller can branch on the finding rather than on its prose.
export const DISQUALIFIER_CODES = [
  "background-not-flat",
  "runs-to-crop-edge",
  "region-is-background",
];

export function gradeSeparation(s) {
  const pct = (v) => `${(v * 100).toFixed(0)}%`;
  const notes = [];
  const disqualifiers = [];
  const disqualify = (code, message) => {
    disqualifiers.push({ code, message });
    notes.push(message);
  };
  if (s.bgSpread > BG_SPREAD_LIMIT)
    disqualify(
      "background-not-flat",
      `background is not flat (border spread ${s.bgSpread.toFixed(1)} > ${BG_SPREAD_LIMIT}) — a colour key cannot separate painted detail`,
    );
  if (s.borderRemovedFraction < BORDER_REMOVAL_FLOOR)
    disqualify(
      "runs-to-crop-edge",
      `element runs to the crop edge (${pct(1 - s.borderRemovedFraction)} of the border survived the key) — the box crops the element rather than framing it`,
    );
  if (s.partsDropped > 0)
    notes.push(
      `the key found ${s.partsDropped + s.keptParts} pieces and kept ${s.keptParts} — multi-part art loses a piece here`,
    );
  if (s.keptFraction < KEPT_FRACTION_FLOOR)
    disqualify(
      "region-is-background",
      `almost nothing survived the key (${pct(s.keptFraction)}) — the region is background`,
    );
  return {
    separation: notes.length ? "unclean" : "clean",
    notes,
    disqualifiers,
    keyUsable: disqualifiers.length === 0,
  };
}

// `none` declares the element rectangular; `auto` keys the pixels; `background`
// forces the key. `classification` is the field callers must branch on:
//
//   isolated-element — a replaceable element, safe to promote to a slot
//   rectangular      — declared rectangular by the spec; the box IS the element
//   baked-region     — a disqualifier fired. NOT an extracted element. It holds
//                      whatever else was in the box, which is the defect this
//                      whole method exists to prevent, and it may only be emitted
//                      under a different name and provenance.
//
// `spec.separate === "background"` still forces the keyed pixels through, but it
// CANNOT launder the classification: a forced key over a non-flat background is
// still a baked region and is still reported as one.
export function applySeparation(pixels, box, spec) {
  if (spec.separate === "none")
    return {
      pixels,
      separation: "rectangular",
      classification: "rectangular",
      disqualifiers: [],
      measured: null,
      notes: [spec.rectangularBecause || "declared rectangular: no background removal attempted"],
    };
  const sep = separateByBackground(pixels, box.w, box.h, spec.tol ? { tol: spec.tol } : {});
  const { separation, notes, disqualifiers, keyUsable } = gradeSeparation(sep);
  const forced = spec.separate === "background";
  const trusted = keyUsable || forced;
  const disqualified = disqualifiers.length > 0;
  return {
    pixels: trusted ? sep.data : pixels,
    separation,
    classification: disqualified ? "baked-region" : "isolated-element",
    disqualifiers,
    measured: {
      bgSpread: Number(sep.bgSpread.toFixed(2)),
      keptFraction: Number(sep.keptFraction.toFixed(4)),
      borderRemovedFraction: Number(sep.borderRemovedFraction.toFixed(4)),
      keptParts: sep.keptParts,
      partsDropped: sep.partsDropped,
    },
    notes: disqualified
      ? [
          ...notes,
          forced
            ? "FORCED the colour key over a disqualifying region: this is a BAKED REGION, not an extracted element — forcing the key does not change what is in the box"
            : "kept the BAKED rectangular crop: the colour key was not trusted",
        ]
      : notes,
  };
}

// --- 4. the sidecar ------------------------------------------------------------

// The record that makes an asset auditable: where the pixels came from and WHY,
// the region in both coordinate systems, output vs captured, separation quality.
export function buildSidecar({ spec, best, box, out, ctx, sep, meas, notes, srcFile }) {
  const factor = spec.upscale || 1;
  return {
    schemaVersion: 1,
    label: spec.label,
    element: spec.element ?? "unknown",
    provenance: "extracted-from-reference-footage",
    rights: ctx.rights,
    sourceVideo: ctx.sourceVideo,
    // "plate" = temporal MEDIAN of the candidates: a reconstruction of the region's
    // resting state (an empty shelf), not any single capture.
    sourceMode: spec.source === "plate" ? "temporal-median-plate" : "single-frame",
    sourceFrame:
      spec.source === "plate"
        ? { index: null, file: null, timestampS: null, framesInPlate: best.candidatesConsidered }
        : { index: best.index, file: srcFile, timestampS: best.timestampS },
    frameChoice: {
      reason:
        spec.source === "plate"
          ? `temporal median of ${best.candidatesConsidered} candidate frames — no single frame shows this element unoccluded`
          : best.reason,
      candidatesConsidered: best.candidatesConsidered,
      eligibleAfterContrastGate: best.eligibleAfterContrastGate,
      plateDistance: Number(best.plateDistance.toFixed(3)),
      edgeContrast: Number(best.contrast.toFixed(3)),
    },
    sourceRegion: { proportional: spec.region, resolvedPx: box, ofCaptureSize: ctx.size },
    output: {
      width: out.width,
      height: out.height,
      capturedWidth: box.w,
      capturedHeight: box.h,
      upscaleFactor: factor,
      upscaleMethod: factor > 1 ? "nearest-neighbour (no invented detail)" : "none",
    },
    separation: sep,
    separationMeasured: meas,
    separationNotes: notes,
    note: spec.note ?? null,
  };
}

// --- 5. honest upscaling -------------------------------------------------------

// Nearest-neighbour, integer factors only: interpolation would invent detail the capture never had.
export function upscaleNearest(data, w, h, factor) {
  if (!Number.isInteger(factor) || factor < 1)
    throw new Error(`upscale factor must be a positive integer (got ${factor})`);
  if (factor === 1) return { data, width: w, height: h };
  const W = w * factor;
  const H = h * factor;
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1)
    for (let x = 0; x < W; x += 1) {
      const s = (Math.floor(y / factor) * w + Math.floor(x / factor)) * 4;
      const d = (y * W + x) * 4;
      out[d] = data[s];
      out[d + 1] = data[s + 1];
      out[d + 2] = data[s + 2];
      out[d + 3] = data[s + 3];
    }
  return { data: out, width: W, height: H };
}
