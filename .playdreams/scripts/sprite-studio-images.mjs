// The image lifecycle's BATCH transaction. It owns NO provider code, NO retry logic and NO pricing
// table — all three exist under it. What it owns: the reservation over N items, the ids, and the
// release of whatever a batch that dies never reached. One item end to end is
// sprite-studio-image-item.mjs.
//
// The invariant the lifecycle exists to hold: EVERY failure path records the spend. Nothing
// silently becomes zero, and nothing that provably never reached the provider stays pinned.

import { spendCall } from "./generator-spend.mjs";
import { canonicalModelId } from "./image-model-profiles.mjs";
import { DEFAULT_BACKEND, DEFAULT_MODEL } from "./sprite-studio-backends.mjs";
import { reserve, spendCaps } from "./sprite-studio-budget.mjs";
import { allocateImageIds } from "./sprite-studio-collection.mjs";
import { releaseUnsubmitted, runOne } from "./sprite-studio-image-item.mjs";
import { estimateImageRequest } from "./sprite-studio-image-plan.mjs";
import { beginLease as beginLeaseDefault, spawnGenerateCli } from "./sprite-studio-image-run.mjs";
import { readJobRecord } from "./sprite-studio-jobs.mjs";
import { inspectJobRecord } from "./sprite-studio-jobs-recover.mjs";
import { NOT_STARTED } from "./sprite-studio-paid-work.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

// Request shaping and pricing live next door; re-exported so this module remains the one public
// face of the lifecycle, exactly as the interface declares.
export {
  ART_DIRECTION_PATH,
  estimateImageRequest,
  readArtDirection,
} from "./sprite-studio-image-plan.mjs";

export const readImageJob = (root, imageId) => readJobRecord(root, imageId);

/**
 * One replayed item, WITHOUT collapsing why a record could not be used. A replay answers with the
 * original ids even when the first run died between the reservation and its first job record, so
 * an ABSENT record is reserved-never-submitted. Every other failure (unreadable, corrupt, unknown
 * state, invalid shape) is a record that exists and says nothing trustworthy: that job may already
 * be billed, so it is never reported as in flight. It is `jobState: null` with its reason, which
 * the batch reply counts as unresolved.
 */
function replayResult(root, itemId, characterId) {
  const { rec, reason } = inspectJobRecord(root, itemId);
  if (rec) return rec;
  const base = { itemId, characterId: characterId ?? null };
  return reason === "absent"
    ? { ...base, jobState: "reserved" }
    : { ...base, jobState: null, reason };
}

/** An item a closing host released before anything was sent for it. */
const notStarted = (imageId) => ({
  ...{ imageId, ok: false, slug: null, boundTo: null, verdict: null },
  ...{ error: NOT_STARTED, billingStatus: "not-charged", actualUsd: 0 },
});

/**
 * A batch of images, with or without a subject.
 *
 * `opts.characterId` is OPTIONAL. When it is present the subject's descriptor, styleNotes and
 * kind are read here and passed into the plan, and each stored image is bound to it; when it is
 * absent nothing about the request changes except that no binding is made. The reservation does
 * not care either way — reserve() is character-independent and its only coupling is `allocate`,
 * whose whole contract is "return exactly `count` ids".
 */
export async function generateImage(root, opts, deps = {}) {
  const {
    runCli = spawnGenerateCli,
    beginLease = beginLeaseDefault,
    repoRoot = process.cwd(),
    now = opts.now ?? (() => new Date().toISOString()),
    leaseTtlMs,
    heartbeatMs,
    paid, // the host's paid work (sprite-studio-paid-work.mjs); none for a command
  } = deps;
  // Reading the subject here is also the fail-fast: an unknown character is refused before the
  // ledger is touched, exactly as it was when the document was a required parameter.
  const doc = opts.characterId == null ? null : readCharacter(root, opts.characterId);
  const composition = {
    descriptor: doc?.identity.descriptor ?? opts.descriptor ?? "",
    styleNotes: doc?.identity.styleNotes ?? opts.styleNotes ?? "",
    kind: doc?.kind ?? opts.kind ?? "character",
  };
  // NO makePrimary default here. One read of the subject for the whole batch would make every item
  // of a first batch primary in turn, so the LAST image would win. bindReference already makes a
  // binding primary when the subject has none, which is per-bind and so makes the FIRST one win.
  const item = { ...opts, ...composition };
  // With the config, the caps include its monthly budget and approval threshold (reserve checks).
  const caps = opts.caps ?? spendCaps(deps.repoRoot ?? process.cwd(), process.env);
  const { upperBoundUsd } = estimateImageRequest(root, opts);
  const perItemUsd = upperBoundUsd / opts.count;

  const reservation = reserve(root, {
    operationId: opts.operationId,
    idempotencyKey: opts.idempotencyKey,
    count: opts.count,
    worstCaseUsd: upperBoundUsd,
    // Optional and passed straight through: the HTTP boundary is the only caller that knows the
    // request as the client stated it, so it is the only one that can fingerprint it.
    requestDigest: opts.requestDigest ?? null,
    caps,
    approved: opts.approved === true,
    runStartedAt: opts.runStartedAt,
    now,
    models: canonicalModelId(opts.model ?? DEFAULT_MODEL),
    calls: Array(opts.count).fill([
      spendCall({
        provider: opts.backend ?? DEFAULT_BACKEND,
        model: opts.model ?? DEFAULT_MODEL,
        size: opts.size,
        quality: opts.quality,
      }),
    ]),
    // The allocation takes images.lock and NOTHING else now: no character, so no store.lock and
    // no ifMatchRev interaction. The lock order ledger.lock -> images.lock is unchanged in shape.
    allocate: () => allocateImageIds(root, opts.count, { now }).imageIds,
  });
  if (reservation.replayed)
    return {
      operationId: reservation.operationId,
      imageIds: reservation.items,
      reservedUsd: reservation.reservedUsd,
      replayed: true,
      results: reservation.items.map((id) => replayResult(root, id, opts.characterId)),
    };

  const results = [];
  try {
    for (const imageId of reservation.items) {
      if (paid?.closing) {
        releaseUnsubmitted(root, opts.operationId, imageId, perItemUsd, NOT_STARTED);
        results.push(notStarted(imageId));
        continue;
      }
      results.push(
        await runOne(root, item, imageId, {
          runCli,
          beginLease,
          repoRoot,
          now,
          perItemUsd,
          leaseTtlMs,
          heartbeatMs,
        }),
      );
    }
  } catch (e) {
    // runOne resolves its own item on every path it can foresee; this is the unforeseen one.
    // Items run in order, so results.length indexes the one that threw — left alone deliberately,
    // since it may have been mid-call and only the recovery sweep may judge it. Everything AFTER
    // it was never submitted, so it is released rather than left counting against the cap.
    for (const id of reservation.items.slice(results.length + 1))
      releaseUnsubmitted(root, opts.operationId, id, perItemUsd, `batch aborted: ${e.message}`);
    throw e;
  }
  return {
    operationId: opts.operationId,
    imageIds: reservation.items,
    reservedUsd: upperBoundUsd,
    replayed: false,
    results,
  };
}
