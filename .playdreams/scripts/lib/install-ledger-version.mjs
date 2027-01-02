// N1: when a re-install fills config's unset engine version, a RESOLVED ledger record for the same
// engine that still has no version takes it too, so /game-status and config agree. Any other ledger
// (none, unreadable, another engine, pending, already versioned) is left exactly as it is.
// Lives in its own module: install-into.mjs's export surface is pinned (export-surface guard).
import nodePath from "node:path";
import { readScopeState, SCOPE_STATE_PATH } from "../game-dir.mjs";

/** → true when the ledger was written. */
export function fillLedgerEngineVersion(fsLike, targetRoot, engine, version) {
  const s = version ? readScopeState(targetRoot, (p, enc) => fsLike.readFileSync(p, enc)) : null;
  const e = s?.engine;
  if (e?.engineGate !== "resolved" || e.engine !== engine || e.engineVersion != null) return false;
  const next = { ...s, engine: { ...e, engineVersion: version } };
  fsLike.writeFileSync(
    nodePath.join(targetRoot, SCOPE_STATE_PATH),
    `${JSON.stringify(next, null, 2)}\n`,
  );
  return true;
}
