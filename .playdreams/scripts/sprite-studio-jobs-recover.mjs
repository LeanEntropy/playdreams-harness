// The restart sweep. It never resubmits and never guesses: a record that was mid-call when the
// process died is handed to a human. Split out of sprite-studio-jobs.mjs because it is the only
// part of job handling that scans a DIRECTORY rather than addressing one record — and because
// that file is at the binding 300-line cap.
//
// Each item's decision AND its mutation run inside that item's own jobs/<imageId>.lock, through
// the same patchCore choke point every other transition uses. A second copy of the
// submitted-without-job-id guard here is exactly what importing patchCore avoids.
//
// A record the sweep cannot VALIDATE is degraded PER ITEM, never resumed and never written: it is
// reported as manual-reconciliation with a reason, its reservation stays exactly as it is on disk,
// and the sweep carries on with the next record. "resume" is the one action that leads back to the
// network, so it is only ever reached by a record whose every field the decision reads checks out.
import { readdirSync, readFileSync } from "node:fs";
import { acquireLock, releaseLock } from "./sprite-studio-fs.mjs";
import { isImageId } from "./sprite-studio-ids.mjs";
import { jobRecordFault, outcomeOf, patchCore, TERMINAL } from "./sprite-studio-jobs.mjs";
import { paths } from "./sprite-studio-paths.mjs";

// `lock` is passed through to acquireLock (its waitMs, say). The job clock `now` never is: a lock's
// start time is read by OTHER processes on the real clock, so a job clock of 10_000 stamped into
// the lock would make it look decades stale to every one of them.
// `dryRun`: fully READ-ONLY — no lock is taken and no record is patched; each decision is what the
// sweep WOULD do (a dead lease is reported, not cleared).
export function recoverJobs(root, { now = Date.now, lock = {}, dryRun = false } = {}) {
  const p = paths(root);
  let files = [];
  try {
    files = readdirSync(p.jobsDir);
  } catch (e) {
    // ABSENT and UNLISTABLE are two facts. No jobs/ at all means no job was ever recorded, so
    // there is nothing to recover. A jobs/ this process cannot list (EACCES, ENOTDIR, EIO) says
    // nothing about what is in it — answering [] would report "no record needs a human" about
    // records the sweep never looked at, so it is refused instead.
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const iso = () => new Date(now()).toISOString();
  const out = [];
  for (const f of files) {
    if (!f.endsWith(".json")) continue;
    const itemId = f.slice(0, -".json".length);
    // A leaf that is not a canonical image id was not written by this module. Skipping it beats
    // handing it to paths.jobFile, which would throw BAD_ID and abort the whole sweep.
    if (!isImageId(itemId)) continue;
    const outcome = dryRun
      ? recoverOne(root, itemId, now, iso, undefined, { dryRun: true })
      : recoverLocked(p.jobLockFor(itemId), lock, () => recoverOne(root, itemId, now, iso));
    if (outcome) out.push({ itemId, ...outcome });
  }
  return out;
}

/**
 * One item's lock failure is that ITEM's outcome, never the sweep's. Two lock facts, two answers,
 * and neither reads nor writes the record:
 *   LOCK_BUSY         — another process holds the lock by protocol (live, or not yet expired). It is
 *                       working the record, so the record is "owned-elsewhere", exactly as a live
 *                       lease is, and the next sweep decides it. Not manual: a transient is not a
 *                       reason to page a human. Its lockState rides along, so a live holder and a
 *                       young corrupt orphan that will simply expire stay two answers.
 *   LOCK_UNVERIFIABLE — the lock path cannot be examined, or holds something that is not a lock.
 *                       No holder will ever release that, so a human must look.
 * Only the ACQUIRE is caught: an error thrown by the body is not a lock verdict and still stops the
 * sweep, as does any other acquire error.
 */
function recoverLocked(lockPath, lockOpts, fn) {
  let held;
  try {
    held = acquireLock(lockPath, lockOpts);
  } catch (err) {
    if (err.code === "LOCK_BUSY")
      return {
        jobState: null,
        action: "owned-elsewhere",
        reason: "lock-busy",
        lockState: err.lockState,
      };
    if (err.code === "LOCK_UNVERIFIABLE")
      return { jobState: null, action: "manual-reconciliation", reason: "lock-unverifiable" };
    throw err;
  }
  try {
    return fn();
  } finally {
    releaseLock(held, { log: lockOpts.log });
  }
}

/**
 * Read one job file for the sweep WITHOUT collapsing its failure modes. readJobRecord answers
 * NOT_FOUND for all of them, and its message claims absence — false for a file readdir just listed.
 * Returns `{ rec }` for a record the sweep may act on, otherwise `{ reason }`:
 *   absent        — no file (it was listed, then vanished; nothing in this module deletes records)
 *   unreadable    — present, but could not be opened as a file (EACCES, EISDIR, EBUSY, ...)
 *   corrupt       — read, but not JSON
 *   unknown-state — JSON whose jobState belongs to no outcome class (missing included)
 *   invalid-shape — not an object, or a field the decision reads is not what this module writes
 */
export function inspectJobRecord(root, itemId, locator) {
  let text;
  try {
    text = readFileSync((locator ?? { record: paths(root).jobFile(itemId) }).record, "utf8");
  } catch (e) {
    return { reason: e.code === "ENOENT" ? "absent" : "unreadable" };
  }
  let rec;
  try {
    rec = JSON.parse(text);
  } catch {
    return { reason: "corrupt" };
  }
  // The writers refuse anything this same function would fault, so a record this module wrote is
  // never judged invalid here (the N-2 finding: the check used to be a stricter copy).
  const fault = jobRecordFault(rec, itemId);
  return fault ? { reason: fault } : { rec };
}

/**
 * The result of an image another host closed while this one stood still (it collected the image by
 * its request id), or null while the record is still open. That host stored and billed it already.
 */
export function closedElsewhere(root, imageId) {
  const { rec } = inspectJobRecord(root, imageId);
  if (!TERMINAL.has(rec?.jobState)) return null;
  return {
    imageId,
    ok: rec.jobState === "succeeded",
    slug: rec.result?.slug ?? null,
    boundTo: rec.result?.boundTo ?? null,
    error: rec.error,
    verdict: null,
    billingStatus: rec.billingStatus,
    actualUsd: rec.actualUsd,
  };
}

/** Did a sweep hand this image to a human as "outcome unknown" while its own host stood still? */
export const givenUpElsewhere = (root, imageId) =>
  inspectJobRecord(root, imageId).rec?.jobState === "submitted-without-job-id";

// EXPORTED so a video take reuses the identical crash-recovery decision on its take.json (Task 9),
// passing a `locator`; the image sweep calls it with none (jobs/<imageId>.json). The decision, the
// submitted-without-job-id demotion and the dead-lease clear are all one place for both kinds.
export function recoverOne(root, itemId, now, iso, locator, { dryRun = false } = {}) {
  const { rec, reason } = inspectJobRecord(root, itemId, locator);
  if (!rec) return { jobState: null, action: "manual-reconciliation", reason };
  if (TERMINAL.has(rec.jobState)) return null;
  const leaseLive = rec.lease && rec.lease.expiresAt > now();
  if (leaseLive) return { jobState: rec.jobState, action: "owned-elsewhere" };
  // A dead lease strands nothing: clear it before deciding what happens to the job itself.
  if (rec.lease && !dryRun) patchCore(root, itemId, { lease: null }, iso, locator);
  if (rec.jobState === "submitting" && !rec.providerJobId) {
    if (dryRun) return { jobState: "submitted-without-job-id", action: "manual-reconciliation" };
    patchCore(
      root,
      itemId,
      {
        jobState: "submitted-without-job-id",
        billingStatus: "unknown",
        autoRetry: false,
        lease: null,
      },
      iso,
      locator,
    );
    return { jobState: "submitted-without-job-id", action: "manual-reconciliation" };
  }
  // Every UNRESOLVED state (submitted-without-job-id, timed-out-unknown) may already be billed and
  // no automatic path settles it, so none of them resumes.
  if (outcomeOf(rec.jobState) === "unresolved")
    return { jobState: rec.jobState, action: "manual-reconciliation" };
  return { jobState: rec.jobState, action: "resume" };
}
