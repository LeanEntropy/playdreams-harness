// The retention record for `slack-deliver.mjs`: what this tool last posted to a channel, and what
// it still owes Slack a deletion for. Split out of the CLI so that file stays under the 300-line
// cap; the CLI owns the flow, this owns the bookkeeping.
//
// KEYED BY CHANNEL. One project may deliver debug builds to one channel and release candidates to
// another, and pruning must never reach across them.
//
// ORPHANS. A prune that fails is not a prune that did not happen — the previous file is still up
// there, still counting against the workspace's allowance. Overwriting the record with the new id
// would lose the only pointer to it, so a failed deletion is REMEMBERED and retried on the next
// delivery, and only a success drops it from the list.
import { existsSync, readFileSync } from "node:fs";
import { atomicWrite } from "../memory-write.mjs";

export function readState(
  file,
  { readFileSyncImpl = readFileSync, existsSyncImpl = existsSync } = {},
) {
  if (!existsSyncImpl(file)) return {};
  try {
    const parsed = JSON.parse(readFileSyncImpl(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {}; // a corrupt record costs one un-pruned file, never a failed delivery
  }
}

/** Atomic: a half-written record reads as corrupt, and a corrupt record loses every orphan in it. */
export function writeState(file, state) {
  atomicWrite(file, `${JSON.stringify(state, null, 2)}\n`);
}

/**
 * Delete every file this tool still owes Slack on THIS channel — the one just superseded, plus any
 * whose deletion failed on an earlier run. Failures are kept for next time; none of them is ever
 * fatal, because a failed prune must not fail an upload that already succeeded.
 *
 * @returns {{pruned: object|null, remaining: object[]}} `pruned` reports on `currentId` only — the
 *   file the operator just replaced, which is the one worth a line of output.
 */
export async function pruneChannel({ deleteFile, orphans, currentId }) {
  const remaining = [];
  let pruned = null;
  for (const o of orphans) {
    try {
      await deleteFile(o.file_id);
      if (o.file_id === currentId) pruned = { name: o.name, ok: true };
    } catch (e) {
      remaining.push(o);
      if (o.file_id === currentId)
        pruned = { name: o.name, ok: false, reason: e?.slackError ?? String(e?.message ?? e) };
    }
  }
  return { pruned, remaining };
}
