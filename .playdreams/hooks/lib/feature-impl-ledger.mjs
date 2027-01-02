// The ledger side of an admitted IMPLEMENTER dispatch for the active feature (feature-dispatch-gate,
// plan 8.1 safeguards 2 + 4; review fixes #1, #5, #6). Pure over the ledger object; the caller saves.
//   - ENTER BUILT: a freshly started feature (status null/planned) moves to `built` on its first
//     implementer dispatch, which opens the verify epoch — so `test-first.mjs check --accept` has a
//     real built -> reviewed transition to make.
//   - REPAIR DEBIT: an implementer dispatch after a review reject spends ONE fix attempt whatever the
//     status: `reviewed` -> `fixed` (setFeatureStatus), or — when the reject landed before --accept
//     (`built`/`fixed`) — the same attempt spent in place, with a new verify epoch. Exhausted -> GateError.
//   - ENROLL: `feature.testFirst = true`, the ledger half of test-first enrollment.
import { fixBudgetOf } from "../../scripts/fix-budget.mjs";
import { GateError, setFeatureStatus } from "../../scripts/scope-state.mjs";

/** Spend one fix attempt for a repair. Throws GateError when the budget is exhausted. */
export function debitRepair(s, now = () => new Date().toISOString()) {
  if (s.feature?.status === "reviewed") return setFeatureStatus(s, "fixed", now);
  const attempts = s.feature?.fixAttempts ?? 0;
  const budget = fixBudgetOf(s);
  if (attempts >= budget)
    throw new GateError(
      `Fix budget exhausted (${attempts}/${budget}) for feature ${s.feature?.id ?? "?"} — STOP and ask the user; only the user can raise the budget (Studio Settings > Owner controls, or PLAYDREAMS_FIX_BUDGET).`,
    );
  const next = structuredClone(s);
  const ts = now();
  next.feature.fixAttempts = attempts + 1;
  if (!next.feature.status || next.feature.status === "planned") next.feature.status = "built";
  next.feature.startedAt = ts; // the repair changes code: a new verify epoch
  next.updatedAt = ts;
  return next;
}

/**
 * The ledger after an implementer dispatch for the ACTIVE feature. `rejected` = an open review
 * rejection for it. -> { state, debited }. Throws GateError when a required debit is refused.
 */
export function implLedgerStep(s, { rejected = false, now } = {}) {
  const st = s.feature?.status ?? null;
  let next = s;
  let debited = false;
  if (st === "reviewed" || rejected) {
    next = debitRepair(s, now);
    debited = true;
  } else if (st === null || st === "planned") next = setFeatureStatus(s, "built", now);
  next = next === s ? structuredClone(s) : next;
  next.feature.testFirst = true;
  return { state: next, debited };
}
