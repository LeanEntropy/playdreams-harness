// The VIDEO-TAKE lifecycle — the polling sibling of the image runOne (sprite-studio-image-item.mjs).
// A take rides the SAME job state machine (sprite-studio-jobs.mjs) through a take-record LOCATOR, so
// its lifecycle lives in take.json in the take directory: reserved -> submitting -> submitted ->
// running -> downloading -> succeeded, with timed-out-unknown and submitted-without-job-id exactly as
// an image has them. There is NO second job system — only a different record file. It owns NO provider
// code and NO pricing: the Veo adapter is driven through the injected `provider` + `ctx`, and every
// terminal path records the spend through sprite-studio-take-resolve.mjs (which can never turn an
// `unknown` into a zero). The browser never calls any of this; only the runner does.

import { ctxForJob } from "./lib/runcomfy-tokens.mjs";
import { newBilling } from "./sprite-studio-billing.mjs";
import { markBatchSubmitted } from "./sprite-studio-budget.mjs";
import { readJson, withLock } from "./sprite-studio-fs.mjs";
import { beginLease as beginLeaseDefault } from "./sprite-studio-image-run.mjs";
import {
  claimLease,
  createJobRecord,
  markSubmitted,
  markSubmitting,
  patchCore,
  patchJobRecord,
  readJobRecord,
  releaseLease,
  TERMINAL,
} from "./sprite-studio-jobs.mjs";
import { recoverOne } from "./sprite-studio-jobs-recover.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { snapshotTakeRefs, storeRepoRoot } from "./sprite-studio-take-provenance.mjs";
import {
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_MAX_PROVIDER_ERRORS,
  DEFAULT_TIMEOUT_MS,
  defaultBackoff,
  defaultImport,
  dispatchPoll,
  onProviderTrouble,
  onSubmitError,
  releaseUnsubmittedTake,
  toUnknown,
} from "./sprite-studio-take-resolve.mjs";

const isoNow = () => new Date().toISOString();

/** Where a take's job record and lock live: take.json in the take dir, NOT jobs/<imageId>.json. */
export function takeLocator(root, { characterId, actionId, takeId }) {
  const p = paths(root);
  return {
    record: p.takeRecord(characterId, actionId, takeId),
    lock: p.takeJobLock(characterId, actionId, takeId),
    tmp: p.tmp,
  };
}

export const readTakeJob = (root, ids) => readJobRecord(root, ids.takeId, takeLocator(root, ids));

// Create-or-CLAIM the take record for submit, atomically under the take lock (C3). submitTake used to
// createJobRecord unconditionally, which OVERWRITES take.json — so a crashed-then-retried submit could
// erase a `submitting` / `submitted-without-job-id` / terminal record (its manual guard) and POST a
// second, double-charging paid call. This proceeds ONLY when there is no record, or the record is a
// fresh `reserved` one with no provider job id and no LIVE lease (a crash BEFORE the irreversible POST,
// safe to resume). It then sets OUR lease inside the same lock so a concurrent claimer sees it taken.
// For anything else it returns { claimed:false, rec } and the caller must NOT overwrite or re-POST.
function claimTakeForSubmit(
  root,
  ids,
  createFields,
  loc,
  { leaseOwner, leaseTtlMs = 60_000, iso },
) {
  return withLock(loc.lock, () => {
    const existing = readJson(loc.record, null);
    if (existing) {
      const leaseLive =
        existing.lease &&
        Number.isFinite(existing.lease.expiresAt) &&
        existing.lease.expiresAt > Date.now();
      if (existing.jobState !== "reserved" || existing.providerJobId || leaseLive)
        return { claimed: false, rec: existing };
    }
    if (!existing)
      createJobRecord(root, { itemId: ids.takeId, ...createFields, now: iso, locator: loc });
    patchCore(
      root,
      ids.takeId,
      { lease: { owner: leaseOwner, expiresAt: Date.now() + leaseTtlMs } },
      iso,
      loc,
    );
    return { claimed: true };
  });
}

// Submit ONE take. The reservation (the ledger `reserved` event) is Task 10's; this is the lifecycle
// submit the endpoint calls after reserving. Record, lease and the submitting marker all land BEFORE
// the irreversible provider.submit, so a crash before it costs nothing and a crash during it recovers.
export async function submitTake(root, ids, opts, deps) {
  const {
    provider,
    ctx,
    iso = isoNow,
    beginLease = beginLeaseDefault,
    leaseTtlMs,
    heartbeatMs,
  } = deps;
  const loc = takeLocator(root, ids);
  const {
    operationId,
    clientRequestId,
    idempotencyKey,
    request,
    estimatedUsd,
    reservedUsd,
    providerId,
    modelId,
    promptSha256,
    characterId = ids.characterId,
    actor,
    checkout,
  } = opts;
  const before = newBilling({ estimatedUsd, reservedUsd });
  // The create-only claim: refuse to clobber a record that may already be paid for, never re-POST.
  const claim = claimTakeForSubmit(
    root,
    ids,
    {
      characterId,
      operationId,
      clientRequestId,
      idempotencyKey,
      kind: "take",
      request,
      estimatedUsd,
      reservedUsd,
    },
    loc,
    { leaseOwner: clientRequestId, leaseTtlMs, iso },
  );
  if (!claim.claimed) {
    // A prior attempt owns this take (mid-submit, manual dead-end, or terminal). Hand it to recovery,
    // which decides manual-vs-resume WITHOUT ever resubmitting — never a second paid POST.
    const action = claim.rec.jobState === "reserved" ? "owned-elsewhere" : "manual-reconciliation";
    return { ok: false, jobState: claim.rec.jobState, action, alreadyClaimed: true };
  }
  let stopLease = null;
  try {
    // The origin facts the finished take will name for the sheet's provenance, carried from the
    // start so a success does not have to reconstruct them.
    patchJobRecord(
      root,
      ids.takeId,
      // `refs` snapshots the conditioning frames NOW, so a later edit cannot rewrite what was sent.
      {
        provenanceMeta: {
          providerId,
          modelId,
          promptSha256,
          refs: snapshotTakeRefs(storeRepoRoot(root), request),
          ...(actor ? { actor } : {}),
        },
        // The checkout the finished take is auto-selected in (absent: main), frozen with the job.
        ...(checkout ? { checkout } : {}),
      },
      { now: iso, locator: loc },
    );
    stopLease = beginLease(root, ids.takeId, {
      owner: clientRequestId,
      ttlMs: leaseTtlMs,
      heartbeatMs,
      locator: loc,
    });
    markSubmitting(root, ids.takeId, { now: iso, locator: loc });
    markBatchSubmitted(root, { operationId, items: [ids.takeId] });
  } catch (e) {
    stopLease?.();
    return releaseUnsubmittedTake(root, {
      operationId,
      ids,
      before,
      reason: `never submitted: ${e.message}`,
      error: e.message,
      iso,
      loc,
    });
  }
  let res = null;
  try {
    res = await provider.submit(request, ctx);
  } catch (e) {
    stopLease?.();
    return onSubmitError(root, { operationId, ids, before, error: e, iso, loc });
  }
  stopLease?.();
  const rec = markSubmitted(root, ids.takeId, {
    providerJobId: res.providerJobId,
    tokenSlot: res.tokenSlot,
    now: iso,
    locator: loc,
  });
  // Free the lease so the poller (this process or a fresh one) can claim it. The persisted
  // providerJobId is the guard against a second submit — recovery resumes, never re-submits.
  releaseLease(root, ids.takeId, { locator: loc });
  return { ok: true, jobState: rec.jobState, providerJobId: rec.providerJobId };
}

/** The restart decision for ONE take — recoverOne verbatim through the take locator. */
export function recoverTake(root, ids, { now = Date.now, iso = isoNow } = {}) {
  return recoverOne(root, ids.takeId, now, iso, takeLocator(root, ids));
}

// Advance ONE take one step. Lease-owned and idempotent: only the lease owner polls, downloads or
// finalizes, so two runners never double-poll or double-charge. A restart calls this and it RESUMES
// from the persisted state (providerJobId) — it never submits.
export async function advanceTake(root, ids, deps) {
  const {
    provider,
    ctx,
    now = Date.now,
    iso = isoNow,
    importFn = defaultImport,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxProviderErrors = DEFAULT_MAX_PROVIDER_ERRORS,
    owner = "runner",
    backoffMs = defaultBackoff,
  } = deps;
  const loc = takeLocator(root, ids);
  // Renew our lease using the SAME injected clock the claim uses, so a heartbeat extends the lease as
  // wall-time advances (in prod `now` is Date.now; in a test with a fixed clock it is a harmless no-op).
  const renew = () => {
    try {
      claimLease(root, ids.takeId, { owner, ttlMs: DEFAULT_LEASE_TTL_MS, now, locator: loc });
    } catch (e) {
      console.error(`[sprite-studio] take lease renewal failed for ${ids.takeId}: ${e.message}`);
    }
  };
  const opts = { provider, ctx, iso, importFn, loc, now, maxProviderErrors, backoffMs, renew };
  try {
    claimLease(root, ids.takeId, { owner, ttlMs: DEFAULT_LEASE_TTL_MS, now, locator: loc });
  } catch (e) {
    if (e.code === "LEASE_HELD") return { action: "owned-elsewhere" };
    throw e;
  }
  // A single advance can outlast the base TTL (a slow poll, a minutes-long download, a long
  // extraction). Renew on a timer AND at each blocking boundary (onSucceeded calls opts.renew), so a
  // second runner can never claim the lock mid-advance and double-poll or double-charge (I6).
  const beat = setInterval(renew, DEFAULT_LEASE_TTL_MS / 5);
  beat.unref?.();
  let released = false;
  try {
    const rec = readJobRecord(root, ids.takeId, loc);
    if (TERMINAL.has(rec.jobState)) return { jobState: rec.jobState, done: true };
    opts.ctx = ctxForJob(ctx, rec); // poll / download / cancel with the token that submitted it
    if (!rec.providerJobId) {
      // submitting / reserved with no handle is not a polling state — release our lease and hand it
      // to recovery, which decides manual-vs-resume WITHOUT ever resubmitting.
      releaseLease(root, ids.takeId, { locator: loc });
      released = true;
      return recoverTake(root, ids, { now, iso });
    }
    const submittedMs = Date.parse(rec.submittedAt ?? rec.createdAt);
    if (Number.isFinite(submittedMs) && now() - submittedMs > timeoutMs)
      return await toUnknown(root, ids, rec, { provider, ctx: opts.ctx, iso, loc });
    let status;
    try {
      status = await provider.poll(rec.providerJobId, opts.ctx);
    } catch (e) {
      console.error(`[sprite-studio] poll failed for ${ids.takeId}: ${e.message}`);
      return onProviderTrouble(root, ids, rec, opts);
    }
    return await dispatchPoll(root, ids, rec, status, opts);
  } finally {
    clearInterval(beat);
    if (!released)
      try {
        releaseLease(root, ids.takeId, { locator: loc });
      } catch (e) {
        console.error(`[sprite-studio] could not release take lease ${ids.takeId}: ${e.message}`);
      }
  }
}
