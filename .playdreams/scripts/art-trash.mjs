// The trash (plan 2026-11-20 §7): recovery, listing, restore and the owner's Empty trash. Nothing
// ever leaves the trash on its own — no cap, no age limit, no eviction; above artStudio.trashWarnGB
// the listing only says so. Recovery runs before every delete, restore and listing (and at Studio
// start): a transaction not finished is ROLLED BACK, each file located by path and sha256 in its
// original place or in the trash; a file found in neither place (or a different file in its place)
// stops that entry as `stuck`, reported, nothing guessed. Restore is journaled and recovered alike.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { appendEvent, pathKey, readEvents } from "./art-registry.mjs";
import {
  appendJournal,
  DeleteError,
  entryIds,
  entryPaths,
  hashAt,
  moveFile,
  readManifest,
  trashWarnBytes,
  writeManifest,
} from "./art-trash-io.mjs";
import { resolveWritePath, resolveWriteTarget, withAssetLock } from "./art-write-root.mjs";

const HOLDS_FILES = new Set(["done", "pending", "restoring"]);
const FINAL = new Set(["done", "rolled-back", "restored"]);
const sum = (m) => (m.files ?? []).reduce((n, f) => n + (Number(f.bytes) || 0), 0);

/** The live checkout `checkoutId` names, or null when it is gone. */
function targetFor(home, checkoutId, opts) {
  try {
    return resolveWriteTarget(
      home,
      { editTarget: checkoutId },
      opts.runGit ? { runGit: opts.runGit } : {},
    );
  } catch {
    return null;
  }
}

/** The last `deleted` / `restored` event of `trashId` in `root`'s registry, or null. */
function lastEventOf(root, trashId) {
  let last = null;
  for (const ev of readEvents(root).events)
    if ((ev.type === "deleted" || ev.type === "restored") && ev.trashId === trashId) last = ev;
  return last;
}

/**
 * Classify every file first; act only when all of them can go one way. `place(f)` is where it
 * belongs after the rollback, `away(f)` where the interrupted step was taking it.
 */
function moveAllBack(fs, files, place, away) {
  const acts = [];
  const problems = [];
  for (const f of files) {
    const p = place(f);
    const a = away(f);
    const atPlace = hashAt(fs, p);
    const atAway = hashAt(fs, a);
    if (atPlace === f.sha256)
      acts.push(() => fs.existsSync(a) && fs.rmSync(a, { force: true })); // write-root: a = a routed trash or checkout path
    else if (atPlace === null && atAway === f.sha256) acts.push(() => moveFile(fs, a, p, f.sha256));
    else
      problems.push(
        atPlace !== null
          ? `${f.rel}: a different file now sits in its place`
          : `${f.rel}: found neither in its place nor in the trash`,
      );
  }
  if (problems.length) return problems.join("; ");
  for (const act of acts) act();
  return null;
}

/** Roll back an unfinished delete (or restore) of one entry. → { outcome, detail }. */
export function rollbackEntry(home, paths, target, fs = nodeFs, opts = {}) {
  const m = readManifest(fs, paths);
  if (!m) {
    if (fs.existsSync(paths.files))
      return {
        outcome: "stuck",
        detail: "files are in the trash entry but its manifest is missing",
      };
    fs.rmSync(paths.dir, { recursive: true, force: true }); // write-root: entryPaths under the studio home
    return { outcome: "rolled-back", detail: "the delete stopped before any file was touched" };
  }
  if (m.state === "pending") {
    const t = target ?? targetFor(home, m.checkoutId, opts);
    if (!t)
      return {
        outcome: "stuck",
        detail: `the working copy ${m.checkoutLabel ?? m.checkoutId} is gone`,
      };
    const dest = (f) => resolveWritePath(t, f.rel);
    const problem = moveAllBack(fs, m.files, dest, (f) => paths.fileOf(f.rel));
    if (problem) return { outcome: "stuck", detail: problem };
    if (lastEventOf(t.root, m.trashId)?.type === "deleted")
      appendEvent(t.root, pair("restored", m), { fsLike: fs });
    writeManifest(fs, paths, { ...m, state: "rolled-back" });
    return {
      outcome: "rolled-back",
      detail: `the delete of ${m.rel} did not happen; it is back in place`,
    };
  }
  if (m.state === "restoring") {
    const t = target ?? targetFor(home, m.restore?.checkoutId, opts);
    if (!t) return { outcome: "stuck", detail: "the working copy being restored into is gone" };
    const skip = new Set((m.restore?.skip ?? []).map((r) => pathKey(r)));
    const files = m.files.filter((f) => !skip.has(pathKey(f.rel)));
    const problem = moveAllBack(
      fs,
      files,
      (f) => paths.fileOf(f.rel),
      (f) => resolveWritePath(t, f.rel),
    );
    if (problem) return { outcome: "stuck", detail: problem };
    if (lastEventOf(t.root, m.trashId)?.type === "restored")
      appendEvent(t.root, pair("deleted", m), { fsLike: fs });
    const { restore: _r, ...rest } = m;
    writeManifest(fs, paths, { ...rest, state: "done" });
    return {
      outcome: "rolled-back",
      detail: `the restore of ${m.rel} did not happen; it stays in the trash`,
    };
  }
  return { outcome: "done", detail: `already ${m.state}` };
}

const pair = (type, m) => ({
  type,
  artId: m.artId,
  path: m.rel,
  sha256: m.sha256,
  trashId: m.trashId,
  actor: m.actor,
  rolledBack: true,
});

/** recoverTrash(home, { fsLike, runGit }) → [{ trashId, outcome, detail }] for unfinished entries. */
export function recoverTrash(home, opts = {}) {
  const fs = opts.fsLike ?? nodeFs;
  const out = [];
  for (const trashId of entryIds(fs, home)) {
    const paths = entryPaths(home, trashId);
    const m = readManifest(fs, paths);
    if (m && FINAL.has(m.state)) continue;
    const r = rollbackEntry(home, paths, null, fs, opts);
    out.push({ trashId, ...r });
  }
  return out;
}

const shown = ({ root: _root, restore, ...m }) =>
  restore ? { ...m, restore: { ...restore, root: undefined } } : m;

/** listTrash(home) → { entries, totalBytes, warn, warnBytes }: every entry that holds files. */
export function listTrash(home, opts = {}) {
  const fs = opts.fsLike ?? nodeFs;
  recoverTrash(home, opts);
  const entries = [];
  for (const id of entryIds(fs, home)) {
    const m = readManifest(fs, entryPaths(home, id));
    if (m && HOLDS_FILES.has(m.state)) entries.push({ ...shown(m), bytes: sum(m) });
  }
  const totalBytes = entries.reduce((n, e) => n + e.bytes, 0);
  const warnBytes = trashWarnBytes(home);
  return { entries, totalBytes, warn: totalBytes > warnBytes, warnBytes };
}

/** restoreTrash(home, trashId, target | null, { fsLike, actor, now, runGit }) → { files }. */
export function restoreTrash(home, trashId, target, opts = {}) {
  const fs = opts.fsLike ?? nodeFs;
  recoverTrash(home, opts);
  const paths = entryPaths(home, trashId);
  const m = readManifest(fs, paths);
  if (!m) throw new DeleteError("NOT_FOUND", `no trash entry ${trashId}`);
  if (m.state !== "done") throw new DeleteError("NOT_RESTORABLE", `that trash entry is ${m.state}`);
  const t = target ?? targetFor(home, m.checkoutId, opts);
  if (!t)
    throw new DeleteError(
      "CHECKOUT_GONE",
      `the working copy it came from (${m.checkoutLabel ?? m.checkoutId}) is gone; pass --workdir to restore elsewhere`,
    );
  return withAssetLock(home, t, pathKey(m.rel), () => {
    const skip = [];
    for (const f of m.files) {
      if (hashAt(fs, paths.fileOf(f.rel)) !== f.sha256)
        throw new DeleteError("TRASH_DAMAGED", `${f.rel} in the trash is missing or changed`);
      const dest = resolveWritePath(t, f.rel);
      if (hashAt(fs, dest) === f.sha256) skip.push(f.rel);
      else if (fs.existsSync(dest))
        throw new DeleteError(
          "WOULD_OVERWRITE",
          `${f.rel} exists with different content; move it first`,
        );
    }
    const at = typeof opts.now === "function" ? opts.now() : (opts.now ?? Date.now());
    const restore = { checkoutId: t.checkoutId, label: t.label ?? null, root: t.root, skip };
    writeManifest(fs, paths, { ...m, state: "restoring", restore });
    try {
      for (const f of m.files) {
        if (skip.includes(f.rel)) continue;
        moveFile(fs, paths.fileOf(f.rel), resolveWritePath(t, f.rel), f.sha256);
        appendJournal(fs, paths, { op: "restored", rel: f.rel, sha256: f.sha256 });
      }
      const ev = { ...pair("restored", m), actor: opts.actor ?? m.actor, rolledBack: undefined };
      appendEvent(t.root, ev, { fsLike: fs, now: () => at });
      const { root: _r, ...to } = restore;
      writeManifest(fs, paths, {
        ...m,
        state: "restored",
        restoredAt: new Date(at).toISOString(),
        restoredTo: to,
      });
    } catch (cause) {
      try {
        rollbackEntry(home, paths, t, fs, opts);
      } catch {}
      throw new DeleteError(
        "INTERRUPTED",
        `The restore of ${m.rel} did not happen: ${cause?.message ?? cause}`,
      );
    }
    for (const r of skip) fs.rmSync(paths.fileOf(r), { force: true }); // write-root: entryPaths under the studio home
    return {
      files: m.files.map(({ rel, sha256, bytes }) => ({ rel, sha256, bytes })),
      checkoutId: t.checkoutId,
    };
  });
}

/**
 * emptyTrash(home, { confirm: true }) → { removed, bytes, kept }. The owner's explicit action only:
 * anything but `confirm === true` is refused. Unfinished (stuck) entries are kept.
 */
/**
 * trashSummary(home, { fsLike }) → { count, bytes, digest }: the items and bytes the trash holds and
 * a digest of every entry Empty trash would remove (id and state), so a confirm shown for one trash
 * never empties another.
 */
export function trashSummary(home, opts = {}) {
  const fs = opts.fsLike ?? nodeFs;
  let count = 0;
  let bytes = 0;
  const ids = [];
  for (const id of entryIds(fs, home)) {
    const m = readManifest(fs, entryPaths(home, id));
    if (!m) continue;
    if (FINAL.has(m.state)) ids.push(`${id}:${m.state}`);
    if (m.state === "done") {
      count++;
      bytes += sum(m);
    }
  }
  const digest = createHash("sha256").update(ids.sort().join("|")).digest("hex");
  return { count, bytes, digest };
}

/** emptyTrash(home, { confirm: true, expectDigest?, fsLike }) → { removed, bytes, kept }. */
export function emptyTrash(home, opts = {}) {
  if (opts?.confirm !== true)
    throw new DeleteError(
      "CONFIRM_REQUIRED",
      "emptying the trash removes every entry for good: confirm it",
    );
  const fs = opts.fsLike ?? nodeFs;
  recoverTrash(home, opts);
  if (
    opts.expectDigest !== undefined &&
    trashSummary(home, { fsLike: fs }).digest !== opts.expectDigest
  )
    throw new DeleteError(
      "TRASH_CHANGED",
      "the trash changed since it was shown; nothing was removed",
    );
  let removed = 0;
  let bytes = 0;
  let kept = 0;
  for (const id of entryIds(fs, home)) {
    const paths = entryPaths(home, id);
    const m = readManifest(fs, paths);
    if (!m || !FINAL.has(m.state)) {
      kept++;
      continue;
    }
    if (m.state === "done") bytes += sum(m);
    fs.rmSync(paths.dir, { recursive: true, force: true }); // write-root: entryPaths under the studio home
    removed++;
  }
  return { removed, bytes, kept };
}
