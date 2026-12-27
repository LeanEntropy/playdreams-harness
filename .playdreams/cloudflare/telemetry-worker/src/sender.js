// Who is uploading. Two credentials reach POST /ingest:
//  - a PD key (pdk_…): hashed (SHA-256 hex, as pd-auth stores it) and checked over the PD_AUTH
//    Service Binding with tool = null, which pd-auth answers WITHOUT charging the user's daily
//    tool-call quota. Invalid/rotated/missing → 401, revoked/suspended → 403.
//  - the legacy baked INGEST_KEY: accepted only while the var LEGACY_INGEST is "on", under much
//    tighter limits (src/budget.js). Off → 410 {error:"legacy-ingest-off"}, which the client reads
//    as "keep the data local".
// The sender id is HMAC-SHA-256(SENDER_SALT, "user:" + pd-auth userId) truncated to 32 hex — or of
// "key:" + key hash when verify names no user (an older pd-auth's scope-forbidden), or of the client IP for
// legacy traffic — never the login, the key, or the raw address. It keys the per-sender limits, the daily
// budget and the blocklist; it is not stored on telemetry rows.
// `account` is what IS stored on rows (migration 016, src/ingest.js account_id): pd-auth's stable userId
// from its verify answer (pd-auth src/verify.mjs `base.userId`; a trial's is `t` + its install hash),
// so the owner can see issues per user. '' when verify names no user and for legacy traffic: never the
// key, never a key hash. `keyId` is stored beside it: pd-auth's key id for the uploading PD key, the
// first 8 hex of the key's SHA-256 (pd-auth src/keys.mjs keyIdOf), so rows join pd-auth's key table
// per key. Never the raw key or the full hash; '' for legacy traffic.
//
// A trial key pd-auth answers `trial-ended` for is a 403 pd-key-refused (the user must sign in);
// `trial-daily-limit` is a 429 pd-key-limited carrying pd-auth's retryAfterSec (resets 00:00 UTC).
//
// pd-auth grants every user the "telemetry" scope; the owner removes it to block one user. Its
// `scope-forbidden` answer is a 403 (the userId it carries is never echoed) unless TELEMETRY_SCOPE is
// exactly "lenient" (a rollout mode that accepts it as authenticated). Omitted, misspelled or
// "required": enforced.
//
// Verdicts, refusals included, are cached per isolate for CACHE_MS, so a repeated bad key reaches
// pd-auth at most once a minute per isolate; only "unavailable" is never cached. A daily-limit refusal
// expires at its retry deadline (pd-auth's retryAfterSec, else the UTC reset), and a cached one answers
// the remaining delay.
const KEY_RE = /^pdk_[0-9A-Za-z]{43}$/;
const UNAUTH = new Set(["unknown", "rotated", "missing"]);
const FORBIDDEN = new Set(["revoked", "suspended", "trial-ended"]);
const CACHE_MS = 60_000;
const CACHE_MAX = 2000;
const enc = new TextEncoder();
const verdicts = new Map(); // keyHash → { at, r, deadline }: one pd-auth call per key per minute per isolate

const hex = (buf, n) => Array.from(new Uint8Array(buf).subarray(0, n), (b) => b.toString(16).padStart(2, "0")).join("");
export const sha256Hex = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)), 32);

let salted = { salt: null, key: null };
/** HMAC-SHA-256(salt, value) as 32 hex chars. */
export async function senderIdOf(salt, value) {
  if (salted.salt !== salt) {
    const key = await crypto.subtle.importKey("raw", enc.encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    salted = { salt, key };
  }
  return hex(await crypto.subtle.sign("HMAC", salted.key, enc.encode(value)), 16);
}

// pd-auth src/keys.mjs keyIdOf, over the same lowercase SHA-256 hex (sha256Hex above).
export const keyIdOf = (keyHash) => keyHash.slice(0, 8);

export const bearerOf = (req) => (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
export const legacyOn = (env) => env.LEGACY_INGEST === "on";
export const scopeLenient = (env) => env.TELEMETRY_SCOPE === "lenient";
export const clearVerifyCache = () => verdicts.clear();

const DAY = 86_400_000;
const nextMidnight = (now) => (Math.floor(now / DAY) + 1) * DAY;
// When a trial-daily-limit refusal stops applying: pd-auth's retryAfterSec, else the next UTC reset.
// Never past that reset: pd-auth rounds its hint UP to whole seconds, so a refusal cached just before
// midnight could otherwise outlive the quota it reports.
const deadlineOf = (r, now) => {
  const sec = Number(r.retryAfterSec);
  const reset = nextMidnight(now);
  return Number.isInteger(sec) && sec > 0 ? Math.min(now + sec * 1000, reset) : reset;
};

// {r, deadline}: deadline is set for a trial-daily-limit refusal only.
async function verify(env, keyHash, now) {
  const hit = verdicts.get(keyHash);
  if (hit && now - hit.at < CACHE_MS && (hit.deadline == null || now < hit.deadline)) return hit;
  const r = await env.PD_AUTH.verify(keyHash, "telemetry", null, null);
  const out = { at: now, r, deadline: r?.reason === "trial-daily-limit" ? deadlineOf(r, now) : null };
  if (r && (r.ok === true || r.reason !== "unavailable")) {
    if (verdicts.size >= CACHE_MAX) verdicts.clear();
    verdicts.set(keyHash, out);
  }
  return out;
}

const no = (status, error, extra = {}) => ({ ok: false, status, body: { error, ...extra } });

/**
 * {ok:true, sender, legacy, account, keyId} or {ok:false, status, body}. `ip` is CF-Connecting-IP. `admit()` is the
 * per-IP admission limit: it runs after the free local checks and BEFORE the legacy acceptance or
 * the remote pd-auth call, so refused and failed credentials count against it too.
 */
export async function authenticate(req, env, ip, now = Date.now(), admit = async () => true) {
  const token = bearerOf(req);
  if (!token) return no(401, "unauthorized");
  if (!env.SENDER_SALT) return no(503, "collector-misconfigured");
  if (env.INGEST_KEY && token === env.INGEST_KEY) {
    if (!legacyOn(env)) return no(410, "legacy-ingest-off");
    if (!(await admit())) return no(429, "rate-limited");
    return { ok: true, legacy: true, account: "", keyId: "", sender: await senderIdOf(env.SENDER_SALT, `ip:${ip}`) };
  }
  if (!KEY_RE.test(token)) return no(401, "unauthorized");
  if (!env.PD_AUTH) return no(503, "auth-unavailable");
  if (!(await admit())) return no(429, "rate-limited");
  const keyHash = await sha256Hex(token);
  let r = null;
  let deadline = null;
  try {
    ({ r, deadline } = await verify(env, keyHash, now));
  } catch {
    r = null;
  }
  const lenient = scopeLenient(env) && r?.reason === "scope-forbidden";
  // One sender per USER when pd-auth names one (a user may hold a CLI key plus account-page keys:
  // they share one budget and one block); per key only when it does not (scope-forbidden today).
  if (r?.ok === true || lenient) {
    const named = typeof r.userId === "string" && r.userId;
    const who = named ? `user:${r.userId}` : `key:${keyHash}`;
    const account = named ? r.userId.slice(0, 64) : "";
    return { ok: true, legacy: false, account, keyId: keyIdOf(keyHash), sender: await senderIdOf(env.SENDER_SALT, who) };
  }
  if (UNAUTH.has(r?.reason)) return no(401, "pd-key-refused", { reason: r.reason });
  if (FORBIDDEN.has(r?.reason) || r?.reason === "scope-forbidden") return no(403, "pd-key-refused", { reason: r.reason });
  if (r?.reason === "trial-daily-limit") {
    const retryAfterSec = Math.max(1, Math.ceil((deadline - now) / 1000));
    return no(429, "pd-key-limited", { reason: r.reason, retryAfterSec });
  }
  return no(503, "auth-unavailable");
}
