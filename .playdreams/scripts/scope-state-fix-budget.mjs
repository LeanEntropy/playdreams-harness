// The review/visual fix budget's RESET, split out so scope-state.mjs does not grow. setFixBudget
// (raise the budget) stays in scope-state.mjs; this zeroes the spent attempts for the current
// feature — e.g. the user grants a fresh round after a stop-and-ask.
//
// Implementer retries are a SEPARATE counter with a different reset rule (never reset) and live in
// dev-failures.json (`features[id].retries`), not in the ledger — so this can never touch them, and
// the escape hatch that reads them (lib/retry-escalation.mjs) is unaffected by a budget reset.

/** Pure: the ledger with the current feature's fixAttempts back at 0. */
export function resetFixBudget(s, now = () => new Date().toISOString()) {
  const next = structuredClone(s);
  next.feature = { ...(next.feature ?? {}), fixAttempts: 0 };
  next.updatedAt = now();
  return next;
}
