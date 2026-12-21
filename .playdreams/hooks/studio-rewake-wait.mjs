// The studio-rewake waiter's timing (hooks/studio-rewake.mjs): how long it waits after a turn, how
// often it polls, and when it gives up because Claude Code or the studio host is gone.
// The cap is `studio.wakeHours` (config.mjs wakeHours: default 8 h, clamped 0.15-12 h). Probe
// 2026-11-22 (Claude Code 2.1.330, Windows): an async Stop hook registered with timeout 43260 still
// woke an idle session after 674 s, above the old 600 s ceiling. The registered hook `timeout` is
// the clamp maximum plus 60 s (HOOK_TIMEOUT_S), so no config value outlives it.
// Polling, never fs.watch (unreliable on network drives and some macOS setups).
import { WAKE_HOURS, wakeHours } from "../scripts/playdreams-mcp/config.mjs";

export const HOUR_MS = 3_600_000;
/** The registered hook timeout in seconds: the longest cap plus a minute. */
export const HOOK_TIMEOUT_S = WAKE_HOURS.max * 3600 + 60;
export const FAST_MS = 500; // the first 10 min after a turn: replies are quick then
export const SLOW_MS = 2_000;
export const FAST_FOR_MS = 600_000;
export const LIVENESS_MS = 10_000;

/** The wait cap in ms from the project config. */
export const capMsOf = (config) => Math.round(wakeHours(config) * HOUR_MS);

/** The poll interval `elapsed` ms into the wait. */
export const intervalAt = (elapsed) => (elapsed < FAST_FOR_MS ? FAST_MS : SLOW_MS);
