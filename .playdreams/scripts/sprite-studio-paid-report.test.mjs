// What pd_status and the session notice say about paid jobs that are not settled.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  IDS,
  reserveOne,
  store,
  stubProvider,
  submitted,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { STUDIO_DIR_REL } from "./lib/studio-host-live.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { markBatchSubmitted, reserve } from "./sprite-studio-budget.mjs";
import { createJobRecord } from "./sprite-studio-jobs.mjs";
import { images, unsettledPaidJobs, withPaidJobs } from "./sprite-studio-paid-report.mjs";
import { resumePaidJobs } from "./sprite-studio-paid-resume.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { takeLocator } from "./sprite-studio-take-run.mjs";

const answer = { content: [{ type: "text", text: "{}" }] };
const edit = (file, change) =>
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...change }));

function image(root, itemId, over) {
  createJobRecord(root, {
    ...{ itemId, operationId: `op_${itemId}`, kind: "image", request: {} },
    ...{ estimatedUsd: 0.2, reservedUsd: 0.2 },
  });
  const file = paths(root).jobFile(itemId);
  edit(file, { updatedAt: new Date().toISOString(), ...over });
  return file;
}

test("a job that is being sent is told as running, and once more when its outcome is unknown", async () => {
  const root = store("ss-report-live-");
  const file = image(root, "i-001", {
    jobState: "submitting",
    lease: { owner: "host", expiresAt: Date.now() + 600_000 },
  });
  const [job] = unsettledPaidJobs(root).jobs;
  assert.deepEqual([job.id, job.state, job.usd], ["i-001", "submitting", 0.2]);
  assert.match(job.outcome, /^still running or unknown: don't send it again$/);
  const call = withPaidJobs(
    async () => answer,
    () => root,
  );
  const said = async () => (await call("art_quote")).content[1]?.text;
  assert.match(await said(), /image i-001 \(\$0\.2\): still running or unknown/);
  assert.equal(await said(), undefined);
  edit(file, { lease: { owner: "host", expiresAt: 1 } });
  assert.match(await said(), /image i-001 \(\$0\.2\): unknown: the provider may have charged/);
  assert.equal(await said(), undefined);
});

test("a job with a saved number is listed as being collected, without a notice", async () => {
  const root = store("ss-report-number-");
  await submitted(root, stubProvider());
  const { jobs } = unsettledPaidJobs(root);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].jobNumber, "prov-9");
  assert.match(jobs[0].outcome, /being collected: don't send it again/);
  const call = withPaidJobs(
    async () => answer,
    () => root,
  );
  assert.equal((await call("art_quote")).content.length, 1);
});

test("the rest of a batch that never started is listed as not sent; its money stays counted", async () => {
  const root = store("ss-report-batch-");
  const caps = { perRunUsd: 50, perDayUsd: 50, approvalAboveUsd: 50 };
  reserve(root, {
    ...{ operationId: "op_b", idempotencyKey: "k", count: 3, worstCaseUsd: 0.6, caps },
    ...{ runStartedAt: new Date().toISOString(), approved: true },
    allocate: () => ["i-001", "i-002", "i-003"],
  });
  image(root, "i-001", { operationId: "op_b", jobState: "submitted-without-job-id" });
  const later = () => Date.now() + 9 * 24 * 60 * 60_000;
  await resumePaidJobs({ root, cfg: {} }, { now: later });
  const open = unsettledPaidJobs(root, { now: later });
  assert.deepEqual(
    open.jobs.map((j) => [j.kind, j.id]),
    [
      ["image", "i-001"],
      ["reservation", "op_b/i-002"],
      ["reservation", "op_b/i-003"],
    ],
  );
  assert.match(open.jobs[1].outcome, /not sent: not charged, but it counts in your limits/);
  assert.equal(open.usd, 0.6);
});

test("a settled record is read once, and again when its file changes", () => {
  const root = store("ss-report-cache-");
  const file = image(root, "i-001", { jobState: "succeeded" });
  const when = new Date(1_700_000_000_000);
  utimesSync(file, when, when);
  assert.deepEqual(images(root), []);
  const text = readFileSync(file, "utf8");
  writeFileSync(file, text.replace('"succeeded"', '"submitted"')); // same length
  utimesSync(file, when, when);
  assert.deepEqual(images(root), [], "not read again");
  utimesSync(file, new Date(), new Date());
  assert.equal(images(root)[0].rec.jobState, "submitted");
});

test("a reserved take without a time is left alone: nothing proves that it is old", async () => {
  const root = store("ss-report-notime-");
  reserveOne(root);
  const locator = takeLocator(root, IDS);
  createJobRecord(root, {
    ...{ itemId: IDS.takeId, characterId: IDS.characterId, operationId: "op_1", kind: "take" },
    ...{ request: {}, estimatedUsd: 0.8, reservedUsd: 0.8, locator },
  });
  edit(locator.record, { updatedAt: undefined, createdAt: undefined });
  assert.deepEqual((await resumePaidJobs({ root, cfg: {} })).released, []);
});

/** A store inside a project, and `host(at, over)`: its host.json, written at the time `at`. */
function hosted() {
  const home = makeTempDir("ss-report-host-");
  const root = join(home, STORE_REL);
  mkdirSync(join(root, "jobs"), { recursive: true });
  const dir = join(home, STUDIO_DIR_REL);
  const host = (at, over) => {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "host.json");
    // startedAt is when the SESSION started, also for one that took the studio over much later.
    const rec = { protocol: 2, nonce: "n", pid: process.pid, startedAt: "2026-01-01T00:00:00Z" };
    writeFileSync(file, typeof over === "string" ? over : JSON.stringify({ ...rec, ...over }));
    utimesSync(file, at / 1000, at / 1000);
  };
  const lease = { owner: "host", expiresAt: Date.now() + 600_000 };
  const file = image(root, "i-001", { jobState: "submitting", lease });
  const call = withPaidJobs(
    async () => answer,
    () => root,
  );
  const said = async () => (await call("art_quote")).content[1]?.text;
  return { root, dir, file, host, said };
}

test("a healthy job of the running host gives no notice; pd_status still lists it", async () => {
  const s = hosted();
  s.host(Date.now() - 60_000);
  assert.equal(await s.said(), undefined);
  assert.match(unsettledPaidJobs(s.root).jobs[0].outcome, /^still running or unknown/);
  // Another session takes the studio over: its session is older than the job, its hosting is not.
  s.host(Date.now() + 5000);
  assert.match(await s.said(), /image i-001 .*still running or unknown/);
  assert.equal(await s.said(), undefined);
});

test("no proof that the job's host is alive: the notice comes", async () => {
  const HOUR = 3_600_000;
  const old = () => Date.now() - HOUR;
  for (const [why, change, job = {}] of [
    ["no host record", () => {}],
    ["a dead host's record", (s) => s.host(old(), { pid: 2 ** 30 })],
    ["an unreadable record", (s) => s.host(old(), "{broken")],
    ["another protocol", (s) => s.host(old(), { protocol: 1 })],
    ["a job without a time", (s) => s.host(old()), { createdAt: undefined }],
    ["a job with a broken time", (s) => s.host(old()), { createdAt: "soon" }],
  ]) {
    const s = hosted();
    change(s);
    edit(s.file, job);
    assert.match((await s.said()) ?? "", /still running or unknown/, why);
  }
});

test("a job sent without a readable record is listed once, and its money stays counted", () => {
  const root = store("ss-report-norecord-");
  const caps = { perRunUsd: 50, perDayUsd: 50, approvalAboveUsd: 50 };
  const sent = (op, item) => {
    reserve(root, {
      ...{ operationId: op, idempotencyKey: op, count: 1, worstCaseUsd: 1, caps },
      ...{ runStartedAt: new Date().toISOString(), approved: true, allocate: () => [item] },
    });
    markBatchSubmitted(root, { operationId: op, items: [item] });
  };
  const list = () =>
    (unsettledPaidJobs(root)?.jobs ?? []).map((j) => [j.kind, j.id, j.state, j.outcome]);
  const LOST = "still running or unknown: don't send it again";
  sent("gen_abc", "g-001"); // a direct generator call keeps no record
  const direct = ["reservation", "gen_abc/g-001", "submitted", LOST];
  assert.deepEqual(list(), [direct]);
  assert.equal(unsettledPaidJobs(root).usd, 1);
  sent("op_i-001", "i-001");
  const file = image(root, "i-001", { jobState: "submitting" });
  const text = readFileSync(file, "utf8");
  assert.deepEqual(
    list().map((j) => j[1]),
    ["i-001", "gen_abc/g-001"],
    "a job with a record is listed by it alone",
  );
  edit(file, { jobState: "succeeded" });
  assert.deepEqual(list(), [direct], "a settled record is a readable one");
  assert.deepEqual(list(), [direct], "also when it is not read again");
  const lost = ["reservation", "op_i-001/i-001", "submitted", LOST];
  const both = () => list().sort((a, b) => (a[1] < b[1] ? -1 : 1));
  writeFileSync(file, "{broken");
  assert.deepEqual(both(), [direct, lost]);
  rmSync(file);
  assert.deepEqual(both(), [direct, lost]);
  writeFileSync(file, text.replace("op_i-001", "op_other"));
  assert.ok(
    both().some((j) => j[1] === "op_i-001/i-001"),
    "a record of another operation is not its record",
  );
});

test("a sent video is listed by its record; without one, by the ledger", async () => {
  const root = store("ss-report-norecord-video-");
  await submitted(root, stubProvider());
  assert.deepEqual(
    unsettledPaidJobs(root).jobs.map((j) => j.kind),
    ["video"],
  );
  const { record } = takeLocator(root, IDS);
  const rec = JSON.parse(readFileSync(record, "utf8"));
  edit(record, { jobState: "succeeded" });
  assert.equal(unsettledPaidJobs(root), null);
  rmSync(record);
  assert.deepEqual(
    unsettledPaidJobs(root).jobs.map((j) => [j.id, j.state]),
    [[`${rec.operationId}/${IDS.takeId}`, "submitted"]],
  );
});
