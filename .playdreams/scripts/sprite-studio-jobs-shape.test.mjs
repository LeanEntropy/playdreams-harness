// The writers and the restart sweep agree on what a job record IS. Every record a writer puts on
// disk must pass the sweep's own inspection — otherwise the sweep reads a record this module wrote
// as `invalid-shape` and hands a healthy job to a human. So each writer is exercised here and its
// output is judged by inspectJobRecord itself, and a writer handed a value that would not survive
// that inspection refuses BEFORE it writes, leaving the record on disk as it was.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  claimLease,
  createJobRecord,
  finalizeJob,
  markSubmitted,
  markSubmittedWithoutJobId,
  markSubmitting,
  patchJobRecord,
  releaseLease,
} from "./sprite-studio-jobs.mjs";
import { inspectJobRecord } from "./sprite-studio-jobs-recover.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const NOW = () => "2026-09-10T10:00:00.000Z";

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  return root;
}

const judged = (root, id) => inspectJobRecord(root, id);
const onDisk = (root, id) => readFileSync(paths(root).jobFile(id), "utf8");
const create = (root, id) =>
  createJobRecord(root, {
    itemId: id,
    kind: "image",
    estimatedUsd: 0.04,
    reservedUsd: 0.04,
    now: NOW,
  });

test("every writer's output passes the sweep's own shape check", () => {
  const root = store("ss-shape-writers-");
  const writers = [
    ["createJobRecord", () => create(root, "i-001")],
    ["claimLease", () => claimLease(root, "i-001", { owner: "crq_a", ttlMs: 60_000 })],
    ["markSubmitting", () => markSubmitting(root, "i-001", { now: NOW })],
    ["markSubmitted", () => markSubmitted(root, "i-001", { providerJobId: "job_1", now: NOW })],
    ["releaseLease", () => releaseLease(root, "i-001")],
    ["patchJobRecord", () => patchJobRecord(root, "i-001", { pollAttempts: 1 }, { now: NOW })],
    [
      "finalizeJob",
      () => finalizeJob(root, "i-001", { jobState: "succeeded", billing: {}, now: NOW }),
    ],
    ["createJobRecord (2)", () => create(root, "i-002")],
    ["markSubmittedWithoutJobId", () => markSubmittedWithoutJobId(root, "i-002", { now: NOW })],
  ];
  for (const [name, write] of writers) {
    const rec = write();
    const out = judged(root, rec.itemId);
    assert.deepEqual(out.reason, undefined, `${name} wrote a record the sweep calls ${out.reason}`);
  }
});

test("markSubmitted with no usable provider job id refuses instead of writing an invalid record", () => {
  const root = store("ss-shape-submitted-");
  create(root, "i-001");
  markSubmitting(root, "i-001", { now: NOW });
  const before = onDisk(root, "i-001");
  for (const providerJobId of [undefined, 42, { id: "job_1" }])
    assert.throws(
      () => markSubmitted(root, "i-001", { providerJobId, now: NOW }),
      (e) => e.code === "BAD_FIELD",
      `providerJobId ${JSON.stringify(providerJobId)}`,
    );
  assert.equal(onDisk(root, "i-001"), before, "the refused write left the record as it was");
  assert.equal(judged(root, "i-001").rec.jobState, "submitting");
});

test("claimLease with an unusable owner or expiry refuses instead of writing an invalid record", () => {
  const root = store("ss-shape-lease-");
  create(root, "i-001");
  const before = onDisk(root, "i-001");
  const bad = [
    { owner: undefined, ttlMs: 60_000 },
    { owner: 7, ttlMs: 60_000 },
    { owner: "crq_a", ttlMs: Number.NaN },
    { owner: "crq_a", ttlMs: 60_000, now: () => "soon" },
  ];
  for (const opts of bad)
    assert.throws(
      () => claimLease(root, "i-001", opts),
      (e) => e.code === "BAD_FIELD",
    );
  assert.equal(onDisk(root, "i-001"), before);
  assert.equal(judged(root, "i-001").rec.lease, null);
});

test("a patch that would break the shape the sweep reads is refused at the write", () => {
  const root = store("ss-shape-patch-");
  create(root, "i-001");
  const before = onDisk(root, "i-001");
  // The last one is valid in memory and invalid as JSON reads it back, which is what the sweep sees.
  const readsBackAsString = { owner: "x", expiresAt: 5, toJSON: () => "x" };
  const patches = [
    { itemId: "i-002" },
    { lease: { owner: "x" } },
    { providerJobId: 5 },
    { lease: readsBackAsString },
  ];
  for (const patch of patches)
    assert.throws(
      () => patchJobRecord(root, "i-001", patch, { now: NOW }),
      (e) => e.code === "BAD_FIELD",
      JSON.stringify(patch),
    );
  assert.equal(onDisk(root, "i-001"), before);
});
