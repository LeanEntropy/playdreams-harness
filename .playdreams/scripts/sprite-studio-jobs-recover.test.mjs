import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-fs.mjs";
import {
  claimLease,
  createJobRecord,
  finalizeJob,
  markSubmitted,
  markSubmittedWithoutJobId,
  markSubmitting,
  patchJobRecord,
  readJobRecord,
} from "./sprite-studio-jobs.mjs";
import { inspectJobRecord, recoverJobs } from "./sprite-studio-jobs-recover.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const NOW = () => "2026-09-10T10:00:00.000Z";
const IGNORED = { exec: () => ({ status: 0 }) };
const HUMAN = "manual-reconciliation";

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, IGNORED);
  return root;
}

test("the sweep scans jobs/ for the whole store, not one character at a time", () => {
  const root = store("ss-recover-scan-");
  createJobRecord(root, { itemId: "i-001", characterId: "goblin", kind: "image", now: NOW });
  createJobRecord(root, { itemId: "i-002", characterId: null, kind: "image", now: NOW });
  const out = recoverJobs(root, { now: () => 10_000 });
  assert.deepEqual(out.map((r) => r.itemId).sort(), ["i-001", "i-002"]);
  assert.equal(
    out.every((r) => r.action === "resume"),
    true,
  );
});

test("submitting with no provider job id becomes MANUAL RECONCILIATION, never a retry", () => {
  const root = store("ss-recover-manual-");
  createJobRecord(root, { itemId: "i-001", kind: "image", reservedUsd: 0.042, now: NOW });
  markSubmitting(root, "i-001", { now: NOW });
  // Whatever billing the record claimed before the crash, a call that may have reached the
  // provider is UNKNOWN — the sweep overwrites the claim rather than trusting it.
  patchJobRecord(root, "i-001", { billingStatus: "not-charged" }, { now: NOW });
  const [out] = recoverJobs(root, { now: () => 10_000 });
  assert.equal(out.action, "manual-reconciliation");
  const rec = readJobRecord(root, "i-001");
  assert.equal(rec.jobState, "submitted-without-job-id");
  assert.equal(rec.billingStatus, "unknown");
  assert.equal(rec.autoRetry, false);
  assert.equal(rec.lease, null);
  assert.equal(rec.reservedUsd, 0.042, "the reservation is retained");
  // A second sweep reports it again and writes nothing: the dead end is stable.
  const [again] = recoverJobs(root, { now: () => 20_000 });
  assert.equal(again.action, "manual-reconciliation");
  assert.equal(readJobRecord(root, "i-001").rev, rec.rev);
});

test("a LIVE lease is left alone; a dead one is cleared before anything else is decided", () => {
  const root = store("ss-recover-lease-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  createJobRecord(root, { itemId: "i-002", kind: "image", now: NOW });
  claimLease(root, "i-001", { owner: "crq_live", ttlMs: 60_000, now: () => 10_000 });
  claimLease(root, "i-002", { owner: "crq_dead", ttlMs: 1, now: () => 10_000 });
  const out = recoverJobs(root, { now: () => 20_000 });
  const byId = Object.fromEntries(out.map((r) => [r.itemId, r]));
  assert.equal(byId["i-001"].action, "owned-elsewhere");
  assert.equal(byId["i-002"].action, "resume");
  assert.equal(readJobRecord(root, "i-002").lease, null);
  assert.equal(readJobRecord(root, "i-001").lease.owner, "crq_live", "a live lease is not cleared");
});

test("a live lease on a submitting record is owned-elsewhere, not forced to manual", () => {
  const root = store("ss-recover-live-submitting-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  markSubmitting(root, "i-001", { now: NOW });
  claimLease(root, "i-001", { owner: "alive", ttlMs: 60_000, now: () => 1_000 });
  const [out] = recoverJobs(root, { now: () => 2_000 });
  assert.equal(out.action, "owned-elsewhere");
  assert.equal(readJobRecord(root, "i-001").jobState, "submitting");
});

test("a dead lease on a manual-reconciliation record is cleared; the dead end still holds", () => {
  // The lease clear is a patch that does not move jobState, so the dead-end guard must let it
  // through — refusing it would abort the whole sweep on the one record that most needs a human.
  const root = store("ss-recover-manual-lease-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  markSubmittedWithoutJobId(root, "i-001", { now: NOW });
  claimLease(root, "i-001", { owner: "crq_dead", ttlMs: 1, now: () => 1_000 });
  const [out] = recoverJobs(root, { now: () => 10_000 });
  assert.equal(out.action, "manual-reconciliation");
  assert.equal(readJobRecord(root, "i-001").lease, null);
  assert.equal(readJobRecord(root, "i-001").jobState, "submitted-without-job-id");
});

test("a terminal record and a file that is not a job record are both skipped", () => {
  const root = store("ss-recover-skip-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  finalizeJob(root, "i-001", { jobState: "succeeded", billing: null, now: NOW });
  writeFileSync(join(root, "jobs", "notes.txt"), "not a record");
  writeFileSync(join(root, "jobs", "i-12.json"), "{}");
  // i-0012 passes the image-id SHAPE but is not canonical: only isImageId (never a regex copy of
  // its pre-filter) skips it. A copy would hand it to paths.jobFile, whose BAD_ID aborts the sweep.
  writeFileSync(join(root, "jobs", "i-0012.json"), "{}");
  assert.deepEqual(recoverJobs(root, { now: () => 10_000 }), []);
});

test("each item's sweep takes ITS image's lock", () => {
  // A DIRECTORY on a lock path makes that exact acquire refuse at once as LOCK_UNVERIFIABLE (see the
  // fs-lock suite). Only i-001 degrades: a shared lock would take i-002 down with it.
  const root = store("ss-recover-lockpath-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  createJobRecord(root, { itemId: "i-002", kind: "image", now: NOW });
  mkdirSync(paths(root).jobLockFor("i-001"));
  const byId = Object.fromEntries(
    recoverJobs(root, { now: () => 10_000 }).map((r) => [r.itemId, r]),
  );
  assert.deepEqual(byId["i-001"], {
    itemId: "i-001",
    jobState: null,
    action: HUMAN,
    reason: "lock-unverifiable",
  });
  assert.equal(byId["i-002"].action, "resume");
});

test("a record whose lock is BUSY is left to its holder; the rest of the sweep still runs", () => {
  const root = store("ss-recover-busy-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  markSubmitting(root, "i-001", { now: NOW });
  createJobRecord(root, { itemId: "i-002", kind: "image", now: NOW });
  markSubmitting(root, "i-002", { now: NOW });
  createJobRecord(root, { itemId: "i-003", kind: "image", now: NOW });
  const busyText = readFileSync(paths(root).jobFile("i-002"), "utf8");
  const held = acquireLock(paths(root).jobLockFor("i-002"), { pid: 4242 });
  try {
    const out = recoverJobs(root, { now: () => 10_000, lock: { waitMs: 0 } });
    const byId = Object.fromEntries(out.map((r) => [r.itemId, r]));
    assert.deepEqual(byId["i-002"], {
      itemId: "i-002",
      jobState: null,
      action: "owned-elsewhere",
      reason: "lock-busy",
      lockState: "held",
    });
    assert.equal(readFileSync(paths(root).jobFile("i-002"), "utf8"), busyText, "nothing written");
    assert.equal(byId["i-001"].action, HUMAN);
    assert.equal(byId["i-003"].action, "resume");
  } finally {
    assert.equal(releaseLock(held), "released");
  }
  // The busy verdict is transient: once the holder lets go, the next sweep decides the record.
  const [again] = recoverJobs(root, { now: () => 20_000 }).filter((r) => r.itemId === "i-002");
  assert.equal(again.action, HUMAN);
  assert.equal(readJobRecord(root, "i-002").jobState, "submitted-without-job-id");
});

test("an acquire error that is not a lock verdict still stops the sweep", () => {
  const root = store("ss-recover-lockerr-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  assert.throws(() => recoverJobs(root, { lock: { now: "not a clock" } }), TypeError);
});

test("no jobs directory means nothing to recover; an unlistable one is NOT read as empty", () => {
  const root = store("ss-recover-nodir-");
  rmSync(paths(root).jobsDir, { recursive: true });
  assert.deepEqual(recoverJobs(root, { now: () => 10_000 }), []);
  // A FILE where the directory belongs cannot be listed (ENOTDIR on every platform). Answering []
  // would report "nothing needs a human" about records the sweep never looked at.
  writeFileSync(paths(root).jobsDir, "not a directory");
  assert.throws(
    () => recoverJobs(root, { now: () => 10_000 }),
    (e) => e.code === "ENOTDIR",
  );
});

// A record the sweep cannot VALIDATE is never an invitation to resubmit: it goes to a human, it is
// never written (its reservation stays exactly as it is), and it does not stop the sweep.

test("a record that is not a valid job record never resolves to resume", () => {
  const root = store("ss-recover-invalid-");
  const bad = {
    "i-001": ["{}", "unknown-state"],
    "i-002": [JSON.stringify({ jobState: "bogus" }), "unknown-state"],
    "i-003": ["{ not json", "corrupt"],
    "i-004": ["null", "invalid-shape"],
  };
  createJobRecord(root, { itemId: "i-005", kind: "image", reservedUsd: 0.042, now: NOW });
  const valid = readFileSync(paths(root).jobFile("i-005"), "utf8");
  // Each of these is the valid record, correctly addressed, with exactly ONE field wrong.
  const oneOff = (id, fields) => [JSON.stringify({ ...JSON.parse(valid), itemId: id, ...fields })];
  bad["i-006"] = [...oneOff("i-006", { rev: "1" }), "invalid-shape"];
  bad["i-007"] = [
    ...oneOff("i-007", { lease: { owner: "x", expiresAt: "later" } }),
    "invalid-shape",
  ];
  bad["i-008"] = [valid, "invalid-shape"]; // a valid record under the WRONG file name
  bad["i-009"] = [
    ...oneOff("i-009", { jobState: "submitting", providerJobId: 7 }),
    "invalid-shape",
  ];
  bad["i-010"] = [...oneOff("i-010", { lease: { owner: 5, expiresAt: 1 } }), "invalid-shape"];
  bad["i-011"] = [...oneOff("i-011", {}), null]; // control: the same builder yields a VALID record
  for (const [id, [text]] of Object.entries(bad)) writeFileSync(paths(root).jobFile(id), text);
  rmSync(paths(root).jobFile("i-005"));
  const byId = Object.fromEntries(
    recoverJobs(root, { now: () => 10_000 }).map((r) => [r.itemId, r]),
  );
  assert.equal(byId["i-011"].action, "resume", "control record must pass the same checks");
  delete bad["i-011"];
  for (const [id, [text, reason]] of Object.entries(bad)) {
    assert.deepEqual(byId[id], { itemId: id, jobState: null, action: HUMAN, reason }, id);
    assert.equal(readFileSync(paths(root).jobFile(id), "utf8"), text, `${id} must not be written`);
  }
});

test("one bad record does not stop the sweep: the good records around it still recover", () => {
  const root = store("ss-recover-continue-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  markSubmitting(root, "i-001", { now: NOW });
  writeFileSync(paths(root).jobFile("i-002"), "{ torn");
  mkdirSync(paths(root).jobFile("i-003")); // listed, but cannot be read as a file at all
  createJobRecord(root, { itemId: "i-004", kind: "image", now: NOW });
  const byId = Object.fromEntries(
    recoverJobs(root, { now: () => 10_000 }).map((r) => [r.itemId, r]),
  );
  assert.equal(byId["i-001"].action, HUMAN);
  assert.equal(readJobRecord(root, "i-001").jobState, "submitted-without-job-id");
  assert.equal(byId["i-002"].reason, "corrupt");
  assert.equal(byId["i-003"].reason, "unreadable");
  assert.equal(byId["i-004"].action, "resume");
});

test("absent, unreadable and corrupt stay three different answers", () => {
  const root = store("ss-recover-facts-");
  writeFileSync(paths(root).jobFile("i-002"), "{ torn");
  mkdirSync(paths(root).jobFile("i-003"));
  assert.deepEqual(inspectJobRecord(root, "i-001"), { reason: "absent" });
  assert.deepEqual(inspectJobRecord(root, "i-002"), { reason: "corrupt" });
  assert.deepEqual(inspectJobRecord(root, "i-003"), { reason: "unreadable" });
});

test("an UNRESOLVED state is handed to a human, never resumed", () => {
  const root = store("ss-recover-unresolved-");
  createJobRecord(root, { itemId: "i-001", kind: "image", now: NOW });
  markSubmitting(root, "i-001", { now: NOW });
  markSubmitted(root, "i-001", { providerJobId: "prov-1", now: NOW });
  patchJobRecord(root, "i-001", { jobState: "timed-out-unknown" }, { now: NOW });
  const [out] = recoverJobs(root, { now: () => 10_000 });
  assert.deepEqual(out, { itemId: "i-001", jobState: "timed-out-unknown", action: HUMAN });
});
