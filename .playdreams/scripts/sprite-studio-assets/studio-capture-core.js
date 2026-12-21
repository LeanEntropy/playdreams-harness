// The pure half of the studio's page-composed captures (Phase 3): the strip layout art_test_play
// composes, the clip of a capture region to the viewport, and the frame-timing statistics. Browser-
// safe (no DOM, no Node built-ins), so the page and the host (which recomputes the timing verdict
// from the raw intervals rather than trusting the page's) share one definition.

export const STRIP_CELL = 128; // the longest side of one strip cell, px
export const STRIP_MAX_WIDTH = 2048;
export const MAX_STRIP_FRAMES = 64;
export const PLAY_LOOPS = 3;
export const TIMING_TOLERANCE = 0.1; // measured fps within 10% of the target
export const DROP_FACTOR = 1.5; // an interval this many target periods long is a dropped frame
export const DROP_MAX = 0.1; // at most 10% of intervals dropped

// What a tab capture's DOM clone never carries: scripts, external sheets and the chat panel are
// removed; every secret node (the Keys page marks value text, masks, paths, candidates and inputs
// data-pd-secret; a password input anywhere) is BLANKED in place: its text becomes a fixed
// placeholder, an input loses its value, every attribute but layout ones goes, the layout stays.
export const CAPTURE_REMOVE = "script, link[rel=stylesheet], .sc-panel";
export const CAPTURE_BLANK = '[data-pd-secret], input[type="password"]';
export const CAPTURE_STRIP = `${CAPTURE_REMOVE}, ${CAPTURE_BLANK}`;
export const BLANK_TEXT = "••••";
const KEEP_ATTRS = new Set(["class", "style", "id", "type", "data-pd-secret"]);

/** Remove and blank the CAPTURE_STRIP nodes of a cloned document (anything with querySelectorAll). */
export function scrubClone(clone) {
  for (const n of clone.querySelectorAll(CAPTURE_REMOVE)) n.remove();
  for (const n of clone.querySelectorAll(CAPTURE_BLANK)) {
    for (const { name } of [...n.attributes]) if (!KEEP_ATTRS.has(name)) n.removeAttribute(name);
    const tag = String(n.tagName).toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") n.value = "";
    if (tag !== "INPUT") n.textContent = BLANK_TEXT;
  }
  return clone;
}

/** Cells for `n` frames of w x h: { cols, rows, cellW, cellH, width, height }, aspect kept. */
export function stripLayout(n, w, h, { cell = STRIP_CELL, maxWidth = STRIP_MAX_WIDTH } = {}) {
  const k = Math.max(1, Math.min(n, MAX_STRIP_FRAMES));
  const scale = Math.min(1, cell / Math.max(1, w, h));
  const cellW = Math.max(1, Math.round(w * scale));
  const cellH = Math.max(1, Math.round(h * scale));
  const cols = Math.max(1, Math.min(k, Math.floor(maxWidth / cellW)));
  const rows = Math.ceil(k / cols);
  return { cols, rows, cellW, cellH, width: cols * cellW, height: rows * cellH };
}

/** The part of `rect` ({ x, y, w, h }, CSS px) inside a vw x vh viewport, or null when none is. */
export function clipToViewport(rect, vw, vh) {
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  const w = Math.min(vw, rect.x + rect.w) - x;
  const h = Math.min(vh, rect.y + rect.h) - y;
  return w >= 1 && h >= 1 ? { x, y, w, h } : null;
}

/**
 * Frame timing of a playback: `intervals` are the ms between consecutive frame changes the page
 * painted, `fps` the target. → { count, targetMs, meanMs, maxMs, measuredFps, dropped, onTarget }.
 */
export function timingStats(intervals, fps) {
  const xs = (Array.isArray(intervals) ? intervals : []).filter((v) => Number.isFinite(v) && v >= 0);
  const targetMs = fps > 0 ? 1000 / fps : 0;
  if (!xs.length || !targetMs)
    return { count: 0, targetMs, meanMs: null, maxMs: null, measuredFps: null, dropped: 0, onTarget: false };
  const meanMs = xs.reduce((a, b) => a + b, 0) / xs.length;
  const maxMs = Math.max(...xs);
  const dropped = xs.filter((v) => v > targetMs * DROP_FACTOR).length;
  const measuredFps = meanMs > 0 ? 1000 / meanMs : null;
  const onTarget =
    measuredFps !== null &&
    Math.abs(measuredFps - fps) <= fps * TIMING_TOLERANCE &&
    dropped <= xs.length * DROP_MAX;
  return { count: xs.length, targetMs, meanMs, maxMs, measuredFps, dropped, onTarget };
}
