// Screenshot retention in the Settings tools (owner request 2026-12-16). studio_settings_get shows
// `screenshots` (lib/screenshot-retention.mjs describe: effective, configured, source, envVar,
// envOverride); studio_settings_set takes the key `screenshots.retention`, alone in its call, with
// `value`: a whole number from the minimum up, "off" / "0" (keep every capture) or "" (back to the
// default 200). It applies at once, like Ignored folders; PLAYDREAMS_SCREENSHOT_RETENTION in the env
// still wins, and the view says so.
import {
  describeScreenshotRetention,
  RETENTION_CONFIG_KEY,
  setScreenshotRetention,
} from "../lib/screenshot-retention.mjs";

export const SHOTS_KEY = RETENTION_CONFIG_KEY;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const OTHER_FIELDS = ["usd", "off", "add", "remove", "reset"];

/** studio_settings_get's `screenshots` part. */
export const shotsView = (home, osEnv) => describeScreenshotRetention(home, { osEnv });

/** The retention value the change list asks for, or undefined when it does not name the key. */
export function shotsChange(changes) {
  const c = (changes ?? []).find((x) => x?.key === SHOTS_KEY);
  if (!c) return undefined;
  if (c.value === undefined || OTHER_FIELDS.some((k) => c[k] !== undefined) || changes.length > 1)
    throw fail(
      400,
      "BAD_ARGS",
      `${SHOTS_KEY}, alone in its call, takes value (a number, "off", or "" for the default)`,
    );
  return c.value;
}

/**
 * Writes it (a bad value: 400 BAD_VALUE, nothing written) and answers as studio_settings_set does.
 * `view(deps)` is the Settings view the answer carries.
 */
export function applyShots(home, changes, deps, view) {
  const value = shotsChange(changes);
  const osEnv = deps?.envSnapshot ?? deps?.env ?? process.env;
  const v = setScreenshotRetention(home, value === "" ? null : value, { osEnv });
  return {
    ok: true,
    applied: { [SHOTS_KEY]: v.configured },
    requested: null,
    settings: view(deps),
  };
}
