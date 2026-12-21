// The canonical PlayDreams origins: the ONLY places a PD key (trial, device, shared, extra), the old
// asset-bank token or a `gh` token may be sent. A constant in code: no environment variable, config
// file or test flag widens it. Tests that need a fake server inject a transport (fetchFn) instead.
// A URL passes only when it is https, carries no userinfo, and its origin is in the list exactly
// (host case and the default port are normalized by URL; a trailing-dot host is refused).

// The one shipped source of the PlayDreams hostnames: code and tests import these, never repeat them.
export const PD_AUTH_ORIGIN = "https://pd-auth.civentropy.workers.dev";
export const PD_USERS_ORIGIN = "https://users.playdreams.dev";
export const PD_GDK_ORIGIN = "https://pd-gdk.civentropy.workers.dev";
export const PD_ASSETS_ORIGIN = "https://asset-bank-mcp.civentropy.workers.dev";
export const PD_TEMPLATES_ORIGIN = "https://templates-mcp.civentropy.workers.dev";
export const PD_TELEMETRY_ORIGIN = "https://playdreams-telemetry.civentropy.workers.dev";
/** The account page's host (users.<domain>), for user-facing text that names where a token goes. */
export const PD_USERS_HOST = new URL(PD_USERS_ORIGIN).host;

export const PD_ORIGINS = Object.freeze([
  PD_AUTH_ORIGIN,
  PD_USERS_ORIGIN,
  PD_GDK_ORIGIN,
  PD_ASSETS_ORIGIN,
  PD_TEMPLATES_ORIGIN,
  PD_TELEMETRY_ORIGIN,
]);
const SET = new Set(PD_ORIGINS);

function parse(url) {
  if (url instanceof URL) return url;
  if (typeof url !== "string" || !url) return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** The canonical origin `url` belongs to, or null. Never throws. */
export function pdOriginOf(url) {
  const u = parse(url);
  if (u?.protocol !== "https:" || u.username || u.password) return null;
  return SET.has(u.origin) ? u.origin : null;
}

export const isPdOrigin = (url) => pdOriginOf(url) !== null;

/**
 * Returns the canonical origin of `url`, or throws an Error with code `PD_ORIGIN`. The message names
 * only the refused origin, never a path or query (they can carry secrets).
 */
export function assertPdOrigin(url) {
  const origin = pdOriginOf(url);
  if (origin) return origin;
  const u = parse(url);
  const shown = u ? u.origin : "an unparsable URL";
  const err = new Error(
    `refused: ${shown} is not a PlayDreams origin, so no PlayDreams key goes there`,
  );
  err.code = "PD_ORIGIN";
  throw err;
}
