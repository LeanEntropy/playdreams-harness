// art-entities — the measurement routines that turn decoded frames into an
// entity's ART STRUCTURE: piece count, per-piece bounds and pivot, layering, and
// whether a visual state is separate art or a tint.
//
// Everything here takes already-decoded frames and returns plain numbers. The
// ffmpeg/disk half lives in art-structure-run.mjs, so these can be exercised on
// synthesized frames without a video.
//
// TWO INSTRUMENTS, USED EVERYWHERE:
//   - the STACK: N instances of the same entity, aligned, with the per-pixel
//     spread across them. Invariant pixels are a shared piece; varying pixels are
//     a per-instance piece. See art-decompose.mjs / art-masks.mjs.
//   - the PLATE: the temporal median of a region over the whole clip. Whatever
//     differs from the plate is the thing standing in front of it, which is how a
//     silhouette (and therefore a pivot and content bounds) is recovered without
//     guessing an alpha channel.
import { CHANNELS, cropRgb, lumaAt, stackStats } from "./art-decompose.mjs";
import { invariantMask, largestComponent, openMask, variantGeometry } from "./art-masks.mjs";

export function meanLuma(crop) {
  let s = 0;
  for (let i = 0; i < crop.length; i += CHANNELS) {
    s += 0.299 * crop[i] + 0.587 * crop[i + 1] + 0.114 * crop[i + 2];
  }
  return s / (crop.length / CHANNELS);
}

export function meanSquaredDiff(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return s / a.length;
}

// Iterative registration of N instances against their own running mean. A
// half-pixel misregistration smears the shared piece into the varying one and
// inflates the piece count, so this runs BEFORE any decomposition, never after.
export function alignInstances(instances, { w, h, radius = 5, iterations = 3 }) {
  let pts = instances.map((p) => ({ ...p }));
  let stack = null;
  for (let it = 0; it < iterations; it += 1) {
    stack = stackStats(
      pts.map((p) => cropRgb(p.frame, { x: p.x, y: p.y, w, h })),
      w,
      h,
    );
    if (it === iterations - 1) break;
    pts = pts.map((p) => {
      let best = { d: Number.POSITIVE_INFINITY, x: p.x, y: p.y };
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const d = meanSquaredDiff(
            cropRgb(p.frame, { x: p.x + dx, y: p.y + dy, w, h }),
            stack.mean,
          );
          if (d < best.d) best = { d, x: p.x + dx, y: p.y + dy };
        }
      }
      return { ...p, x: best.x, y: best.y, residual: best.d };
    });
  }
  return { points: pts, stack };
}

// The temporal median plate of a region. Median, not mean: a tile that sits in
// the region for a third of the clip biases a mean but never the median.
export function temporalPlate(frames, box) {
  const px = box.w * box.h * CHANNELS;
  const crops = frames.map((f) => cropRgb(f, box));
  const plate = new Float32Array(px);
  const scratch = new Float64Array(crops.length);
  for (let i = 0; i < px; i += 1) {
    for (let k = 0; k < crops.length; k += 1) scratch[k] = crops[k][i];
    const sorted = Array.from(scratch).sort((a, b) => a - b);
    plate[i] = sorted[sorted.length >> 1];
  }
  return plate;
}

// The silhouette of whatever stands in front of the plate: the opaque content
// bounds a replacement asset has to fill, plus the pivot those bounds imply.
export function silhouetteAgainstPlate(crop, plate, { w, h, tol = 18 }) {
  const mask = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p += 1) {
    let d = 0;
    for (let c = 0; c < CHANNELS; c += 1)
      d += Math.abs(crop[p * CHANNELS + c] - plate[p * CHANNELS + c]);
    mask[p] = d / CHANNELS > tol ? 1 : 0;
  }
  const cleaned = largestComponent(openMask(mask, w, h, 1), w, h);
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!cleaned.mask[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return { present: false, coverage: 0 };
  const box = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  return {
    present: true,
    box,
    coverage: cleaned.size / (box.w * box.h),
    aspect: box.w / box.h,
    // The pivot the silhouette implies IF the asset is authored centred on its
    // own bounds — the common case, and stated as an assumption rather than a
    // measurement because footage cannot see an authoring origin.
    impliedCentrePivot: { x: (box.x + box.w / 2) / w, y: (box.y + box.h / 2) / h },
  };
}

// Decompose an aligned stack into pieces. Returns the shared piece (everything
// invariant across instances) and the dominant varying piece, with its bounds
// expressed BOTH in crop pixels and normalized to the crop, because absolute
// device pixels are not recoverable from a screen recording.
export function decomposePieces(stack, { noiseFloor = 0, minVariantFraction = 0.02 } = {}) {
  const { w, h, spread, count } = stack;
  const inv = invariantMask(spread, { noiseFloor });
  const rawVariant = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) rawVariant[i] = inv.mask[i] ? 0 : 1;
  const opened = openMask(rawVariant, w, h, 1);
  const dominant = largestComponent(opened, w, h);
  const invertDominant = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) invertDominant[i] = dominant.mask[i] ? 0 : 1;
  const geom = variantGeometry(invertDominant, w, h);
  const variantFraction = dominant.size / (w * h);
  return {
    instances: count,
    threshold: inv.threshold,
    invariantFraction: inv.invariantFraction,
    variantFraction,
    // A variant region under the floor is speckle, not a piece.
    separablePiece: variantFraction >= minVariantFraction && geom.present,
    variantGeometry: geom,
    // Every independently-varying blob above the floor, largest first: the LOWER
    // BOUND on how many pieces the entity is composed of.
    componentSizes: dominant.components.filter((s) => s / (w * h) >= minVariantFraction / 4),
  };
}

// Is a dim instance the SAME art under a tint, or different art? Fit the dim
// pixels against the bright ones over the SHARED region only, where the varying
// face cannot contribute. A tint is one (a,b) for every pixel with r2 ~ 1.
export function tintOrSeparateArt(brightCrop, dimCrop, sharedMask, fit) {
  const xs = [];
  const ys = [];
  for (let p = 0; p < sharedMask.length; p += 1) {
    if (!sharedMask[p]) continue;
    for (let c = 0; c < CHANNELS; c += 1) {
      xs.push(brightCrop[p * CHANNELS + c]);
      ys.push(dimCrop[p * CHANNELS + c]);
    }
  }
  if (xs.length < 32) return { decidable: false, reason: "shared region too small to fit" };
  const f = fit(xs, ys);
  if (!f.ok) return { decidable: false, reason: f.reason };
  return {
    decidable: true,
    gain: f.a,
    offset: f.b,
    r2: f.r2,
    samples: xs.length / CHANNELS,
    // A tint that is REALLY a tint is a global multiply: one gain, tiny residual.
    mechanism: f.r2 >= 0.97 ? "tint" : "separate-art",
  };
}

// Per-instance edge asymmetry — how much brighter the entity's left flank is than
// its right. A flat sprite reads the same wherever it sits; geometry under a
// perspective camera does not, so this metric trending with screen position is
// the footage's only honest 2D-vs-3D discriminator.
export function flankAsymmetry(frame, box, { flank = 6 } = {}) {
  let left = 0;
  let right = 0;
  let n = 0;
  for (let y = box.y + flank; y < box.y + box.h - flank; y += 1) {
    for (let k = 0; k < flank; k += 1) {
      left += lumaAt(frame, box.x + k, y);
      right += lumaAt(frame, box.x + box.w - 1 - k, y);
      n += 1;
    }
  }
  return n ? (left - right) / n : 0;
}
