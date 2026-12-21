// THE ESCAPE HATCH, IN CODE (4.4): a dispatch that has failed twice on one task escalates one tier
// (`modelFor(t,{escalate:true})`). "Failed twice" is not the orchestrator's memory — it is the
// durable per-feature implementer-retry counter (dev-failures.mjs `features[id].retries`), which
// survives restarts and is never reset by a review/visual fix-budget reset. `model-router.mjs
// <task> --feature <id>` asks this module, so resolving the next dispatch's model reads the count.
import { defaultFile, retries } from "../dev-failures.mjs";

export const ESCALATE_AFTER_RETRIES = 2;

/** { retries, escalate } for one feature (0 / false when the ledger is absent or corrupt). */
export function retryEscalation(featureId, { file = defaultFile() } = {}) {
  const n = retries(featureId, { file }).retries;
  return { featureId, retries: n, escalate: n >= ESCALATE_AFTER_RETRIES };
}
