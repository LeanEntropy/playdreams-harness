import assert from "node:assert/strict";
import { test } from "node:test";
import { applyBillingOutcome, ledgerEventFor, newBilling } from "./sprite-studio-billing.mjs";

const START = () => newBilling({ estimatedUsd: 0.042, reservedUsd: 0.042 });

test("a new billing record starts unknown with no actual figure", () => {
  assert.deepEqual(START(), {
    estimatedUsd: 0.042,
    reservedUsd: 0.042,
    billingStatus: "unknown",
    actualUsd: null,
    billingBasis: "none",
  });
});

test("a reported figure is measured and clears the reservation", () => {
  const b = applyBillingOutcome(START(), { status: "charged", usd: 0.038 });
  assert.equal(b.billingStatus, "charged");
  assert.equal(b.actualUsd, 0.038);
  assert.equal(b.billingBasis, "measured");
  assert.equal(b.reservedUsd, 0);
});

test("charged with no figure falls back to the declared upper bound, never to zero", () => {
  const b = applyBillingOutcome(START(), { status: "charged", usd: null });
  assert.equal(b.actualUsd, 0.042);
  assert.equal(b.billingBasis, "declared");
});

test("not-charged is written ONLY on provider confirmation", () => {
  assert.throws(
    () => applyBillingOutcome(START(), { status: "not-charged", usd: 0 }),
    (e) => e.code === "BAD_FIELD" && /confirmed/.test(e.message),
  );
  const b = applyBillingOutcome(START(), { status: "not-charged", usd: 0, confirmed: true });
  assert.equal(b.billingStatus, "not-charged");
  assert.equal(b.actualUsd, 0);
  assert.equal(b.reservedUsd, 0);
});

test("a confirmed not-charged outcome is measured, not none — locks the deliberate billingBasis choice", () => {
  const b = applyBillingOutcome(START(), { status: "not-charged", usd: 0, confirmed: true });
  assert.equal(b.billingStatus, "not-charged");
  assert.equal(b.actualUsd, 0);
  assert.equal(
    b.billingBasis,
    "measured",
    '"none" is reserved for the pre-outcome upload-only default, not a provider-confirmed zero',
  );
});

test("an unrecognised status is rejected, never silently falls through", () => {
  assert.throws(
    () => applyBillingOutcome(START(), { status: "pending" }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("charged with an explicit usd:0 is measured with no confirmation gate (asymmetric with not-charged)", () => {
  const b = applyBillingOutcome(START(), { status: "charged", usd: 0 });
  assert.equal(b.billingStatus, "charged");
  assert.equal(b.actualUsd, 0);
  assert.equal(b.billingBasis, "measured");
  assert.equal(b.reservedUsd, 0);
});

test("unknown is never converted to zero and keeps its reservation", () => {
  for (const outcome of [
    { status: "unknown", usd: null },
    { status: "unknown", usd: null, reason: "local timeout" },
  ]) {
    const b = applyBillingOutcome(START(), outcome);
    assert.equal(b.billingStatus, "unknown");
    assert.equal(b.actualUsd, null);
    assert.equal(b.reservedUsd, 0.042, "the reservation is retained");
  }
});

test("a resolved outcome yields exactly one ledger event; an unknown one yields none", () => {
  const charged = applyBillingOutcome(START(), { status: "charged", usd: 0.038 });
  assert.deepEqual(ledgerEventFor(charged, START(), { op: "op_1", item: "r-003" }), {
    op: "op_1",
    kind: "charged",
    usd: 0.038,
    item: "r-003",
  });
  const released = applyBillingOutcome(START(), { status: "not-charged", usd: 0, confirmed: true });
  assert.deepEqual(ledgerEventFor(released, START(), { op: "op_1", item: "r-004" }), {
    op: "op_1",
    kind: "released",
    usd: 0.042,
    item: "r-004",
    reason: "provider reported not-charged",
  });
  assert.equal(ledgerEventFor(START(), START(), { op: "op_1", item: "r-005" }), null);
});
