// The submit-failure half of the video-take money lifecycle, split from sprite-studio-take-resolve.mjs
// to keep each file under the 300-line cap; take-resolve re-exports these so importers are unchanged.
// The whole point is that NONE of them can turn an `unknown` into a zero: only a PROVABLY pre-network
// refusal releases a reservation; anything that MAY have reached the provider keeps the reservation
// RETAINED (submitted-without-job-id, or back to submitting for the restart sweep).
import { resolveItem } from "./sprite-studio-budget.mjs";
import { finalizeJob, markSubmittedWithoutJobId, patchJobRecord } from "./sprite-studio-jobs.mjs";

// A take a provider REJECTED or that never reached the network: the request cannot have billed.
// Release the reservation and close the record. Deliberately NOT routed through applyBillingOutcome's
// confirmed-gate — no provider figure is involved, which is the stronger claim.
export function releaseUnsubmittedTake(
  root,
  { operationId, ids, before, reason, error, iso, loc },
) {
  // I4 — `released` is true ONLY when the release event was actually written; if the ledger write
  // fails the share still counts (reconciliation-needed, not released), so generate.mjs reports the truth.
  let released = false;
  try {
    resolveItem(root, {
      op: operationId,
      kind: "released",
      usd: before.reservedUsd,
      item: ids.takeId,
      reason,
    });
    released = true;
  } catch (e) {
    console.error(`[sprite-studio] could not release ${operationId}/${ids.takeId}: ${e.message}`);
  }
  try {
    finalizeJob(root, ids.takeId, {
      jobState: "failed",
      billing: { ...before, billingStatus: "not-charged", actualUsd: 0, reservedUsd: 0 },
      error,
      now: iso,
      locator: loc,
    });
  } catch (e) {
    console.error(
      `[sprite-studio] could not finalize unsubmitted take ${ids.takeId}: ${e.message}`,
    );
  }
  return { ok: false, jobState: "failed", error, released };
}

// Adapter error codes PROVABLY thrown BEFORE any fetch: a request that never reached the network cannot have billed, so this is the ONLY
// class safe to release. Anything NOT here (a transport rejection with no httpStatus, a 4xx/429, a
// 5xx, an unknown error) MAY have reached the provider and been charged, so its reservation is
// retained. An adapter may also tag `preNetwork:true`. A future pre-network code missing here fails
// SAFE (retained, never wrongly released).
const PRE_NETWORK_CODES = new Set([
  "MISSING_PROMPT",
  "UNKNOWN_MODEL",
  "OFF_TABLE_MODE",
  "UNSUPPORTED_CONDITIONING",
  "MISSING_CONDITIONING_IMAGE",
  "UNSUPPORTED_FIELD",
  "MISSING_MAGENTA_SUFFIX",
  "MISSING_CLIENT_REQUEST_ID",
  "MISSING_CREDENTIAL",
  "NO_TRANSPORT",
  "CONDITIONING_UNREADABLE",
]);

export function onSubmitError(root, { operationId, ids, before, error, iso, loc }) {
  if (error?.code === "UNKNOWN_BILLING") {
    // A 2xx with no job id: the paid call may have been accepted but we hold no handle to reconcile
    // it. Dead-end it to the manual state; the reservation is RETAINED (it may have been charged).
    markSubmittedWithoutJobId(root, ids.takeId, { now: iso, locator: loc });
    patchJobRecord(root, ids.takeId, { error: error.message }, { now: iso, locator: loc });
    return { ok: false, jobState: "submitted-without-job-id", error: error.message };
  }
  // RELEASE only on a provably pre-network refusal — the request never billed (C2/I5).
  if (error?.preNetwork === true || PRE_NETWORK_CODES.has(error?.code))
    return releaseUnsubmittedTake(root, {
      operationId,
      ids,
      before,
      reason: `rejected pre-network: ${error.message}`,
      error: error.message,
      iso,
      loc,
    });
  // The adapter read a clear refusal that the provider documents as not billed (`refused`, set by
  // omni-answer.mjs for a 4xx that carries Google's own error).
  if (error?.refused === true)
    return releaseUnsubmittedTake(root, {
      operationId,
      ids,
      before,
      reason: `refused by the provider: ${error.message}`,
      error: error.message,
      iso,
      loc,
    });
  // Everything else MAY have reached the provider and been charged (a bare transport rejection with
  // no httpStatus, an unclear 4xx, a 5xx, an unknown error). LEAVE the record in submitting with no job id
  // and free the lease; the restart sweep demotes it to submitted-without-job-id (manual). Never
  // resolved to zero, never resubmitted.
  patchJobRecord(
    root,
    ids.takeId,
    { lease: null, error: error?.message ?? null },
    { now: iso, locator: loc },
  );
  return { ok: false, jobState: "submitting", error: error?.message };
}
