// capture-markers — parsers for the stdout markers the Screenshot autoload prints, plus the notes
// its error codes carry. Extracted from run-capture.mjs for its line budget; re-exported there.
import { DRAW_TIMEOUT_NOTE } from "./capture-timeout.mjs";

const MARKER_RE = /\[SCREENSHOT\]\s+(saved|error)=(\S+)/;
const BURST_DONE_RE = /\[SCREENSHOT-BURST\]\s+done=(\d+)/;
// The node-rect dump the Screenshot autoload prints beside the PNG. It is what makes a rendered
// rect a MEASUREMENT: without it the comparison layer's `renderedFrom` has to be a path somebody
// typed, and a delta derived from a typed rect is not a delta. The marker is printed BEFORE the
// saved marker, so it is already in stdout by the time the capture settles.
const RECTS_RE = /\[SCREENSHOT-RECTS\]\s+saved=(\S+)\s+label=\S+\s+nodes=(\d+)/;

export const READY_TIMEOUT_NOTE =
  "--on-ready was requested but the game never called Screenshot.mark_ready() before the " +
  "timeout, so NO frame was captured. That is deliberate: capturing on a frame count here " +
  "would have produced a screenshot of the pre-forced state. Either call " +
  "Screenshot.mark_ready() once the state is built, or raise --ready-timeout.";

// The explanatory note an autoload error code carries (absent for codes that explain themselves).
const ERROR_NOTES = { ready_timeout: READY_TIMEOUT_NOTE, draw_timeout: DRAW_TIMEOUT_NOTE };
export const errorNote = (code) =>
  Object.hasOwn(ERROR_NOTES, code) ? { note: ERROR_NOTES[code] } : {};

// Parse accumulated stdout for the first [SCREENSHOT] marker line.
export function parseScreenshotMarker(text) {
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(MARKER_RE);
    if (!m) continue;
    if (m[1] === "saved") {
      return { found: true, status: "ok", pngPath: m[2] };
    }
    return { found: true, status: "error", error: m[2] };
  }
  return { found: false };
}

// A dump the autoload tried and could not write (autoloads/capture_rects.gd). Diagnostic: the shot
// itself still succeeds, and the runner reports the dump as absent with this code.
const RECTS_ERR_RE = /\[SCREENSHOT-RECTS\]\s+error=(\S+)/;

/** The node-rect dump line: `{ rectsPath, nodes }`, `{ rectsError }` when it failed, or null. */
export function parseRectsMarker(text) {
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(RECTS_RE);
    if (m) return { rectsPath: m[1], nodes: Number(m[2]) };
    const e = line.match(RECTS_ERR_RE);
    if (e) return { rectsError: e[1] };
  }
  return null;
}

// The window/canvas size line the autoload prints before each saved marker (B09), now ending in
// `label=<shot label>` so a size belongs to ONE PNG (a burst prints one per frame). A line that is
// absent OR malformed reads as null — a size is reported only when the game measured it.
//   label: the shot whose size is wanted (shotLabel(pngPath)); the scan stops at THAT shot's saved
//     marker and takes the last size line for it before that point. No label: up to the first save.
//   allowUnlabelled: an older installed screenshot.gd prints no label; such a line is unassociated,
//     so it counts only for a single shot (a burst passes false and gets null from an old autoload).
const SIZE_RE =
  /\[SCREENSHOT-SIZE\]\s+window=(\d+)x(\d+)\s+canvas=(\d+)x(\d+)\s+scale=(\d+(?:\.\d+)?)(?=\s|$)/;
const LABEL_RE = /\slabel=(\S+)/;

/** The label a saved PNG was written under: screenshots/<label>.png (null when there is no path). */
export function shotLabel(pngPath) {
  if (!pngPath) return null;
  return String(pngPath)
    .split(/[\\/]/)
    .pop()
    .replace(/\.png$/i, "");
}

function sizeFrom(line) {
  const m = line.match(SIZE_RE);
  if (!m) return null;
  const [ww, wh, cw, ch, scale] = m.slice(1).map(Number);
  if (scale <= 0) return null;
  return { window: { width: ww, height: wh }, canvas: { width: cw, height: ch }, scale };
}

export function parseSizeMarker(text, { label = null, allowUnlabelled = true } = {}) {
  let found = null;
  for (const line of String(text).split(/\r?\n/)) {
    const saved = line.match(MARKER_RE);
    if (saved?.[1] === "saved") {
      const own = line.match(LABEL_RE)?.[1] ?? shotLabel(saved[2]);
      if (label == null || own === label) break;
      continue;
    }
    if (!line.includes("[SCREENSHOT-SIZE]")) continue;
    const own = line.match(LABEL_RE)?.[1] ?? null;
    if (own === null ? !allowUnlabelled : label != null && own !== label) continue;
    found = sizeFrom(line); // a malformed line for this shot invalidates an earlier one
  }
  return found;
}

// Burst mode: collect EVERY saved frame + the burst-done marker. An error
// marker anywhere fails the burst (a partial frame set would lie to the
// motion verdict).
export function parseBurstOutput(text) {
  const pngPaths = [];
  let error = null;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(MARKER_RE);
    if (m) {
      if (m[1] === "saved") pngPaths.push(m[2]);
      else error = m[2];
    }
  }
  const done = text.match(BURST_DONE_RE);
  return { done: !!done, expected: done ? Number(done[1]) : null, pngPaths, error };
}

// Feature-check markers (autoloads/feature_markers.gd + the burst loop in screenshot.gd). Both are
// printed only under a capture flag. A line that does not match exactly is ignored: a missing event
// then FAILS the scenario (sequence-verdict), which is the honest reading of a malformed marker.
const EVENT_RE = /^\[FEATURE-EVENT\]\s+([A-Za-z0-9_.:-]{1,64})\s+(\d+)(?:\s+frame=(\d+))?\s*$/;
const FRAME_RE = /^\[SCREENSHOT-FRAME\]\s+label=(\S+)\s+frame=(\d+)\s+t_ms=(\d+)\s*$/;

/** `[FEATURE-EVENT] <name> <t_ms> [frame=<n>]` lines, in print order: [{ name, tMs, frame|null }]. */
export function parseFeatureEvents(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(EVENT_RE);
    if (m) out.push({ name: m[1], tMs: Number(m[2]), frame: m[3] != null ? Number(m[3]) : null });
  }
  return out;
}

/** `[SCREENSHOT-FRAME] label=<l> frame=<n> t_ms=<ms>` lines: [{ label, frame, tMs }]. */
export function parseBurstFrames(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(FRAME_RE);
    if (m) out.push({ label: m[1], frame: Number(m[2]), tMs: Number(m[3]) });
  }
  return out;
}
