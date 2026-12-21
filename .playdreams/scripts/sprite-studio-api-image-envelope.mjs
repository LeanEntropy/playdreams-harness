// The 202 body for a generate submission — the one response on this surface written after money
// has been spent, which is what decides everything about its shape.
//
// It summarises per-item outcomes in FOUR buckets, not two, and it takes the vocabulary from the
// job registry's own partition rather than keeping a list of its own. The version this replaces
// kept a hand-written `PENDING` set: correct the day it was written, and missing three of eleven
// declared states by the time it was read — one of them `submitted-without-job-id`, which means
// the provider may have billed and there is no job id to ask about. It rendered as a clean
// success.
import { outcomeOf } from "./sprite-studio-jobs.mjs";

/**
 * The 202 body. A failed item does NOT reject the batch: the earlier successful items are
 * retained, their references committed and their charges recorded, so the outcome is per-item
 * and this envelope only summarises it.
 *
 * `ok` states nothing it does not know. On a replay the results are job RECORDS, not run
 * outcomes, and a batch still in flight is neither a success nor a failure — so it is reported as
 * `pendingCount` and keeps `ok` false rather than being counted as either.
 *
 * `ok:false` is paired with an error envelope because everywhere else on this surface it is, and
 * a generic client error handler that finds `body.error === undefined` will either report nothing
 * or invent something — on the one response that has already spent money.
 */
export function batchEnvelope(out) {
  const results = out.results ?? [];
  const tally = { succeeded: 0, failed: 0, pending: 0, unresolved: 0 };
  for (const r of results) tally[outcomeOfResult(r, out.replayed)] += 1;
  const { failed, pending, unresolved } = tally;
  // The computed fields go LAST: `out` carries no `ok` today, and if it ever does it must not
  // silently win over the one decided here.
  const envelope = {
    ...out,
    failedCount: failed,
    pendingCount: pending,
    unresolvedCount: unresolved,
    ok: !failed && !pending && !unresolved,
  };
  if (envelope.ok) return envelope;
  // Ordered by what the reader must act on FIRST. An unresolved item means money may be gone with
  // no handle to chase it, and that outranks a plain failure or a wait.
  const n = results.length;
  if (unresolved) {
    envelope.code = "NEEDS_RECONCILIATION";
    envelope.error = `${unresolved} of ${n} images may have been billed with no way to confirm it; they need manual reconciliation`;
  } else if (failed) {
    envelope.code = "PARTIAL_FAILURE";
    envelope.error = `${failed} of ${n} images failed; the rest were kept and their spend recorded`;
  } else {
    envelope.code = "SUBMISSION_PENDING";
    envelope.error = `${pending} of ${n} images from this submission are still in flight`;
  }
  return envelope;
}

/**
 * One item's outcome, in the same four-valued vocabulary on BOTH paths.
 *
 * A replay carries job RECORDS, so it asks the registry's own partition (`outcomeOf`) rather than
 * re-deciding which states mean what \u2014 the previous hand-written set missed three of eleven, and
 * one of those meant "the provider may have billed and there is no job id to ask about".
 *
 * A fresh run carries run outcomes, where the same distinction is already recorded as
 * `billingStatus`: "unknown" is the item whose spend nobody can confirm, which is the same thing
 * `unresolved` means on the replay side. Reporting it as a plain failure would say the money is
 * safe. This is why the two paths agree rather than each inventing a vocabulary.
 */
function outcomeOfResult(r, replayed) {
  if (!replayed)
    return r.ok ? "succeeded" : r.billingStatus === "unknown" ? "unresolved" : "failed";
  try {
    return outcomeOf(r.jobState);
  } catch {
    // outcomeOf THROWS on a state it does not know, which is right where the partition is being
    // built — an unclassified state must not compile into a default. It is wrong HERE: by this
    // point the reservation has committed, and turning a summary field into a 500 would cost the
    // client the imageIds for a batch it has already paid for. So the summary degrades to the
    // safe bucket instead. "unresolved" is the honest reading of a state nothing can classify —
    // never a success, and flagged for a human — and the throw still fires in the partition test.
    return "unresolved";
  }
}
