// Cancel an in-flight take, honestly. Cancellation is best-effort and EXPLICIT about what it
// achieved (spec §5.8): `cancel-requested` becomes `cancelled` ONLY on provider confirmation. The
// money rule is the same one the rest of the take lifecycle obeys — a provider-CONFIRMED no-charge
// releases the reservation; anything the provider will not confirm keeps `billingStatus: "unknown"`
// with the reservation RETAINED. Nothing here can turn an `unknown` into a zero.

import { ctxForJob } from "./lib/runcomfy-tokens.mjs";
import {
  claimLease,
  finalizeJob,
  outcomeOf,
  patchJobRecord,
  readJobRecord,
  releaseLease,
  TERMINAL,
} from "./sprite-studio-jobs.mjs";
import { DEFAULT_LEASE_TTL_MS } from "./sprite-studio-take-lease.mjs";
import { billingOf, resolveTakeReservation } from "./sprite-studio-take-resolve.mjs";
import { takeLocator } from "./sprite-studio-take-run.mjs";

const isoNow = () => new Date().toISOString();
const CANCELLER = `canceller_${process.pid}`; // two processes never share a lease

/**
 * Request a cancel of one take. Returns `{ ok, requested, providerConfirmed, jobState, reason? }`,
 * the honest report the `POST /job/.../cancel` route sends back:
 *   - requested          — whether we actually asked the provider to stop the job.
 *   - providerConfirmed  — whether the provider CONFIRMED the cancel / no-charge. Only a `true`
 *                          here releases the reservation and finalizes `cancelled`.
 *
 * A terminal take, a take with no provider handle, and an already-unresolved take are all left
 * exactly as they stand (no billing is touched): none of them is a live job safe to release, and a
 * mid-flight take that MAY have billed must never be zeroed by a cancel.
 */
export async function cancelTake(
  root,
  ids,
  { provider, ctx, iso = isoNow, ttlMs = DEFAULT_LEASE_TTL_MS, now = Date.now } = {},
) {
  const loc = takeLocator(root, ids);
  const rec0 = readJobRecord(root, ids.takeId, loc); // throws NOT_FOUND for an unknown take (404)

  // Claim the lease FIRST — cancel is SERIALIZED against the background runner (driveTakes/
  // advanceTake poll the same take every ~2s in this process). Without the lease the pre-await read
  // could become the basis for a post-await write that clobbers what the runner just finalized:
  // reverting a charged/succeeded take back to `running`, or writing a `released` event for a take
  // the runner already `charged` — a net-zero ledger for a real spend. The runner claims the SAME
  // lease, so while we hold it it returns `owned-elsewhere` and cannot finalize under us.
  try {
    claimLease(root, ids.takeId, { owner: CANCELLER, ttlMs, now, locator: loc });
  } catch (e) {
    if (e.code === "LEASE_HELD")
      // The runner holds the lease and is driving this take — do NOT release or finalize under it.
      // Leave it to the runner; a retry can cancel once the runner is done.
      return honest(false, false, rec0.jobState, "take is being driven by the runner; retry");
    throw e;
  }

  try {
    // RE-READ under the lease: the pre-await read (rec0) must NEVER be the basis for a post-await
    // write. Every guard below judges this FRESH record.
    const rec = readJobRecord(root, ids.takeId, loc);

    // Already finished: a terminal take's billing is settled — never re-touch it.
    if (TERMINAL.has(rec.jobState))
      return honest(false, false, rec.jobState, `take is already ${rec.jobState}`);

    // No provider handle yet (reserved / submitting / submitted-without-job-id): we cannot ask the
    // provider to stop, and MUST NOT release — a mid-submit call may still bill. Retain, report truly.
    if (!rec.providerJobId)
      return honest(
        false,
        false,
        rec.jobState,
        "take has no provider job id to cancel; reservation retained",
      );

    // Already an unresolved-manual state (provider-failed-unknown): reconcile owns it, not cancel.
    // Releasing here could zero a take the provider actually charged. An overdue job is still open.
    if (outcomeOf(rec.jobState) === "unresolved" && rec.jobState !== "timed-out-unknown")
      return honest(
        false,
        false,
        rec.jobState,
        `take is ${rec.jobState}; resolve it with reconcile, not cancel`,
      );

    // `downloading` is POST-success — the provider already produced the clip and the take is billed
    // on success. It must reach terminal through the normal finalize, NEVER a cancel-release.
    if (rec.jobState === "downloading")
      return honest(
        false,
        false,
        rec.jobState,
        "take is downloading (post-success); it finalizes normally, not by cancel",
      );

    // Mark the intent so the UI can show an in-progress cancel (the §5.8 state diagram's transient).
    patchJobRecord(root, ids.takeId, { jobState: "cancel-requested" }, { now: iso, locator: loc });

    let result;
    try {
      result = await provider.cancel(rec.providerJobId, ctxForJob(ctx, rec));
    } catch (e) {
      console.error(`[sprite-studio] cancel call failed for ${ids.takeId}: ${e.message}`);
      result = { ok: false, reason: e.message };
    }

    // RE-READ after the await. If the take went TERMINAL while provider.cancel was in flight (our
    // lease expired and the runner finalized it), do NOT resolve or finalize: a `released` write here
    // would land AFTER the runner's terminal `charged`, zeroing a real spend. Report the observed
    // terminal honestly and leave the billing to the runner.
    const post = readJobRecord(root, ids.takeId, loc);
    if (TERMINAL.has(post.jobState))
      return honest(
        result?.ok === true,
        result?.ok === true,
        post.jobState,
        `take reached ${post.jobState} during cancel; billing left to the runner`,
      );

    if (result?.ok === true) {
      // The provider CONFIRMED the cancel. A cancelled in-flight job is not-charged by the lifecycle's
      // own billing model, so resolve the reservation as a provider-confirmed no-charge (-> released)
      // and finalize `cancelled`.
      const after = resolveTakeReservation(
        root,
        { operationId: post.operationId, takeId: ids.takeId },
        billingOf(post),
        { status: "not-charged", confirmed: true },
      );
      finalizeJob(root, ids.takeId, {
        jobState: "cancelled",
        billing: after,
        result: { cancelled: true },
        now: iso,
        locator: loc,
      });
      return honest(true, true, "cancelled");
    }

    // The provider could NOT cancel. The take is still running and MAY bill: the reservation is
    // RETAINED and billingStatus stays `unknown` (never a zero). Revert to its prior pollable state
    // so the runner keeps polling it to a real terminal outcome.
    patchJobRecord(root, ids.takeId, { jobState: rec.jobState }, { now: iso, locator: loc });
    return honest(
      true,
      false,
      rec.jobState,
      result?.reason ?? "provider could not cancel this job",
    );
  } finally {
    // Release ONLY our own lease — never stomp a lease the runner re-claimed after ours expired.
    try {
      const cur = readJobRecord(root, ids.takeId, loc);
      if (!cur.lease || cur.lease.owner === CANCELLER)
        releaseLease(root, ids.takeId, { locator: loc });
    } catch (e) {
      console.error(`[sprite-studio] could not release cancel lease ${ids.takeId}: ${e.message}`);
    }
  }
}

function honest(requested, providerConfirmed, jobState, reason) {
  const out = { ok: true, requested, providerConfirmed, jobState };
  if (reason) out.reason = reason;
  return out;
}
