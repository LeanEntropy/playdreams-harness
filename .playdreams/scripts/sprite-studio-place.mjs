// Atomic directory placement (spec 5.11): the complete directory is built BESIDE its destination (the
// same filesystem, so every swap is a rename), validated, then swapped in: old → backup, stage →
// target, backup removed. A failure before the swap leaves the old directory untouched; a failed swap
// renames the backup back. Stage and backup names start with a dot, which Godot's importer skips.
//
// CONTAINMENT: every staged destination is derived from a caller-supplied `name` and MUST resolve
// inside the stage — a `name` carrying a separator or `..` (a corrupt neutral file naming
// "../../project.godot") is refused before a single byte is written, so a placement can never write
// outside its own directory tree.
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { assertContained } from "./sprite-studio-ids.mjs";

const FS = {
  mkdir: (p) => mkdirSync(p, { recursive: true }),
  copyFile: copyFileSync,
  rename: renameSync,
  rm: (p) => rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  exists: existsSync,
};

/** A hard failure: the swap failed AND the backup could not be restored. Its `backup` names where the
 *  previous export is preserved so it can be recovered by hand — never a generic "rolled back" throw. */
export class PlacementUnrecovered extends Error {
  constructor(backup, swapErr, restoreErr) {
    super(
      `placement failed and the previous export could not be restored; it is preserved at ${backup} (swap: ${swapErr.message}; restore: ${restoreErr.message})`,
    );
    this.name = "PlacementUnrecovered";
    this.code = "PLACE_UNRECOVERED";
    this.backup = backup;
  }
}

export function placeDirectory({ target, files, validate }, deps = {}) {
  const fs = { ...FS, ...deps };
  const id = randomUUID().slice(0, 8);
  const staging = join(dirname(target), `.${basename(target)}.staging-${id}`);
  const backup = join(dirname(target), `.${basename(target)}.backup-${id}`);
  fs.mkdir(staging);
  try {
    // assertContained resolves symlinks and `..`, so a name that escapes the stage throws PATH_ESCAPE
    // here — before the copy — and the catch below removes the (empty) stage. Nothing lands outside.
    // A `name` may carry a subfolder (Unity's `Editor/…`); its parent is created before the copy —
    // a no-op for a flat leaf (the parent is the stage, already made).
    for (const f of files) {
      const dest = assertContained(staging, join(staging, f.name));
      fs.mkdir(dirname(dest));
      fs.copyFile(f.from, dest);
    }
    validate?.(staging);
  } catch (e) {
    FS.rm(staging);
    throw e;
  }
  const hadTarget = fs.exists(target);
  if (hadTarget) {
    try {
      fs.rename(target, backup);
    } catch (e) {
      FS.rm(staging);
      throw e;
    }
  }
  try {
    fs.rename(staging, target);
  } catch (swapErr) {
    if (hadTarget) {
      try {
        fs.rename(backup, target);
      } catch (restoreErr) {
        // The swap failed and the old export cannot be put back. Do NOT delete the backup: it is the
        // only surviving copy. Surface a distinct error naming it; a caller must never read this as a
        // clean rollback. The stage is still removed (it is disposable).
        FS.rm(staging);
        throw new PlacementUnrecovered(backup, swapErr, restoreErr);
      }
    }
    FS.rm(staging);
    throw swapErr;
  }
  // The swap completed: `target` holds the new export. Remove the backup (FS.rm already retries). If it
  // STILL cannot be removed, the placement is complete but not clean — surface a degraded result naming
  // the leftover rather than silently swallowing the failure.
  if (hadTarget) {
    try {
      fs.rm(backup);
    } catch (cleanupErr) {
      return { target, backupRetained: backup, cleanupError: cleanupErr.message };
    }
  }
  return { target };
}
