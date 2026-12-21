// The Idempotency-Key contract, which is the whole of this surface's replay safety.
//
// A key names ONE submission. Two claims follow, and both are money claims: replaying a key with
// the same body must return the first result and spend nothing more, and replaying it with a
// DIFFERENT body must be refused rather than silently answered with someone else's batch. The
// second is the one that is easy to get wrong in the safe-looking direction — no double-spend,
// but the work the client asked for never happens and it is told `ok:true`.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { ctxFor, GEN, okCli, post } from "./lib/sprite-studio-api-image-testkit.mjs";
import { costReport } from "./sprite-studio-budget.mjs";
import { JOB_STATES, outcomeOf, patchJobRecord } from "./sprite-studio-jobs.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { createCharacter, readCharacter } from "./sprite-studio-store-core.mjs";

const reservations = (root) => costReport(root).events.filter((e) => e.kind === "reserved").length;

test("a replayed Idempotency-Key returns the same ids and spends nothing more", async () => {
  const ctx = ctxFor("ss-apiimg-replay-");
  const first = await post(ctx);
  const charged = costReport(ctx.root).chargedUsd;
  const again = await post(ctx);
  assert.deepEqual(again.json().imageIds, first.json().imageIds);
  assert.equal(again.json().replayed, true);
  assert.equal(readCharacter(ctx.root, "goblin").identity.references.length, 1);
  // The claim that matters is about the LEDGER, not about the ids echoed back.
  assert.equal(costReport(ctx.root).chargedUsd, charged);
  assert.equal(reservations(ctx.root), 1);
});

test("a replay reports the job records rather than re-running the batch", async () => {
  const ctx = ctxFor("ss-apiimg-replayjobs-");
  await post(ctx);
  let calls = 0;
  const ok = okCli();
  const counting = {
    ...ctx,
    runCli: async (a) => {
      calls += 1;
      return ok(a);
    },
  };
  const again = await post(counting);
  assert.equal(calls, 0);
  assert.equal(again.json().results[0].jobState, "succeeded");
  assert.equal(again.json().failedCount, 0);
  assert.equal(again.json().ok, true);
});

test("a replay is answered from disk even when the cap would now refuse the batch", async () => {
  const ctx = ctxFor("ss-apiimg-replaycap-");
  const first = await post(ctx);
  assert.equal(first.statusCode, 202);
  const charged = costReport(ctx.root).chargedUsd;
  // Same key, a cap that would refuse a fresh batch. A 402 here would tell the client its
  // completed, already-charged work never happened.
  const again = await post({ ...ctx, caps: { perRunUsd: 0, perDayUsd: 0 } });
  assert.equal(again.statusCode, 202);
  assert.deepEqual(again.json().imageIds, first.json().imageIds);
  assert.equal(costReport(ctx.root).chargedUsd, charged);
});

test("a key replayed with a DIFFERENT body is refused, not silently answered", async () => {
  const ctx = ctxFor("ss-apiimg-idemmismatch-");
  const first = await post(ctx);
  assert.equal(first.statusCode, 202);
  const charged = costReport(ctx.root).chargedUsd;
  const again = await post(ctx, { ...GEN, prompt: "a completely different subject" });
  // 409: the key names a submission that already exists with different content. That is a
  // conflict with existing state, the same shape as ID_TAKEN and REVISION_CONFLICT — not a 422,
  // because the body itself is perfectly processable; it is the PAIRING that conflicts.
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().code, "IDEMPOTENCY_MISMATCH");
  assert.match(again.json().error, /Idempotency-Key/);
  // The refusal must not have created a second reservation or spent anything.
  assert.equal(reservations(ctx.root), 1);
  assert.equal(costReport(ctx.root).chargedUsd, charged);
  assert.equal(readCharacter(ctx.root, "goblin").identity.references.length, 1);
});

test("the mismatch is decided by the whole request, not by the prompt alone", async () => {
  const ctx = ctxFor("ss-apiimg-idemfields-");
  createCharacter(ctx.root, { id: "orc", displayName: "Orc", kind: "character" }, { now: ctx.now });
  await post(ctx);
  // Each of these differs from the first submission in exactly one field, and each names a
  // different thing to buy — a different count, a different size, a different character.
  for (const body of [
    { ...GEN, characterId: "orc" },
    { ...GEN, count: 2 },
    { ...GEN, size: "1024x1536" },
    { ...GEN, quality: "medium" },
    { ...GEN, label: "three-quarter" },
    { ...GEN, seed: 7 },
  ]) {
    const r = await post(ctx, body);
    assert.equal(r.statusCode, 409, JSON.stringify(body).slice(0, 70));
    assert.equal(r.json().code, "IDEMPOTENCY_MISMATCH");
  }
  assert.equal(reservations(ctx.root), 1);
});

test("field ORDER in the body is not part of the request's identity", async () => {
  const ctx = ctxFor("ss-apiimg-idemorder-");
  await post(ctx);
  // The same submission serialized with its keys in a different order is the SAME submission.
  // A digest over raw JSON text rather than over the parsed request would refuse this.
  const reordered = Object.fromEntries(Object.entries(GEN).reverse());
  const again = await post(ctx, reordered);
  assert.equal(again.statusCode, 202);
  assert.equal(again.json().replayed, true);
  assert.equal(reservations(ctx.root), 1);
});

test("an omitted field that defaults to the same value is the same submission", async () => {
  const ctx = ctxFor("ss-apiimg-idemdefault-");
  // The digest is taken over the PARSED request, so a body that omits `background` and one that
  // states its default name the same purchase.
  await post(ctx, { ...GEN, background: "transparent" });
  const { background: _omitted, ...withoutIt } = { ...GEN, background: "transparent" };
  const again = await post(ctx, withoutIt);
  assert.equal(again.statusCode, 202);
  assert.equal(again.json().replayed, true);
  assert.equal(reservations(ctx.root), 1);
});

test("a different key with the same body is a new submission, not a replay", async () => {
  const ctx = ctxFor("ss-apiimg-idemnewkey-");
  await post(ctx);
  const again = await post(ctx, GEN, { "idempotency-key": "sk_b" });
  assert.equal(again.statusCode, 202);
  assert.equal(again.json().replayed, false);
  assert.deepEqual(again.json().imageIds, ["i-002"]);
  assert.equal(reservations(ctx.root), 2);
});

// ------------------------------------------------------- what a replay says about each state

/** Submit once, force the item into `jobState`, then replay the key and read the envelope. */
async function replayInState(prefix, jobState) {
  const ctx = ctxFor(prefix);
  await post(ctx);
  patchJobRecord(ctx.root, "i-001", { jobState }, { now: ctx.now });
  return (await post(ctx)).json();
}

test("a replay classifies EVERY declared job state, not the ones someone remembered", async () => {
  // Walks JOB_STATES itself. A hand-written list here would pass while the classifier under test
  // missed exactly the states the list also forgot \u2014 which is how the first version of this
  // shipped: a PENDING set that matched the registry on the day it was written and missed three
  // of eleven by the time it was reviewed.
  for (const jobState of JOB_STATES) {
    const body = await replayInState(`ss-apiimg-st-${jobState}-`, jobState);
    const outcome = outcomeOf(jobState);
    const counted =
      Number(body.failedCount) + Number(body.pendingCount) + Number(body.unresolvedCount);
    assert.equal(body.results[0].jobState, jobState);
    // Every non-success is counted exactly once, and nothing else is.
    assert.equal(counted, outcome === "succeeded" ? 0 : 1, jobState);
    assert.equal(body.ok, outcome === "succeeded", jobState);
    if (outcome === "failed") assert.equal(body.failedCount, 1, jobState);
    if (outcome === "pending") assert.equal(body.pendingCount, 1, jobState);
    if (outcome === "unresolved") assert.equal(body.unresolvedCount, 1, jobState);
    // An ok:false 202 always carries an envelope; an ok:true one never invents one.
    assert.equal("code" in body, outcome !== "succeeded", jobState);
  }
});

test("a replay of submitted-without-job-id is never reported as a clean success", async () => {
  // The state that made this an Important finding: the provider was asked, may have billed, and
  // there is no job id to poll with. Reporting it as done with nothing failed and nothing pending
  // tells a user their money is safe when nobody knows whether it is.
  const body = await replayInState("ss-apiimg-swjid-", "submitted-without-job-id");
  assert.equal(body.ok, false);
  assert.equal(body.unresolvedCount, 1);
  assert.equal(body.failedCount, 0);
  assert.equal(body.pendingCount, 0);
  assert.equal(body.code, "NEEDS_RECONCILIATION");
  assert.match(body.error, /reconcil/i);
});

test("a cancelled replay is a failure and a cancel-requested one is pending", async () => {
  // Neither may be a success, and they are not the same thing: `cancelled` is finished and
  // produced nothing, `cancel-requested` may still be mid-flight.
  const done = await replayInState("ss-apiimg-cancelled-", "cancelled");
  assert.equal(done.ok, false);
  assert.equal(done.failedCount, 1);
  assert.equal(done.pendingCount, 0);
  assert.equal(done.code, "PARTIAL_FAILURE");

  const asked = await replayInState("ss-apiimg-cancelreq-", "cancel-requested");
  assert.equal(asked.ok, false);
  assert.equal(asked.pendingCount, 1);
  assert.equal(asked.failedCount, 0);
  assert.equal(asked.code, "SUBMISSION_PENDING");
});

test("a job state the partition does not know is reported unresolved, never as a success", async () => {
  // The complement of the partition test. outcomeOf THROWS on an unknown state, which forces a
  // decision while the registry is being edited; here — past the reservation, with the money
  // already spent — a throw would cost the client the imageIds for a batch it has paid for. So
  // the envelope degrades to the safe bucket. Written through the record on disk rather than
  // through patchJobRecord, which validates against JOB_STATES and would refuse it.
  const ctx = ctxFor("ss-apiimg-unknownstate-");
  await post(ctx);
  const file = paths(ctx.root).jobFile("i-001");
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), jobState: "a-twelfth-state" }),
  );
  const body = (await post(ctx)).json();
  assert.equal(body.ok, false);
  assert.equal(body.unresolvedCount, 1);
  assert.equal(body.code, "NEEDS_RECONCILIATION");
});
