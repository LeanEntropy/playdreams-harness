// The job-state partition, pinned STRUCTURALLY.
//
// A test that enumerates today's eleven states by hand would pass while reintroducing the exact
// bug it exists to prevent: the first version of this classifier was a hand-written set that
// matched the registry on the day it was written and silently stopped matching it later. So
// nothing below names a state except to assert which bucket it is in — the totality claims all
// walk `JOB_STATES` itself, and the strongest of them is that `JOB_STATES` is BUILT from the
// partition, which makes an unclassified state unrepresentable rather than merely detected.
import assert from "node:assert/strict";
import { test } from "node:test";
import { StoreError } from "./sprite-studio-ids.mjs";
import {
  JOB_STATES,
  OUTCOMES,
  outcomeOf,
  statesByOutcome,
  TERMINAL,
} from "./sprite-studio-jobs.mjs";

test("every declared job state has exactly one outcome", () => {
  for (const state of JOB_STATES) {
    const claimed = OUTCOMES.filter((o) => statesByOutcome(o).includes(state));
    assert.deepEqual(claimed.length, 1, `${state} is claimed by ${claimed.length} outcomes`);
    assert.equal(outcomeOf(state), claimed[0]);
  }
});

test("the partition covers JOB_STATES exactly — no orphan, no invention", () => {
  const partitioned = OUTCOMES.flatMap((o) => statesByOutcome(o));
  // Set-equal in both directions: a state in the registry with no bucket is the reopened bug,
  // and a state in a bucket that the registry does not declare is a typo that would never fire.
  assert.deepEqual([...partitioned].sort(), [...JOB_STATES].sort());
  assert.equal(new Set(partitioned).size, partitioned.length, "a state appears in two buckets");
});

test("a state with no outcome throws rather than defaulting to a success", () => {
  // The property that makes the partition safe to grow. A classifier whose unknown branch falls
  // through to "succeeded" turns every future state into a silent clean success on a surface
  // that has already spent money; this one refuses instead.
  assert.throws(
    () => outcomeOf("a-twelfth-state"),
    (e) => e instanceof StoreError,
  );
  for (const notAState of [undefined, null, "", "SUCCEEDED", 7])
    assert.throws(
      () => outcomeOf(notAState),
      (e) => e instanceof StoreError,
    );
});

test("the outcome buckets agree with TERMINAL about what is finished", () => {
  // Two vocabularies over the same states, so they must not contradict each other.
  for (const state of statesByOutcome("pending"))
    assert.equal(TERMINAL.has(state), false, `${state} is pending but terminal`);
  assert.equal(outcomeOf("succeeded"), "succeeded");
  // `cancelled` is terminal and is NOT a success: nothing was produced. It is a failure.
  assert.equal(outcomeOf("cancelled"), "failed");
  // `cancel-requested` is not terminal — the item may still be mid-flight — so it is pending.
  assert.equal(outcomeOf("cancel-requested"), "pending");
  // The two states that mean "the provider may have billed and we cannot tell" are neither a
  // failure (which would imply the money is safe) nor pending (which would imply waiting helps).
  assert.equal(outcomeOf("timed-out-unknown"), "unresolved");
  assert.equal(outcomeOf("submitted-without-job-id"), "unresolved");
});

test("only `succeeded` is a success", () => {
  // Derived, not enumerated: whatever JOB_STATES holds, exactly one member may be a clean success.
  assert.deepEqual(statesByOutcome("succeeded"), ["succeeded"]);
  for (const state of JOB_STATES)
    if (state !== "succeeded") assert.notEqual(outcomeOf(state), "succeeded", state);
});
