// Where the publish ledger is, and its one write path. Every append holds one exclusive lock
// (lib/memory-lock.mjs, <ledger>.lock), so two processes never lose each other's rows.
import nodeFs from "node:fs";
import path from "node:path";
import { withLock } from "./memory-lock.mjs";
import { RELEASE_DIR } from "./release-manifest.mjs";

export const RELEASE_LEDGER = `${RELEASE_DIR}/publish-ledger.jsonl`;
export const RELEASE_SNAPSHOTS = `${RELEASE_DIR}/publish-snapshots`;

/** Append one row to the release ledger under the lock. */
export function appendLedgerRow(root, row) {
  const p = path.join(root, RELEASE_LEDGER);
  nodeFs.mkdirSync(path.dirname(p), { recursive: true });
  withLock(p, () => nodeFs.appendFileSync(p, `${JSON.stringify(row)}\n`), {
    exclusive: true,
    waitMs: 10_000,
  });
  return row;
}
