// The MONEY invariants of a take's reservation resolution (Task 9). A success without a figure is
// charged at the RESERVED upper bound (never the display estimate, never zero); a real provider figure
// is booked as measured; a provider-confirmed no-charge is released; a timeout / download failure /
// provider-failure-with-unknown-billing leaves the reservation RETAINED. Every provider call is a
// stub — no live network, $0. Fixtures live in lib/sprite-studio-take-fixtures.mjs (M9 split).
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deps,
  IDS,
  ISO,
  PRICE,
  REQUEST,
  reserveOne,
  SUBMIT_OPTS,
  store,
  stubProvider,
  submitted,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { newBilling } from "./sprite-studio-billing.mjs";
import { createJobRecord, outcomeOf } from "./sprite-studio-jobs.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { releaseUnsubmittedTake } from "./sprite-studio-take-resolve.mjs";
import {
  advanceTake,
  readTakeJob,
  recoverTake,
  submitTake,
  takeLocator,
} from "./sprite-studio-take-run.mjs";

// Drop the `reserved` line from the ledger, simulating a reservation LOST to a torn line / a crash
// before it was durable. The remaining lines stay valid, so readEvents does not itself flag corruption
// — the settlement that then cannot find its reservation is what must surface (C2).
function dropReservedEvent(root) {
  const file = paths(root).ledgerEvents;
  const kept = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.includes('"kind":"reserved"'));
  writeFileSync(file, kept.length ? `${kept.join("\n")}\n` : "");
}

function seedTakeRecord(root) {
  createJobRecord(root, {
    itemId: IDS.takeId,
    characterId: IDS.characterId,
    operationId: "op_1",
    clientRequestId: "crq_1",
    idempotencyKey: "sk_a",
    kind: "take",
    request: REQUEST,
    estimatedUsd: PRICE,
    reservedUsd: PRICE,
    now: ISO,
    locator: takeLocator(root, IDS),
  });
}

const succeededNoFigure = () => ({
  state: "succeeded",
  billing: { status: "charged", usd: null },
  error: null,
  raw: { url: "u" },
});

test("a success WITHOUT a provider figure resolves to the mode-table price, charged/estimated, never zero", async () => {
  const root = store("ss-take-charged-");
  const provider = stubProvider({ poll: succeededNoFigure });
  await submitted(root, provider);
  const out = await advanceTake(root, IDS, deps(provider));
  assert.equal(out.jobState, "succeeded");
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.billingStatus, "charged");
  assert.equal(rec.actualUsd, PRICE, "actualUsd is the reserved upper bound, NEVER zero");
  assert.equal(rec.billingBasis, "estimated");
  assert.equal(rec.reservedUsd, 0, "the reserved share is replaced");
  const events = readEvents(root);
  const charged = events.filter((e) => e.kind === "charged" && e.item === IDS.takeId);
  assert.equal(charged.length, 1);
  assert.equal(charged[0].usd, PRICE);
  const totals = replayLedger(events);
  assert.equal(totals.chargedUsd, PRICE);
  assert.equal(totals.reservedUsd, 0);
  assert.equal(totals.unknownUsd, 0);
});

test("C1: a figureless success books the RESERVED upper bound, not the (lower) display estimate", async () => {
  const root = store("ss-take-c1-");
  // Reserve $0.80 (the binding upper bound) but with a lower display estimate of $0.50.
  reserveOne(root, { worstCaseUsd: 0.8 });
  const provider = stubProvider({ poll: succeededNoFigure });
  await submitTake(
    root,
    IDS,
    { ...SUBMIT_OPTS, estimatedUsd: 0.5, reservedUsd: 0.8 },
    deps(provider),
  );
  const out = await advanceTake(root, IDS, deps(provider));
  assert.equal(out.jobState, "succeeded");
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.actualUsd, 0.8, "the binding reservation is booked, not the $0.50 estimate");
  assert.equal(rec.billingBasis, "estimated");
  assert.equal(rec.reservedUsd, 0);
  const charged = readEvents(root).filter((e) => e.kind === "charged" && e.item === IDS.takeId);
  assert.equal(charged.length, 1);
  assert.equal(
    charged[0].usd,
    0.8,
    "the ledger CHARGE is the reserved bound — the cap is not lowered",
  );
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, 0.8);
  assert.equal(totals.reservedUsd, 0);
});

test("I4: a success WITH a real provider figure books that figure, basis measured", async () => {
  const root = store("ss-take-i4-");
  const provider = stubProvider({
    poll: () => ({
      state: "succeeded",
      billing: { status: "charged", usd: 0.55 }, // the provider reported a real per-call amount
      error: null,
      raw: { url: "u" },
    }),
  });
  await submitted(root, provider);
  const out = await advanceTake(root, IDS, deps(provider));
  assert.equal(out.jobState, "succeeded");
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.actualUsd, 0.55, "the measured provider figure is authoritative");
  assert.equal(rec.billingBasis, "measured");
  assert.equal(rec.reservedUsd, 0);
  const charged = readEvents(root).filter((e) => e.kind === "charged" && e.item === IDS.takeId);
  assert.equal(charged[0].usd, 0.55);
});

test("a provider-confirmed not-charged RELEASES the reservation", async () => {
  const root = store("ss-take-released-");
  const provider = stubProvider({
    poll: () => ({
      state: "failed",
      billing: { status: "not-charged", usd: null },
      error: { code: "SAFETY", message: "blocked" },
      raw: {},
    }),
  });
  await submitted(root, provider);
  const out = await advanceTake(root, IDS, deps(provider));
  assert.equal(out.jobState, "failed");
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.billingStatus, "not-charged");
  assert.equal(rec.actualUsd, 0);
  assert.equal(rec.reservedUsd, 0);
  const released = readEvents(root).filter((e) => e.kind === "released" && e.item === IDS.takeId);
  assert.equal(released.length, 1);
  assert.equal(replayLedger(readEvents(root)).chargedUsd, 0);
});

test("I7: a provider terminal failure with UNKNOWN billing lands unresolved, reservation RETAINED", async () => {
  const root = store("ss-take-i7-");
  const provider = stubProvider({
    poll: () => ({
      state: "failed",
      billing: { status: "unknown", usd: null }, // provider failed but its billing is not confirmed
      error: { code: "INTERNAL", message: "boom" },
      raw: {},
    }),
  });
  await submitted(root, provider);
  const out = await advanceTake(root, IDS, deps(provider));
  assert.equal(out.jobState, "provider-failed-unknown");
  assert.equal(out.providerTerminalState, "failed");
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.jobState, "provider-failed-unknown");
  assert.equal(rec.billingStatus, "unknown", "never converted to a confirmed not-charged");
  assert.equal(rec.reservedUsd, PRICE, "the possibly-charged reservation is retained");
  assert.equal(
    outcomeOf("provider-failed-unknown"),
    "unresolved",
    "job-outcome reports follow-up is owed, NOT the safe `failed` bucket",
  );
  const events = readEvents(root);
  assert.equal(events.filter((e) => e.kind === "charged" || e.kind === "released").length, 0);
  assert.equal(replayLedger(events).unknownUsd, PRICE, "still counts against the cap as unknown");
  // recovery must hand it to a human, never resume it toward the network
  const decision = recoverTake(root, IDS, { now: () => Date.parse(ISO()), iso: ISO });
  assert.equal(decision.action, "manual-reconciliation");
});

test("an OVERDUE take keeps its reservation, is not cancelled, and is still collected when done", async () => {
  const root = store("ss-take-timeout-");
  let made = false;
  const provider = stubProvider({
    poll: () => (made ? succeededNoFigure() : { state: "running", billing: { status: "unknown" } }),
  });
  await submitted(root, provider);
  const late = Date.parse(ISO()) + 16 * 60_000;
  const out = await advanceTake(root, IDS, deps(provider, { now: () => late }));
  assert.equal(out.jobState, "timed-out-unknown");
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.billingStatus, "unknown");
  assert.equal(rec.actualUsd, null, "unknown is NEVER converted to zero");
  assert.equal(
    rec.reservedUsd,
    PRICE,
    "the reservation is retained and still counts against the cap",
  );
  assert.equal(provider.calls.cancel.length, 0, "a paid job is left to finish");
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, 0);
  assert.equal(totals.unknownUsd, PRICE);
  made = true;
  const end = await advanceTake(root, IDS, deps(provider, { now: () => late + 60_000 }));
  assert.equal(end.jobState, "succeeded");
  assert.equal(replayLedger(readEvents(root)).chargedUsd, PRICE);
});

test("a DOWNLOAD failure never resolves to zero — it is tried again however late, reservation RETAINED", async () => {
  const root = store("ss-take-dlfail-");
  const provider = stubProvider({
    poll: succeededNoFigure,
    fetchResult: () => {
      throw Object.assign(new Error("download stalled"), { code: "NO_ARTIFACT" });
    },
  });
  await submitted(root, provider);
  const base = Date.parse(ISO());
  let out = await advanceTake(root, IDS, deps(provider, { now: () => base }));
  assert.equal(out.rescheduled, true);
  assert.equal(readTakeJob(root, IDS).billingStatus, "unknown");
  out = await advanceTake(root, IDS, deps(provider, { now: () => base + 16 * 60_000 }));
  assert.equal(out.rescheduled, true);
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.jobState, "downloading");
  assert.equal(rec.pollError, "download stalled");
  assert.equal(rec.billingStatus, "unknown");
  assert.equal(rec.reservedUsd, PRICE);
  assert.equal(
    replayLedger(readEvents(root)).chargedUsd,
    0,
    "a download failure never books a charge",
  );
});

test("a finished take lands its clip in the take dir and records the four provenance fields", async () => {
  const root = store("ss-take-import-");
  const provider = stubProvider({ poll: succeededNoFigure });
  const seen = [];
  const importFn = async (_r, _ids, info) => {
    seen.push(info);
    return { ok: true, rawCount: 12, cleanCount: 12 };
  };
  await submitted(root, provider);
  const out = await advanceTake(root, IDS, deps(provider, { importFn }));
  assert.equal(out.jobState, "succeeded");
  const clipPath = join(paths(root).takeDir(...Object.values(IDS)), "clip.mp4");
  assert.ok(readFileSync(clipPath, "utf8").length > 0, "the clip streamed into the take dir");
  assert.equal(seen.length, 1);
  const p = seen[0].provenance;
  assert.equal(p.providerId, "google");
  assert.equal(p.modelId, SUBMIT_OPTS.modelId);
  assert.equal(p.promptSha256, "deadbeef");
  assert.ok(typeof p.generatedAt === "string" && p.generatedAt.length > 0);
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.provenance.providerId, "google");
  assert.equal(rec.provenance.modelId, SUBMIT_OPTS.modelId);
  assert.ok(rec.provenance.generatedAt);
});

test("C2: a success whose reservation was LOST surfaces reconcile-needed, never a silent zero charge", async () => {
  const root = store("ss-take-c2-lost-");
  const provider = stubProvider({ poll: succeededNoFigure });
  await submitted(root, provider);
  // The reservation is lost between submit and settlement.
  dropReservedEvent(root);
  const out = await advanceTake(root, IDS, deps(provider));
  assert.equal(out.jobState, "succeeded");
  const rec = readTakeJob(root, IDS);
  // The charge could not be recorded in the ledger (no reservation to net against). It is NOT swallowed:
  // the take record is flagged operator-visible as reconciliation-needed rather than a clean settlement.
  assert.equal(rec.reconcileNeeded, true, "the settlement failure is a distinct flagged state");
  assert.equal(
    rec.ledgerError,
    "BAD_FIELD",
    "the specific ledger fault is recorded for the reconciler",
  );
  assert.equal(rec.billingStatus, "charged", "the take still knows it was charged");
  const charged = readEvents(root).filter((e) => e.kind === "charged" && e.item === IDS.takeId);
  assert.equal(
    charged.length,
    0,
    "no charge was silently recorded to zero effect — it is flagged, not booked",
  );
});

test("I4: releaseUnsubmittedTake reports released:true ONLY when the release event was written", () => {
  const root = store("ss-take-i4-released-");
  reserveOne(root); // a real reservation on the ledger
  seedTakeRecord(root);
  const out = releaseUnsubmittedTake(root, {
    operationId: "op_1",
    ids: IDS,
    before: newBilling({ estimatedUsd: PRICE, reservedUsd: PRICE }),
    reason: "batch stopped",
    error: "not submitted",
    iso: ISO,
    loc: takeLocator(root, IDS),
  });
  assert.equal(out.released, true, "the release event was written, so released is true");
  const released = readEvents(root).filter((e) => e.kind === "released" && e.item === IDS.takeId);
  assert.equal(released.length, 1);
});

test("I4: releaseUnsubmittedTake reports released:false when the ledger has no reservation to release", () => {
  const root = store("ss-take-i4-unresolved-");
  // No reservation on the ledger — resolveItem cannot write a release, so the share is NOT freed.
  seedTakeRecord(root);
  const out = releaseUnsubmittedTake(root, {
    operationId: "op_1",
    ids: IDS,
    before: newBilling({ estimatedUsd: PRICE, reservedUsd: PRICE }),
    reason: "batch stopped",
    error: "not submitted",
    iso: ISO,
    loc: takeLocator(root, IDS),
  });
  assert.equal(
    out.released,
    false,
    "a failed release is reported as unresolved, never a claimed release",
  );
  const released = readEvents(root).filter((e) => e.kind === "released" && e.item === IDS.takeId);
  assert.equal(released.length, 0);
});
