// Per-minute limits on POST /ingest and POST /capability, on Cloudflare's built-in Workers Rate
// Limiting bindings (wrangler.toml [[ratelimits]]), so a refused flood writes NOTHING to D1:
//   ADMIT_LIMITER       per IP, BEFORE any pd-auth call, so failed credentials count too (60/min)
//   SENDER_LIMITER      per verified sender id (120/min)
//   LEGACY_LIMITER      per IP on the baked legacy key (20/min)
//   CAPABILITY_LIMITER  per IP on the anonymous capability path (src/capability.js, 3/min)
// The limits live in wrangler.toml (`simple.limit`, period 60); the constants below mirror them for
// tests and docs. Counters are per Cloudflare location and eventually consistent (Cloudflare docs):
// right for flood brakes. Exact counts stay in D1 where they are needed (src/budget.js: the daily
// write budgets per sender and pool, and the daily mint count).
// Fail CLOSED: a missing binding or a throwing limit() refuses the request (the client keeps its rows
// and retries next flush).
//
// Privacy: the key handed to Cloudflare is a keyed hash (HMAC-SHA-256 under REPORT_KEY, truncated),
// never the raw address, and nothing about it is stored by the collector.
export const ADMISSION_LIMIT_PER_MIN = 60;
export const INGEST_LIMIT_PER_MIN = 120;
export const LEGACY_LIMIT_PER_MIN = 20;

let cached = { secret: null, key: null };

/** HMAC-SHA-256(secret, value) as 32 hex chars; the CryptoKey is imported once per isolate. */
export async function hashIp(secret, ip) {
  if (cached.secret !== secret) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    cached = { secret, key };
  }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", cached.key, new TextEncoder().encode(ip)));
  return Array.from(mac.subarray(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** True when `binding` admits one more call for `key`. Missing binding or an error → false. */
export async function rateAllowed(binding, key, secret = "") {
  if (typeof binding?.limit !== "function") return false;
  try {
    const out = await binding.limit({ key: await hashIp(secret, key) });
    return out?.success === true;
  } catch {
    return false;
  }
}
