// The spending cap for paid video, enforced inside each adapter's submit (omni, wan, wan-dashscope),
// as generator-spend.mjs enforces it for images: an import by ANY route is held to the owner's limits.
//
//   ctx.spendItem   "<operationId>/<takeId>", the ledger item the studio reserved for this take:
//                   drawn on once, and settled by the take lifecycle that holds it. Any other value
//                   is refused, so naming one opens no way to spend.
//   ctx.spendCwd    the project the studio store belongs to, in place of the working directory. It
//                   picks no other limits: those of the project this file is installed in apply.
//   not set         submit reserves for itself under the project's limits. A refusal the provider
//                   certainly did not bill gives the money back; an accepted job is settled by the
//                   poll (or confirmed cancel) that reports its billing, in this process. A job polled
//                   elsewhere, or never, stays counted at its full price: never too little.
import { admitCall, SPEND_ITEM_ENV, trackBilling } from "./generator-spend.mjs";

const NATIVE_FETCH = globalThis.fetch;

/** A paid take in the form the reservation lists it and the adapter asks for it. */
export const videoCall = (provider, req) => ({
  provider,
  model: req.modelId,
  size: `${req.resolution} ${req.aspectRatio}`,
  quality: null,
  seconds: req.durationSec,
});

const jobs = new Map(); // `<provider>:<job id>` -> settle, for jobs this process reserved for itself
const keyOf = (provider, jobId) => `${provider}:${jobId}`;

/**
 * Admit one take of `usd` under the cap, then `send(fetch)` it. Call after every other local check:
 * a refusal here is `preNetwork`, except for a reservation whose call was already used.
 */
export async function paidSubmit(provider, req, usd, ctx, send) {
  let settle;
  try {
    settle = admitCall(videoCall(provider, req), usd, {
      ref: ctx.spendItem ?? process.env[SPEND_ITEM_ENV],
      cwd: ctx.spendCwd ?? process.cwd(),
      stubbed: ctx.fetch !== NATIVE_FETCH,
    });
  } catch (e) {
    if (e.drawn !== true) e.preNetwork = true;
    throw e;
  }
  const { fetch, seen } = trackBilling(ctx.fetch);
  try {
    const out = await send(fetch);
    jobs.set(keyOf(provider, out.providerJobId), settle);
    return out;
  } catch (e) {
    // An adapter that read the refusal and does not trust it (`refused: false`) keeps it held.
    settle({ status: e.refused === false ? "unknown" : seen.status });
    throw e;
  }
}

/** Settle a self-reserved job on the adapter's billing answer; an open answer keeps it held. */
export function settleJob(provider, jobId, billing) {
  const key = keyOf(provider, jobId);
  const settle = jobs.get(key);
  if (!settle || !["charged", "not-charged"].includes(billing?.status)) return;
  jobs.delete(key);
  settle(
    billing.status === "charged" ? { status: "charged", usd: billing.usd } : { status: "released" },
  );
}
