// capture-timeout — the runner-side budget for one Godot capture (I078/I056/I066/I234/I080),
// extracted from run-capture.mjs for the 300-line cap.
//
// The runner used to give every capture a flat 45 s. A capture that legitimately waits longer —
// `--on-ready --ready-timeout 60`, or `--after-seconds 40` — was killed by the RUNNER before the
// game's own deadline could fire, so the caller saw a bare "timeout" instead of the precise
// `ready_timeout` marker. The budget is now derived from the waits the capture asked for:
//   timeoutMs = readyTimeout + afterSeconds + the limit for one start of the game (lib/time-limits.mjs)
// That limit covers boot, import and the autoload's own draw deadline (capture_flow.gd).
// `--timeout-ms` overrides the derivation outright.

import { timeLimits } from "./time-limits.mjs";

export const CAPTURE_TIMEOUT_MARGIN_MS = timeLimits().startMs;
// The Screenshot autoload's own default for `--capture-ready-timeout` (screenshot.gd).
export const GODOT_DEFAULT_READY_TIMEOUT_S = 20;

const secs = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

// Pure: the capture budget in ms. `override` (a positive integer from --timeout-ms) always wins.
// A readiness wait counts whenever the game will honour one: an explicit readyTimeout, or the
// autoload's 20 s default when onReady is set without one.
export function captureTimeoutMs({ onReady, readyTimeout, afterSeconds, override } = {}) {
  if (Number.isInteger(override) && override > 0) return override;
  const ready =
    readyTimeout != null ? secs(readyTimeout) : onReady ? GODOT_DEFAULT_READY_TIMEOUT_S : 0;
  const waitedMs = (ready + secs(afterSeconds)) * 1000;
  return Math.ceil(waitedMs + CAPTURE_TIMEOUT_MARGIN_MS);
}

// After the success marker the runner waits this long for the game to exit on its own (the autoload
// quits right after saving), so stdout is drained to the end; past it the child tree is killed.
export const CAPTURE_DRAIN_GRACE_MS = 3000;

export const DRAW_TIMEOUT_NOTE =
  "The game reached its capture point but the renderer never produced a frame before the " +
  "autoload's draw deadline (error=draw_timeout), even with a forced draw, so NO frame was " +
  "captured. The usual cause is a window the OS has stopped compositing (macOS occlusion / App " +
  "Nap, a minimized window, a locked screen, a session with no display). Keep the capture window " +
  "unobscured, or run on a box with an active display.";
