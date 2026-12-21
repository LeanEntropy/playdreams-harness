// The ONE read-time refresh in front of every art-registry reader (Gallery, art-studio.mjs
// list|show|verify, MCP art_list|art_show|art_lineage, the Sprites open catalog) and the host's
// background pass (art-registry-background.mjs). It runs one budgeted, resumable scan (discovery,
// then verify) and says whether it finished and how far along it is.
//
// Contract: a media file in scope has a registry record once a refresh has COMPLETED after the
// file appeared. `complete: false` means work is left (directories to read, files to verify, a
// failed read to retry): the reader passes the flag on and a later call carries on from there.
// Nothing here prints or nags; a reader shows the flag quietly. Never throws: a scan that fails
// (registry unwritable, scan lock busy) comes back as `complete: false` with an `error` code.
//
// Every scan runs under `locks/registry-scan.lock` (zero wait), so two processes never race on the
// scan cache. Two consecutive calls that move nothing (an error, the same progress, or a finished
// generation that still left unreadable work) mark the scan `stalled` with a plain `reason`.
import { join } from "node:path";
import { scanArt } from "./art-registry-scan.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-lock.mjs";

export const READ_BUDGET_MS = 300;
export const STALL_PASSES = 2;
export const scanLockPath = (root) =>
  join(root, ".playdreams", "var", "art", "locks", "registry-scan.lock");

const REASONS = {
  LOCK_BUSY: "another Art Studio or tool is scanning this project; it carries on when that ends",
  LOCK_UNVERIFIABLE: "the scan lock file cannot be checked; see .playdreams/var/art/locks",
  EACCES: "the art registry folder cannot be written (permission denied)",
  EPERM: "the art registry folder cannot be written (permission denied)",
  ENOSPC: "the disk is full",
};
const UNREADABLE = "some files or folders cannot be read; they are retried on every pass";
const reasonFor = (code) => REASONS[code] ?? "the art registry could not be updated";

// Per project root in this process: the last progress seen and how many calls in a row moved nothing.
const watch = new Map();
function judge(root, r) {
  if (r.preempted) return {}; // a user request halted it: not a stall, and no progress is judged
  const w = watch.get(root) ?? { sig: null, idle: 0, badGens: 0 };
  const p = r.progress;
  const sig = p ? `${p.dirsDone}/${p.dirsKnown}/${p.filesDone}/${p.filesKnown}` : null;
  if (r.complete) Object.assign(w, { idle: 0, badGens: 0 });
  else if (r.error || sig === w.sig) w.idle += 1;
  else w.idle = 0;
  if (!r.complete && r.ended) w.badGens += 1; // a whole generation ended with work still failing
  w.sig = sig;
  watch.set(root, w);
  if (w.idle >= STALL_PASSES) return { stalled: true, reason: reasonFor(r.error) };
  if (w.badGens >= STALL_PASSES) return { stalled: true, reason: UNREADABLE };
  return r.error ? { reason: reasonFor(r.error) } : {};
}

function scanOnce(repoRoot, scanFn, opts) {
  let held = null;
  try {
    held = acquireLock(scanLockPath(repoRoot), { waitMs: 0, log: () => {} });
    const r = scanFn(repoRoot, opts);
    return {
      complete: r.complete === true,
      added: r.added ?? [],
      superseded: r.superseded ?? [],
      missing: r.missing ?? [],
      remaining: r.remaining ?? { dirs: 0, files: 0 },
      ...(r.progress ? { progress: r.progress } : {}),
      ended: r.ended === true,
      ...(r.preempted ? { preempted: true } : {}),
      ...(r.forced ? { forced: true } : {}),
    };
  } catch (err) {
    return {
      complete: false,
      added: [],
      superseded: [],
      missing: [],
      remaining: null,
      error: String(err?.code ?? err?.name ?? "ERROR").slice(0, 40),
    };
  } finally {
    if (held)
      try {
        releaseLock(held, { log: () => {} });
      } catch {}
  }
}

/** → { complete, added, superseded, missing, remaining: { dirs, files }, progress?, ended,
 *      stalled?, reason?, error? } */
export function refreshArt(
  repoRoot,
  { budgetMs = READ_BUDGET_MS, scanFn = scanArt, ...opts } = {},
) {
  const r = scanOnce(repoRoot, scanFn, { budgetMs, ...opts });
  return { ...r, ...judge(repoRoot, r) };
}

/** The compact form a reader attaches to its answer. */
export const scanState = (r) => ({
  complete: r.complete,
  ...(r.remaining ? { remaining: r.remaining } : {}),
  ...(r.progress ? { progress: r.progress } : {}),
  ...(r.stalled ? { stalled: true } : {}),
  ...(r.preempted ? { preempted: true } : {}),
  ...(r.forced ? { forced: true } : {}),
  ...(r.stopped ? { stopped: true } : {}),
  ...(r.stoppable ? { stoppable: true } : {}),
  ...(r.error ? { error: r.error } : {}),
  ...(r.reason && !r.complete ? { reason: r.reason } : {}),
});
