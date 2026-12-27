// `test-first.mjs check --accept`: the ledger step after a green check.
import { join } from "node:path";
import { SCOPE_STATE } from "../paths.mjs";
import { loadState, saveState, setFeatureStatus } from "../scope-state.mjs";

// -> { accepted } on the transition (or when already reviewed this epoch), else { acceptError }.
export function acceptFeature(root, id) {
  const p = join(root, SCOPE_STATE);
  const s = loadState(p);
  const fail = (why, fix) => ({
    accepted: null,
    acceptError: `--accept did not move ${id}: ${why}. ${fix}`,
  });
  if (!s) return fail("there is no scope ledger", "Run from the project root.");
  if (s.feature?.id !== id)
    return fail(
      `the active ledger feature is ${s.feature?.id ?? "none"}`,
      `Start it first: node .playdreams/scripts/scope-state.mjs set-feature --start ${id}`,
    );
  const st = s.feature.status;
  if (st === "reviewed") return { accepted: `feature ${id}: already reviewed`, acceptError: null };
  if (!["built", "fixed"].includes(st))
    return fail(
      `it is ${st ?? "not started (status null)"}, and only built|fixed moves to reviewed`,
      st === "done"
        ? `Reopen it: node .playdreams/scripts/scope-state.mjs set-feature --resume ${id}`
        : `Enter built (opens the verify epoch): node .playdreams/scripts/scope-state.mjs set-feature --status built, then re-run check --accept`,
    );
  saveState(setFeatureStatus(s, "reviewed"), p);
  return { accepted: `feature ${id}: reviewed`, acceptError: null };
}
