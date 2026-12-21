// THE screenshot-retention setting (owner request 2026-12-16): how many captures a runner keeps in
// its own output folder before it deletes the oldest. One value for every runner that keeps the
// newest N (today run-web-capture.mjs through lib/web-adapter.mjs pruneCaptures).
//
// PRECEDENCE, highest first:
//   1. PLAYDREAMS_SCREENSHOT_RETENTION, through the ordinary env resolver (env-layers.mjs): the
//      project's .env / .env.local, the main checkout's pair, the publisher file, the OS env.
//      (PLAYDREAMS_WEB_CAPTURE_KEEP, its one-day-old predecessor, is read as an alias below it.)
//   2. `screenshots.retention` in .playdreams/config.json: the Art Studio Settings page and
//      studio_settings_set write it.
//   3. The default, 200.
// The env wins so a machine-wide or per-checkout value is never silently overridden; the Settings
// page shows when it does, and names the key to remove.
//
// VALUES: a whole number from MIN_RETENTION up keeps that many; 0 or "off" (also "all") keeps
// everything. A bad value (junk, a fraction, below the minimum) warns once and falls back to the
// default; nothing here throws for a bad value or a missing / broken file.
//
//   parseRetention(raw) -> { ok: true, keep } | { ok: false, reason }                  (pure)
//   resolveRetention({ env, config }) -> { keep, source, envVar, configured, warning } (pure)
//   screenshotRetention(root, { osEnv, warn }) -> keep                                 (reads files)
//   describeScreenshotRetention(root, { osEnv }) -> the Settings page's view
//   setScreenshotRetention(root, value | null) -> the view after the write (null clears)
import { readRaw, writeConfig } from "../art-ignored-folders.mjs";
import { CONFIG_REL, withBudgetLock } from "../budget-settings.mjs";
import { resolveEnv } from "./env-layers.mjs";

export const RETENTION_ENV = "PLAYDREAMS_SCREENSHOT_RETENTION";
export const LEGACY_RETENTION_ENV = "PLAYDREAMS_WEB_CAPTURE_KEEP";
export const RETENTION_CONFIG_KEY = "screenshots.retention";
export const DEFAULT_RETENTION = 200;
export const MIN_RETENTION = 10;
export const MAX_RETENTION = 1_000_000;

const KEEP_ALL = /^(0|off|all)$/i;
const blank = (v) => v === undefined || v === null || String(v).trim() === "";
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

export function parseRetention(raw) {
  if (blank(raw)) return { ok: false, reason: "empty" };
  const s = String(raw).trim();
  if (KEEP_ALL.test(s)) return { ok: true, keep: 0 };
  if (!/^\d+$/.test(s))
    return { ok: false, reason: `"${s.slice(0, 32)}" is not a whole number or off` };
  const n = Number(s);
  if (n < MIN_RETENTION)
    return { ok: false, reason: `${n} is below the minimum of ${MIN_RETENTION}` };
  if (n > MAX_RETENTION)
    return { ok: false, reason: `${n} is above the maximum of ${MAX_RETENTION}` };
  return { ok: true, keep: n };
}

function configValue(config) {
  const s = config?.screenshots;
  if (!s || typeof s !== "object" || !Object.hasOwn(s, "retention")) return undefined;
  return s.retention;
}

export function resolveRetention({ env = {}, config = null } = {}) {
  const raw = configValue(config);
  const parsedConfig = blank(raw) ? null : parseRetention(raw);
  const configured = parsedConfig?.ok ? parsedConfig.keep : null;
  const envVar = [RETENTION_ENV, LEGACY_RETENTION_ENV].find((k) => !blank(env?.[k])) ?? null;
  const base = { envVar: envVar ?? RETENTION_ENV, configured, warning: null };
  const bad = (where, reason) =>
    `[screenshots] ${where}: ${reason}; keeping the newest ${DEFAULT_RETENTION} (use a whole number from ${MIN_RETENTION} up, or 0 / off to keep everything)`;
  if (envVar) {
    const p = parseRetention(env[envVar]);
    if (p.ok) return { ...base, keep: p.keep, source: "env" };
    return { ...base, keep: DEFAULT_RETENTION, source: "env", warning: bad(envVar, p.reason) };
  }
  if (parsedConfig) {
    if (parsedConfig.ok) return { ...base, keep: parsedConfig.keep, source: "config" };
    const where = `${RETENTION_CONFIG_KEY} in ${CONFIG_REL}`;
    return {
      ...base,
      keep: DEFAULT_RETENTION,
      source: "config",
      warning: bad(where, parsedConfig.reason),
    };
  }
  return { ...base, keep: DEFAULT_RETENTION, source: "default" };
}

function resolvedAt(root, osEnv) {
  let env = osEnv ?? {};
  try {
    env = resolveEnv({ root, osEnv: osEnv ?? {}, warn: () => {} }).env;
  } catch {
    /* a broken publisher file: the OS env alone */
  }
  let config = null;
  try {
    config = readRaw(root).cfg;
  } catch {}
  return resolveRetention({ env, config });
}

/** The keep count a runner uses. Never throws; a bad value is warned about through `warn`. */
export function screenshotRetention(
  root,
  { osEnv = process.env, warn = (m) => console.error(m) } = {},
) {
  try {
    const r = resolvedAt(root, osEnv);
    if (r.warning) warn(r.warning);
    return r.keep;
  } catch {
    return DEFAULT_RETENTION;
  }
}

/** What the Settings page and studio_settings_get show. */
export function describeScreenshotRetention(root, { osEnv = process.env } = {}) {
  const r = resolvedAt(root, osEnv);
  return {
    key: RETENTION_CONFIG_KEY,
    effective: r.keep,
    configured: r.configured,
    source: r.source,
    envVar: r.envVar,
    envOverride: r.source === "env",
    default: DEFAULT_RETENTION,
    min: MIN_RETENTION,
    warning: r.warning,
  };
}

/** Writes `screenshots.retention` (null clears it). A bad value is refused with BAD_VALUE. */
export function setScreenshotRetention(root, value, { osEnv = process.env } = {}) {
  let next = null;
  if (value !== null && value !== undefined && value !== "") {
    const p = parseRetention(value);
    if (!p.ok)
      throw fail(
        400,
        "BAD_VALUE",
        `${RETENTION_CONFIG_KEY}: ${p.reason} (a whole number from ${MIN_RETENTION} up, or 0 / off)`,
      );
    next = p.keep;
  }
  withBudgetLock(root, () => {
    const { text, cfg } = readRaw(root);
    if (text !== null && cfg === null)
      throw fail(409, "BAD_CONFIG", `${CONFIG_REL} does not parse: fix it by hand first`);
    const screenshots = { ...(cfg?.screenshots ?? {}) };
    if (next === null) delete screenshots.retention;
    else screenshots.retention = next;
    const out = { ...(cfg ?? {}), screenshots };
    if (!Object.keys(screenshots).length) delete out.screenshots;
    writeConfig(root, text, out);
  });
  return describeScreenshotRetention(root, { osEnv });
}
