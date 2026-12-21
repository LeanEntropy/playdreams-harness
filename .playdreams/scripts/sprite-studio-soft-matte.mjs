// A FIXED-KEY / eyedrop SOFT matte with spill suppression and component-disappearance detection, as
// PURE functions over flat RGBA buffers — the seam split off jen-frames-matte.mjs so that file stays
// under the size cap and its hard-key byte output is untouched. Everything here is OPT-IN: the default
// clean path never calls it, so a take cleaned without the soft-matte flags is byte-identical to
// before this module existed.
//
// What this IS (implemented, tested against §5.10.2/.3/.4's math):
//   softAlphaMatte   — feathered edge alpha from a chroma-weighted distance to a FIXED key colour
//                      (the eyedropped background, or the pipeline's magenta) — not a 0/255 threshold
//   suppressSpill    — neutralise key-colour bleed on the subject's edge against its own hue
//   trackComponents  — match blobs across adjacent frames and FLAG a component that vanishes mid-clip;
//                      matteReport surfaces the worst frames first for review
//
// What this is NOT (deliberately deferred — an accepted scope split, not a claim this file makes):
//   • §5.10.1 per-frame border-sampled background MODEL. The keyer targets a fixed colour, which fits
//     the solid-colour backgrounds this tool's clips use; a per-frame estimated background + spread is
//     for varying/drifting backgrounds and is future work.
//   • §5.10.4 AUTOMATIC temporal keep at clean time (persistence/proximity-based mask propagation).
//     Disappearance is DETECTED and flagged here; the clean path's "temporal" component policy is a
//     per-frame size floor (keepBySize), not cross-frame preservation. Re-materialising a
//     wrongly-dropped component is out of scope; the review guides the owner to drop the bad frames
//     from the selection instead (the picker already supports that).
import {
  keepAll,
  keepLargestComponent,
  labelComponents,
  MAX_RGB_DIST,
} from "./jen-frames-matte.mjs";

// smoothstep(edge0, edge1, x) — the classic 3t²−2t³ Hermite ramp, clamped to [0,1]. A degenerate
// band (edge1 <= edge0) collapses to a hard step at edge0 so a caller that sets inner == outer gets
// the binary threshold back rather than a divide-by-zero.
export function smoothstep(edge0, edge1, x) {
  if (edge1 <= edge0) return x < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// The colour difference decomposed into a LUMA part (along the grey axis) and a CHROMA part
// (perpendicular to it), then re-weighted so hue/saturation dominates and brightness barely counts.
// This is the "chroma-weighted colour space" §5.10.2 asks for: a magenta-adjacent costume highlight
// differs from the key mostly in luma, so it lands FAR under this metric and survives, while the flat
// magenta ground lands at zero. Normalised by MAX_RGB_DIST and clamped to [0,1] so it maps directly
// onto the distanceInner/distanceOuter unit knobs.
export const CHROMA_WEIGHT = 1;
export const LUMA_WEIGHT = 0.15;

export function chromaWeightedDistance(r, g, b, key) {
  const dr = r - key.r;
  const dg = g - key.g;
  const db = b - key.b;
  const lumaComp = (dr + dg + db) / 3; // projection of the diff onto the grey axis, per channel
  const cr = dr - lumaComp;
  const cg = dg - lumaComp;
  const cb = db - lumaComp;
  const dChroma2 = cr * cr + cg * cg + cb * cb;
  const dLuma2 = 3 * lumaComp * lumaComp;
  const d = Math.sqrt(CHROMA_WEIGHT * dChroma2 + LUMA_WEIGHT * dLuma2);
  return Math.min(1, d / MAX_RGB_DIST);
}

// Stage 2 (§5.10.2) — SOFT ALPHA. Alpha becomes a smoothstep between distanceInner (fully
// transparent: this IS the background) and distanceOuter (fully opaque: this is the subject), so an
// antialiased edge or motion blur survives as PARTIAL alpha instead of a hard cut. Only the alpha
// channel is written; RGB is left for suppressSpill to decontaminate. A pre-existing transparent
// pixel is never made MORE opaque — the matte can only cut, never add — so a source alpha below the
// computed value wins (matching the hard key, which also only clears).
export function softAlphaMatte(rgba, { r, g, b, distanceInner, distanceOuter }) {
  const key = { r, g, b };
  const out = Buffer.from(rgba);
  for (let i = 0; i < out.length; i += 4) {
    const d = chromaWeightedDistance(out[i], out[i + 1], out[i + 2], key);
    const a = Math.round(smoothstep(distanceInner, distanceOuter, d) * 255);
    if (a < out[i + 3]) out[i + 3] = a;
  }
  return out;
}

// The key's channels sorted into the ones it is HIGH in (its identity — magenta is high R,B) and the
// GUARD channels it is low in (magenta's G). Spill is an excess of the high channels over the guard.
function keyChannels(key) {
  const mean = (key.r + key.g + key.b) / 3;
  const idx = [key.r, key.g, key.b];
  const high = [];
  const guard = [];
  for (let c = 0; c < 3; c++) (idx[c] > mean ? high : guard).push(c);
  return { high, guard };
}

// Stage 3 (§5.10.3) — SPILL SUPPRESSION / edge decontamination. On an edge pixel the key colour bleeds
// into the subject: for a magenta key that is a pink rim (excess R and B). Each key-high channel is
// capped at the guard channels' max, which pulls the contaminated rim toward the pixel's own hue and
// leaves a pixel that carries no key bleed untouched (its high channels are already at/under the
// guard). RGB only — alpha is decided by softAlphaMatte. A greyscale-ish key (no high channel) is a
// no-op, which is correct: there is no dominant colour to bleed.
export function suppressSpill(rgba, { r, g, b }) {
  const { high, guard } = keyChannels({ r, g, b });
  const out = Buffer.from(rgba);
  if (high.length === 0 || guard.length === 0) return out;
  for (let i = 0; i < out.length; i += 4) {
    let guardMax = 0;
    for (const c of guard) guardMax = Math.max(guardMax, out[i + c]);
    for (const c of high) if (out[i + c] > guardMax) out[i + c] = guardMax;
  }
  return out;
}

// Per-frame connected components over the ALPHA mask (alpha > threshold), with each blob's centroid
// and pixel count. The mask reuses jen-frames-matte's iterative 4-connected labeller, so a full-frame
// blob can never blow the stack.
export function frameComponents(rgba, width, height, { alphaThreshold = 0 } = {}) {
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < mask.length; p++) mask[p] = rgba[p * 4 + 3] > alphaThreshold ? 1 : 0;
  const { labels, count, sizes } = labelComponents(mask, width, height);
  const sumX = new Float64Array(count);
  const sumY = new Float64Array(count);
  for (let p = 0; p < labels.length; p++) {
    const k = labels[p];
    if (k === 0) continue;
    sumX[k - 1] += p % width;
    sumY[k - 1] += (p - (p % width)) / width;
  }
  const comps = [];
  for (let k = 0; k < count; k++)
    comps.push({ size: sizes[k], cx: sumX[k] / sizes[k], cy: sumY[k] / sizes[k], label: k + 1 });
  return { labels, comps };
}

// Stage 4 (§5.10.4) — TEMPORAL COMPONENT TRACKING. Components are matched across adjacent frames by
// centroid proximity (and area ratio), building TRACKS — a track is one physical part followed over
// time. A track that was present for at least `minPersistenceFrames` and then GOES MISSING before the
// clip ends is the deleted-axe-head signature and is flagged as a disappearance keyed to the frame it
// vanished at. `frames` is an array of { data, width, height }, all the same size.
export function trackComponents(
  frames,
  { alphaThreshold = 0, maxCentroidDist = 8, minAreaRatio = 0.4, minPersistenceFrames = 2 } = {},
) {
  const tracks = [];
  let prevActive = []; // { trackId, cx, cy, size } carried from the previous frame
  frames.forEach((f, frameIndex) => {
    const { comps } = frameComponents(f.data, f.width, f.height, { alphaThreshold });
    const nextActive = [];
    const claimed = new Set();
    for (const c of comps) {
      let best = null;
      let bestDist = Infinity;
      for (const pa of prevActive) {
        if (claimed.has(pa.trackId)) continue;
        const dist = Math.hypot(c.cx - pa.cx, c.cy - pa.cy);
        const ratio = Math.min(c.size, pa.size) / Math.max(c.size, pa.size);
        if (dist <= maxCentroidDist && ratio >= minAreaRatio && dist < bestDist) {
          best = pa;
          bestDist = dist;
        }
      }
      let trackId;
      if (best) {
        claimed.add(best.trackId);
        trackId = best.trackId;
        const t = tracks[trackId];
        t.frames.push(frameIndex);
        t.lastFrame = frameIndex;
      } else {
        trackId = tracks.length;
        tracks.push({
          id: trackId,
          frames: [frameIndex],
          firstFrame: frameIndex,
          lastFrame: frameIndex,
        });
      }
      nextActive.push({ trackId, cx: c.cx, cy: c.cy, size: c.size });
    }
    prevActive = nextActive;
  });
  const lastFrame = frames.length - 1;
  const disappearances = [];
  for (const t of tracks) {
    // A run long enough to be a real part, that ends before the clip does, with a gap after it: the
    // component present in an earlier span is simply gone. Contiguity is not required to have been
    // perfect — persistence is measured by how many frames the track was seen in.
    if (t.frames.length >= minPersistenceFrames && t.lastFrame < lastFrame)
      disappearances.push({ trackId: t.id, lastFrame: t.lastFrame, goneAt: t.lastFrame + 1 });
  }
  return { tracks, disappearances };
}

// A per-frame matte-quality RISK score in [0,1] — HIGHER IS WORSE, so the review can surface the
// problem frames first. A BLANK frame (subject entirely keyed away — total loss) is the WORST failure
// there is and scores 1 so it sorts at the very top; that is the whole point of worst-first review.
// Otherwise risk rises with: a component disappearing at this frame (a strong signal), the number of
// tiny fragments the frame carries, and how little partial (feathered) alpha its edge shows (a hard
// binary edge is worse than a soft one). Pure over already-measured stats so it is trivially testable.
export function frameRiskScore({
  blank = false,
  disappearedHere = false,
  tinyComponents = 0,
  edgePartialFraction = 0,
} = {}) {
  if (blank) return 1;
  const disappear = disappearedHere ? 0.6 : 0;
  const fragments = Math.min(0.3, tinyComponents * 0.1);
  const hardEdge = 0.1 * (1 - Math.max(0, Math.min(1, edgePartialFraction)));
  return Math.min(1, disappear + fragments + hardEdge);
}

// Rank frame INDICES worst-first from a parallel score array. Stable on ties (a plain index tiebreak),
// so equal-risk frames keep source order and the ordering is deterministic across platforms.
export function worstFirstOrder(scores) {
  return scores
    .map((score, index) => ({ score, index }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((e) => e.index);
}

// The fraction of a frame's opaque pixels that carry PARTIAL alpha (0 < a < 255) — the feathered
// edge. A frame that is all hard 0/255 reads 0 (a binary cut, worse under frameRiskScore); a soft
// matte shows a rim of partial alpha. Returns 0 for a blank frame rather than NaN.
export function edgePartialFraction(rgba) {
  let opaque = 0;
  let partial = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    const a = rgba[i];
    if (a > 0) opaque++;
    if (a > 0 && a < 255) partial++;
  }
  return opaque ? partial / opaque : 0;
}

// The whole review report for a take's clean frames: which tracked components vanish mid-clip, a
// per-frame risk score, and the WORST-FIRST frame order the review surfaces. Pure over decoded frames
// so it is deterministic and testable without a browser. `minComponentPx` decides what counts as a
// tiny fragment for the per-frame risk. A frame with NO components is blank (total matte loss) and is
// scored worst so a wholesale keying failure foregrounds instead of hiding among clean frames.
export function matteReport(frames, { minComponentPx = 24, ...trackOpts } = {}) {
  const { tracks, disappearances } = trackComponents(frames, trackOpts);
  const goneAt = new Set(disappearances.map((d) => d.goneAt));
  const perFrame = frames.map((f, index) => {
    const { comps } = frameComponents(f.data, f.width, f.height, {
      alphaThreshold: trackOpts.alphaThreshold ?? 0,
    });
    const tinyComponents = comps.filter((c) => c.size < minComponentPx).length;
    const score = frameRiskScore({
      blank: comps.length === 0,
      disappearedHere: goneAt.has(index),
      tinyComponents,
      edgePartialFraction: edgePartialFraction(f.data),
    });
    return { index, score, componentCount: comps.length, tinyComponents };
  });
  return {
    frameCount: frames.length,
    trackCount: tracks.length,
    disappearances,
    perFrame,
    worstFirst: worstFirstOrder(perFrame.map((p) => p.score)),
  };
}

// The per-frame size floor for componentPolicy "temporal": everything above minComponentPx is KEPT
// (a detached prop or projectile survives — the whole point over keepLargestComponent), only sub-floor
// fragments are dropped. Persistence and proximity are temporal facts the review layer decides across
// frames; a single frame can honestly apply only the size rule.
export function keepBySize(rgba, width, height, minComponentPx) {
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < mask.length; p++) mask[p] = rgba[p * 4 + 3] > 0 ? 1 : 0;
  const { labels, count, sizes } = labelComponents(mask, width, height);
  if (count === 0) return Buffer.from(rgba);
  const out = Buffer.from(rgba);
  for (let p = 0; p < labels.length; p++) {
    const k = labels[p];
    if (k !== 0 && sizes[k - 1] < minComponentPx) out[p * 4 + 3] = 0;
  }
  return out;
}

// The whole SOFT clean of one already-cropped frame: feathered alpha, optional despill, then the
// component policy. Returns RGBA at the SAME dimensions — cleanFrame owns the downscale after. The key
// colour is the eyedropped background when the caller supplies one, else the pipeline's magenta.
export function softClean(rgba, width, height, matte, colorKey = null) {
  const key = colorKey ? { r: colorKey.r, g: colorKey.g, b: colorKey.b } : { r: 255, g: 0, b: 255 };
  let data = softAlphaMatte(rgba, {
    ...key,
    distanceInner: matte.distanceInner,
    distanceOuter: matte.distanceOuter,
  });
  if (matte.despill) data = suppressSpill(data, key);
  if (matte.componentPolicy === "largest") return keepLargestComponent(data, width, height);
  if (matte.componentPolicy === "all") return keepAll(data, width, height);
  return keepBySize(data, width, height, matte.minComponentPx ?? 0); // "temporal": size floor only
}
