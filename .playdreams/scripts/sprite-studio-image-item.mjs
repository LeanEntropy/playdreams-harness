// ONE image, end to end: pre-flight, lease, the irreversible call, the commit, the money.
// Lifted out of sprite-studio-images.mjs so that file stays the BATCH transaction and this stays
// the item — and because that file was at the binding 300-line cap.
//
// The invariant this file carries whole: EVERY failure path records the spend. A rejected alpha,
// a refused prompt and a mid-flight crash each resolve billing exactly as a success does —
// charged, released, or left explicitly unknown and still counting against the cap.
//
// No lock is held across the provider call. The per-image job lock is an expiry lock with no
// renewal and guards only the short record transactions below; the long-running work is governed
// by the job LEASE (beginLease), which is renewed for the whole call.
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { applyBillingOutcome, ledgerEventFor, newBilling } from "./sprite-studio-billing.mjs";
import { markBatchSubmitted, resolveItem } from "./sprite-studio-budget.mjs";
import { buildImageArgv, composePrompt, promptSha256 } from "./sprite-studio-image-args.mjs";
import { commitImage } from "./sprite-studio-image-commit.mjs";
import { planFor } from "./sprite-studio-image-plan.mjs";
import {
  createJobRecord,
  finalizeJob,
  markSubmitted,
  markSubmitting,
} from "./sprite-studio-jobs.mjs";
import { closedElsewhere, givenUpElsewhere } from "./sprite-studio-jobs-recover.mjs";

/**
 * An item that never reached the CLI. Deliberately NOT routed through applyBillingOutcome, whose
 * "not-charged" is gated on the PROVIDER having reported it: no provider was asked here at all,
 * which is the stronger statement. Leaving the share reserved instead would pin it against the
 * cap forever for a spend that provably cannot have happened.
 */
export function releaseUnsubmitted(root, operationId, imageId, usd, reason) {
  try {
    resolveItem(root, { op: operationId, kind: "released", usd, item: imageId, reason });
  } catch (e) {
    console.error(`[sprite-studio] could not release ${operationId}/${imageId}: ${e.message}`);
  }
}

export const RECEIPT_AUDIT = "accept-receipts.jsonl"; // under jobs/; the sweep reads only *.json

/**
 * submitting -> submitted with the provider's id. A failed write (a busy job lock, say) is retried
 * with a bounded exponential backoff; if every attempt fails the id is kept in an audit line
 * (jobs/accept-receipts.jsonl) so a human can still collect by it. Never thrown: the call is
 * already paid. Resolves true when the id landed on the record.
 */
export async function recordAccepted(root, imageId, r, now, o = {}) {
  const {
    attempts = 5,
    baseMs = 50,
    sleep = (ms) => new Promise((res) => setTimeout(res, ms)),
    mark = markSubmitted,
  } = o;
  let last = null;
  for (let i = 0; i < attempts; i++) {
    try {
      mark(root, imageId, { providerJobId: r.requestId, tokenSlot: r.tokenSlot, now });
      return true;
    } catch (e) {
      last = e;
      if (i < attempts - 1) await sleep(baseMs * 2 ** i);
    }
  }
  console.error(
    `[sprite-studio] could not record ${imageId}'s request id after ${attempts} attempts: ${last?.message}`,
  );
  try {
    const dir = join(root, "jobs");
    mkdirSync(dir, { recursive: true });
    const line = {
      at: new Date().toISOString(),
      ...(o.ids ?? { imageId }), // a video take names its character, action and take
      backend: r.backend ?? null,
      requestId: r.requestId,
      tokenSlot: r.tokenSlot ?? null,
      error: `${last?.code ?? "no code"} ${last?.message ?? ""}`.trim(),
    };
    appendFileSync(join(dir, RECEIPT_AUDIT), `${JSON.stringify(line)}\n`);
  } catch (e) {
    console.error(`[sprite-studio] could not write the receipt audit for ${imageId}: ${e.message}`);
  }
  return false;
}

export async function runOne(root, opts, imageId, deps) {
  const { runCli, repoRoot, now, perItemUsd, leaseTtlMs, heartbeatMs, beginLease, targetRoot } =
    deps;
  const before = newBilling({ estimatedUsd: perItemUsd, reservedUsd: perItemUsd });
  let stopLease = null;
  let plan = null;
  let composed = null;

  // 1. Shaping the request, the record, the lease and the submitted marker all happen BEFORE the
  // irreversible call — so they are all inside this try. A throw in here predates any provider
  // contact, so the reservation is released, and it is RETURNED rather than rethrown so one
  // item's pre-flight failure cannot abandon the batch. (R35: planFor, composePrompt and
  // randomUUID are inside the try, not above it.)
  try {
    plan = planFor(root, opts, imageId);
    composed = composePrompt(plan);
    const clientRequestId = `crq_${randomUUID()}`;
    createJobRecord(root, {
      itemId: imageId,
      // Provenance on the record, never an address. Null when the image has no subject.
      characterId: opts.characterId ?? null,
      operationId: opts.operationId,
      clientRequestId,
      idempotencyKey: opts.idempotencyKey,
      kind: "image",
      request: {
        backend: plan.backend,
        model: plan.model,
        size: plan.size,
        quality: plan.quality,
        op: plan.refs.length ? "edits" : "generations",
        promptSha256: promptSha256(composed),
      },
      estimatedUsd: perItemUsd,
      reservedUsd: perItemUsd,
      // What a restart needs to COLLECT this image by its provider id and commit it as this call
      // would have (sprite-studio-jobs-collect.mjs); never used to submit again.
      // targetRoot: the checkout a job's --out is delivered into, so a collected image lands there too.
      resume: {
        opts: JSON.parse(JSON.stringify(opts)),
        perItemUsd,
        ...(targetRoot ? { targetRoot } : {}),
      },
      now,
    });
    // Renewed for the whole call: without a heartbeat inside its TTL a slow-but-healthy call looks
    // dead to recoverJobs, which forces submitted-without-job-id — a false-positive reconciliation.
    stopLease = beginLease(root, imageId, {
      owner: clientRequestId,
      ttlMs: leaseTtlMs,
      heartbeatMs,
    });
    markSubmitting(root, imageId, { now });
    markBatchSubmitted(root, { operationId: opts.operationId, items: [imageId] });
  } catch (e) {
    stopLease?.();
    releaseUnsubmitted(
      root,
      opts.operationId,
      imageId,
      perItemUsd,
      `never submitted: ${e.message}`,
    );
    // Best-effort: the record may be exactly what failed to be written. One left in "reserved"
    // with its reservation already released would read to the recovery sweep as resumable work
    // forever.
    try {
      finalizeJob(root, imageId, {
        jobState: "failed",
        billing: { ...before, billingStatus: "not-charged", actualUsd: 0, reservedUsd: 0 },
        error: e.message,
        now,
      });
    } catch (err) {
      // The ledger release above stands either way. Logged, never swallowed: "the record never
      // landed" (NOT_FOUND) and "it landed and could not be closed" (a busy lock, a refused write)
      // are different facts, and the second leaves a record the restart sweep will judge.
      console.error(
        `[sprite-studio] could not finalize pre-flight failure for ${imageId}: ${err.code ?? "no code"} ${err.message}`,
      );
    }
    return {
      imageId,
      ok: false,
      slug: null,
      boundTo: null,
      error: e.message,
      verdict: null,
      billingStatus: "not-charged",
      actualUsd: 0,
    };
  }

  let outcome = { status: "unknown", usd: null };
  let failure = null;
  let item = null;
  const receipts = []; // id writes still retrying; settled before the record is closed
  try {
    // The child draws on this item's reservation (operationId + imageId); job reaches an
    // in-process runner only.
    // The provider's request id lands on the record the moment it is accepted (the receipt).
    const onAccepted = (r) => receipts.push(recordAccepted(root, imageId, r, now, deps.receipt));
    const run = await runCli({
      argv: buildImageArgv(plan),
      cwd: repoRoot,
      imageId,
      operationId: opts.operationId,
      job: opts.job,
      onAccepted,
    });
    item = run.results?.[0] ?? { ok: false, error: `no result (exit ${run.code})` };
    // The provider's billed figure when it reports one (google usageMetadata), else the quote.
    if (item.ok)
      outcome = { status: "charged", usd: item.actualCostUsd ?? item.estCostUsd ?? null };
    else {
      failure = item.error ?? "the backend reported a failure with no message";
      outcome = item.billing ?? { status: "unknown", usd: null };
    }
  } catch (e) {
    // Unknown is NEVER converted to zero: the call may have run and billed.
    failure = e.message;
    outcome = { status: "unknown", usd: null };
  } finally {
    await Promise.allSettled(receipts);
    stopLease();
  }
  const theirs = closedElsewhere(root, imageId);
  if (theirs) return theirs;

  let stored = null;
  let verdict = null;
  try {
    if (item?.ok) {
      const committed = commitImage(root, opts, plan, imageId, item, composed, {
        billing: {
          status: outcome.status,
          usd: outcome.usd ?? perItemUsd,
          basis: outcome.usd == null ? "declared" : "measured",
        },
        now,
      });
      verdict = committed.verdict;
      stored = committed.stored;
      if (committed.failure) failure = committed.failure; // the spend happened anyway
      // The staged file is kept in tmp/ on failure so it can be inspected; removed on success.
      // `force` ignores ENOENT and NOTHING else — an EPERM/EBUSY on Windows still throws, which
      // is why this sits inside the try rather than after it (R38).
      if (stored) rmSync(item.outPath, { force: true });
    }
  } catch (e) {
    // R34. An unreadable, undecodable or unstorable output is a LOCAL failure of bytes the
    // provider already charged for. It must not skip the resolution tail below (which would
    // strand the job at "submitting" with the charge unrecorded) and must not escape into the
    // batch catch (which would discard the results of every item that already committed).
    failure = e.message;
  }

  // 2. Resolve billing and the reservation, in that order. ledgerEventFor returns null when the
  // status did not change (the unknown -> unknown crash path); resolveItem(root, null) would
  // throw a raw TypeError, so it is filtered here, never called speculatively.
  const after = applyBillingOutcome(before, outcome);
  const event = ledgerEventFor(after, before, { op: opts.operationId, item: imageId });
  if (event)
    try {
      resolveItem(root, event);
    } catch (e) {
      // The ledger append failed. finalizeJob below still persists the resolved billing on the job
      // record, which is what a reconciler replays from — so keep going rather than leave the job
      // at "submitting" with the charge recorded nowhere at all.
      console.error(`[sprite-studio] ledger resolution failed for ${imageId}: ${e.message}`);
    }
  const ok = Boolean(stored) && !failure;
  try {
    finalizeJob(root, imageId, {
      jobState: ok
        ? "succeeded"
        : after.billingStatus === "unknown"
          ? "timed-out-unknown"
          : "failed",
      billing: after,
      error: failure,
      result: stored ? { imageId, slug: stored.slug, boundTo: stored.boundTo } : null,
      now,
    });
  } catch (e) {
    const closed = e.code === "ALREADY_TERMINAL" && closedElsewhere(root, imageId);
    if (closed) return closed; // closed while this host was storing its copy
    // Given up as unknown by another host: it stays so, still counted and never sent again.
    if (after.billingStatus !== "unknown" || !givenUpElsewhere(root, imageId)) throw e;
  }
  return {
    imageId,
    ok,
    slug: stored?.slug ?? null,
    boundTo: stored?.boundTo ?? null,
    error: failure,
    verdict,
    billingStatus: after.billingStatus,
    actualUsd: after.actualUsd,
  };
}
