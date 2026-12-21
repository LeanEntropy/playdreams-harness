// The RunComfy token chain: the primary RUNCOMFY_TOKEN, then the optional spares RUNCOMFY_TOKEN_1 and
// RUNCOMFY_TOKEN_2, each only when set and non-empty. Every RunComfy call path (the FLUX/edit image
// backend in jen-generate.mjs, the Wan 2.2 video adapter in video-providers/wan.mjs) submits through
// submitWithFailover, so the failover rule lives in ONE place:
//   - fail over to the next token ONLY when the provider rejects the submit before accepting it:
//     401/403 (auth), 402 (payment/credit), 429 (rate/quota);
//   - never on 5xx, a bad-request 4xx, a network error or timeout, and never once a request id exists
//     — those surface as today, so a paid job is never submitted twice;
//   - a rejected submit is never retried on the same token.
// The poll and result fetch of an accepted job use the token that submitted it; callers carry its
// SLOT name ("primary" | "spare1" | "spare2") — never the value — in memory or the job record.
// Values stay in memory: nothing here logs, returns in a message, or persists a token.

export const RUNCOMFY_TOKEN_SLOTS = Object.freeze([
  Object.freeze({ slot: "primary", env: "RUNCOMFY_TOKEN" }),
  Object.freeze({ slot: "spare1", env: "RUNCOMFY_TOKEN_1" }),
  Object.freeze({ slot: "spare2", env: "RUNCOMFY_TOKEN_2" }),
]);
export const RUNCOMFY_SLOT_NAMES = Object.freeze(RUNCOMFY_TOKEN_SLOTS.map((s) => s.slot));

/**
 * [{ slot, key }] for every token in the chain that is set and non-empty, in failover order.
 * `primaryEnv` lets a config that names its own primary variable keep it; the spares stay fixed.
 */
export function runcomfyTokenChain(env = process.env, { primaryEnv = "RUNCOMFY_TOKEN" } = {}) {
  return RUNCOMFY_TOKEN_SLOTS.map((s) => (s.slot === "primary" ? { ...s, env: primaryEnv } : s))
    .filter(({ env: name }) => env?.[name])
    .map(({ slot, env: name }) => ({ slot, key: env[name] }));
}

/** Presence only: a RunComfy provider is available when ANY token in the chain is set. */
export const hasRunComfyToken = (env = process.env) => runcomfyTokenChain(env).length > 0;

const FAILOVER_STATUSES = new Set([401, 402, 403, 429]);
/** True for the statuses that mean "rejected before accepting": auth, payment/credit, rate/quota. */
export const isFailoverStatus = (status) => FAILOVER_STATUSES.has(Number(status));

/** The token for a slot name, or null when that slot is not set now. */
export function tokenForSlot(chain, slot) {
  return (Array.isArray(chain) ? chain : []).find((t) => t?.slot === slot) ?? null;
}

/**
 * Submit through the chain. `send(key, slot)` performs ONE submit and returns its fetch Response.
 * Moves to the next token only on a failover status; anything else — success, 5xx, other 4xx, or a
 * thrown network error — ends the walk at once. Returns { res, slot, index } of the LAST submit made
 * (the caller judges res.ok exactly as before), so an exhausted chain surfaces the last rejection.
 * `onFailover({ from, to, status })` reports the move by slot name only.
 */
export async function submitWithFailover(chain, send, { start = 0, onFailover } = {}) {
  const list = Array.isArray(chain) ? chain : [];
  if (list.length === 0) throw new Error("submitWithFailover: empty token chain");
  for (let i = Math.max(0, start); i < list.length; i++) {
    const { slot, key } = list[i];
    const res = await send(key, slot);
    const next = list[i + 1];
    if (!res.ok && isFailoverStatus(res.status) && next) {
      try {
        await res.body?.cancel?.();
      } catch {
        /* the rejected body is not needed */
      }
      (onFailover ?? defaultOnFailover)({ from: slot, to: next.slot, status: res.status });
      continue;
    }
    return { res, slot, index: i };
  }
  throw new Error("submitWithFailover: start is past the end of the chain");
}

/** An image request's chain: req.apiKeys, else req.apiKey as the primary, else the env's chain. */
export function requestChain(req, env = process.env) {
  const given = Array.isArray(req?.apiKeys) ? req.apiKeys.filter((t) => t?.key) : [];
  if (given.length) return given;
  if (req?.apiKey) return [{ slot: "primary", key: req.apiKey }];
  const chain = runcomfyTokenChain(env);
  return chain.length ? chain : [{ slot: "primary", key: "" }];
}

/** A provider ctx bound to the token slot a job record says submitted it (unchanged without one). */
export const ctxForJob = (ctx, rec) =>
  RUNCOMFY_SLOT_NAMES.includes(rec?.tokenSlot) ? { ...ctx, tokenSlot: rec.tokenSlot } : ctx;

function defaultOnFailover({ from, to, status }) {
  console.error(`[runcomfy] ${from} token rejected the submit (HTTP ${status}); trying ${to}`);
}
