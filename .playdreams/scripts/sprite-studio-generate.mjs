// The video-take BATCH transaction — the take analogue of sprite-studio-images.mjs. It owns the
// reservation over N takes (§5.6, priced at the batch WORST CASE up front, never per item), the take
// ids, the DURABLE idempotency replay, and the release of any take a stopped batch never submitted.
// It owns NO provider code and NO pricing table (the adapter's estimateCost is the sole authority)
// and it NEVER retries a submission — a failed submit is reported, never auto-resubmitted.
//
// The reserve() transaction runs allocate() INSIDE ledger.lock: allocate takes the character's
// store.lock (allocateTake) and writes each take's reserved take.json — always ledger.lock outer,
// store.lock inner, the one order the whole subsystem uses. A repeat with the same Idempotency-Key
// returns the ORIGINAL take ids from disk and makes NO second reservation and NO second submit.

import { spendCaps } from "./spend-limits.mjs";
import { newBilling } from "./sprite-studio-billing.mjs";
import { reserve } from "./sprite-studio-budget.mjs";
import { checkoutOf } from "./sprite-studio-checkout-state.mjs";
import { buildTakeRequest, promptSha256 } from "./sprite-studio-generate-request.mjs";
import {
  createJobRecord,
  markSubmittedWithoutJobId,
  readJobRecord,
} from "./sprite-studio-jobs.mjs";
import { NOT_STARTED } from "./sprite-studio-paid-work.mjs";
import { choiceNow } from "./sprite-studio-take-choice.mjs";
import { storeRepoRoot } from "./sprite-studio-take-provenance.mjs";
import { releaseUnsubmittedTake } from "./sprite-studio-take-resolve.mjs";
import { submitTake, takeLocator } from "./sprite-studio-take-run.mjs";
import { allocateTake } from "./sprite-studio-takes.mjs";
import { getProvider } from "./video-providers/index.mjs";
import { videoCall } from "./video-spend.mjs";

const isoNow = () => new Date().toISOString();

/** The wire view of a take's job record: the four billing numbers, its state and its progress. */
export function billingView(takeId, rec) {
  return {
    takeId,
    jobState: rec.jobState,
    providerJobId: rec.providerJobId ?? null,
    estimatedUsd: rec.estimatedUsd,
    reservedUsd: rec.reservedUsd,
    billingStatus: rec.billingStatus,
    actualUsd: rec.actualUsd,
    progress: rec.progress ?? null,
    error: rec.error ?? null,
    // false: this provider can't stop a job. keptTake: the take that stayed chosen when this one came.
    canCancel: getProvider(rec.provenanceMeta?.providerId)?.info.canCancel !== false,
    problem: rec.savedClip?.problem ?? null, // the clip is on disk, but can't be opened here
    keptTake: rec.result?.import?.keptTake ?? null,
  };
}

// One take's state for a replay answer, WITHOUT collapsing why a record could not be read (the
// images.mjs replayResult posture): an ABSENT record is reserved-never-submitted; anything that
// exists but will not read is `jobState:null` — never reported as in flight, since it may be billed.
function takeState(root, ids) {
  let rec;
  try {
    rec = readJobRecord(root, ids.takeId, takeLocator(root, ids));
  } catch (e) {
    if (e.code === "NOT_FOUND") return { takeId: ids.takeId, jobState: "reserved" };
    return { takeId: ids.takeId, jobState: null, reason: e.code ?? "UNREADABLE" };
  }
  return billingView(ids.takeId, rec);
}

// allocate(): allocate `count` takes and write each a canonical `reserved` take.json (§5.6 step 5),
// so a crash between the reservation and the first submit leaves a visible reserved record and
// submitTake's create-only claim resumes it without clobbering. Runs inside ledger.lock.
function allocateReservedTakes(root, o) {
  const ids = [];
  for (let i = 0; i < o.count; i++) {
    const { takeId } = allocateTake(root, o.characterId, o.actionId, { now: o.now });
    createJobRecord(root, {
      itemId: takeId,
      characterId: o.characterId,
      operationId: o.operationId,
      clientRequestId: `${o.operationId}:${takeId}`,
      idempotencyKey: o.idempotencyKey,
      kind: "take",
      request: o.request,
      conditioningRefs: o.conditioningRefs,
      estimatedUsd: o.perTakeUsd,
      reservedUsd: o.perTakeUsd,
      now: o.now,
      locator: takeLocator(root, { characterId: o.characterId, actionId: o.actionId, takeId }),
    });
    ids.push(takeId);
  }
  return ids;
}

/**
 * Reserve the batch worst case, then submit each take. `opts` carries the request fields, the
 * operationId/idempotencyKey/requestDigest and the run/caps context; `deps` injects the provider,
 * its transport ctx, and (for tests) the submit/release seams. Returns the take ids, the reserved
 * total, whether it replayed, per-take results and the ids actually submitted this call.
 *
 * A BUDGET_EXCEEDED (402) from reserve() throws BEFORE anything is allocated or spent. After the
 * reservation commits this never throws for a per-take failure — it stops the batch, releases the
 * un-submitted takes' reserved share, and reports exactly which takes were submitted.
 */
export async function generateTakes(root, opts, deps = {}) {
  const {
    characterId,
    actionId,
    model,
    prompt,
    durationSec,
    aspectRatio,
    resolution,
    conditioning,
    conditioningImages,
    conditioningRefs, // explicit start/end picks: { role, sha256, blob, artId|imageId, path }
    count,
    operationId,
    idempotencyKey,
    requestDigest = null,
    runStartedAt,
    caps = spendCaps(storeRepoRoot(root) ?? ".", process.env), // the project's own limits
    approved = false, // the call passed an approval (reserve's approval threshold)
    now = isoNow,
    actor, // a playdreams tool call's art actor, recorded with each clip (else human:studio-ui)
    checkout, // the generating call's linked checkout: where the finished take is auto-selected
  } = opts;
  const {
    provider,
    ctx,
    estimateCost = provider?.estimateCost,
    submit = submitTake,
    release = releaseUnsubmittedTake,
    beginLease,
    leaseTtlMs,
    iso = now,
    paid, // the host's paid work (sprite-studio-paid-work.mjs); none for a command
  } = deps;

  const baseRequest = buildTakeRequest({
    modelId: model,
    prompt,
    durationSec,
    aspectRatio,
    resolution,
    conditioning,
    conditioningImages,
  });
  const providerId = provider?.info?.providerId ?? "google";
  const finalPromptSha = promptSha256(baseRequest.prompt);
  const perTakeUsd = estimateCost(baseRequest).upperBoundUsd;
  const batchWorstCase = perTakeUsd * count;
  const idsFor = (takeId) => ({ characterId, actionId, takeId });

  const reservation = reserve(root, {
    operationId,
    idempotencyKey,
    count,
    worstCaseUsd: batchWorstCase,
    requestDigest,
    caps,
    approved,
    runStartedAt,
    now,
    // The video model's own monthly cap (model-budget.mjs) holds the takes' share.
    models: baseRequest.modelId ?? model,
    // The one paid call each take's share is for: the adapter draws on it (video-spend.mjs).
    calls: Array(count).fill([videoCall(providerId, baseRequest)]),
    allocate: () =>
      allocateReservedTakes(root, {
        characterId,
        actionId,
        count,
        operationId,
        idempotencyKey,
        request: baseRequest,
        conditioningRefs,
        perTakeUsd,
        now,
      }),
  });

  // A replay: the ORIGINAL ids, their live states, and NO second submit.
  if (reservation.replayed)
    return {
      operationId: reservation.operationId,
      takeIds: reservation.items,
      reservedUsd: reservation.reservedUsd,
      replayed: true,
      results: reservation.items.map((t) => takeState(root, idsFor(t))),
      submittedTakeIds: [],
    };

  const items = reservation.items;
  const results = [];
  const choiceAtSend = choiceNow(root, { characterId, actionId }, checkoutOf(root, checkout));
  // STOP the batch and release the reserved share of every take AFTER `from` that was not attempted
  // (the failed take's own share is submitTake's to resolve — never re-POSTed here). I4: report the
  // ACTUAL release outcome per take — a ledger write that failed leaves the share counted, so the
  // caller sees `released:false` + reconcile, never a blanket `released:true`.
  const releaseRemainder = (from, reason = "batch stopped after a submit failure") => {
    for (let j = from + 1; j < items.length; j++) {
      const rest = idsFor(items[j]);
      const rel = release(root, {
        operationId,
        ids: rest,
        before: newBilling({ estimatedUsd: perTakeUsd, reservedUsd: perTakeUsd }),
        reason,
        error: reason === NOT_STARTED ? NOT_STARTED : "not submitted",
        iso,
        loc: takeLocator(root, rest),
      });
      const released = rel?.released === true;
      results.push({
        takeId: items[j],
        ok: false,
        jobState: "failed",
        released,
        ...(released ? {} : { reconcile: true }),
      });
    }
  };
  for (let i = 0; i < items.length; i++) {
    if (paid?.closing) {
      releaseRemainder(i - 1, NOT_STARTED);
      break;
    }
    const ids = idsFor(items[i]);
    const clientRequestId = `${operationId}:${items[i]}`;
    const submitOpts = {
      operationId,
      clientRequestId,
      idempotencyKey,
      request: { ...baseRequest, clientRequestId },
      estimatedUsd: perTakeUsd,
      reservedUsd: perTakeUsd,
      providerId,
      modelId: model,
      promptSha256: finalPromptSha,
      characterId,
      ...(actor ? { actor } : {}),
      ...(checkout ? { checkout } : {}),
      ...(choiceAtSend ? { choiceAtSend } : {}),
    };
    let out;
    try {
      out = await submit(root, ids, submitOpts, { provider, ctx, iso, beginLease, leaseTtlMs });
    } catch (e) {
      // I3 — the reservation is committed and provider.submit() MAY already have spent. NEVER let this
      // become a 5xx: contain it as a per-take reconciliation outcome, RETAIN this take's share (it may
      // have billed), best-effort flag its record for a human, then stop and release only the remainder.
      try {
        markSubmittedWithoutJobId(root, ids.takeId, { now: iso, locator: takeLocator(root, ids) });
      } catch (e2) {
        console.error(
          `[sprite-studio] could not flag ${ids.takeId} for reconciliation: ${e2.message}`,
        );
      }
      results.push({
        takeId: items[i],
        ok: false,
        jobState: "submitted-without-job-id",
        error: e.message,
        reconcile: true,
      });
      releaseRemainder(i);
      break;
    }
    results.push({
      takeId: items[i],
      ok: out.ok === true,
      jobState: out.jobState,
      error: out.error ?? null,
    });
    if (out.ok !== true) {
      releaseRemainder(i);
      break;
    }
  }
  return {
    operationId,
    takeIds: items,
    reservedUsd: batchWorstCase,
    replayed: false,
    results,
    submittedTakeIds: results.filter((r) => r.ok).map((r) => r.takeId),
  };
}
