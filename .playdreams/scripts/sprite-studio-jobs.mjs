// The write order around the irreversible network call is the whole point: the ids are on
// disk before the call, `submitting` is fsync'ed immediately before it, and the provider's
// job id is recorded atomically the moment it returns. A crash in between produces
// `submitted-without-job-id` — a MANUAL reconciliation state that no code path may retry.
//
// Every state transition below (lease claim/release, patch, finalize) runs inside that IMAGE's
// own jobs/<imageId>.lock. It used to be the character's store.lock; ids are globally unique now
// and an image need not have a subject at all, so the lock got finer and strictly less
// contended. The CAS argument is unchanged: "read the current lease, decide it is free, write
// mine" is ONE atomic critical section, not three steps a second runner can interleave with.
import { newBilling } from "./sprite-studio-billing.mjs";
import { readJson, withLock, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";

// THE ONE LIST. Job states are declared as a PARTITION by outcome, and `JOB_STATES` is derived
// from it \u2014 so a state that belongs to no outcome is not merely detected, it is unrepresentable.
// A twelfth state has to be written into one of these four buckets to exist at all, which is the
// decision the partition exists to force. (A separate `PENDING`-style set kept alongside the
// registry is exactly what this replaces: it was correct the day it was written and silently
// wrong three states later.)
//
// What each bucket MEANS, because the difference is money:
//   succeeded  \u2014 the item produced its deliverable. Exactly one state, and it is the only clean one.
//   failed     \u2014 finished, produced nothing, and nothing is owed a second look.
//   pending    \u2014 still in flight; waiting is the correct response.
//   unresolved \u2014 the provider was asked, MAY HAVE BILLED, and no automatic path will settle it.
//                Not `failed` (that would imply the money is safe) and not `pending` (that would
//                imply waiting helps). It needs a human, and anything summarising it must say so.
const STATES_BY_OUTCOME = {
  succeeded: ["succeeded"],
  failed: ["failed", "cancelled"],
  pending: ["reserved", "submitting", "submitted", "running", "downloading", "cancel-requested"],
  // provider-failed-unknown: the provider reported a terminal FAILURE but we could not confirm its
  // billing, so the reservation is retained and a human must settle it (a video take, Task 9).
  unresolved: ["timed-out-unknown", "submitted-without-job-id", "provider-failed-unknown"],
};

export const OUTCOMES = Object.keys(STATES_BY_OUTCOME);
export const JOB_STATES = Object.values(STATES_BY_OUTCOME).flat();

/** The states in one outcome bucket. A copy, so a caller cannot edit the partition. */
export const statesByOutcome = (outcome) => [...(STATES_BY_OUTCOME[outcome] ?? [])];

const OUTCOME_OF = new Map(
  OUTCOMES.flatMap((o) => STATES_BY_OUTCOME[o].map((state) => [state, o])),
);

/**
 * The outcome class of a job state.
 *
 * THROWS on anything it does not know. A classifier whose unknown branch falls through to a
 * default turns every state added later into whatever that default is \u2014 and on this subsystem
 * the tempting default is "success", on a surface that has already spent money. Refusing is the
 * only safe behaviour, and it is what makes the partition safe to grow.
 */
export function outcomeOf(jobState) {
  const outcome = OUTCOME_OF.get(jobState);
  if (!outcome)
    throw new StoreError(
      "BAD_FIELD",
      `job state ${JSON.stringify(jobState)} belongs to no outcome class; add it to STATES_BY_OUTCOME in sprite-studio-jobs.mjs`,
    );
  return outcome;
}

// Terminal is a DIFFERENT question from outcome ("may this record still change?" rather than
// "how did it end?"), so it stays its own set \u2014 but the two must not contradict each other, and
// a test asserts that no `pending` state is terminal.
export const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);

const defaultNow = () => new Date().toISOString();

// WHERE a job record and its lock live. Images: jobs/<imageId>.json. A video take: its take.json in
// the take directory (same states, same billing, same recovery — NOT a second job system, only a
// different file). A locator is (root, itemId) -> { record, lock, tmp }; `itemId` is the imageId or
// takeId, is still stored on the record and checked by jobRecordFault, and the locator is what
// disambiguates a per-action takeId. Default = the image locator, so every existing call is
// unchanged.
export function imageLocator(root, itemId) {
  const p = paths(root);
  return { record: p.jobFile(itemId), lock: p.jobLockFor(itemId), tmp: p.tmp };
}
// A locator is a pre-resolved { record, lock, tmp } for this itemId (e.g. take.json in the take dir);
// undefined means the image default.
const locate = (root, itemId, locator) => locator ?? imageLocator(root, itemId);

export function readJobRecord(root, itemId, locator) {
  const rec = readJson(locate(root, itemId, locator).record, null);
  if (!rec) throw new StoreError("NOT_FOUND", `no job record for ${itemId}`);
  return rec;
}

/**
 * What is wrong with a job record, judged on the fields the restart sweep's decision reads:
 * `null` for a record the sweep may act on, otherwise its reason —
 *   unknown-state — the jobState belongs to no outcome class (missing included)
 *   invalid-shape — not an object, or itemId / rev / lease / providerJobId is not what is written
 * ONE function, used by the sweep to judge a record AND by every writer below before it writes, so
 * the two can never disagree: a record this module wrote is never one the sweep calls invalid.
 */
export function jobRecordFault(rec, itemId) {
  if (rec === null || typeof rec !== "object" || Array.isArray(rec)) return "invalid-shape";
  if (!OUTCOME_OF.has(rec.jobState)) return "unknown-state";
  const leaseOk =
    rec.lease === null ||
    (typeof rec.lease === "object" &&
      typeof rec.lease.owner === "string" &&
      Number.isFinite(rec.lease.expiresAt));
  const shapeOk =
    rec.itemId === itemId &&
    Number.isInteger(rec.rev) &&
    leaseOk &&
    (rec.providerJobId === null || typeof rec.providerJobId === "string");
  return shapeOk ? null : "invalid-shape";
}

// Judged as it will be READ BACK, not as it sits in memory: JSON drops an undefined field and turns
// NaN into null, and either would make a record that looked fine here fail the sweep's check.
function write(root, itemId, rec, locator) {
  const fault = jobRecordFault(JSON.parse(JSON.stringify(rec)), itemId);
  if (fault)
    throw new StoreError("BAD_FIELD", `refusing to write a job record for ${itemId}: ${fault}`);
  const loc = locate(root, itemId, locator);
  writeJsonAtomic(loc.record, rec, loc.tmp);
  return rec;
}

export function createJobRecord(root, opts) {
  const {
    itemId,
    characterId,
    operationId,
    clientRequestId,
    idempotencyKey,
    kind,
    request,
    conditioningRefs,
    resume,
    estimatedUsd,
    reservedUsd,
    now = defaultNow,
    locator,
  } = opts;
  const at = now();
  const rec = {
    version: 1,
    rev: 1,
    itemId,
    characterId: characterId ?? null,
    kind,
    operationId,
    clientRequestId,
    idempotencyKey,
    request,
    // The frozen start/end frames a take was conditioned on (sprite-studio-take-frames.mjs).
    ...(Array.isArray(conditioningRefs) && conditioningRefs.length ? { conditioningRefs } : {}),
    ...(resume ? { resume } : {}), // what a restart collects by (sprite-studio-jobs-collect.mjs)
    jobState: "reserved",
    providerJobId: null,
    providerTerminalState: null,
    autoRetry: false,
    submittedAt: null,
    lastPolledAt: null,
    nextPollAt: null,
    pollAttempts: 0,
    providerErrorCount: 0,
    lease: null,
    ...newBilling({ estimatedUsd, reservedUsd }),
    result: null,
    error: null,
    createdAt: at,
    updatedAt: at,
  };
  return write(root, itemId, rec, locator);
}

// The unlocked core. Only ever called from inside a jobLockFor(itemId) critical section
// (patchJobRecord, finalizeJob, the recovery sweep) — calling it outside a lock, or nesting it
// inside another locked call from the same process, reintroduces the race (or deadlocks: this
// lock is not reentrant). EXPORTED for sprite-studio-jobs-recover.mjs, which is the one other
// module that takes this lock; the export is what keeps the guard at ONE choke point instead of
// growing a second copy in the sweep.
export function patchCore(root, itemId, patch, now, locator) {
  if (patch.jobState && !JOB_STATES.includes(patch.jobState))
    throw new StoreError("BAD_FIELD", `unknown job state "${patch.jobState}"`);
  const rec = readJobRecord(root, itemId, locator);
  // submitted-without-job-id is a dead end BY CONSTRUCTION, not by caller discipline: once a
  // record lands there it may only be CLOSED (to a terminal state, by a human reconciling it),
  // never walked back toward resubmission. Without this, a careless retry loop calling
  // markSubmitting() on it would silently resurrect a job that might already be paid for.
  if (
    patch.jobState &&
    rec.jobState === "submitted-without-job-id" &&
    !TERMINAL.has(patch.jobState)
  )
    throw new StoreError(
      "BAD_FIELD",
      `${itemId} is in submitted-without-job-id (manual reconciliation); ` +
        `it may only be closed to a terminal state, never auto-advanced to "${patch.jobState}"`,
    );
  const next = { ...rec, ...patch, rev: rec.rev + 1, updatedAt: now() };
  return write(root, itemId, next, locator);
}

export function patchJobRecord(root, itemId, patch, { now = defaultNow, locator } = {}) {
  return withLock(locate(root, itemId, locator).lock, () =>
    patchCore(root, itemId, patch, now, locator),
  );
}

export function claimLease(root, itemId, { owner, ttlMs = 60_000, now = Date.now, locator }) {
  return withLock(locate(root, itemId, locator).lock, () => {
    const rec = readJobRecord(root, itemId, locator);
    const t = now();
    if (rec.lease && rec.lease.owner !== owner && rec.lease.expiresAt > t)
      throw new StoreError(
        "LEASE_HELD",
        `${itemId} is leased by ${rec.lease.owner} until ${rec.lease.expiresAt}`,
      );
    return write(
      root,
      itemId,
      { ...rec, rev: rec.rev + 1, lease: { owner, expiresAt: t + ttlMs } },
      locator,
    );
  });
}

export function releaseLease(root, itemId, { locator } = {}) {
  return withLock(locate(root, itemId, locator).lock, () => {
    const rec = readJobRecord(root, itemId, locator);
    return write(root, itemId, { ...rec, rev: rec.rev + 1, lease: null }, locator);
  });
}

export const markSubmitting = (root, itemId, opts) =>
  patchJobRecord(root, itemId, { jobState: "submitting" }, opts);

// tokenSlot: the NAME of the provider token that submitted the job ("primary" | "spare1" | "spare2"
// for RunComfy), never its value — the polls of this job must use the same token.
export function markSubmitted(
  root,
  itemId,
  { providerJobId, tokenSlot, now = defaultNow, locator },
) {
  const at = now();
  return patchJobRecord(
    root,
    itemId,
    { jobState: "submitted", providerJobId, submittedAt: at, ...(tokenSlot ? { tokenSlot } : {}) },
    { now: () => at, locator },
  );
}

// The reservation is RETAINED and autoRetry stays false: this may have been charged, and no
// code path may treat it as safe to resubmit.
export const markSubmittedWithoutJobId = (root, itemId, opts) =>
  patchJobRecord(
    root,
    itemId,
    {
      jobState: "submitted-without-job-id",
      billingStatus: "unknown",
      autoRetry: false,
      lease: null,
    },
    opts,
  );

export function finalizeJob(
  root,
  itemId,
  { jobState, billing, error = null, result = null, now = defaultNow, locator },
) {
  return withLock(locate(root, itemId, locator).lock, () => {
    const rec = readJobRecord(root, itemId, locator);
    if (TERMINAL.has(rec.jobState)) {
      if (rec.jobState === jobState) return rec; // idempotent re-finalize: nothing written
      throw new StoreError(
        "ALREADY_TERMINAL",
        `${itemId} is already ${rec.jobState}; it cannot become ${jobState}`,
      );
    }
    return patchCore(
      root,
      itemId,
      { jobState, ...(billing ?? {}), error, result, lease: null },
      now,
      locator,
    );
  });
}

// Plan 2 seam (LIVE, Task 9): video takes reuse createJobRecord/claimLease/markSubmitting/
// markSubmitted/finalizeJob (and inspectJobRecord/recoverOne) verbatim, passing a `locator` that
// stores the record as take.json in the take directory; sprite-studio-take-run.mjs adds the poll
// scheduling (nextPollAt, pollAttempts, providerErrorCount) through patchJobRecord. No state in
// JOB_STATES is added by that change.
