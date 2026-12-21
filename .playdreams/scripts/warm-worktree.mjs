#!/usr/bin/env node
// Warm a fresh git-worktree's engine import-cache from an existing warm checkout, so the editor's
// first open is a ~2-minute reimport-the-diff instead of a 40-minute cold import.
//
//   node .playdreams/scripts/warm-worktree.mjs <worktree-path> [--from <src>] [--force] [--dry-run]
//   node .playdreams/scripts/warm-worktree.mjs <worktree-path> --sync-back [--from <src>] [--force]
//
//   <worktree-path>  the fresh worktree to warm (DEST, required).
//   --from <src>     the existing warm checkout (SOURCE); default = this script's repo root.
//   --force          overwrite a cache that already exists in the DEST worktree.
//   --dry-run        report the engine, cache paths, and decision WITHOUT copying.
//   --sync-back      the RETURN leg: copy state the worktree changed back to the main checkout.
//
// Engine → import-cache dir(s), resolved RELATIVE to the engine project root:
//   unity → Library/  (Unity's asset-import cache; PackageCache/ lives inside it, so copying
//                       Library/ carries it — the fix for the first-run package-resolution race).
//   godot → .godot/   (Godot 4.x import cache — LOWER value; Godot self-heals via run-smoke's
//                       --import pass, but it's copied for free).
//   web / anything else → nothing to warm.
//
// Also copied for Godot: the GITIGNORED BUILD TEMPLATE `android/` (the gradle project the Android
// export needs). Not a cache — it cannot self-heal and it is not in git, so a fresh worktree simply
// CANNOT export an Android build until it is copied in. Decided per dir (see buildDirPlan), so a
// worktree that already has `.godot` still gets its missing `android/`.
//
// And copied for EVERY engine: the harness's own CONTRACT FILES under `.playdreams/var/state/`
// (WORKTREE_STATE_FILES) — the gate ledger above all. `.gitignore` ignores that whole dir, so in a
// worktree — the configuration agents are most often told to run in — the gate ledger, the pillars
// and the economy model are simply ABSENT, and the doctrine that says "read the ledger before every
// dispatch" has nothing to read. They stay out of git on purpose (they are written DURING a run:
// committing them makes every gate stamp a working-tree change, invites conflicting concurrent
// edits to one JSON, and pushes a consumer game's runtime state into its history), so the worktree
// gets a COPY plus a baseline manifest, and `--sync-back` carries worktree-side stamps home.
//
// SAME-COMMIT IS NOT REQUIRED: the caches are content-hash keyed, so warming across commits still
// helps (only the reimport diff is recomputed). For Unity only the EDITOR VERSION must match — a
// hash-keyed Library from another editor version is invalid and risks an in-place format upgrade.
// The copy is always a real recursive copy (robocopy /XJ fast path on win32, fs.cpSync otherwise) —
// never a symlink/junction, and never share one Library between two live editors.
import "./lib/script-run.mjs";
import { createHash, randomUUID } from "node:crypto";
import nodeFs from "node:fs";
import { hostname } from "node:os";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { detectEngine, isSupportedEngine } from "./engine-detect.mjs";
import { readConfig, resolveGameRoot } from "./game-dir.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import {
  ECONOMY_MODEL,
  GAME_PILLARS,
  ONBOARDING_REPORT,
  SCOPE_STATE,
  WORKTREE_SYNC_MANIFEST,
} from "./paths.mjs";

// Engine → import-cache dir(s) relative to the engine project root.
export const ENGINE_CACHE_DIRS = {
  unity: ["Library"],
  godot: [".godot"],
};

// Engine → GITIGNORED BUILD-TEMPLATE dir(s), relative to the engine project root. Same class of gap as
// the import cache — present in a warm checkout, absent in a fresh worktree, and not recoverable from
// git — but a different KIND of thing, so it gets its own list and its own per-dir decision instead of
// being folded into the cache list (where one existing dir would block the other via the shared
// destCacheExists guard).
//   godot → android/  (the Godot Android build template: the gradle project `--export-release` needs
//                      when gradle_build/use_gradle_build is on. Absent ⇒ the Android export FAILS,
//                      which is how a fresh worktree could not build an APK at all.)
export const ENGINE_BUILD_DIRS = {
  godot: ["android"],
};

// PURE per-dir decision for the build-template dirs. Independent of the cache decision because the two
// can legitimately disagree — a worktree may already carry `.godot` (so the cache copy is refused) and
// still be missing `android/`.
export function buildDirPlan({ engine, srcExists = {}, destExists = {}, force = false }) {
  return (ENGINE_BUILD_DIRS[engine] || []).map((dir) => {
    if (!srcExists[dir]) return { dir, action: "skip", reason: "source has no build template" };
    if (destExists[dir] && !force)
      return { dir, action: "skip", reason: "destination already has it (--force to overwrite)" };
    return { dir, action: "copy", reason: "missing in the destination worktree" };
  });
}

// The gitignored harness CONTRACT FILES a fresh worktree needs materialized, relative to the
// PROJECT root (not the game root — `.playdreams/` always sits at the repo root, even when the
// engine project lives under `Game/`).
//
// The list is exactly the state that is a READ-ONLY INPUT to a dispatch: the thing an agent must
// consult to work correctly, and that it does not itself produce. Anything WRITTEN during the run
// it is warming is deliberately excluded — copying it in would be worse than its absence:
//   - feature-verify.json / design-verify.json — the turn-end gates' evidence. A copy from another
//     tree would let the Stop hook pass a feature on verification that never ran here.
//   - active-track.json / track-claims/ — concurrency markers. A worktree is a DIFFERENT claimant.
//   - hook-liveness.json, .telemetry-cursor, economy-sheets.json — per-machine counters and ids.
//   - reconcile-pending / .reconcile-seen — per-run drift markers.
// art-direction.json and the design/growth logs are NOT here because they are not gitignored: they
// already arrive with the checkout (which is exactly why DESIGN_LOG and GROWTH_LOG were moved out
// of var/state/ — see paths.mjs). This list is the residue that genuinely cannot be.
export const WORKTREE_STATE_FILES = [
  SCOPE_STATE, // the gate ledger — the spine of the production lane
  GAME_PILLARS, // Civi's design contract, read by design-verify and the companion
  ECONOMY_MODEL, // Civi's economy contract, read by economy-* and growth-review
  ONBOARDING_REPORT, // the existing-game onboarding readiness input
];

// PURE per-file decision for the state copy-IN. Same shape and same guards as buildDirPlan, and
// decided independently of the cache for the same reason: a worktree that already has `.godot`
// still needs its ledger.
export function stateFilePlan({ srcExists = {}, destExists = {}, force = false } = {}) {
  return WORKTREE_STATE_FILES.map((file) => {
    if (!srcExists[file]) return { file, action: "skip", reason: "source has no such state file" };
    if (destExists[file] && !force)
      return { file, action: "skip", reason: "destination already has it (--force to overwrite)" };
    return { file, action: "copy", reason: "missing in the destination worktree" };
  });
}

// PURE per-file decision for the copy-BACK (`--sync-back`). Three-way, not newest-wins: the
// baseline manifest records what each tree held at warm-up, so a file changed in BOTH trees is a
// CONFLICT rather than a silent overwrite — the failure mode that matters here is losing a gate
// stamp made in the main session while the worktree was running.
//
//   srcHash/destHash — current hashes (null = the file does not exist there).
//   baseline         — the manifest's `files` map: { <file>: { src, dest } }; null when the
//                      worktree was never warmed (nothing to compare against ⇒ conflict).
export function syncBackPlan({ srcHash = {}, destHash = {}, baseline = null, force = false } = {}) {
  return WORKTREE_STATE_FILES.map((file) => {
    const dest = destHash[file] ?? null;
    const src = srcHash[file] ?? null;
    if (dest === null) return { file, action: "skip", reason: "the worktree has no such file" };
    if (dest === src) return { file, action: "skip", reason: "identical to the main checkout" };

    const base = baseline && Object.hasOwn(baseline, file) ? baseline[file] : null;
    if (base === null) {
      return force
        ? { file, action: "copy", reason: "forced without a warm-up baseline" }
        : {
            file,
            action: "conflict",
            reason: "no warm-up baseline — cannot tell which tree moved (--force to overwrite)",
          };
    }
    if (dest === (base.dest ?? null))
      return { file, action: "skip", reason: "unchanged in the worktree since warm-up" };
    if (src !== (base.src ?? null)) {
      return force
        ? { file, action: "copy", reason: "forced over a diverged main checkout" }
        : {
            file,
            action: "conflict",
            reason: "changed in BOTH trees since warm-up — merge by hand (--force to overwrite)",
          };
    }
    return { file, action: "copy", reason: "changed in the worktree; the main checkout is intact" };
  });
}

// sha256 of a file's bytes; null when it does not exist or cannot be read.
export function hashFile(fsLike, p) {
  try {
    return createHash("sha256").update(fsLike.readFileSync(p)).digest("hex");
  } catch {
    return null;
  }
}

// Copy one file, creating the destination directory. Small JSON/MD state files only — never a tree.
function copyFile(fsLike, src, dst) {
  fsLike.mkdirSync(nodePath.dirname(dst), { recursive: true });
  fsLike.writeFileSync(dst, fsLike.readFileSync(src));
}

function readManifest(fsLike, destRoot) {
  try {
    const m = JSON.parse(
      fsLike.readFileSync(nodePath.join(destRoot, WORKTREE_SYNC_MANIFEST), "utf8"),
    );
    return m && typeof m.files === "object" && m.files !== null ? m : null;
  } catch {
    return null;
  }
}

function writeManifest(fsLike, destRoot, manifest) {
  const p = nodePath.join(destRoot, WORKTREE_SYNC_MANIFEST);
  fsLike.mkdirSync(nodePath.dirname(p), { recursive: true });
  fsLike.writeFileSync(p, `${JSON.stringify(manifest, null, 2)}\n`);
}

// ── The sync lock ────────────────────────────────────────────────────────────
// Both legs READ the main checkout's contract files, DECIDE, and only then WRITE. That window is
// safe for one worktree and unsafe for two: warmed from the same ledger S0, worktree A stamping
// gate B and worktree B stamping gate C both read main == S0, both plan "copy" (each sees an
// intact main), and then overwrite each other — the first writer's stamp disappears with no error.
// A silently lost gate stamp is a human approval the ledger no longer records, which is strictly
// worse than a refused sync. The window is closed twice over:
//
//   1. a LOCK held across the whole read→decide→write span, so two syncs cannot interleave; and
//   2. a RE-HASH of the main checkout immediately before every write, so a writer that never takes
//      this lock (the main session's own `scope-state.mjs stamp-gate`, an editor, a hook) still
//      turns a silent overwrite into a loud conflict.
//
// (2) narrows the unguarded window to the gap between the re-hash and the write; nothing portable
// to Node closes it entirely — there is no compare-and-swap write, and Node has no portable file
// locking. This does not pretend otherwise. The lock is a DIRECTORY created with `mkdir`, the one
// primitive that is atomic create-or-EEXIST on win32, Linux and macOS alike.
//
// It lives in the SOURCE (main) checkout, because the main ledger is the contended resource: every
// worktree syncing back writes the same file there.
export const SYNC_LOCK = WORKTREE_SYNC_MANIFEST.replace(/\.json$/, ".lock");

// A held lock older than this may be broken by a waiter. The critical section copies a handful of
// small JSON files — milliseconds — so a minute is four orders of magnitude of headroom.
export const LOCK_STALE_MS = 60_000;
// How long a waiter keeps trying before it gives up and refuses (it never blocks a run forever).
export const LOCK_WAIT_MS = 10_000;
const LOCK_POLL_MS = 25;

// Synchronous sleep — this whole module is sync, and Atomics.wait is the portable way to do it.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function lockOwner(fsLike, lockDir) {
  try {
    return JSON.parse(fsLike.readFileSync(nodePath.join(lockDir, "owner.json"), "utf8"));
  } catch {
    return null;
  }
}

// A lock is recoverable two ways, deliberately: killed agents are common in this repo, and a lock
// that wedges every future sync would be its own outage.
//   - LIVENESS (fast path, same box only): the owner pid no longer exists ⇒ dead the moment we look.
//   - TIME (fallback, always): held longer than LOCK_STALE_MS ⇒ breakable. Covers a foreign host, a
//     lock whose owner file never landed, and pid reuse.
export function lockIsStale(fsLike, lockDir, now = Date.now()) {
  const owner = lockOwner(fsLike, lockDir);
  if (owner && owner.host === hostname() && Number.isInteger(owner.pid)) {
    try {
      process.kill(owner.pid, 0); // signal 0 = existence probe, no signal delivered
    } catch (e) {
      if (e?.code === "ESRCH") return true; // EPERM means it IS alive, just not ours
    }
  }
  const stamped = owner ? Date.parse(owner.acquiredAt) : Number.NaN;
  let started = Number.isFinite(stamped) ? stamped : null;
  if (started === null) {
    try {
      started = fsLike.statSync(lockDir).mtimeMs;
    } catch {
      return true; // the lock vanished under us — treat as free
    }
  }
  return now - started > LOCK_STALE_MS;
}

// Acquire the sync lock on `root`, or return null if it stayed held for `waitMs`.
// Returns { lockDir, brokeStale, release() }.
export function acquireSyncLock({
  root,
  worktree,
  fsLike = nodeFs,
  logger = console,
  waitMs = LOCK_WAIT_MS,
}) {
  const lockDir = nodePath.join(root, SYNC_LOCK);
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  let brokeStale = false;

  for (;;) {
    try {
      fsLike.mkdirSync(nodePath.dirname(lockDir), { recursive: true });
      fsLike.mkdirSync(lockDir); // NOT recursive: recursive:true succeeds on an existing dir
      fsLike.writeFileSync(
        nodePath.join(lockDir, "owner.json"),
        `${JSON.stringify({ token, pid: process.pid, host: hostname(), worktree, acquiredAt: new Date().toISOString() }, null, 2)}\n`,
      );
      return {
        lockDir,
        brokeStale,
        release() {
          try {
            const held = lockOwner(fsLike, lockDir);
            if (held && held.token !== token) return; // ours was broken and retaken — not ours to drop
            fsLike.rmSync(lockDir, { recursive: true, force: true });
            // Leave a project that had no state dir exactly as we found it (fails ENOTEMPTY otherwise).
            try {
              fsLike.rmdirSync(nodePath.dirname(lockDir));
            } catch {}
          } catch {}
        },
      };
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
    }

    if (lockIsStale(fsLike, lockDir)) {
      // Break by RENAME, not delete. Rename is atomic, so if two waiters both judge the lock stale
      // exactly one wins the break; the loser gets ENOENT and retries, and can never delete the
      // winner's freshly created lock.
      try {
        const shed = `${lockDir}.stale-${process.pid}-${Date.now()}`;
        fsLike.renameSync(lockDir, shed);
        fsLike.rmSync(shed, { recursive: true, force: true });
        brokeStale = true;
        logger.log(`[warm-worktree] broke a stale sync lock in ${root}`);
      } catch {
        // someone else broke it first — fall through and retry
      }
    }
    if (Date.now() >= deadline) return null;
    sleepSync(LOCK_POLL_MS);
  }
}

// Copy the contract files INTO the worktree and record the baseline both trees now share.
// Runs for EVERY engine and regardless of the cache decision (see the header) — a web prototype
// and a worktree that is already warm both still need the ledger.
function syncStateIn({ destRoot, srcRoot, force, dryRun, fsLike, logger, report, lockWaitMs }) {
  const abs = (root, f) => nodePath.join(root, f);
  const exists = (root) =>
    Object.fromEntries(WORKTREE_STATE_FILES.map((f) => [f, fsLike.existsSync(abs(root, f))]));

  if (dryRun) {
    const plan = stateFilePlan({ srcExists: exists(srcRoot), destExists: exists(destRoot), force });
    report.statePlan = plan;
    for (const s of plan) {
      logger.log(`[warm-worktree] state ${s.file}: ${s.action} — ${s.reason}`);
      if (s.action === "copy")
        logger.log(`[warm-worktree] DRY RUN — would copy state: ${s.file} → ${destRoot}`);
    }
    return;
  }

  // Under the lock: a baseline recorded while another worktree is syncing back into the main
  // checkout would record a manifest that never described either tree, and every later conflict
  // check is decided against that manifest.
  const lock = acquireSyncLock({
    root: srcRoot,
    worktree: destRoot,
    fsLike,
    logger,
    waitMs: lockWaitMs,
  });
  if (!lock) {
    report.ok = false;
    report.stateLockTimedOut = true;
    logger.error(
      `[warm-worktree] another sync holds the lock in ${srcRoot} — state not copied; re-run once it finishes`,
    );
    return;
  }
  try {
    syncStateInLocked({ destRoot, srcRoot, force, fsLike, logger, report, exists, abs });
  } finally {
    lock.release();
  }
}

function syncStateInLocked({ destRoot, srcRoot, force, fsLike, logger, report, exists, abs }) {
  const plan = stateFilePlan({
    srcExists: exists(srcRoot),
    destExists: exists(destRoot),
    force,
  });
  report.statePlan = plan;
  for (const s of plan) logger.log(`[warm-worktree] state ${s.file}: ${s.action} — ${s.reason}`);

  for (const s of plan) {
    if (s.action !== "copy") continue;
    copyFile(fsLike, abs(srcRoot, s.file), abs(destRoot, s.file));
    report.copiedState.push(abs(destRoot, s.file));
  }

  // Baseline AFTER the copy: what each tree actually holds now. Recorded even for the files that
  // were skipped, so a worktree that brought its own copy is still comparable on sync-back.
  const anyState = WORKTREE_STATE_FILES.some(
    (f) => fsLike.existsSync(abs(srcRoot, f)) || fsLike.existsSync(abs(destRoot, f)),
  );
  if (!anyState) return; // nothing to track — don't litter a bare project with a manifest
  writeManifest(fsLike, destRoot, {
    warmedAt: new Date().toISOString(),
    source: srcRoot,
    files: Object.fromEntries(
      WORKTREE_STATE_FILES.map((f) => [
        f,
        { src: hashFile(fsLike, abs(srcRoot, f)), dest: hashFile(fsLike, abs(destRoot, f)) },
      ]),
    ),
  });
}

// The RETURN leg: copy state the WORKTREE changed back to the main checkout, refusing any file that
// moved in both trees. Explicit, not automatic — a background sync of a file two sessions write is
// exactly the conflict this is designed to surface.
//
// REFUSE, never merge — and PER FILE, not per key. `scope-state.json` is JSON with independent
// keys, so a per-key three-way merge looks tempting, but without a schema it is guessing: nested
// objects, arrays (`features`, sprint state) and DELETIONS are all ambiguous, and a merge that
// guesses wrong on the gate ledger produces a ledger no human ever approved — the exact failure
// being prevented, now silent AND plausible-looking. A refusal keeps both versions intact (the
// worktree's stamp stays in its worktree) and tells the operator to re-warm and re-run, or to pass
// --force deliberately. Returns { ok, plan, copied, conflicts }.
export function syncBackState({
  destRoot,
  srcRoot,
  force = false,
  dryRun = false,
  fsLike = nodeFs,
  logger = console,
  lockWaitMs = LOCK_WAIT_MS,
}) {
  const abs = (root, f) => nodePath.join(root, f);
  logger.log(`[warm-worktree] sync-back  worktree: ${destRoot}  →  main: ${srcRoot}`);

  // A dry run only reads and reports, so it takes no lock and leaves no lock dir behind.
  if (dryRun) return planSyncBack({ destRoot, srcRoot, force, dryRun, fsLike, logger }).report;

  const lock = acquireSyncLock({
    root: srcRoot,
    worktree: destRoot,
    fsLike,
    logger,
    waitMs: lockWaitMs,
  });
  if (!lock) {
    const reason = `another sync-back is writing ${srcRoot} — refused; re-run once it finishes`;
    logger.error(`[warm-worktree] LOCKED: ${reason}`);
    return {
      ok: false,
      action: "sync-back",
      reason,
      srcRoot,
      destRoot,
      dryRun,
      lockTimedOut: true,
      plan: [],
      copied: [],
      conflicts: [],
    };
  }
  try {
    return syncBackLocked({ destRoot, srcRoot, force, dryRun, fsLike, logger, abs });
  } finally {
    lock.release();
  }
}

// Hash both trees and decide. Split out so --dry-run and the locked run share one code path.
function planSyncBack({ destRoot, srcRoot, force, dryRun, fsLike, logger }) {
  const abs = (root, f) => nodePath.join(root, f);
  const manifest = readManifest(fsLike, destRoot);
  const hashes = (root) =>
    Object.fromEntries(WORKTREE_STATE_FILES.map((f) => [f, hashFile(fsLike, abs(root, f))]));
  const srcHash = hashes(srcRoot);
  const destHash = hashes(destRoot);
  const plan = syncBackPlan({ srcHash, destHash, baseline: manifest?.files ?? null, force });

  const report = {
    ok: !plan.some((s) => s.action === "conflict"),
    action: "sync-back",
    srcRoot,
    destRoot,
    dryRun,
    plan,
    copied: [],
    conflicts: plan.filter((s) => s.action === "conflict").map((s) => s.file),
  };
  for (const s of plan) logger.log(`[warm-worktree] ${s.file}: ${s.action} — ${s.reason}`);
  return { report, plan, manifest, srcHash };
}

function syncBackLocked({ destRoot, srcRoot, force, dryRun, fsLike, logger, abs }) {
  const { report, plan, manifest, srcHash } = planSyncBack({
    destRoot,
    srcRoot,
    force,
    dryRun,
    fsLike,
    logger,
  });

  for (const s of plan) {
    if (s.action !== "copy") continue;
    // Re-read the file we are about to overwrite, immediately before overwriting it. The lock
    // already serialises sync-backs; this also catches a writer that never takes it — the main
    // session stamping a gate through scope-state.mjs while this ran. --force means "overwrite the
    // main checkout deliberately", so it skips the recheck exactly as it skips the plan's guard.
    if (!force && hashFile(fsLike, abs(srcRoot, s.file)) !== srcHash[s.file]) {
      s.action = "conflict";
      s.reason = "the main checkout changed while this sync ran — re-warm the worktree and re-run";
      report.conflicts.push(s.file);
      report.ok = false;
      logger.log(`[warm-worktree] ${s.file}: conflict — ${s.reason}`);
      continue;
    }
    copyFile(fsLike, abs(destRoot, s.file), abs(srcRoot, s.file));
    report.copied.push(abs(srcRoot, s.file));
  }

  // Re-baseline what we just reconciled, so a SECOND sync-back compares against the new agreement
  // instead of reporting the first one's change as a divergence. Only the files that actually
  // landed — a refused file must stay divergent, or the refusal would be forgotten.
  if (report.copied.length && manifest) {
    for (const s of plan) {
      if (s.action !== "copy") continue;
      const h = hashFile(fsLike, abs(destRoot, s.file));
      manifest.files[s.file] = { src: h, dest: h };
    }
    manifest.syncedAt = new Date().toISOString();
    writeManifest(fsLike, destRoot, manifest);
  }

  if (!report.ok) logger.error(`[warm-worktree] CONFLICT: ${report.conflicts.join(", ")}`);
  return report;
}

// PURE decision: given the resolved facts, what should the warmer do? Guard order is deliberate —
// the fundamental (engine, source-editor-closed, source-has-a-cache) precede the recoverable
// (version match, dest already warm) so the reported reason is the most-fundamental blocker.
export function warmDecision({
  engine,
  srcCacheExists,
  destCacheExists,
  editorVersionMatch,
  editorLocked,
  force,
}) {
  const cacheDirs = ENGINE_CACHE_DIRS[engine];
  if (!cacheDirs) {
    return { action: "skip", reason: `no engine import cache to warm for engine '${engine}'` };
  }
  // 1. Source editor closed (Unity): a mid-write cache would copy torn/corrupt.
  if (engine === "unity" && editorLocked === true) {
    return {
      action: "error",
      reason: "source Unity editor is open (Temp/UnityLockfile present) — close it first",
    };
  }
  // 5 (checked early): nothing to warm if the source was never opened/imported.
  if (!srcCacheExists) {
    return {
      action: "error",
      reason: "source has no import cache — open/import the source checkout once first",
    };
  }
  // 3. Same editor version only (Unity); Godot tolerates a mismatch (content-hash reimport + --import self-heal).
  if (engine === "unity" && editorVersionMatch === false) {
    return {
      action: "error",
      reason:
        "editor version mismatch — refuse (a hash-keyed Library from another editor version is invalid)",
    };
  }
  // 4. Don't clobber a cache that may be in use.
  if (destCacheExists && !force) {
    return {
      action: "error",
      reason: "destination cache already present — pass --force to overwrite",
    };
  }
  return { action: "copy", reason: "source cache present, guards clear" };
}

// Byte-compare two files; false if either is missing/unreadable.
function filesEqual(fsLike, a, b) {
  try {
    return Buffer.compare(fsLike.readFileSync(a), fsLike.readFileSync(b)) === 0;
  } catch {
    return false;
  }
}

// Real recursive copy. On win32 try robocopy (fast for tens of GB; /XJ skips junctions, /MT
// multithreads); fall back to fs.cpSync on any robocopy error or non-win32. Never a symlink.
function copyTree(fsLike, src, dst) {
  if (process.platform === "win32") {
    const r = spawnSync(
      "robocopy",
      [src, dst, "/E", "/XJ", "/MT", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"],
      {
        encoding: "utf8",
      },
    );
    // robocopy exit codes 0-7 are success (bit 3+ = mismatch/fatal); a spawn error means it's absent.
    if (!r.error && typeof r.status === "number" && r.status < 8) return;
  }
  fsLike.cpSync(src, dst, { recursive: true });
}

// Resolve the engine of the SOURCE checkout: config.json's `engine` is authoritative (set by
// /select-engine); fall back to marker detection on the source game root.
function resolveEngine(fsLike, srcRoot) {
  const cfg = readConfig(srcRoot, fsLike.readFileSync);
  if (cfg && isSupportedEngine(cfg.engine)) return cfg.engine;
  return detectEngine(fsLike, resolveGameRoot(srcRoot, fsLike.readFileSync)).engine;
}

// Side-effecting wrapper: resolve engine + project roots, gather the facts warmDecision needs, then
// act on the decision. Returns a report { ok, action, reason, engine, srcCaches, destCaches, ... }.
export function warmWorktree({
  destRoot,
  srcRoot,
  force = false,
  dryRun = false,
  fsLike = nodeFs,
  logger = console,
  lockWaitMs = LOCK_WAIT_MS,
}) {
  const engine = resolveEngine(fsLike, srcRoot);
  const srcGameRoot = resolveGameRoot(srcRoot, fsLike.readFileSync);
  const destGameRoot = resolveGameRoot(destRoot, fsLike.readFileSync);
  const cacheDirs = ENGINE_CACHE_DIRS[engine] || [];

  const srcCaches = cacheDirs.map((d) => nodePath.join(srcGameRoot, d));
  const destCaches = cacheDirs.map((d) => nodePath.join(destGameRoot, d));
  const srcCacheExists = srcCaches.some((p) => fsLike.existsSync(p));
  const destCacheExists = destCaches.some((p) => fsLike.existsSync(p));

  // Gitignored build templates (Godot's android/) — decided per dir, separately from the cache.
  const buildDirs = ENGINE_BUILD_DIRS[engine] || [];
  const srcBuildExists = Object.fromEntries(
    buildDirs.map((d) => [d, fsLike.existsSync(nodePath.join(srcGameRoot, d))]),
  );
  const destBuildExists = Object.fromEntries(
    buildDirs.map((d) => [d, fsLike.existsSync(nodePath.join(destGameRoot, d))]),
  );
  const buildPlan = buildDirPlan({
    engine,
    srcExists: srcBuildExists,
    destExists: destBuildExists,
    force,
  });

  // Unity-only facts (harmless/ignored for other engines).
  const editorLocked =
    engine === "unity" && fsLike.existsSync(nodePath.join(srcGameRoot, "Temp", "UnityLockfile"));
  const editorVersionMatch =
    engine === "unity"
      ? filesEqual(
          fsLike,
          nodePath.join(srcGameRoot, "ProjectSettings", "ProjectVersion.txt"),
          nodePath.join(destGameRoot, "ProjectSettings", "ProjectVersion.txt"),
        )
      : undefined;

  const decision = warmDecision({
    engine,
    srcCacheExists,
    destCacheExists,
    editorVersionMatch,
    editorLocked,
    force,
  });

  const report = {
    ok: decision.action !== "error",
    action: decision.action,
    reason: decision.reason,
    engine,
    srcGameRoot,
    destGameRoot,
    srcCaches,
    destCaches,
    dryRun,
    copied: [],
    buildPlan,
    copiedBuild: [],
    statePlan: [],
    copiedState: [],
  };

  logger.log(`[warm-worktree] engine: ${engine}  src: ${srcGameRoot}  dst: ${destGameRoot}`);
  if (cacheDirs.length) logger.log(`[warm-worktree] cache dir(s): ${cacheDirs.join(", ")}`);
  if (buildDirs.length) logger.log(`[warm-worktree] build template(s): ${buildDirs.join(", ")}`);
  logger.log(`[warm-worktree] decision: ${decision.action} — ${decision.reason}`);
  for (const b of buildPlan)
    logger.log(`[warm-worktree] build template ${b.dir}: ${b.action} — ${b.reason}`);

  // The build templates AND the contract files are copied even when the CACHE decision is skip/error:
  // a worktree that already has `.godot` (so the cache copy is refused) can still be missing
  // `android/` — and, engine aside, it is ALWAYS missing the gitignored gate ledger. Refusing the
  // whole run there is exactly the state that leaves the Android export broken and the ledger absent.
  const copyGitignoredExtras = () => {
    syncStateIn({ destRoot, srcRoot, force, dryRun, fsLike, logger, report, lockWaitMs });
    if (dryRun) {
      for (const b of buildPlan)
        if (b.action === "copy")
          logger.log(
            `[warm-worktree] DRY RUN — would copy build template: ${nodePath.join(srcGameRoot, b.dir)} → ${destGameRoot}`,
          );
      return;
    }
    for (const b of buildPlan) {
      if (b.action !== "copy") continue;
      const src = nodePath.join(srcGameRoot, b.dir);
      const dst = nodePath.join(destGameRoot, b.dir);
      const started = Date.now();
      logger.log(`[warm-worktree] copying build template ${src} → ${dst} …`);
      copyTree(fsLike, src, dst);
      report.copiedBuild.push(dst);
      logger.log(
        `[warm-worktree] copied ${b.dir} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
      );
    }
  };

  if (decision.action === "error") {
    copyGitignoredExtras();
    logger.error(`[warm-worktree] ABORT: ${decision.reason}`);
    return report;
  }
  if (decision.action === "skip" || dryRun) {
    if (dryRun && decision.action === "copy") {
      logger.log(`[warm-worktree] DRY RUN — would copy: ${srcCaches.join(", ")} → ${destGameRoot}`);
    }
    copyGitignoredExtras();
    return report;
  }

  // action === "copy"
  for (let i = 0; i < cacheDirs.length; i++) {
    if (!fsLike.existsSync(srcCaches[i])) continue;
    const started = Date.now();
    logger.log(`[warm-worktree] copying ${srcCaches[i]} → ${destCaches[i]} …`);
    copyTree(fsLike, srcCaches[i], destCaches[i]);
    report.copied.push(destCaches[i]);
    logger.log(
      `[warm-worktree] copied ${cacheDirs[i]} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
  }
  copyGitignoredExtras();
  logger.log(
    `[warm-worktree] done — warmed ${report.copied.length} cache dir(s), ${report.copiedBuild.length} build template(s) and ${report.copiedState.length} state file(s). Open ${destGameRoot} in the editor.`,
  );
  return report;
}

// --- CLI ---
const HELP = `warm-worktree — copy an existing checkout's engine import-cache, gitignored build templates
and harness contract files (the gate ledger) into a fresh git worktree.

  node .playdreams/scripts/warm-worktree.mjs <worktree-path> [--from <src>] [--force] [--dry-run]
  node .playdreams/scripts/warm-worktree.mjs <worktree-path> --sync-back [--from <src>] [--force]

  <worktree-path>  the fresh worktree to warm (DEST, required).
  --from <src>     the existing warm checkout (SOURCE); default = this script's repo root.
  --force          overwrite a cache/file that already exists in the DEST worktree.
  --dry-run        report the engine, cache paths, and decision WITHOUT copying.
  --sync-back      the RETURN leg: copy state the worktree CHANGED back to the main checkout.
                   Refuses any file that also changed in the main checkout since warm-up
                   (a stamp made there must not be lost) unless --force.

Both legs take a lock (a mkdir'd ${SYNC_LOCK} in the SOURCE checkout) for the read→decide→write
span, and re-hash each file immediately before overwriting it, so two worktrees syncing back at the
same time cannot silently overwrite one another's gate stamps. The loser REFUSES and says so — no
merge is attempted; re-run it once the other finishes. A lock left by a killed agent is broken
automatically (dead owner pid, or held longer than ${LOCK_STALE_MS / 1000}s).

Same-commit is NOT required (caches are content-hash keyed); for Unity only the editor version must
match. The copy is always a real recursive copy — never a symlink/junction. Ensure the SOURCE
editor is CLOSED before running (a mid-write cache copies torn).

The contract files (${WORKTREE_STATE_FILES.join(", ")}) are copied for
every engine, even when the cache decision is skip/error — .gitignore hides .playdreams/var/state/
from every worktree, so without this the gate ledger is simply absent where agents are told to run.`;

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(`usage:\n${HELP}`);
    process.exit(0);
  }
  const flag = (k) => argv.includes(k);
  const opt = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const positional = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--from");
  if (!positional) {
    console.error(
      "usage: warm-worktree.mjs <worktree-path> [--from <src>] [--force] [--dry-run] [--sync-back]",
    );
    process.exit(2);
  }
  const repoRoot = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const destRoot = nodePath.resolve(positional);
  const srcRoot = nodePath.resolve(opt("--from") || repoRoot);

  const run = flag("--sync-back") ? syncBackState : warmWorktree;
  const report = run({
    destRoot,
    srcRoot,
    force: flag("--force"),
    dryRun: flag("--dry-run"),
  });
  process.exit(report.ok ? 0 : 1);
}
