import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { withLock } from "./sprite-studio-fs.mjs";
import { beginLease } from "./sprite-studio-image-run.mjs";
import {
  claimLease,
  createJobRecord,
  finalizeJob,
  JOB_STATES,
  markSubmitted,
  markSubmittedWithoutJobId,
  markSubmitting,
  OUTCOMES,
  outcomeOf,
  patchJobRecord,
  readJobRecord,
  releaseLease,
  statesByOutcome,
} from "./sprite-studio-jobs.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";

const NOW = () => "2026-09-09T10:11:00.000Z";
const UNVERIFIABLE = (e) => e.code === "LOCK_UNVERIFIABLE";

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(join(root, "tmp"), { recursive: true });
  return root;
}

const NEW = {
  itemId: "i-003",
  characterId: "goblin",
  operationId: "op_1",
  clientRequestId: "crq_1",
  idempotencyKey: "sk_a",
  kind: "image",
  request: { model: "gpt-image-2.5-flare", size: "1024x1024", quality: "high", promptSha256: "ab" },
  estimatedUsd: 0.042,
  reservedUsd: 0.042,
  now: NOW,
};

test("the record exists, with its ids and billing, BEFORE any network call", () => {
  const root = store("ss-jobs-create-");
  const rec = createJobRecord(root, NEW);
  assert.equal(rec.jobState, "reserved");
  assert.equal(rec.operationId, "op_1");
  assert.equal(rec.clientRequestId, "crq_1");
  assert.equal(rec.idempotencyKey, "sk_a");
  assert.equal(rec.billingStatus, "unknown");
  assert.equal(rec.actualUsd, null);
  assert.equal(rec.reservedUsd, 0.042);
  assert.equal(rec.lease, null);
  assert.deepEqual(readJobRecord(root, "i-003"), rec);
});

test("a job record lives at jobs/<imageId>.json with no character in its address", () => {
  const root = store("ss-jobs-level-");
  createJobRecord(root, { itemId: "i-001", characterId: null, kind: "image", now: NOW });
  assert.ok(existsSync(join(root, "jobs", "i-001.json")));
  assert.equal(readJobRecord(root, "i-001").characterId, null);
  assert.equal(readJobRecord(root, "i-001").jobState, "reserved");
});

test("characterId survives as PROVENANCE on the record, and is optional", () => {
  const root = store("ss-jobs-prov-");
  createJobRecord(root, { itemId: "i-001", characterId: "goblin", kind: "image", now: NOW });
  assert.equal(readJobRecord(root, "i-001").characterId, "goblin");
  // Omitted is stored as null, never left undefined (which JSON would drop from the record).
  createJobRecord(root, { itemId: "i-002", kind: "image", now: NOW });
  assert.equal(readJobRecord(root, "i-002").characterId, null);
});

test("the lock is per IMAGE, so two items of one batch do not serialise on each other", () => {
  const root = store("ss-jobs-lock-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  createJobRecord(root, { itemId: "i-002", kind: "image", now: NOW });
  // Holding i-001's lock must not block a write addressed to i-002.
  withLock(paths(root).jobLockFor("i-001"), () => {
    markSubmitting(root, "i-002", { now: NOW });
  });
  assert.equal(readJobRecord(root, "i-002").jobState, "submitting");
});

test("every locked transition takes ITS image's lock, not a shared one", () => {
  // A DIRECTORY squatting on a lock path makes acquiring that exact lock refuse at once as
  // LOCK_UNVERIFIABLE (it is not a lock file, so it is never broken), where a live lock file would
  // only fail after the 10s wait. So this pins the lock PATH each call takes: a
  // shared or per-character lock would let the i-001 calls through.
  const root = store("ss-jobs-lockpath-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  createJobRecord(root, { itemId: "i-002", kind: "image", now: NOW });
  mkdirSync(paths(root).jobLockFor("i-001"));
  const calls = {
    claimLease: (id) => claimLease(root, id, { owner: "p", now: () => 1 }),
    releaseLease: (id) => releaseLease(root, id),
    patchJobRecord: (id) => patchJobRecord(root, id, { pollAttempts: 1 }, { now: NOW }),
    finalizeJob: (id) => finalizeJob(root, id, { jobState: "failed", billing: null, now: NOW }),
  };
  for (const [name, call] of Object.entries(calls)) {
    assert.throws(() => call("i-001"), UNVERIFIABLE, `${name} must take jobs/i-001.lock`);
    assert.doesNotThrow(() => call("i-002"), `${name} on i-002 must not touch i-001's lock`);
  }
});

test("beginLease claims the lease on the image's own record", () => {
  const root = store("ss-jobs-beginlease-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  const stop = beginLease(root, "i-001", { owner: "crq_1", ttlMs: 60_000, heartbeatMs: 3_600_000 });
  stop();
  assert.equal(readJobRecord(root, "i-001").lease.owner, "crq_1");
});

test("beginLease renews only a claim it still holds, never one that was freed or taken", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000 });
  const root = store("ss-jobs-renew-");
  const lease = () => readJobRecord(root, "i-001").lease;
  const begin = () => beginLease(root, "i-001", { owner: "a", ttlMs: 100, heartbeatMs: 20 });
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  begin();
  t.mock.timers.tick(20);
  assert.deepEqual(lease(), { owner: "a", expiresAt: 1_120 }, "still held: extended");
  releaseLease(root, "i-001"); // another host finished the job and freed it
  t.mock.timers.tick(20);
  assert.equal(lease(), null, "freed: not taken back");
  begin();
  patchJobRecord(root, "i-001", { lease: { owner: "b", expiresAt: 1 } });
  t.mock.timers.tick(20);
  assert.equal(lease().owner, "b", "another host's claim, even an expired one, is left alone");
});

test("a non-canonical item id never becomes a job filename", () => {
  const root = store("ss-jobs-badid-");
  for (const bad of ["i-12", "../x", "i-001/../evil"])
    assert.throws(
      () => readJobRecord(root, bad),
      (e) => e.code === "BAD_ID",
    );
});

test("only the lease owner may work a record", () => {
  const root = store("ss-jobs-lease-");
  createJobRecord(root, NEW);
  const held = claimLease(root, "i-003", { owner: "proc-a", ttlMs: 60_000, now: () => 1_000 });
  assert.equal(held.lease.owner, "proc-a");
  assert.equal(held.lease.expiresAt, 61_000);
  assert.throws(
    () => claimLease(root, "i-003", { owner: "proc-b", ttlMs: 60_000, now: () => 2_000 }),
    (e) => e.code === "LEASE_HELD",
  );
  // An expired lease is claimable — a killed process must not strand a take.
  const taken = claimLease(root, "i-003", { owner: "proc-b", ttlMs: 60_000, now: () => 61_001 });
  assert.equal(taken.lease.owner, "proc-b");
  assert.equal(releaseLease(root, "i-003").lease, null);
});

test("submitting then submitted records the provider job id atomically", () => {
  const root = store("ss-jobs-submit-");
  createJobRecord(root, NEW);
  assert.equal(markSubmitting(root, "i-003", { now: NOW }).jobState, "submitting");
  const rec = markSubmitted(root, "i-003", { providerJobId: "prov-9", now: NOW });
  assert.equal(rec.jobState, "submitted");
  assert.equal(rec.providerJobId, "prov-9");
  assert.equal(rec.submittedAt, NOW());
});

test("disk state reflects each step in order — proving write order, not just the end state", () => {
  // A test that only checks return values could pass even if the write happened AFTER an
  // (imaginary) network call. Re-reading from disk between steps proves the state that would
  // be found if the process were killed at exactly that point — which is the whole point of
  // Rule #1: ids + submitting must be durable BEFORE the call, not merely reported as such.
  const root = store("ss-jobs-order-");
  createJobRecord(root, NEW);
  assert.equal(
    readJobRecord(root, "i-003").jobState,
    "reserved",
    "pre-call: on disk as reserved, before any network call was ever made",
  );

  markSubmitting(root, "i-003", { now: NOW });
  const midCall = readJobRecord(root, "i-003");
  assert.equal(midCall.jobState, "submitting", "mid-call: disk already shows submitting");
  assert.equal(midCall.providerJobId, null, "mid-call: no job id yet — the call has not returned");
  assert.equal(midCall.reservedUsd, 0.042, "mid-call: the reservation is still intact");

  // Simulate the call returning successfully.
  markSubmitted(root, "i-003", { providerJobId: "prov-42", now: NOW });
  const afterCall = readJobRecord(root, "i-003");
  assert.equal(afterCall.jobState, "submitted");
  assert.equal(afterCall.providerJobId, "prov-42");
});

test("a crash between the call and the job id becomes a MANUAL state that keeps its reservation", () => {
  const root = store("ss-jobs-nojobid-");
  createJobRecord(root, NEW);
  markSubmitting(root, "i-003", { now: NOW });
  const rec = markSubmittedWithoutJobId(root, "i-003", { now: NOW });
  assert.equal(rec.jobState, "submitted-without-job-id");
  assert.equal(rec.billingStatus, "unknown");
  assert.equal(rec.reservedUsd, 0.042, "the reservation is retained");
  assert.equal(rec.autoRetry, false);
});

test("finalizeJob is idempotent and refuses to move a terminal record to a different state", () => {
  const root = store("ss-jobs-final-");
  createJobRecord(root, NEW);
  markSubmitting(root, "i-003", { now: NOW });
  markSubmitted(root, "i-003", { providerJobId: "prov-9", now: NOW });
  const billing = {
    billingStatus: "charged",
    actualUsd: 0.038,
    billingBasis: "measured",
    reservedUsd: 0,
  };
  const final = { jobState: "succeeded", billing, result: { referenceRev: 3 }, now: NOW };
  const done = finalizeJob(root, "i-003", final);
  assert.equal(done.jobState, "succeeded");
  assert.equal(done.actualUsd, 0.038);
  const again = finalizeJob(root, "i-003", final);
  assert.equal(again.rev, done.rev, "re-finalizing wrote nothing");
  assert.throws(
    () => finalizeJob(root, "i-003", { jobState: "failed", now: NOW }),
    (e) => e.code === "ALREADY_TERMINAL",
  );
});

test("submitted-without-job-id is STILL a dead end, keyed on the current state", () => {
  const root = store("ss-jobs-deadend-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  markSubmittedWithoutJobId(root, "i-001", { now: NOW });
  assert.throws(
    () => markSubmitting(root, "i-001", { now: NOW }),
    (e) => e.code === "BAD_FIELD" && /manual reconciliation/.test(e.message),
  );
  // Closing it to a TERMINAL state is the one legal move, and it still works.
  finalizeJob(root, "i-001", { jobState: "failed", billing: null, now: NOW });
  assert.equal(readJobRecord(root, "i-001").jobState, "failed");
});

test("a manual-reconciliation record cannot be auto-advanced — only closed to a terminal state", () => {
  // The whole task exists to keep submitted-without-job-id a dead end that only a human can
  // resolve. If a generic patch (or a careless retry loop) could walk it back to "submitting",
  // that dead end is convention, not structure — this proves it is refused.
  const root = store("ss-jobs-manual-guard-");
  createJobRecord(root, NEW);
  markSubmitting(root, "i-003", { now: NOW });
  markSubmittedWithoutJobId(root, "i-003", { now: NOW });
  assert.throws(
    () => markSubmitting(root, "i-003", { now: NOW }),
    (e) => e.code === "BAD_FIELD",
    "a manual-reconciliation record must not be walked back toward resubmission",
  );
  assert.equal(
    readJobRecord(root, "i-003").jobState,
    "submitted-without-job-id",
    "the refused transition wrote nothing",
  );
  // An operator must still be able to close the record out by hand.
  const closed = finalizeJob(root, "i-003", {
    jobState: "failed",
    billing: { billingStatus: "unknown" },
    error: { message: "manually reconciled: provider confirmed no job was created" },
    now: NOW,
  });
  assert.equal(closed.jobState, "failed");
});

test("markSubmittedWithoutJobId clears any lease, matching recoverOne's inline patch", () => {
  // A sweep that runs before the stale lease ages out must not misreport this record as
  // "owned-elsewhere" — jobState is always correct either way, but the two paths (recovery's
  // inline patch and this exported function called directly) must agree on lease state too.
  const root = store("ss-jobs-manual-lease-");
  createJobRecord(root, NEW);
  markSubmitting(root, "i-003", { now: NOW });
  claimLease(root, "i-003", { owner: "proc-a", ttlMs: 60_000, now: () => 1_000 });
  const rec = markSubmittedWithoutJobId(root, "i-003", { now: NOW });
  assert.equal(rec.lease, null);
  assert.equal(readJobRecord(root, "i-003").lease, null);
});

test("patchJobRecord refuses an unknown jobState", () => {
  const root = store("ss-jobs-badstate-");
  createJobRecord(root, NEW);
  assert.throws(
    () => patchJobRecord(root, "i-003", { jobState: "not-a-real-state" }, { now: NOW }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("JOB_STATES is still DERIVED, so an unclassified state stays unrepresentable", () => {
  assert.deepEqual(JOB_STATES.slice().sort(), OUTCOMES.flatMap((o) => statesByOutcome(o)).sort());
  assert.throws(
    () => outcomeOf("invented"),
    (e) => e.code === "BAD_FIELD",
  );
});
