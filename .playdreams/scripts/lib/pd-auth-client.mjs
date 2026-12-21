// The pd-auth HTTP client. One call shape for every endpoint; any network failure, timeout or
// unreadable answer becomes `{status: 0, body: {error: "unreachable"}}`, never a throw. The key, when
// given, goes only into the Authorization header and is never part of an error or log line.
// Destination pin (plan §10), deny by default: EVERY request goes only to a canonical pd-auth
// origin (pd-auth's own host or the account host, lib/pd-origins.mjs), else it is refused with no
// request (`{status: 0, body: {error: "origin-refused"}}`). The one exception is CREDENTIAL_FREE, a
// short allowlist of paths that send and return nothing of value, which PLAYDREAMS_AUTH_URL may
// steer — and only without a key or `sensitive: true`. A new endpoint is pinned until listed here
// with a reason. Every request refuses redirects. Tests inject `fetchFn`; no variable relaxes it.
import { PD_AUTH_ORIGIN, PD_USERS_ORIGIN, pdOriginOf } from "./pd-origins.mjs";

export const PD_AUTH_URL = PD_AUTH_ORIGIN;
export const authUrl = (env = process.env) => env.PLAYDREAMS_AUTH_URL || PD_AUTH_URL;
export const GITHUB_URL = "https://github.com";
export const githubUrl = (env = process.env) => env.PLAYDREAMS_GITHUB_URL || GITHUB_URL;

const UNREACHABLE = () => ({ status: 0, body: { error: "unreachable" } });
const REFUSED = () => ({ status: 0, body: { error: "origin-refused" } });
const trimSlash = (u) => String(u).replace(/\/+$/, "");

// The only paths PLAYDREAMS_AUTH_URL may steer, each with its reason:
//   /health — a body-less GET liveness check; the answer is {status: "ok"}, no account data.
export const CREDENTIAL_FREE = new Set(["/health"]);
const AUTH_ORIGINS = new Set([PD_AUTH_ORIGIN, PD_USERS_ORIGIN]);
/** True unless the request is a credential-free path sent with no key, body or sensitivity. */
export const isPinnedRequest = (path, { key, sensitive, body } = {}) =>
  Boolean(key) ||
  sensitive === true ||
  body !== undefined ||
  !CREDENTIAL_FREE.has(String(path).split("?")[0]);
/** True when `url` is on a canonical pd-auth origin (exact match after URL normalization). */
export const isAuthOrigin = (url) => AUTH_ORIGINS.has(pdOriginOf(url) ?? "");

export async function authRequest(
  path,
  {
    method = "GET",
    body,
    key,
    sensitive,
    env = process.env,
    fetchFn = fetch,
    timeoutMs = 10000,
  } = {},
) {
  const headers = { accept: "application/json", "user-agent": "pd-key" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (key) headers.authorization = `Bearer ${key}`;
  const url = `${trimSlash(authUrl(env))}${path}`;
  if (isPinnedRequest(path, { key, sensitive, body }) && !isAuthOrigin(url)) return REFUSED();
  try {
    const res = await fetchFn(url, {
      method,
      headers,
      redirect: "error",
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let parsed = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) parsed = {};
    return { status: res.status, body: parsed };
  } catch {
    return UNREACHABLE();
  }
}

/** POST /v1/devices/revoke-self with `key`. Best effort: true when pd-auth confirmed. */
export async function revokeSelf(key, { env = process.env, fetchFn = fetch } = {}) {
  const r = await authRequest("/v1/devices/revoke-self", {
    method: "POST",
    key,
    body: {},
    env,
    fetchFn,
  });
  return r.status === 200;
}

/**
 * POST /v1/issuance/cancel {new_key_hash, install_id}: the terminal outcome of an issuance whose
 * answer was lost (pinned: it has a body). → { outcome: "cancelled" } (that hash can never be
 * issued now) | { outcome: "issued", key_id } | null (no terminal answer: keep the candidate).
 */
export async function cancelIssuance(newKeyHash, installId, { env = process.env, fetchFn } = {}) {
  const body = { new_key_hash: newKeyHash, install_id: installId };
  const r = await authRequest("/v1/issuance/cancel", {
    method: "POST",
    body,
    env,
    ...(fetchFn ? { fetchFn } : {}),
  });
  if (r.status !== 200) return null;
  if (r.body.outcome === "cancelled") return { outcome: "cancelled" };
  if (r.body.outcome !== "issued") return null;
  return { outcome: "issued", key_id: typeof r.body.key_id === "string" ? r.body.key_id : null };
}

// GitHub's public key list for a login: string[] (empty when none), null when the account is
// unknown, or undefined when GitHub could not be read. Plain text, no token, no JSON.
export async function githubKeys(
  login,
  { env = process.env, fetchFn = fetch, timeoutMs = 10000 } = {},
) {
  try {
    const res = await fetchFn(`${trimSlash(githubUrl(env))}/${encodeURIComponent(login)}.keys`, {
      headers: { "user-agent": "pd-key" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) return null;
    if (!res.ok) return undefined;
    return (await res.text())
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  } catch {
    return undefined;
  }
}
