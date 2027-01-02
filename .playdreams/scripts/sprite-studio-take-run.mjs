// The VIDEO-TAKE lifecycle — the polling sibling of the image runOne (sprite-studio-image-item.mjs).
// A take rides the SAME job state machine (sprite-studio-jobs.mjs) through a take-record LOCATOR, so
// its lifecycle lives in take.json in the take directory: reserved -> submitting -> submitted ->
// running -> downloading -> succeeded, with timed-out-unknown and submitted-without-job-id exactly as
// an image has them. There is NO second job system — only a different record file. It owns NO provider
// code and NO pricing: the adapter is driven through the injected `provider` + `ctx`, and every
// terminal path records the spend through sprite-studio-take-resolve.mjs (which can never turn an
// `unknown` into a zero). The browser never calls any of this; only the runner does.

import { randomUUID } from "node:crypto";
import { ctxForJob } from "./lib/runcomfy-tokens.mjs";
import { newBilling } from "./sprite-studio-billing.mjs";
import { markBatchSubmitted } from "./sprite-studio-budget.mjs";
import { readJson, withLock } from "./sprite-studio-fs.mjs";
import { recordAccepted } from "./sprite-studio-image-item.mjs";
import { beginLease as beginLeaseDefault } from "./sprite-studio-image-run.mjs";
import {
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
import { underLease } from "./sprite-studio-take-lease.mjs";
import { snapshotTakeRefs, storeRepoRoot } from "./sprite-studio-take-provenance.mjs";
import {
  defaultImport,
  dispatchPoll,
  onSubmitError,
  releaseUnsubmittedTake,
} from "./sprite-studio-take-resolve.mjs";
import {
  askCtx,
  DEFAULT_MAX_PROVIDER_ERRORS,
  DEFAULT_TIMEOUT_MS,
  defaultBackoff,
  onProviderTrouble,
} from "./sprite-studio-take-wait.mjs";

const isoNow = () => new Date().toISOString();
const OWNED_ELSEWHERE = { action: "owned-elsewhere" };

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
    choiceAtSend,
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
        // What was chosen then: a late take replaces no later choice (sprite-studio-take-choice.mjs).
        ...(choiceAtSend ? { choiceAtSend } : {}),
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
    // The adapter pays from this take's own reservation (video-spend.mjs), once.
    res = await provider.submit(request, {
      ...ctx,
      spendItem: `${operationId}/${ids.takeId}`,
      spendCwd: storeRepoRoot(root) ?? undefined,
    });
  } catch (e) {
    stopLease?.();
    return onSubmitError(root, { operationId, ids, before, error: e, iso, loc });
  }
  // The job number goes to disk before anything else: with it any later host collects the video,
  // without it a paid job is lost. A busy lock is retried, and the last resort is an audit line.
  const { providerJobId, tokenSlot } = res;
  const receipt = { backend: opts.providerId, requestId: providerJobId, tokenSlot };
  const mark = (r, id, o) => markSubmitted(r, id, { ...o, locator: loc });
  const saved = await recordAccepted(root, ids.takeId, receipt, iso, { mark, ids });
  stopLease?.();
  // Free the lease so the poller (this process or a fresh one) can claim it. The persisted
  // providerJobId is the guard against a second submit — recovery resumes, never re-submits.
  releaseLease(root, ids.takeId, { locator: loc, owner: clientRequestId });
  if (saved) return { ok: true, jobState: "submitted", providerJobId };
  const error = `the provider accepted job ${providerJobId}, but it could not be saved with the take; it is kept in jobs/accept-receipts.jsonl`;
  return { ok: false, jobState: "submitting", error };
}

/** The restart decision for ONE take — recoverOne verbatim through the take locator. */
export function recoverTake(root, ids, { now = Date.now, iso = isoNow } = {}) {
  return recoverOne(root, ids.takeId, now, iso, takeLocator(root, ids));
}

/** What the poll handlers of one take need; reconcile uses the same defaults. */
export const pollOpts = (deps, rec, loc, renew) => ({
  provider: deps.provider,
  // poll / download with the token that submitted it
  ctx: askCtx(ctxForJob(deps.ctx, rec), rec),
  now: deps.now ?? Date.now,
  iso: deps.iso ?? isoNow,
  importFn: deps.importFn ?? defaultImport,
  timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  maxProviderErrors: deps.maxProviderErrors ?? DEFAULT_MAX_PROVIDER_ERRORS,
  backoffMs: deps.backoffMs ?? defaultBackoff,
  ...{ loc, renew },
});

// Advance ONE take one step. Lease-owned and idempotent: only the lease owner polls, downloads or
// finalizes, so two runners never double-poll or double-charge. A restart calls this and it RESUMES
// from the persisted state (providerJobId) — it never submits. It always asks first: a job that was
// finished while nobody could ask is collected, however long ago that was.
export async function advanceTake(root, ids, deps) {
  // The default owner is unique per call: two hosts never share a lease.
  const { now = Date.now, iso = isoNow, owner = `runner_${randomUUID()}` } = deps;
  const loc = takeLocator(root, ids);
  let out;
  try {
    out = await underLease(root, ids, { owner, now, loc }, async (renew) => {
      const rec = readJobRecord(root, ids.takeId, loc);
      if (TERMINAL.has(rec.jobState)) return { jobState: rec.jobState, done: true };
      if (!rec.providerJobId) return null;
      const opts = pollOpts(deps, rec, loc, renew);
      let status;
      try {
        status = await opts.provider.poll(rec.providerJobId, opts.ctx);
      } catch (e) {
        console.error(`[sprite-studio] poll failed for ${ids.takeId}: ${e.message}`);
        return onProviderTrouble(root, ids, rec, opts, e);
      }
      if (!renew()) return OWNED_ELSEWHERE;
      return await dispatchPoll(root, ids, rec, status, opts);
    });
  } catch (e) {
    if (e.code === "LEASE_HELD") return OWNED_ELSEWHERE;
    throw e;
  }
  // submitting / reserved with no handle is not a polling state — hand it, with the lease released, to
  // recovery, which decides manual-vs-resume WITHOUT ever resubmitting.
  return out ?? recoverTake(root, ids, { now, iso });
}
