// Re-sampling a clip state (plan 2026-11-20 §6.6, S8). Pure. remapSelection moves a selection from
// one extraction rate to another by time: each selected clean frame n (time (n - 1) / fromFps) goes
// to the nearest frame at the new rate; a frame with no frame at its time is listed in `unmapped`
// with its position and time, never dropped silently, and events move with their frames.
// nativeSampling is the rate a clip opens at: its own, capped at 60 fps, and whether its frame count
// at that rate passes the 1024-frame selection cap (the editor then asks for in/out or a lower rate).
import { FPS_MAX, MAX_FRAMES } from "./sprite-studio-selection.mjs";

const round3 = (n) => Math.round(n * 1000) / 1000;
const pos = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * remapSelection({ frames, durationsMs?, events? }, { fromFps, toFps, toCount, timeOf? }) →
 * { frames, durationsMs?, events, unmapped: [{ pos, frame, timeSec }], lostEvents }. `timeOf(n)`
 * gives a frame's clip time when frame numbers are not clip order (null = unknown: unmapped).
 */
export function remapSelection(sel, { fromFps, toFps, toCount, timeOf = null }) {
  const frames = [];
  const durations = [];
  const moved = new Map();
  const unmapped = [];
  sel.frames.forEach((n, i) => {
    const t = timeOf ? timeOf(n) : (n - 1) / fromFps;
    const m = Number.isFinite(t) ? Math.round(t * toFps) + 1 : 0;
    if (m < 1 || m > toCount) {
      unmapped.push({ pos: i, frame: n, timeSec: Number.isFinite(t) ? round3(t) : null });
      return;
    }
    moved.set(i, frames.length);
    frames.push(m);
    if (Array.isArray(sel.durationsMs)) durations.push(sel.durationsMs[i]);
  });
  const events = [];
  const lostEvents = [];
  for (const e of sel.events ?? [])
    if (moved.has(e.pos)) events.push({ name: e.name, pos: moved.get(e.pos) });
    else lostEvents.push(e);
  return {
    frames,
    ...(Array.isArray(sel.durationsMs) ? { durationsMs: durations } : {}),
    events,
    unmapped,
    lostEvents,
  };
}

/**
 * nativeSampling({ fps, frameCount, durationSec }) → { fps, frames, overLong, inSec, outSec }:
 * the clip's own rate capped at 60, its frame count at that rate, and — when that passes 1024 —
 * the in/out of its first 1024 frames to prefill the in-page modal.
 */
export function nativeSampling({ fps, frameCount, durationSec } = {}) {
  if (!pos(fps)) return { fps: null, frames: null, overLong: false, inSec: 0, outSec: null };
  const rate = Math.min(FPS_MAX, fps);
  const frames = pos(durationSec)
    ? Math.round(durationSec * rate)
    : pos(frameCount)
      ? Math.round((frameCount * rate) / fps)
      : null;
  const overLong = frames !== null && frames > MAX_FRAMES;
  return {
    fps: rate,
    frames,
    overLong,
    inSec: 0,
    outSec: overLong ? round3((MAX_FRAMES - 1) / rate) : null,
  };
}
