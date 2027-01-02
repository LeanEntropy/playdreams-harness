// The MONEY invariants of cancelling a take (Task 12). Cancel is best-effort and HONEST: a
// provider-confirmed no-charge releases the reservation and finalizes `cancelled`; a provider that
// CANNOT cancel keeps the take running with the reservation RETAINED and `billingStatus: "unknown"`
// — never a zero. `providerConfirmed` reports the truth in both cases. Every provider call is a
// stub — no live network, $0.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deps,
  IDS,
  ISO,
  PRICE,
  store,
  stubProvider,
  submitted,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { finalizeJob, patchJobRecord } from "./sprite-studio-jobs.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { cancelTake } from "./sprite-studio-take-cancel.mjs";
import { billingOf, resolveTakeReservation } from "./sprite-studio-take-resolve.mjs";
import { advanceTake, readTakeJob, takeLocator } from "./sprite-studio-take-run.mjs";

// Bring a submitted take to `running` (a poll that stays running), the live state cancel targets.
async function running(root, provider) {
  await submitted(root, provider);
  await advanceTake(root, IDS, deps(provider)); // one poll -> running, no terminal outcome
  return readTakeJob(root, IDS);
}

const cancelDeps = (provider, over = {}) => ({
  provider,
  ctx: { fetch: () => {}, apiKey: "k" },
  iso: over.iso ?? ISO,
});

test("provider confirms the cancel (ok:true) -> released, cancelled, providerConfirmed:true", async () => {
  const root = store("ss-cancel-confirmed-");
  const provider = stubProvider({ cancel: () => ({ ok: true }) });
  const rec0 = await running(root, provider);
  assert.equal(rec0.jobState, "running");
  assert.equal(rec0.billingStatus, "unknown");

  const out = await cancelTake(root, IDS, cancelDeps(provider));
  assert.deepEqual(
    {
      ok: out.ok,
      requested: out.requested,
      providerConfirmed: out.providerConfirmed,
      jobState: out.jobState,
    },
    { ok: true, requested: true, providerConfirmed: true, jobState: "cancelled" },
  );
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.jobState, "cancelled");
  assert.equal(rec.billingStatus, "not-charged");
  assert.equal(rec.actualUsd, 0);
  assert.equal(rec.reservedUsd, 0, "the reservation is released");
  const released = readEvents(root).filter((e) => e.kind === "released" && e.item === IDS.takeId);
  assert.equal(released.length, 1, "exactly one release event");
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, 0);
  assert.equal(totals.reservedUsd, 0);
  assert.equal(totals.unknownUsd, 0);
  assert.equal(provider.calls.cancel.length, 1);
});

test("provider CANNOT cancel (ok:false) -> reservation RETAINED, unknown, providerConfirmed:false", async () => {
  const root = store("ss-cancel-unconfirmed-");
  // The Omni default: cannot cancel an in-flight generation.
  const provider = stubProvider({
    cancel: () => ({ ok: false, reason: "the provider cannot cancel an in-flight generation" }),
  });
  await running(root, provider);

  const out = await cancelTake(root, IDS, cancelDeps(provider));
  assert.equal(out.requested, true);
  assert.equal(out.providerConfirmed, false, "the provider did NOT confirm, and we say so");
  assert.match(out.reason, /cannot cancel/);
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.jobState, "running", "the take is left running for the poller to settle");
  assert.equal(
    rec.billingStatus,
    "unknown",
    "UNKNOWN is never converted to zero by a failed cancel",
  );
  assert.equal(rec.actualUsd, null);
  assert.equal(rec.reservedUsd, PRICE, "the possibly-charged reservation is retained");
  assert.equal(
    readEvents(root).filter((e) => e.kind === "released" || e.kind === "charged").length,
    0,
    "no billing event is written for an unconfirmed cancel",
  );
  assert.equal(replayLedger(readEvents(root)).unknownUsd, PRICE, "still counts against the cap");
});

test("a cancel whose provider throws is unconfirmed and money-safe (retained, unknown)", async () => {
  const root = store("ss-cancel-throw-");
  const provider = stubProvider({
    cancel: () => {
      throw new Error("network down");
    },
  });
  await running(root, provider);
  const out = await cancelTake(root, IDS, cancelDeps(provider));
  assert.equal(out.providerConfirmed, false);
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.billingStatus, "unknown");
  assert.equal(rec.reservedUsd, PRICE);
});

test("cancelling an ALREADY-terminal (charged) take never touches its billing", async () => {
  const root = store("ss-cancel-terminal-");
  const provider = stubProvider({
    poll: () => ({
      state: "succeeded",
      billing: { status: "charged", usd: null },
      error: null,
      raw: { url: "u" },
    }),
  });
  await submitted(root, provider);
  await advanceTake(root, IDS, deps(provider)); // -> succeeded, charged
  const before = readTakeJob(root, IDS);
  assert.equal(before.jobState, "succeeded");
  assert.equal(before.actualUsd, PRICE);

  const out = await cancelTake(root, IDS, cancelDeps(provider));
  assert.equal(out.requested, false, "a terminal take is not cancel-requested");
  assert.equal(out.providerConfirmed, false);
  const after = readTakeJob(root, IDS);
  assert.equal(after.jobState, "succeeded", "unchanged");
  assert.equal(after.actualUsd, PRICE, "the charge is not zeroed by a cancel");
  assert.equal(
    provider.calls.cancel.length,
    0,
    "the provider was never asked to cancel a done take",
  );
});

test("a CONCURRENT runner finalize during provider.cancel: no stale revert, no spurious release", async () => {
  // The coverage gap that hid I1. The runner (driveTakes/advanceTake) polls the same take in this
  // process; here we simulate it winning the race — while OUR provider.cancel is "pending", the take
  // is finalized to succeeded/CHARGED (as if our lease expired and the runner took over and booked
  // the spend). The cancel MUST then NOT revert the terminal record to running, and MUST NOT write a
  // `released` event that would zero the runner's real charge to a net-zero ledger.
  const root = store("ss-cancel-concurrent-");
  const loc = takeLocator(root, IDS);
  const provider = stubProvider({
    // Runs synchronously inside the awaited provider.cancel — the concurrent finalize.
    cancel: () => {
      const rec = readTakeJob(root, IDS);
      const after = resolveTakeReservation(
        root,
        { operationId: rec.operationId, takeId: IDS.takeId },
        billingOf(rec),
        { status: "charged", usd: null }, // figureless success -> reserved bound, never zero
      );
      finalizeJob(root, IDS.takeId, {
        jobState: "succeeded",
        billing: after,
        now: ISO,
        locator: loc,
      });
      return { ok: true }; // the provider claims a cancel, but the runner already charged
    },
  });
  await running(root, provider);

  const out = await cancelTake(root, IDS, cancelDeps(provider));

  const rec = readTakeJob(root, IDS);
  assert.equal(
    rec.jobState,
    "succeeded",
    "the runner's terminal record STANDS — no revert to running",
  );
  assert.equal(rec.billingStatus, "charged", "the runner's charge is intact");
  assert.equal(rec.actualUsd, PRICE, "figureless success booked the reserved bound");
  assert.equal(out.jobState, "succeeded", "cancel reports the observed terminal honestly");
  const released = readEvents(root).filter((e) => e.kind === "released" && e.item === IDS.takeId);
  assert.equal(released.length, 0, "NO release event is written for the already-charged take");
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, PRICE, "the real spend survives — not netted to zero");
  assert.equal(totals.reservedUsd, 0);
  assert.equal(totals.unknownUsd, 0);
});

test("cancelling a downloading (post-success) take is refused and retains the reservation", async () => {
  const root = store("ss-cancel-downloading-");
  const provider = stubProvider({ cancel: () => ({ ok: true }) });
  const rec0 = await running(root, provider);
  // `downloading` is post-success and billed-on-success; push the running take there directly.
  patchJobRecord(
    root,
    IDS.takeId,
    { jobState: "downloading" },
    { now: ISO, locator: takeLocator(root, IDS) },
  );
  assert.equal(readTakeJob(root, IDS).jobState, "downloading");
  assert.equal(rec0.reservedUsd, PRICE);

  const out = await cancelTake(root, IDS, cancelDeps(provider));
  assert.equal(out.requested, false, "a downloading take is not cancel-requested");
  assert.match(out.reason, /downloading/);
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.jobState, "downloading", "left to finalize normally");
  assert.equal(rec.reservedUsd, PRICE, "reservation retained");
  assert.equal(provider.calls.cancel.length, 0, "the provider was never asked to cancel it");
  assert.equal(
    readEvents(root).filter((e) => e.kind === "released" || e.kind === "charged").length,
    0,
    "no billing event for a refused cancel",
  );
});

test("an overdue take can be cancelled; without the provider's word nothing is released", async () => {
  const root = store("ss-cancel-timedout-");
  const provider = stubProvider(); // stays running -> local timeout
  await submitted(root, provider);
  const late = Date.parse(ISO()) + 16 * 60_000;
  await advanceTake(root, IDS, deps(provider, { now: () => late }));
  assert.equal(readTakeJob(root, IDS).jobState, "timed-out-unknown");

  const out = await cancelTake(root, IDS, cancelDeps(provider));
  assert.deepEqual([out.requested, out.providerConfirmed], [true, false]);
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.jobState, "timed-out-unknown", "still open");
  assert.equal(rec.billingStatus, "unknown", "still unknown, never zeroed");
  assert.equal(rec.reservedUsd, PRICE, "reservation retained");
});
