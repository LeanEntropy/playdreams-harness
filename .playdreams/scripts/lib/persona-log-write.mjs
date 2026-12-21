// GUARDED REPLACE FOR A PERSONA LOG. Every read -> derive -> replace of a persona log (the /learn
// append, its rollbacks, the archival rewrite) runs under the exclusive memory lock AND through
// this check, because the lock alone cannot promise strict exclusion portably (lib/memory-lock.mjs,
// residual window). Right before the atomic rename the log must still hold the pre-image the writer
// derived from, and afterwards it must hold exactly what was written; otherwise a retriable
// LogConflictError.
//
// This is NOT an atomic compare-and-swap: the re-read and the rename are two steps. A lost write
// remains possible, but only if the lock has ALREADY failed (a double-owner micro-race) AND another
// writer's whole cycle lands inside this writer's re-read-to-rename window — both of this writer's
// checks then pass while the other's write is replaced. That loss is detected after every approve
// and restored by `lesson-propose.mjs reconcile` (lesson-reconcile.mjs; the approved candidates are
// the journal).
import nodeFs from "node:fs";
import { atomicWrite } from "../memory-write.mjs";

/** The log changed under a writer (before its write, or its write did not land). Retry. */
export class LogConflictError extends Error {
  constructor(path, when) {
    super(
      `[memory] ${path} changed while it was being written (${when}) — conflict; nothing of this write stands, retry`,
    );
    this.name = "LogConflictError";
    this.code = "ECONFLICT";
    this.retriable = true;
    this.unverifiable = true; // the write could not run: verdict.mjs `unverifiable`, not a refusal
  }
}

const current = (path, fsLike) =>
  fsLike.existsSync(path) ? fsLike.readFileSync(path, "utf8") : null;

/**
 * Replace `path` with `after` (null removes it) only if it still holds `before` (null = absent),
 * then confirm `after` is what landed. Throws LogConflictError on either mismatch.
 */
export function guardedReplace(path, before, after, { fsLike = nodeFs } = {}) {
  if (current(path, fsLike) !== before) throw new LogConflictError(path, "before the write");
  if (after === null) fsLike.rmSync(path, { force: true });
  else atomicWrite(path, after, { fsLike });
  if (current(path, fsLike) !== after) throw new LogConflictError(path, "after the write");
}
