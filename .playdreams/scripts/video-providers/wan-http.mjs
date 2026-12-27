// The Wan adapter's RunComfy HTTP plumbing — transport, auth, typed errors and secret scrubbing —
// split from wan.mjs to keep each file under the line cap. Internal: wan.mjs is the contract.
import { goneFrom } from "./provider-error.mjs";
import { ProviderError } from "./wan-modes.mjs";

export const RUNCOMFY_API_BASE = "https://model-api.runcomfy.net/v1";

/** A refusal made before any fetch: the take lifecycle may release its reservation. */
export const early = (code, message, field) =>
  new ProviderError(code, message, { field, preNetwork: true });

export function transport(ctx) {
  if (typeof ctx?.fetch !== "function")
    throw early("NO_TRANSPORT", "ctx.fetch is required (inject the transport)");
  return ctx.fetch;
}

// ctx.apiKeys is the token chain ([{ slot, key }], lib/runcomfy-tokens.mjs); a ctx with only
// ctx.apiKey (tests, older callers) is a one-token chain in the "primary" slot.
export function chainOf(ctx) {
  if (Array.isArray(ctx?.apiKeys) && ctx.apiKeys.length) return ctx.apiKeys.filter((t) => t?.key);
  return ctx?.apiKey ? [{ slot: "primary", key: ctx.apiKey }] : [];
}

const missing = () =>
  early(
    "MISSING_CREDENTIAL",
    "RUNCOMFY_TOKEN is not set — add it (or a spare, RUNCOMFY_TOKEN_1 / _2) to the project .env (or the publisher env file) to use Wan 2.2",
    "apiKey",
  );

/** The whole chain for a submit; refuses before the network when no token is set. */
export function requireChain(ctx) {
  const chain = chainOf(ctx);
  if (!chain.length) throw missing();
  return chain;
}

// Which slot submitted each job in THIS process. The job record carries it across restarts
// (ctx.tokenSlot, set from rec.tokenSlot); this map covers a caller that polls with its submit ctx.
const jobSlots = new Map();
export const rememberSlot = (jobId, slot) => jobSlots.set(String(jobId), slot);

/**
 * The { slot, key } that polls / fetches / cancels a job: the slot that submitted it (ctx.tokenSlot
 * from the record, else this process's memory), never a different token. A job with no known slot
 * predates the chain and was submitted with the first token.
 */
export function tokenFor(ctx, jobId) {
  const chain = chainOf(ctx);
  if (!chain.length) throw missing();
  if (ctx?.tokenSlot) {
    const t = chain.find((x) => x.slot === ctx.tokenSlot);
    if (!t)
      throw early(
        "MISSING_CREDENTIAL",
        `the RunComfy token slot "${ctx.tokenSlot}" that submitted this job is no longer set — restore it to poll the job`,
        "apiKey",
      );
    return t;
  }
  const remembered = jobId == null ? undefined : jobSlots.get(String(jobId));
  return chain.find((x) => x.slot === remembered) ?? chain[0];
}

export const base = (ctx) => ctx.apiBase ?? RUNCOMFY_API_BASE;
export const auth = (key) => ({ Authorization: `Bearer ${key}` });

// Belt and braces: whatever a provider body echoes, no token in the chain leaves in a message.
export function scrub(text, ctx) {
  let s = String(text ?? "");
  for (const { key } of chainOf(ctx)) s = s.split(key).join("[redacted]");
  return s;
}

export async function readJson(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { _rawText: text.slice(0, 300) };
  }
}

export async function httpError(res, what, ctx) {
  const j = await readJson(res);
  const detail = j?.error?.message ?? j?.detail ?? j?.message ?? j?._rawText ?? "";
  const code =
    res.status === 401 || res.status === 403
      ? "AUTH"
      : res.status === 402
        ? "INSUFFICIENT_CREDITS"
        : res.status === 429
          ? "RESOURCE_EXHAUSTED"
          : "HTTP_ERROR";
  const hint = code === "AUTH" ? " (check RUNCOMFY_TOKEN and its spares)" : "";
  const e = new ProviderError(
    code,
    scrub(
      `RunComfy ${what} failed: HTTP ${res.status}${hint} ${String(detail).slice(0, 300)}`.trim(),
      ctx,
    ),
    { httpStatus: res.status, retryable: res.status === 429 || res.status >= 500 },
  );
  return Object.assign(e, { gone: goneFrom(res.status, what, j?._rawText === undefined) });
}

export async function getJson(ctx, path, what, key) {
  const res = await transport(ctx)(`${base(ctx)}${path}`, { method: "GET", headers: auth(key) });
  if (!res.ok) throw await httpError(res, what, ctx);
  return readJson(res);
}
