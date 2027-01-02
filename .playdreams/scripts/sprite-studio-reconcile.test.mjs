// Reconcile settles a stuck `unknown` take ONLY from an authoritative provider response, and NEVER
// by inference/timeout/default: a provider now reporting success books the charge, a provider-
// confirmed no-charge releases, and a provider that still cannot price the job leaves it `unknown`
// with the reservation RETAINED. It also SURFACES the population no automatic path can settle —
// submitted-without-job-id, still-unknown takes, and `reconcileNeeded` (lost-ledger-write)
// settlements that finalized under an ordinary status. Every provider call is a stub — no net, $0.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { ISO, PRICE, REQUEST, store } from "./lib/sprite-studio-take-fixtures.mjs";
import { markBatchSubmitted, reserve } from "./sprite-studio-budget.mjs";
import {
  claimLease,
  createJobRecord,
  finalizeJob,
  markSubmitted,
  markSubmittedWithoutJobId,
} from "./sprite-studio-jobs.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { formatReport, reconcile, scanTakes } from "./sprite-studio-reconcile.mjs";
import { readTakeJob, takeLocator } from "./sprite-studio-take-run.mjs";

const RUN_STARTED = "2026-09-15T00:00:00.000Z";
let seq = 0;

// Seed one take in a chosen state without driving the whole lifecycle: reserve its share on the
// ledger, write its take.json, then push it to `state` with (or without) a provider handle.
function seed(
  root,
  { c = "goblin", a = "idle", t, state, providerJobId = null, billing, reservedUsd = PRICE },
) {
  seq += 1;
  const op = `op_${seq}`;
  const idem = `sk_${seq}`;
  const ids = { characterId: c, actionId: a, takeId: t };
  const loc = takeLocator(root, ids);
  reserve(root, {
    operationId: op,
    idempotencyKey: idem,
    count: 1,
    worstCaseUsd: reservedUsd,
    allocate: () => [t],
    runStartedAt: RUN_STARTED,
    now: ISO,
  });
  mkdirSync(paths(root).takeDir(c, a, t), { recursive: true });
  createJobRecord(root, {
    itemId: t,
    characterId: c,
    operationId: op,
    clientRequestId: `${op}:${t}`,
    idempotencyKey: idem,
    kind: "take",
    request: REQUEST,
    estimatedUsd: PRICE,
    reservedUsd,
    now: ISO,
    locator: loc,
  });
  // The lifecycle appends a ledger `submitted` event before the provider call, so an unresolved take
  // counts as `unknown` (submitted) rather than `reserved` — mirror that here.
  markBatchSubmitted(root, { operationId: op, items: [t] });
  if (state === "submitted-without-job-id") {
    markSubmittedWithoutJobId(root, t, { now: ISO, locator: loc });
    return ids;
  }
  markSubmitted(root, t, { providerJobId: providerJobId ?? `prov-${t}`, now: ISO, locator: loc });
  finalizeJob(root, t, { jobState: state, billing, now: ISO, locator: loc });
  return ids;
}

const stub = (pollAnswer) => ({
  async poll() {
    return pollAnswer;
  },
  fetchResult: async (_id, dest) => writeFileSync(dest, "MP4"),
});
const CTX = { fetch: () => {}, apiKey: "k" };

test("a timed-out-unknown take the provider now reports SUCCEEDED is resolved to charged, never zero", async () => {
  const root = store("ss-recon-succeed-");
  seed(root, { t: "t-001", state: "timed-out-unknown", billing: { billingStatus: "unknown" } });
  const provider = stub({
    state: "succeeded",
    billing: { status: "charged", usd: null },
    error: null,
    raw: { url: "u" },
  });

  const report = await reconcile(root, { provider, ctx: CTX, iso: ISO });
  assert.equal(report.requeried, 1);
  assert.equal(report.resolved.length, 1);
  assert.equal(report.resolved[0].resolved, "charged");
  const rec = readTakeJob(root, { characterId: "goblin", actionId: "idle", takeId: "t-001" });
  assert.equal(rec.jobState, "succeeded");
  assert.equal(rec.billingStatus, "charged");
  assert.equal(rec.actualUsd, PRICE, "figureless success books the reserved bound, NEVER zero");
  assert.equal(rec.reservedUsd, 0);
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, PRICE);
  assert.equal(totals.unknownUsd, 0);
});

test("a provider-failed-unknown take the provider now CONFIRMS not-charged is released", async () => {
  const root = store("ss-recon-release-");
  seed(root, {
    t: "t-001",
    state: "provider-failed-unknown",
    billing: { billingStatus: "unknown" },
  });
  const provider = stub({
    state: "failed",
    billing: { status: "not-charged", usd: null },
    error: { code: "SAFETY", message: "blocked" },
    raw: {},
  });

  const report = await reconcile(root, { provider, ctx: CTX, iso: ISO });
  assert.equal(report.resolved.length, 1);
  assert.equal(report.resolved[0].resolved, "not-charged");
  const rec = readTakeJob(root, { characterId: "goblin", actionId: "idle", takeId: "t-001" });
  assert.equal(rec.jobState, "failed");
  assert.equal(rec.billingStatus, "not-charged");
  assert.equal(rec.reservedUsd, 0);
  assert.equal(replayLedger(readEvents(root)).chargedUsd, 0);
});

test("reconcile resolves ONLY from the provider: a still-running poll leaves it unknown, RETAINED", async () => {
  const root = store("ss-recon-running-");
  seed(root, { t: "t-001", state: "timed-out-unknown", billing: { billingStatus: "unknown" } });
  const provider = stub({
    state: "running",
    billing: { status: "unknown", usd: null },
    error: null,
    raw: {},
  });

  const report = await reconcile(root, { provider, ctx: CTX, iso: ISO });
  assert.equal(report.requeried, 1);
  assert.equal(report.resolved.length, 0, "a running provider is not an authoritative settlement");
  assert.equal(report.stillUnknown.length, 1);
  const rec = readTakeJob(root, { characterId: "goblin", actionId: "idle", takeId: "t-001" });
  assert.equal(rec.jobState, "timed-out-unknown", "unchanged — never resolved by inference");
  assert.equal(rec.billingStatus, "unknown", "UNKNOWN is never converted to zero by reconcile");
  assert.equal(rec.reservedUsd, PRICE, "the reservation is retained");
  assert.equal(replayLedger(readEvents(root)).unknownUsd, PRICE);
});

test("a provider terminal FAILURE with unconfirmed billing does NOT resolve — stays unknown", async () => {
  const root = store("ss-recon-unconfirmed-");
  seed(root, { t: "t-001", state: "timed-out-unknown", billing: { billingStatus: "unknown" } });
  const provider = stub({
    state: "failed",
    billing: { status: "unknown", usd: null },
    error: { code: "INTERNAL", message: "boom" },
    raw: {},
  });

  const report = await reconcile(root, { provider, ctx: CTX, iso: ISO });
  assert.equal(report.resolved.length, 0);
  assert.equal(report.stillUnknown.length, 1);
  const rec = readTakeJob(root, { characterId: "goblin", actionId: "idle", takeId: "t-001" });
  assert.equal(rec.billingStatus, "unknown");
  assert.equal(
    rec.reservedUsd,
    PRICE,
    "a failure the provider will not price keeps the reservation",
  );
});

test("reconcile SURFACES the unresolved population and the reconcileNeeded settlement as its own line", async () => {
  const root = store("ss-recon-surface-");
  // (1) no handle — can never be re-queried.
  seed(root, { t: "t-001", a: "idle", state: "submitted-without-job-id" });
  // (2) a lost-ledger-write success: finalized `succeeded` (billing charged) but flagged.
  seed(root, {
    t: "t-002",
    a: "walk",
    state: "succeeded",
    billing: {
      billingStatus: "charged",
      actualUsd: PRICE,
      reservedUsd: 0,
      billingBasis: "estimated",
      reconcileNeeded: true,
      ledgerError: "BAD_FIELD",
    },
  });
  // (3) an unknown take the provider still cannot price.
  seed(root, {
    t: "t-003",
    a: "run",
    state: "timed-out-unknown",
    billing: { billingStatus: "unknown" },
  });
  const provider = stub({
    state: "running",
    billing: { status: "unknown", usd: null },
    error: null,
    raw: {},
  });

  const report = await reconcile(root, { provider, ctx: CTX, iso: ISO });
  assert.equal(report.scanned, 3);
  assert.equal(report.resolved.length, 0);
  assert.equal(report.submittedWithoutJobId.length, 1);
  assert.equal(report.submittedWithoutJobId[0].takeId, "t-001");
  assert.equal(report.stillUnknown.length, 1);
  assert.equal(report.stillUnknown[0].takeId, "t-003");
  // The lost-ledger-write success is surfaced DESPITE its ordinary `succeeded` jobState.
  assert.equal(report.reconcileNeeded.length, 1);
  assert.equal(report.reconcileNeeded[0].takeId, "t-002");
  assert.equal(report.reconcileNeeded[0].jobState, "succeeded");
  assert.equal(report.reconcileNeeded[0].ledgerError, "BAD_FIELD");
});

test("reconcile SKIPS a take the runner holds a lease on — left unknown, reservation retained (M1)", async () => {
  const root = store("ss-recon-leased-");
  const ids = seed(root, {
    t: "t-001",
    state: "timed-out-unknown",
    billing: { billingStatus: "unknown" },
  });
  // The background runner is driving this take: it holds the lease. Reconcile must NOT settle under it.
  claimLease(root, "t-001", { owner: "runner", locator: takeLocator(root, ids) });
  // Even though the provider now reports SUCCEEDED, the held lease means we do not book it.
  const provider = stub({
    state: "succeeded",
    billing: { status: "charged", usd: null },
    error: null,
    raw: { url: "u" },
  });

  const report = await reconcile(root, { provider, ctx: CTX, iso: ISO });
  assert.equal(report.requeried, 1, "the take was polled");
  assert.equal(report.resolved.length, 0, "but NOT settled — the runner holds the lease");
  assert.equal(report.stillUnknown.length, 1);
  assert.match(report.stillUnknown[0].reason, /leased by the runner/);
  const rec = readTakeJob(root, { characterId: "goblin", actionId: "idle", takeId: "t-001" });
  assert.equal(rec.jobState, "timed-out-unknown", "unchanged — left for the runner to settle");
  assert.equal(rec.billingStatus, "unknown", "never zeroed");
  assert.equal(rec.reservedUsd, PRICE, "reservation retained");
  assert.equal(replayLedger(readEvents(root)).unknownUsd, PRICE);
});

test("formatReport prints the spent-today dollar totals (charged / reserved / unknown) (M2)", async () => {
  const root = store("ss-recon-totals-");
  // One take the provider now confirms succeeded -> charged PRICE.
  seed(root, {
    t: "t-001",
    a: "idle",
    state: "timed-out-unknown",
    billing: { billingStatus: "unknown" },
  });
  // One take that stays unknown (no handle) -> counts as unknown spend.
  seed(root, { t: "t-002", a: "walk", state: "submitted-without-job-id" });
  const provider = stub({
    state: "succeeded",
    billing: { status: "charged", usd: null },
    error: null,
    raw: { url: "u" },
  });

  const report = await reconcile(root, { provider, ctx: CTX, iso: ISO });
  const totals = replayLedger(readEvents(root));
  assert.equal(report.totals.chargedUsd, totals.chargedUsd, "report carries the same accounting");
  const text = formatReport(report);
  assert.match(
    text,
    /spent today: charged \$0\.80 \+ reserved \$0\.00 \+ unknown \$0\.80 = \$1\.60/,
  );
});

test("scanTakes finds every take.json and skips the store's reserved sibling directories", () => {
  const root = store("ss-recon-scan-");
  seed(root, {
    t: "t-001",
    a: "idle",
    state: "timed-out-unknown",
    billing: { billingStatus: "unknown" },
  });
  seed(root, {
    t: "t-002",
    a: "walk",
    state: "timed-out-unknown",
    billing: { billingStatus: "unknown" },
  });
  const found = scanTakes(root)
    .map((x) => `${x.characterId}/${x.actionId}/${x.takeId}`)
    .sort();
  assert.deepEqual(found, ["goblin/idle/t-001", "goblin/walk/t-002"]);
});
