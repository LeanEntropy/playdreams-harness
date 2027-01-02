// Billing state is NOT job outcome. A provider can bill for completed compute while the
// local side fails at download or persistence, and a local timeout says nothing at all
// about provider billing. So four numbers, never collapsed into one.
//
// billingBasis vocabulary (shared): "none" (no generation happened), "measured" (a real provider
// figure, or a confirmed zero), "declared" (charged but no figure — the estimate stands in). The
// video-take path adds ONE take-specific value, "estimated": a no-figure charge whose amount is the
// RESERVED upper bound rather than the display estimate (sprite-studio-take-resolve.mjs relabels
// "declared" -> "estimated" and swaps in reservedUsd). Schema/API consumers should treat "estimated"
// as a charged-at-reserved-bound basis, distinct from "declared".
import { StoreError } from "./sprite-studio-ids.mjs";

export function newBilling({ estimatedUsd, reservedUsd }) {
  return {
    estimatedUsd,
    reservedUsd,
    billingStatus: "unknown",
    actualUsd: null,
    billingBasis: "none",
  };
}

export function applyBillingOutcome(billing, { status, usd = null, confirmed = false }) {
  // "unknown" carries no new information — it never overwrites whatever billing state
  // already stands (fresh-unknown stays unknown; an already-resolved record stays resolved).
  if (status === "unknown") return { ...billing };
  if (status === "not-charged") {
    // The provider's own response is the ONLY thing allowed to write a zero here — a local
    // timeout, a download failure or any other absence-of-evidence must never masquerade as
    // "not charged" by omitting this flag.
    if (!confirmed)
      throw new StoreError(
        "BAD_FIELD",
        "not-charged is written only when the provider's own response reports it (pass confirmed: true)",
      );
    // The provider reported a figure (zero, confirmed) — that is a measured outcome, not the
    // "no generation happened" case newBilling's default "none" describes.
    return {
      ...billing,
      billingStatus: "not-charged",
      actualUsd: 0,
      billingBasis: "measured",
      reservedUsd: 0,
    };
  }
  if (status === "charged") {
    // Unlike "not-charged" this branch has no `confirmed` gate — but that is a statement about
    // this layer, not a license for callers. `status: "charged"` is likewise expected to
    // originate from genuine provider evidence, never from a guess or a default; it only skips
    // the gate because "charged" can never write a bare zero (see the `declared` fallback
    // below), so there is no zero-by-omission for the gate to prevent.
    const measured = typeof usd === "number" && Number.isFinite(usd);
    return {
      ...billing,
      billingStatus: "charged",
      // No reported figure still must not fall back to zero — the declared upper bound
      // (the reservation's own estimate) stands in until a real figure is known.
      actualUsd: measured ? usd : billing.estimatedUsd,
      billingBasis: measured ? "measured" : "declared",
      reservedUsd: 0,
    };
  }
  throw new StoreError("BAD_FIELD", `unknown billing status "${status}"`);
}

export function ledgerEventFor(after, before, { op, item }) {
  if (after.billingStatus === before.billingStatus) return null;
  if (after.billingStatus === "charged") return { op, kind: "charged", usd: after.actualUsd, item };
  if (after.billingStatus === "not-charged")
    return {
      op,
      kind: "released",
      usd: before.reservedUsd,
      item,
      reason: "provider reported not-charged",
    };
  return null;
}
