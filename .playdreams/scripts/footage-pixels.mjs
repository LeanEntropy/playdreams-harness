// footage-pixels — the pure pixel primitives the footage-intake modules share
// (span segmentation in footage-spans.mjs, per-span camera classification in
// footage-camera.mjs). No I/O, no ffmpeg, no dependency: every function takes
// plain `{ width, height, data }` RGBA frames — the same shape png-codec's
// decodePng/encodePng use — so a test can synthesize a 64x64 frame in a dozen
// lines and assert the math byte-repeatably.
//
// RAW VIDEO NEVER REACHES AN AGENT CONTEXT. These run inside a script; the
// callers return compact JSON. Nothing here decodes, prints or forwards an image.

export const REGION_NAMES = ["nw", "ne", "sw", "se", "center"];

// Rec.601 luma. Every comparison below is luma-only: chroma adds cost and noise
// without changing a translation estimate.
export function luma(data, i) {
  return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
}

// Mean + max-channel-deviation of one row (axis "y") or column (axis "x").
// Used by edgeBarBox: a letterbox/pillarbox bar line is flat WITHIN a frame.
export function lineStats(frame, axis, index) {
  const n = axis === "y" ? frame.width : frame.height;
  const sums = [0, 0, 0];
  for (let k = 0; k < n; k++) {
    const x = axis === "y" ? k : index;
    const y = axis === "y" ? index : k;
    const i = (y * frame.width + x) * 4;
    sums[0] += frame.data[i];
    sums[1] += frame.data[i + 1];
    sums[2] += frame.data[i + 2];
  }
  const mean = sums.map((s) => s / n);
  let dev = 0;
  for (let k = 0; k < n; k++) {
    const x = axis === "y" ? k : index;
    const y = axis === "y" ? index : k;
    const i = (y * frame.width + x) * 4;
    for (let c = 0; c < 3; c++) dev = Math.max(dev, Math.abs(frame.data[i + c] - mean[c]));
  }
  return { mean, dev };
}

// True when line `index` is a BAR line across every frame: flat within each frame
// (dev <= colorTol) AND unchanging across frames (per-channel spread <=
// temporalTol). Deliberately COLOUR-AGNOSTIC — jen-frames-matte's
// letterboxCropBox only recognises near-black bars, so a WHITE pillarbox (or the
// grey/branded bars a recorded phone capture adds) slipped through it uncropped
// and every downstream measurement inherited the offset.
function isBarLine(frames, axis, index, colorTol, temporalTol) {
  const means = [];
  for (const f of frames) {
    const { mean, dev } = lineStats(f, axis, index);
    if (dev > colorTol) return false;
    means.push(mean);
  }
  for (let c = 0; c < 3; c++) {
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const m of means) {
      lo = Math.min(lo, m[c]);
      hi = Math.max(hi, m[c]);
    }
    if (hi - lo > temporalTol) return false;
  }
  return true;
}

// The GENERALIZED letterbox/pillarbox crop: scan inward from each edge while the
// edge line is a bar line, over the whole frame set at once (so the crop is
// identical on every frame and intra-clip registration survives it).
// Returns { x, y, w, h, bars:{top,bottom,left,right}, degenerate }.
// `degenerate: true` means every line read as a bar (a uniform or frozen clip) —
// the box is then the full frame, never an empty one.
export function edgeBarBox(frames, { colorTol = 6, temporalTol = 4 } = {}) {
  if (!frames?.length) return null;
  const { width, height } = frames[0];
  const bar = (axis, index) => isBarLine(frames, axis, index, colorTol, temporalTol);
  let top = 0;
  let bottom = 0;
  let left = 0;
  let right = 0;
  while (top < height && bar("y", top)) top++;
  while (bottom < height - top && bar("y", height - 1 - bottom)) bottom++;
  while (left < width && bar("x", left)) left++;
  while (right < width - left && bar("x", width - 1 - right)) right++;
  const w = width - left - right;
  const h = height - top - bottom;
  if (w < 1 || h < 1)
    return {
      x: 0,
      y: 0,
      w: width,
      h: height,
      bars: { top: 0, bottom: 0, left: 0, right: 0 },
      degenerate: true,
    };
  return { x: left, y: top, w, h, bars: { top, bottom, left, right }, degenerate: false };
}

// Crop a frame to a box. Returns a NEW frame; the input is never mutated.
export function cropFrame(frame, box) {
  const data = new Uint8ClampedArray(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) {
    const src = ((y + box.y) * frame.width + box.x) * 4;
    data.set(frame.data.slice(src, src + box.w * 4), y * box.w * 4);
  }
  return { width: box.w, height: box.h, data };
}

// A rectangle within a frame, clamped to its bounds.
export function clampRegion(frame, r) {
  const x = Math.max(0, Math.min(frame.width - 1, Math.round(r.x)));
  const y = Math.max(0, Math.min(frame.height - 1, Math.round(r.y)));
  return {
    x,
    y,
    w: Math.max(1, Math.min(frame.width - x, Math.round(r.w))),
    h: Math.max(1, Math.min(frame.height - y, Math.round(r.h))),
  };
}

// The five sampling regions the corner-vs-centre signal uses: four corner
// quadrant-thirds plus the centre. `frac` is each region's side as a fraction of
// the frame. Deterministic and frame-size independent.
export function samplingRegions(frame, { frac = 0.3 } = {}) {
  const w = Math.max(2, Math.round(frame.width * frac));
  const h = Math.max(2, Math.round(frame.height * frac));
  const rx = frame.width - w;
  const by = frame.height - h;
  return {
    nw: clampRegion(frame, { x: 0, y: 0, w, h }),
    ne: clampRegion(frame, { x: rx, y: 0, w, h }),
    sw: clampRegion(frame, { x: 0, y: by, w, h }),
    se: clampRegion(frame, { x: rx, y: by, w, h }),
    center: clampRegion(frame, {
      x: Math.round((frame.width - w) / 2),
      y: Math.round((frame.height - h) / 2),
      w,
      h,
    }),
  };
}

// Mean absolute luma difference between `a` and `b` over `region`, with `b`
// sampled at (+dx, +dy). Out-of-bounds samples are skipped, and the score is the
// mean over the samples that landed — so a large shift is not rewarded for
// comparing fewer pixels.
export function shiftedSad(a, b, region, dx = 0, dy = 0) {
  let sum = 0;
  let n = 0;
  for (let y = region.y; y < region.y + region.h; y++) {
    const by = y + dy;
    if (by < 0 || by >= b.height) continue;
    for (let x = region.x; x < region.x + region.w; x++) {
      const bx = x + dx;
      if (bx < 0 || bx >= b.width) continue;
      sum += Math.abs(luma(a.data, (y * a.width + x) * 4) - luma(b.data, (by * b.width + bx) * 4));
      n++;
    }
  }
  return n === 0 ? Number.POSITIVE_INFINITY : sum / n;
}

// Integer-pixel translation of `region` from frame `a` to frame `b`, by
// exhaustive SAD search over +/- maxShift. Returns the winner plus `runnerUp`
// (the best score among shifts at a different offset), so a caller can judge how
// DECIDED the estimate is instead of trusting a flat minimum. Ties break toward
// the smaller shift, then dx, then dy — never toward whichever the loop saw first.
export function estimateTranslation(a, b, region, { maxShift = 4 } = {}) {
  let best = null;
  let runnerUp = Number.POSITIVE_INFINITY;
  for (let dy = -maxShift; dy <= maxShift; dy++) {
    for (let dx = -maxShift; dx <= maxShift; dx++) {
      const score = shiftedSad(a, b, region, dx, dy);
      if (!Number.isFinite(score)) continue;
      if (best === null || betterCandidate({ dx, dy, score }, best)) {
        if (best !== null) runnerUp = Math.min(runnerUp, best.score);
        best = { dx, dy, score };
      } else {
        runnerUp = Math.min(runnerUp, score);
      }
    }
  }
  if (best === null)
    return { dx: 0, dy: 0, score: Number.POSITIVE_INFINITY, runnerUp, decided: false };
  // "decided" = the winner is measurably better than the next offset. A flat
  // minimum (a featureless region) must not masquerade as a confident zero.
  const decided = runnerUp - best.score > 0.5;
  return { ...best, runnerUp, decided };
}

function betterCandidate(c, best) {
  if (c.score !== best.score) return c.score < best.score;
  const cm = Math.abs(c.dx) + Math.abs(c.dy);
  const bm = Math.abs(best.dx) + Math.abs(best.dy);
  if (cm !== bm) return cm < bm;
  if (c.dx !== best.dx) return c.dx < best.dx;
  return c.dy < best.dy;
}

// Per-frame-pair motion energy over the whole frame — the series footage-spans
// turns into motion-regime change points. Cheap (no search) by design.
export function motionEnergy(a, b) {
  return shiftedSad(a, b, {
    x: 0,
    y: 0,
    w: Math.min(a.width, b.width),
    h: Math.min(a.height, b.height),
  });
}
