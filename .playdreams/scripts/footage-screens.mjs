// footage-screens — the SCREEN AND POPUP INVENTORY half of the visual-analysis
// phase. Before anything asks "what template is this", the phase asks "how many
// distinct screen states does this game actually have, and what does each look
// like" — gameplay, menus, results, overlays, popups.
//
// HOW A POPUP IS FOUND, AND WHY NOT THE OBVIOUS WAY. The obvious way — cut on
// ffmpeg scene scores, cluster the pieces — over-segments catastrophically on real
// gameplay: every cleared tile pair is a small cut, the board empties over a level
// so early and late gameplay no longer resemble each other, and a per-level theme
// change makes a global "what does this game look like" reference wrong for a third
// of the clip. Measured on the reference clip it produced 37 "screens" for a game
// that has three.
//
// What actually separates a popup from gameplay is that A POPUP IS A LOCAL
// DEVIATION. Against a ROLLING median of the last/next ~10 seconds, gameplay is
// nearly zero (the chrome holds still, the board moves in a few cells) and an
// overlay is enormous (most cells move at once). Taking a LOW QUANTILE across cells
// of the per-cell deviation makes the statistic ignore the board by construction —
// no hand-picked HUD region, no tuning per game. A theme change drifts the rolling
// median along with it and correctly does NOT read as a new screen.
//
// Everything here is pure; the ffmpeg calls live in the orchestrator.
import { luma } from "./footage-pixels.mjs";
import { candidateSpans } from "./footage-spans.mjs";

export const SIGNATURE_GRID = { gx: 8, gy: 16 }; // portrait-biased; ~1 cell per 6% of height
export const SCREEN_DEFAULTS = {
  rollWindowS: 10, // half-width of the rolling-median reference
  cellQuantile: 0.4, // across-cell quantile of the deviation (must sit below the play area's share)
  deviationTol: 12, // luma units of local deviation that mean "this is not the base screen"
  bridgeFrames: 2, // gaps this short inside a deviation run are part of the run
  minRunS: 0.6, // a deviation shorter than this is a flicker, not a screen
  sceneThreshold: 0.3, // ffmpeg cut score used only to SPLIT deviation runs
  stepTol: 14, // signature step used only to SPLIT deviation runs
  minSegmentS: 0.6,
  clusterTol: 10, // signature distance below which two deviation segments are one screen
  minScreenS: 0.8, // total time a screen must hold to be reported rather than flagged transient
};

// Coarse mean-luma grid. Small on purpose: insensitive to one tile moving,
// sensitive to a panel appearing.
export function signature(frame, { gx, gy } = SIGNATURE_GRID) {
  const out = new Float32Array(gx * gy);
  for (let cy = 0; cy < gy; cy++) {
    const y0 = Math.floor((cy * frame.height) / gy);
    const y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * frame.height) / gy));
    for (let cx = 0; cx < gx; cx++) {
      const x0 = Math.floor((cx * frame.width) / gx);
      const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * frame.width) / gx));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          sum += luma(frame.data, (y * frame.width + x) * 4);
          n++;
        }
      out[cy * gx + cx] = sum / n;
    }
  }
  return out;
}

export function signatureDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

export function meanSignature(sigs) {
  const out = new Float32Array(sigs[0].length);
  for (const s of sigs) for (let i = 0; i < s.length; i++) out[i] += s[i] / sigs.length;
  return out;
}

export function quantile(values, p) {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.max(0, Math.min(s.length - 1, Math.floor(p * (s.length - 1))))];
}

// Per-frame deviation from its own temporal neighbourhood. See the header: the
// rolling median is the "what does this game normally look like RIGHT NOW"
// reference, and the across-cell quantile is what makes the play area irrelevant.
export function localDeviation(sigs, { fps, rollWindowS, cellQuantile } = SCREEN_DEFAULTS) {
  const w = Math.max(1, Math.round(rollWindowS * fps));
  const n = sigs[0]?.length ?? 0;
  const out = [];
  const col = [];
  for (let i = 0; i < sigs.length; i++) {
    const lo = Math.max(0, i - w);
    const hi = Math.min(sigs.length - 1, i + w);
    const diffs = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      col.length = 0;
      for (let j = lo; j <= hi; j++) col.push(sigs[j][k]);
      diffs[k] = Math.abs(sigs[i][k] - quantile(col, 0.5));
    }
    out.push(quantile(diffs, cellQuantile));
  }
  return out;
}

// Contiguous runs above the deviation tolerance. `bridgeFrames` keeps a popup that
// dips for one frame (a fade, a confetti gap) as ONE run instead of three.
export function deviationRuns(dev, opts = {}) {
  const cfg = { ...SCREEN_DEFAULTS, ...opts };
  const runs = [];
  let start = -1;
  let gap = 0;
  let lastHigh = -1;
  for (let i = 0; i < dev.length; i++) {
    if (dev[i] > cfg.deviationTol) {
      if (start < 0) start = i;
      gap = 0;
      lastHigh = i;
    } else if (start >= 0 && ++gap > cfg.bridgeFrames) {
      runs.push([start, lastHigh]);
      start = -1;
      gap = 0;
    }
  }
  // A run that reaches the end closes at its last HIGH frame, never at the clip's
  // last frame: padding it with its own trailing bridge-gap is how a one-frame
  // flicker at the end grows into a reportable screen.
  if (start >= 0) runs.push([start, lastHigh]);
  return runs
    .filter(([a, b]) => (b - a + 1) / cfg.fps >= cfg.minRunS)
    .map(([a, b]) => ({ from: a, to: b, startS: a / cfg.fps, endS: (b + 1) / cfg.fps }));
}

// Boundary candidates from the signature series, on the same 0..1 strength scale a
// scene-cut score uses so both lists merge as equals.
export function signatureBoundaries(sigs, { fps, stepTol = SCREEN_DEFAULTS.stepTol } = {}) {
  const out = [];
  for (let i = 1; i < sigs.length; i++) {
    const d = signatureDistance(sigs[i - 1], sigs[i]);
    if (d >= stepTol)
      out.push({ atS: i / fps, strength: Math.min(1, d / (stepTol * 4)), kind: "signature-step" });
  }
  return out;
}

// Cut a frame range into segments using the shared candidateSpans() rules, so span
// merging and ambiguity live in exactly one place in this lane.
export function segmentFrames({ sigs, fps, durationS, boundaries = [], only = null, opts = {} }) {
  const cfg = { ...SCREEN_DEFAULTS, ...opts };
  const all = [...boundaries, ...signatureBoundaries(sigs, { fps, stepTol: cfg.stepTol })];
  const { spans } = candidateSpans({
    durationS,
    boundaries: all,
    minSpanS: cfg.minSegmentS,
    ambiguousBelow: 0,
  });
  const allow = only ? new Set(only) : null;
  return spans
    .map((s) => {
      const frames = [];
      const hi = Math.min(sigs.length - 1, Math.floor(s.endS * fps) - 1);
      for (let i = Math.max(0, Math.ceil(s.startS * fps)); i <= hi; i++)
        if (!allow || allow.has(i)) frames.push(i);
      return { ...s, frames };
    })
    .filter((s) => s.frames.length > 0)
    .map((s) => ({ ...s, sig: meanSignature(s.frames.map((i) => sigs[i])) }));
}

// Group segments by signature proximity (single-link against each cluster's running
// mean). A segment that matches nothing opens a new screen — the inventory never
// forces a frame into a screen it does not resemble.
export function clusterScreens(segments, opts = {}) {
  const cfg = { ...SCREEN_DEFAULTS, ...opts };
  const clusters = [];
  for (const seg of segments) {
    let best = null;
    let bestD = Infinity;
    for (const c of clusters) {
      const d = signatureDistance(c.sig, seg.sig);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best && bestD <= cfg.clusterTol) {
      best.segments.push(seg);
      best.sig = meanSignature(best.segments.map((s) => s.sig));
    } else clusters.push({ segments: [seg], sig: seg.sig });
  }
  return clusters.map((c) => makeScreen(c.segments, c.sig));
}

function makeScreen(segments, sig, extra = {}) {
  const frames = [...new Set(segments.flatMap((s) => s.frames))].sort((a, b) => a - b);
  return {
    occurrences: segments.map((s) => ({
      startS: Number(s.startS.toFixed(2)),
      endS: Number(s.endS.toFixed(2)),
    })),
    totalS: Number(segments.reduce((a, s) => a + (s.endS - s.startS), 0).toFixed(2)),
    frames,
    frameCount: frames.length,
    sig,
    ...extra,
  };
}

// THE INVENTORY. The base screen is whatever the clip mostly IS — defined by the
// absence of local deviation, not by looking like anything in particular — and every
// deviation run is split and clustered into the popups/overlays layered over it.
export function buildScreens({ sigs, fps, durationS, sceneCuts = [], opts = {} }) {
  const cfg = { ...SCREEN_DEFAULTS, ...opts, fps };
  const dev = localDeviation(sigs, cfg);
  const runs = deviationRuns(dev, cfg);
  const inRun = new Set();
  for (const r of runs) for (let i = r.from; i <= r.to; i++) inRun.add(i);
  const baseFrames = [];
  for (let i = 0; i < sigs.length; i++) if (!inRun.has(i)) baseFrames.push(i);
  const baseSegments = contiguous(baseFrames).map(([a, b]) => ({
    startS: a / fps,
    endS: (b + 1) / fps,
    frames: rangeOf(a, b),
  }));
  const base = baseFrames.length
    ? [makeScreen(baseSegments, meanSignature(baseFrames.map((i) => sigs[i])), { isBase: true })]
    : [];
  const overlays = clusterScreens(
    segmentFrames({ sigs, fps, durationS, boundaries: sceneCuts, only: [...inRun], opts: cfg }),
    cfg,
  );
  const all = [...base, ...overlays.sort((a, b) => b.totalS - a.totalS)].map((s, i) => ({
    ...s,
    id: `screen-${String(i + 1).padStart(2, "0")}`,
  }));
  return {
    screens: all.filter((s) => s.isBase || s.totalS >= cfg.minScreenS),
    transient: all.filter((s) => !s.isBase && s.totalS < cfg.minScreenS),
    deviation: { runs: runs.length, tol: cfg.deviationTol },
  };
}

const rangeOf = (a, b) => {
  const out = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
};

function contiguous(indices) {
  const out = [];
  for (const i of indices) {
    const last = out[out.length - 1];
    if (last && i === last[1] + 1) last[1] = i;
    else out.push([i, i]);
  }
  return out;
}

// The representative still: the frame closest to the mean of the screen's LONGEST
// occurrence, not of the whole screen. A base screen that spans several levels has
// a mean nobody ever saw — averaging three board layouts picks a frame that
// resembles none of them, and the layout decomposition inherits the mess.
// Deterministic: ties break toward the earlier frame.
export function representativeFrame(screen, sigs, fps = null) {
  const longest = [...screen.occurrences].sort(
    (a, b) => b.endS - b.startS - (a.endS - a.startS),
  )[0];
  const pool =
    longest && fps
      ? screen.frames.filter((i) => i / fps >= longest.startS && i / fps < longest.endS)
      : screen.frames;
  const frames = pool.length ? pool : screen.frames;
  const ref = meanSignature(frames.map((i) => sigs[i]));
  let best = frames[0];
  let bestD = Infinity;
  for (const i of frames) {
    const d = signatureDistance(ref, sigs[i]);
    if (d < bestD - 1e-9) {
      bestD = d;
      best = i;
    }
  }
  return { frame: best, distance: Number(bestD.toFixed(3)), fromOccurrence: longest ?? null };
}

// A screen's ROLE, from evidence available before any component analysis. The base
// screen is the state the clip mostly IS; everything else is layered over it, and
// what is NOT separable stays `unknown` rather than acquiring a flattering name.
export function screenRole(screen, { durationS }) {
  const share = screen.totalS / durationS;
  if (screen.isBase)
    return {
      role: "gameplay",
      why: `the clip's base state — ${(share * 100).toFixed(0)}% of it, with no local deviation from its own neighbourhood`,
    };
  if (screen.occurrences.length > 1)
    return {
      role: "popup",
      why: `deviates from the base screen and recurs ${screen.occurrences.length}x`,
    };
  return { role: "overlay", why: `deviates from the base screen once, for ${screen.totalS}s` };
}

// ffmpeg argv for one full-resolution still at `atS`, optionally cropped to the
// measured letterbox box (in FULL-RES pixels) so the still and the normalized boxes
// describe the same rectangle. `-ss` before `-i` seeks by keyframe and is fast; a
// still is an artefact for a human to look at, never a measurement surface.
export function stillArgs({ video, atS, out, crop = null }) {
  const args = ["-y", "-ss", String(atS), "-i", video, "-frames:v", "1", "-q:v", "2"];
  if (crop) args.push("-vf", `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`);
  return [...args, out];
}
