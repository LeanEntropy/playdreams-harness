/**
 * Stop Hook: Reconcile-detect
 *
 * Drops a .civi/reconcile-pending flag when a build+screenshot happened this
 * session (gated to avoid crying wolf). The next SessionStart surfaces it.
 * /reconcile clears the flag.
 *
 * Exit 0 always -- Stop hooks must never block.
 */

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import {
  HARNESS_ROOT,
  RECONCILE_PENDING,
  RECONCILE_SEEN,
  SCREENSHOTS_DIR,
  STATE_DIR,
} from "../scripts/paths.mjs";

// ---------------------------------------------------------------------------
// Pure core — testable with no file-system side effects
// ---------------------------------------------------------------------------

/**
 * Returns true IFF a fresh capture exists and reconcile is not already pending.
 *
 * @param {{ newestCaptureMs: number|null, reconcileSeenMs: number|null, alreadyPending: boolean }} opts
 * @returns {boolean}
 */
export function shouldArm({ newestCaptureMs, reconcileSeenMs, alreadyPending }) {
  if (newestCaptureMs == null) return false;
  if (alreadyPending) return false;
  return newestCaptureMs > (reconcileSeenMs ?? 0);
}

// ---------------------------------------------------------------------------
// File-system helpers
// ---------------------------------------------------------------------------

/** Returns the highest mtime (ms) among files in screenshotsDir, or null. */
function newestCaptureMtime(screenshotsDir) {
  if (!existsSync(screenshotsDir)) return null;
  let newest = null;
  try {
    for (const name of readdirSync(screenshotsDir)) {
      const fp = join(screenshotsDir, name);
      let st;
      try {
        st = statSync(fp);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      const ms = st.mtimeMs;
      if (newest === null || ms > newest) newest = ms;
    }
  } catch {
    /* unreadable dir */
  }
  return newest;
}

// The whole hook as a library call (the Stop dispatcher runs it in-process).
// Arms the reconcile-pending flag when warranted; never throws on write failure
// (logs to stderr and continues — a Stop hook must never block the session).
// `cwd` names the tree to inspect. It defaults to the harness installation root, NOT
// process.cwd(): this is a Stop hook, so its cwd is the last tool call's directory, and the
// mkdirSync below would then create a stray `.playdreams/var/state/` there. The Stop
// dispatcher passes the runtime-supplied root explicitly. See paths.mjs HARNESS_ROOT.
export function runReconcileDetect(cwd = HARNESS_ROOT) {
  const screenshotsDir = join(cwd, SCREENSHOTS_DIR);
  const civiDir = join(cwd, STATE_DIR);
  const pendingFile = join(cwd, RECONCILE_PENDING);
  const seenFile = join(cwd, RECONCILE_SEEN);

  const newestCaptureMs = newestCaptureMtime(screenshotsDir);
  const reconcileSeenMs = existsSync(seenFile) ? statSync(seenFile).mtimeMs : null;
  const alreadyPending = existsSync(pendingFile);

  if (shouldArm({ newestCaptureMs, reconcileSeenMs, alreadyPending })) {
    try {
      mkdirSync(civiDir, { recursive: true });
      writeFileSync(pendingFile, JSON.stringify({ ts: new Date().toISOString(), newestCaptureMs }));
      return { armed: true };
    } catch (err) {
      // Never block the session — log to stderr and continue.
      process.stderr.write(`[reconcile-detect] Could not write pending flag: ${err.message}\n`);
    }
  }
  return { armed: false };
}

// ---------------------------------------------------------------------------
// Stop-hook CLI entry point (Windows-safe guard)
// ---------------------------------------------------------------------------

if (isEntrypoint(import.meta.url)) {
  // Drain hook JSON from stdin (may be empty — Stop hooks send minimal payload)
  const { readStdinJson } = await import("./hook-io.mjs");
  await readStdinJson();
  runReconcileDetect();
  process.exit(0);
}
