// The money + poll-outcome half of the video-take lifecycle, split from sprite-studio-take-run.mjs
// to keep each file under the 300-line cap; run.mjs drives these. The whole point is that NONE of them
// can turn an `unknown` into a zero: a figureless charge keeps the reserved upper bound (basis
// "estimated"); a confirmed no-charge is released; a timeout / transport storm / download failure stays
// `unknown` with the reservation RETAINED.
import { join } from "node:path";
import { applyBillingOutcome, ledgerEventFor } from "./sprite-studio-billing.mjs";
import { resolveItem } from "./sprite-studio-budget.mjs";
import { finalizeJob, patchJobRecord } from "./sprite-studio-jobs.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { recordTake, storeRepoRoot } from "./sprite-studio-take-provenance.mjs";

// Submit-failure path split out to keep this file under the 300-line cap; re-exported so importers
// of onSubmitError / releaseUnsubmittedTake keep resolving them from this module unchanged.
export { onSubmitError, releaseUnsubmittedTake } from "./sprite-studio-take-submit.mjs";

export const DEFAULT_TIMEOUT_MS = 15 * 60_000;
export const DEFAULT_MAX_PROVIDER_ERRORS = 5;
export const DEFAULT_LEASE_TTL_MS = 60_000;
export const defaultBackoff = (attempt) => Math.min(60_000, 2_000 * 2 ** Math.min(attempt, 5));
const schedule = (now, backoffMs, attempt) => new Date(now() + backoffMs(attempt)).toISOString();

export const billingOf = (rec) => ({
  estimatedUsd: rec.estimatedUsd,
  reservedUsd: rec.reservedUsd,
  billingStatus: rec.billingStatus,
  actualUsd: rec.actualUsd,
  billingBasis: rec.billingBasis,
});

// Replace the take's reserved share with an AUTHORITATIVE amount and append the one matching ledger
// event (§5.6 step 8, §5.7). A no-figure charge keeps the reserved upper bound (basis "estimated",
// NEVER zero); a confirmed not-charged is released; `unknown` writes nothing. Returns the billing.
export function resolveTakeReservation(root, { operationId, takeId }, before, providerBilling) {
  const after = applyBillingOutcome(before, providerBilling);
  // A no-figure charge fell back to the DISPLAY estimate ("declared"). The cap must count the RESERVED
  // upper bound, not the lower estimate (booking the estimate would free the larger reservation and
  // LOWER the cap after a real spend, C1). Swap in the reserved bound; relabel basis "estimated".
  if (after.billingStatus === "charged" && after.billingBasis === "declared") {
    after.actualUsd = before.reservedUsd;
    after.billingBasis = "estimated";
  }
  const event = ledgerEventFor(after, before, { op: operationId, item: takeId });
  if (event)
    try {
      resolveItem(root, event);
    } catch (e) {
      // C2 — a settlement that cannot find its reservation (LOST: a torn ledger line, a crash before
      // the reserved event was durable) is NOT swallowed as a no-op. Flag it distinctly on the billing
      // so the record is operator-visible as reconciliation-needed, not a clean settlement hiding a charge.
      console.error(`[sprite-studio] ledger resolution failed for ${takeId}: ${e.message}`);
      after.reconcileNeeded = true;
      after.ledgerError = e.code ?? "LEDGER_WRITE_FAILED"; // the specific fault, for the reconciler
    }
  return after;
}

// A transport error, an unmapped provider status, or a download failure: bound consecutive errors so
// a storm is never a hot loop, and past the bound go to timed-out-unknown — never a fabricated
// outcome.
export function onProviderTrouble(root, ids, rec, opts) {
  const { iso, loc, now, maxProviderErrors, backoffMs, provider, ctx } = opts;
  const errorCount = (rec.providerErrorCount ?? 0) + 1;
  if (errorCount >= maxProviderErrors)
    return toUnknown(root, ids, rec, { provider, ctx, iso, loc });
  patchJobRecord(
    root,
    ids.takeId,
    {
      providerErrorCount: errorCount,
      pollAttempts: (rec.pollAttempts ?? 0) + 1,
      lastPolledAt: iso(),
      nextPollAt: schedule(now, backoffMs, rec.pollAttempts ?? 0),
    },
    { now: iso, locator: loc },
  );
  return { rescheduled: true, providerErrorCount: errorCount };
}

// timed-out-unknown: best-effort cancel, then finalize billingStatus `unknown`. reservedUsd/actualUsd
// are LEFT AS THEY STAND (no ledger event), so the reservation keeps counting and reconciliation can
// still settle it — `unknown` is never converted to zero.
export async function toUnknown(root, ids, rec, { provider, ctx, iso, loc }) {
  if (rec.providerJobId)
    try {
      await provider.cancel(rec.providerJobId, ctx);
    } catch (e) {
      console.error(`[sprite-studio] best-effort cancel failed for ${ids.takeId}: ${e.message}`);
    }
  finalizeJob(root, ids.takeId, {
    jobState: "timed-out-unknown",
    billing: { billingStatus: "unknown" },
    now: iso,
    locator: loc,
  });
  return { jobState: "timed-out-unknown" };
}

async function onSucceeded(root, ids, rec, opts, providerBilling) {
  const { provider, ctx, iso, importFn, loc, renew } = opts;
  patchJobRecord(
    root,
    ids.takeId,
    { jobState: "downloading", lastPolledAt: iso() },
    { now: iso, locator: loc },
  );
  const clipPath = join(paths(root).takeDir(ids.characterId, ids.actionId, ids.takeId), "clip.mp4");
  let dl;
  renew?.(); // extend the lease before the (possibly slow) download so no second runner steals it (I6)
  try {
    dl = await provider.fetchResult(rec.providerJobId, clipPath, ctx);
  } catch (e) {
    // §5.8: an expired/failed download re-polls, never books a charge, never resolves to zero (timeout -> unknown).
    console.error(`[sprite-studio] download failed for ${ids.takeId}: ${e.message}`);
    return onProviderTrouble(root, ids, rec, opts);
  }
  // Provider SUCCESS = charged: a real figure is booked measured, else the reserved bound stands in (I4 + C1).
  const usd =
    typeof providerBilling?.usd === "number" && Number.isFinite(providerBilling.usd)
      ? providerBilling.usd
      : null;
  const after = resolveTakeReservation(
    root,
    { operationId: rec.operationId, takeId: ids.takeId },
    billingOf(rec),
    { status: "charged", usd },
  );
  // Register the charged clip BEFORE extraction: a failed import still leaves the paid clip on record.
  recordTake(storeRepoRoot(root), { rec, after, clipPath });
  const provenance = { ...(rec.provenanceMeta ?? {}), takeId: ids.takeId, generatedAt: iso() };
  let importResult = null;
  renew?.(); // and again before extraction, which can also outlast the base lease (I6)
  try {
    // The job's frozen checkout (absent: main) is where the import auto-selects the take (§9.6).
    const target = rec.checkout ?? undefined;
    importResult = await importFn(root, ids, {
      clipPath,
      provenance,
      download: dl,
      now: iso,
      target,
    });
  } catch (e) {
    // Provider already charged; a local extraction failure is a failure OF charged bytes — the spend STANDS, finalized failed for a human.
    finalizeJob(root, ids.takeId, {
      jobState: "failed",
      billing: after,
      error: `import failed: ${e.message}`,
      result: { provenance, clip: dl },
      now: iso,
      locator: loc,
    });
    return { jobState: "failed", error: e.message };
  }
  // The four provenance fields land on the take record for the sheet.
  patchJobRecord(root, ids.takeId, { provenance, clip: dl }, { now: iso, locator: loc });
  finalizeJob(root, ids.takeId, {
    jobState: "succeeded",
    billing: after,
    result: { provenance, clip: dl, import: importResult ?? null },
    now: iso,
    locator: loc,
  });
  return { jobState: "succeeded", provenance };
}

// Turn one provider poll result into the next persisted state. `rec` is the take BEFORE this poll.
export async function dispatchPoll(root, ids, rec, status, opts) {
  const { iso, loc, now, backoffMs } = opts;
  const { state, billing } = status;
  if (state === "pending" || state === "running") {
    patchJobRecord(
      root,
      ids.takeId,
      {
        jobState: "running",
        providerErrorCount: 0,
        pollAttempts: (rec.pollAttempts ?? 0) + 1,
        lastPolledAt: iso(),
        nextPollAt: schedule(now, backoffMs, rec.pollAttempts ?? 0),
      },
      { now: iso, locator: loc },
    );
    return { rescheduled: true, jobState: "running" };
  }
  // An unmapped provider status is trouble, never a silent outcome.
  if (state === "unknown") return onProviderTrouble(root, ids, rec, opts);
  if (state === "failed" || state === "cancelled") {
    const after = resolveTakeReservation(
      root,
      { operationId: rec.operationId, takeId: ids.takeId },
      billingOf(rec),
      { ...billing, confirmed: billing?.status === "not-charged" },
    );
    // A provider terminal failure whose billing we could NOT confirm leaves the reservation RETAINED
    // (billingStatus unknown). An ordinary `failed`/`cancelled` would bucket it "nothing owed", hiding a
    // possibly-charged reservation — land it UNRESOLVED so job-outcome reports follow-up is owed (I7).
    if (after.billingStatus === "unknown") {
      finalizeJob(root, ids.takeId, {
        jobState: "provider-failed-unknown",
        billing: after,
        error: status.error?.message ?? null,
        result: { providerTerminalState: state },
        now: iso,
        locator: loc,
      });
      return { jobState: "provider-failed-unknown", providerTerminalState: state };
    }
    finalizeJob(root, ids.takeId, {
      jobState: state,
      billing: after,
      error: status.error?.message ?? null,
      now: iso,
      locator: loc,
    });
    return { jobState: state };
  }
  return onSucceeded(root, ids, rec, opts, billing);
}

// The default clip handoff. The finished clip is already in the take dir; the endpoint (Task 10) passes
// the M1 import queue's extraction as `importFn`. Provenance is recorded by onSucceeded regardless, so
// the default seam is a no-op that never fails the take.
export async function defaultImport() {
  return { ok: true, extracted: false };
}
