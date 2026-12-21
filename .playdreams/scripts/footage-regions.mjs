// footage-regions — the pure region primitives the visual-analysis phase uses to
// turn a screen into COMPONENTS WITH BOUNDING BOXES, and to measure what each one
// does over time. footage-pixels.mjs owns frame-to-frame translation and crop;
// this owns the STRUCTURE MASK and the layout decomposition built on it.
//
// EVERYTHING HERE IS BUILT ON ONE IDEA: the high-pass mask. A game background is a
// smooth gradient with a vignette and an animated glow, so neither "differs from
// the background colour" nor "changed since last frame" isolates the UI — measured
// on the reference clip, a global-background ink mask marked 100% of the frame as
// drawn, and raw luma differencing made a pulsing score glow look like a metronome
// (which is how a phase meant to prove there is NO timer would have invented one).
// Comparing each pixel to a LOCAL mean removes every smooth thing — gradient,
// vignette, glow — and keeps exactly what a UI is made of: text, icons, panel
// borders, tiles. Occupancy and change are then measured on the MASK, so they are
// structural, not photometric.
//
// Pure and streaming-friendly: frames arrive one at a time and are discarded, so a
// 162-second clip is never resident. RAW VIDEO NEVER ENTERS AN AGENT CONTEXT —
// callers get numbers and boxes.
import { luma } from "./footage-pixels.mjs";

// The structure mask. `radius` is the local-mean window (a fraction of a UI
// element, several times a glyph stroke); `tol` is the contrast in luma units that
// counts as an edge. One summed-area table makes it O(pixels) regardless of radius.
export function highPassMask(frame, { radius = 10, tol = 16 } = {}) {
  const { width: W, height: H } = frame;
  const sat = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      sat[(y + 1) * (W + 1) + x + 1] =
        luma(frame.data, (y * W + x) * 4) +
        sat[y * (W + 1) + x + 1] +
        sat[(y + 1) * (W + 1) + x] -
        sat[y * (W + 1) + x];
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      // The window is SHRUNK to stay symmetric near an edge rather than clipped.
      // A clipped window on a gradient has its mean pulled toward the frame
      // interior, so every border pixel reads as an edge and the decomposition
      // inherits a one-ring frame around the whole screen; a symmetric window on a
      // linear ramp returns the centre value exactly, and stays silent.
      const r = Math.min(radius, x, W - 1 - x, y, H - 1 - y);
      const x0 = x - r;
      const y0 = y - r;
      const x1 = x + r;
      const y1 = y + r;
      const local =
        (sat[(y1 + 1) * (W + 1) + x1 + 1] -
          sat[y0 * (W + 1) + x1 + 1] -
          sat[(y1 + 1) * (W + 1) + x0] +
          sat[y0 * (W + 1) + x0]) /
        ((x1 - x0 + 1) * (y1 - y0 + 1));
      mask[y * W + x] = Math.abs(luma(frame.data, (y * W + x) * 4) - local) > tol ? 1 : 0;
    }
  return mask;
}

// Separable box morphology. `op` "max" dilates, "min" erodes.
export function morph(mask, width, height, { rx = 1, ry = 1, op = "max" } = {}) {
  const pick = op === "max" ? Math.max : Math.min;
  const tmp = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let v = mask[row + x];
      for (let k = -rx; k <= rx; k++)
        if (x + k >= 0 && x + k < width) v = pick(v, mask[row + x + k]);
      tmp[row + x] = v;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let v = tmp[y * width + x];
      for (let k = -ry; k <= ry; k++)
        if (y + k >= 0 && y + k < height) v = pick(v, tmp[(y + k) * width + x]);
      out[y * width + x] = v;
    }
  return out;
}

// Morphological CLOSE. Horizontal-dominant by default: it must fuse the glyphs of
// "975" into one readout WITHOUT bridging the 1-2 pixel vertical gap that separates
// the score row from the shelf below it — that gap is the layout.
export function closeMask(mask, width, height, { rx = 3, ry = 1 } = {}) {
  return morph(morph(mask, width, height, { rx, ry, op: "max" }), width, height, {
    rx,
    ry,
    op: "min",
  });
}

// PERSISTENCE + ACTIVITY, accumulated one mask at a time. Deriving a screen's
// structure from a SINGLE still is fragile — measured, it merged the score row into
// the shelf because that one frame happened to have no gap — so structure is taken
// over the whole screen: a pixel belongs to the layout if it is masked in most
// frames (persistent chrome) OR if it flips often (the play area and the readouts).
// Everything else — a tile that passed through once, a particle — is neither.
export function createStructureAccumulator(width, height) {
  const n = width * height;
  const presence = new Uint32Array(n);
  const flips = new Uint32Array(n);
  let prev = null;
  let count = 0;
  return {
    add(mask) {
      for (let p = 0; p < n; p++) {
        presence[p] += mask[p];
        if (prev && prev[p] !== mask[p]) flips[p]++;
      }
      prev = mask;
      count++;
    },
    // `persistFrac` of frames masked, or `activityFrac` of intervals flipped.
    finish({ persistFrac = 0.5, activityFrac = 0.12 } = {}) {
      const out = new Uint8Array(n);
      const pMin = persistFrac * count;
      const fMin = activityFrac * Math.max(1, count - 1);
      for (let p = 0; p < n; p++) out[p] = presence[p] >= pMin || flips[p] >= fMin ? 1 : 0;
      return { mask: out, count };
    },
  };
}

// ── XY-cut layout decomposition ──────────────────────────────────────────────
//
// Connected components cannot decompose a game screen: the board touches
// everything and one dilation swallows the HUD (measured — the first pass returned
// ONE full-frame component for a five-element HUD). A UI is not a blob field, it is
// a LAYOUT: bands separated by empty space, each band cut into cells. So structure
// comes from a recursive XY-cut, the document-layout algorithm, over the mask.
// Three rules keep it honest:
//   - the FIRST cut is on genuinely empty space, so the bands are real;
//   - a separator must be EMPTY AT BOTH ENDS of its region, so the hollow inside of
//     a panel — whose border occupies every row — is never mistaken for a gap;
//   - rows are cut before columns at EVERY level (not the classic alternation),
//     because a portrait game UI is a stack of rows whose column structure differs
//     per row; cutting columns first fuses a label in one row with a panel below.
export const XYCUT_DEFAULTS = {
  rootValleyFrac: 0.02, // the first cut: genuinely empty rows only
  valleyFrac: 0.2, // inside a band: a valley relative to that band's peak
  maxDensity: 0.9, // above this fill ratio a region is one object, not a container
  minRunFrac: 0.004, // a separator run must be this fraction of the axis
  minSizeFrac: 0.012, // and each resulting part this fraction of the axis
  edgeMarginFrac: 0.04, // "empty at both ends" tolerance
  maxDepth: 5,
  preferAxis: "y",
};

function profileOf(mask, width, r, axis) {
  const n = axis === "y" ? r.h : r.w;
  const out = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let c = 0;
    if (axis === "y") for (let x = r.x; x < r.x + r.w; x++) c += mask[(r.y + i) * width + x];
    else for (let y = r.y; y < r.y + r.h; y++) c += mask[y * width + r.x + i];
    out[i] = c;
  }
  return out;
}

export function maskCount(mask, width, box) {
  let n = 0;
  for (let y = box.y; y < box.y + box.h; y++)
    for (let x = box.x; x < box.x + box.w; x++) n += mask[y * width + x];
  return n;
}

// Tight bounding box of the mask inside `r`, or null when `r` holds nothing.
export function trimRegion(mask, width, r) {
  const rows = profileOf(mask, width, r, "y");
  const cols = profileOf(mask, width, r, "x");
  const first = (p) => p.findIndex((v) => v > 0);
  const last = (p) => {
    for (let i = p.length - 1; i >= 0; i--) if (p[i] > 0) return i;
    return -1;
  };
  const y0 = first(rows);
  const x0 = first(cols);
  if (y0 < 0 || x0 < 0) return null;
  return { x: r.x + x0, y: r.y + y0, w: last(cols) - x0 + 1, h: last(rows) - y0 + 1 };
}

function separators(mask, width, r, axis, cfg, depth) {
  const prof = profileOf(mask, width, r, axis);
  const thr = Math.floor((depth === 0 ? cfg.rootValleyFrac : cfg.valleyFrac) * Math.max(...prof));
  const across = axis === "y" ? r.w : r.h;
  const margin = Math.max(1, Math.round(across * cfg.edgeMarginFrac));
  const clearEnds = (i) => {
    for (let k = 0; k < margin; k++) {
      const a =
        axis === "y" ? mask[(r.y + i) * width + r.x + k] : mask[(r.y + k) * width + r.x + i];
      const b =
        axis === "y"
          ? mask[(r.y + i) * width + r.x + r.w - 1 - k]
          : mask[(r.y + r.h - 1 - k) * width + r.x + i];
      if (a || b) return false;
    }
    return true;
  };
  const minRun = Math.max(1, Math.round(prof.length * cfg.minRunFrac));
  const runs = [];
  let start = -1;
  for (let i = 0; i <= prof.length; i++) {
    if (i < prof.length && prof[i] <= thr && clearEnds(i)) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      if (i - start >= minRun && start > 0 && i < prof.length) runs.push([start, i - 1]);
      start = -1;
    }
  }
  return runs;
}

// Recursive XY-cut. Returns tight boxes with filled area and density, largest first.
export function xyCut(mask, width, height, opts = {}) {
  const cfg = { ...XYCUT_DEFAULTS, ...opts };
  const minSize = (n) => Math.max(3, Math.round(n * cfg.minSizeFrac));
  const out = [];
  const rec = (region, depth) => {
    const r = trimRegion(mask, width, region);
    if (!r || r.w < 3 || r.h < 3) return;
    const area = maskCount(mask, width, r);
    const density = area / (r.w * r.h);
    if (depth < cfg.maxDepth && density <= cfg.maxDensity)
      for (const ax of [cfg.preferAxis, cfg.preferAxis === "y" ? "x" : "y"]) {
        const runs = separators(mask, width, r, ax, cfg, depth);
        if (!runs.length) continue;
        const len = ax === "y" ? r.h : r.w;
        const cuts = [-1];
        for (const [a, b] of runs) cuts.push(a, b);
        cuts.push(len);
        const parts = [];
        for (let i = 0; i < cuts.length - 1; i += 2) {
          const from = cuts[i] + 1;
          const to = cuts[i + 1] - 1;
          if (to - from + 1 < minSize(len)) continue;
          parts.push(
            ax === "y"
              ? { x: r.x, y: r.y + from, w: r.w, h: to - from + 1 }
              : { x: r.x + from, y: r.y, w: to - from + 1, h: r.h },
          );
        }
        if (parts.length > 1) {
          for (const p of parts) rec(p, depth + 1);
          return;
        }
      }
    out.push({ ...r, area, density: Number(density.toFixed(3)) });
  };
  rec({ x: 0, y: 0, w: width, h: height }, 0);
  return out.sort((a, b) => b.area - a.area);
}

// ── per-box measurements over time ───────────────────────────────────────────

// Normalized 0..1 box. THE OUTPUT COORDINATE SPACE for the whole phase: a screen
// recording's absolute device pixels are not recoverable, so a layout claim is only
// meaningful as a fraction of the capture.
export function normalizeBox(box, width, height) {
  const r = (v) => Number(v.toFixed(4));
  return { x: r(box.x / width), y: r(box.y / height), w: r(box.w / width), h: r(box.h / height) };
}

export function scaleBox(box, factor) {
  return {
    x: Math.round(box.x * factor),
    y: Math.round(box.y * factor),
    w: Math.round(box.w * factor),
    h: Math.round(box.h * factor),
  };
}

// STRUCTURAL change between two frames' masks inside a box, as a percentage of the
// box's pixels. Zero for a brightness pulse, large for a digit flip or a tile
// arriving — which is the whole reason the series is taken on masks.
export function maskDiff(a, b, width, box) {
  let n = 0;
  for (let y = box.y; y < box.y + box.h; y++)
    for (let x = box.x; x < box.x + box.w; x++) {
      const i = y * width + x;
      if (a[i] !== b[i]) n++;
    }
  return Number(((100 * n) / Math.max(1, box.w * box.h)).toFixed(3));
}

export function boxMeanLuma(frame, box) {
  let sum = 0;
  let n = 0;
  for (let y = box.y; y < box.y + box.h && y < frame.height; y++)
    for (let x = box.x; x < box.x + box.w && x < frame.width; x++) {
      sum += luma(frame.data, (y * frame.width + x) * 4);
      n++;
    }
  return n ? sum / n : 0;
}

// Per-column mask counts inside a box — the profile slot counting reads.
export function maskColumnProfile(mask, width, box) {
  const out = new Uint32Array(box.w);
  for (let x = 0; x < box.w; x++) {
    let n = 0;
    for (let y = box.y; y < box.y + box.h; y++) n += mask[y * width + box.x + x];
    out[x] = n;
  }
  return out;
}

// Runs of columns above `threshold`, at least `minRun` wide, tolerating gaps of up
// to `bridge` columns inside a run (a tile face has internal gaps; a slot boundary
// does not). The run COUNT is a countable component's count.
export function profileRuns(profile, { threshold = 1, minRun = 2, bridge = 0 } = {}) {
  const runs = [];
  let start = -1;
  let gap = 0;
  for (let i = 0; i < profile.length; i++) {
    if (profile[i] >= threshold) {
      if (start < 0) start = i;
      gap = 0;
    } else if (start >= 0) {
      gap++;
      if (gap > bridge) {
        if (i - gap - start + 1 >= minRun) runs.push({ start, end: i - gap });
        start = -1;
        gap = 0;
      }
    }
  }
  if (start >= 0 && profile.length - gap - start >= minRun)
    runs.push({ start, end: profile.length - gap - 1 });
  return runs;
}

// The most common run width above a floor — the ITEM width of a countable
// component, discovered from the footage rather than assumed. Runs narrower than
// `minFrac` of the box are glow and particles, not items.
export function modalItemWidth(runWidths, boxWidth, { minFrac = 0.1 } = {}) {
  const hist = new Map();
  for (const w of runWidths) if (w >= boxWidth * minFrac) hist.set(w, (hist.get(w) ?? 0) + 1);
  let best = null;
  for (const [w, n] of [...hist].sort((a, b) => a[0] - b[0]))
    if (!best || n > best[1]) best = [w, n];
  return best ? best[0] : null;
}

// Pixelwise OR of two masks of the same shape.
export function unionMask(a, b) {
  const out = new Uint8Array(a.length);
  for (let p = 0; p < a.length; p++) out[p] = a[p] || b[p] ? 1 : 0;
  return out;
}

// Per-column FILL profile inside a box, against the box's OWN modal luma. Slot
// counting cannot use the high-pass mask: that mask is an EDGE map, so a tile's
// flat interior is empty in it and a whole tray reads as one wide run (measured —
// it returned "1 item, 122px wide" for a four-slot shelf). A local fill threshold
// is the right instrument here, and taking the background level from inside the box
// keeps it independent of the rest of the screen.
export function boxColumnFillProfile(frame, box, { tol = 22, bins = 32 } = {}) {
  const hist = new Uint32Array(bins);
  for (let y = box.y; y < box.y + box.h; y++)
    for (let x = box.x; x < box.x + box.w; x++)
      hist[Math.min(bins - 1, (luma(frame.data, (y * frame.width + x) * 4) / 256) * bins) | 0]++;
  let mode = 0;
  for (let b = 1; b < bins; b++) if (hist[b] > hist[mode]) mode = b;
  const bg = ((mode + 0.5) * 256) / bins;
  const out = new Uint32Array(box.w);
  for (let x = 0; x < box.w; x++) {
    let n = 0;
    for (let y = box.y; y < box.y + box.h; y++)
      if (Math.abs(luma(frame.data, (y * frame.width + box.x + x) * 4) - bg) > tol) n++;
    out[x] = n;
  }
  return out;
}
