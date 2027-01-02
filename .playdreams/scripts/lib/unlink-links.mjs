// unlink-links — take every symlink/junction out of a directory tree WITHOUT following it, before
// anything recursive deletes that tree.
//
// Git for Windows' `git worktree remove --force` deletes THROUGH a directory junction (probed on
// 2.45.2: the junction target's files were erased). A worktree that holds links into the main
// checkout (node_modules, reference frames, an engine cache) would take that data with it. So every
// forced remove of a disposable tree goes: unlinkLinks(dir) -> survivors empty -> remove; any
// survivor means the forced remove is REFUSED and the tree is left for a human.
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const isLink = (p) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch (e) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
};

/**
 * Unlink every symlink/junction under `dir` (never descending into one). Returns the survivors:
 * links that are still there after the unlink, and subdirectories that could not be scanned (they
 * may hide one). An empty array is the ONLY state in which a forced recursive remove is safe.
 * A `dir` that does not exist returns []. Never throws.
 * @param {string} dir
 * @param {{ rm?: (p: string) => void }} [opts] `rm` is a test seam (default: unlink, no recursion).
 * @returns {string[]}
 */
export function unlinkLinks(dir, { rm = (p) => rmSync(p, { force: true }) } = {}) {
  const survivors = [];
  const walk = (d) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch (e) {
      if (e.code !== "ENOENT") survivors.push(d);
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      try {
        if (e.isSymbolicLink() || isLink(p)) {
          try {
            rm(p);
          } catch {
            /* the check below decides */
          }
          if (isLink(p)) survivors.push(p);
        } else if (e.isDirectory() && e.name !== ".git") walk(p);
      } catch {
        survivors.push(p);
      }
    }
  };
  walk(dir);
  return survivors;
}
