// Which project is this, when the shell is parked in a git worktree? Answered from the `.git`
// entries on disk alone, with NO git spawn (telemetry-sync runs from hooks; a spawn costs ~450 ms
// on Windows). `harnessRoot()` (repo-root.mjs) asks git the same question; this is its file-only
// twin for the hot path.
//
//   main checkout:   <root>/.git is a DIRECTORY.
//   linked worktree: <wt>/.git is a FILE "gitdir: <common>/worktrees/<name>", and that dir holds a
//                    `commondir` file (usually "../..") naming the main checkout's `.git`.
//
// A worktree can vanish mid-operation, or its admin dir can be pruned while the tree stays. Every
// failure degrades: an unreadable `commondir` falls back to the gitdir path's own shape
// (`<common>/worktrees/<name>`), anything else answers "this directory is its own checkout".
// Never throws.
import nodeFs from "node:fs";
import nodePath from "node:path";

const cache = new Map();

function readText(fsLike, p) {
  try {
    return fsLike.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

function kindOf(fsLike, p) {
  try {
    const st = fsLike.statSync(p);
    return st.isDirectory() ? "dir" : st.isFile() ? "file" : null;
  } catch {
    return null;
  }
}

// `<root>/.git` -> `<root>`; a bare common dir (`game.git`) is its own answer, as in harnessRoot.
const rootOfCommon = (common) =>
  nodePath.basename(common) === ".git" ? nodePath.dirname(common) : common;

/** The main checkout's `.git` for a worktree whose `.git` file sits in `dir`, or null. */
function commonDirOf(fsLike, dir) {
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(fsLike, nodePath.join(dir, ".git")) ?? "");
  if (!m) return null;
  const gitdir = nodePath.resolve(dir, m[1]);
  const rel = readText(fsLike, nodePath.join(gitdir, "commondir"))?.trim();
  if (rel) return nodePath.resolve(gitdir, rel);
  // Pruned or vanished admin dir: the path itself still says whose it is.
  const shape = /^(.*)[\\/]worktrees[\\/][^\\/]+[\\/]?$/.exec(gitdir);
  return shape ? shape[1] : null; // a submodule's `modules/<x>` gitdir is not a worktree
}

/**
 * `{ root, checkout, worktree }` for `cwd`, or null when no `.git` is found above it.
 *   root     — the MAIN checkout (a worktree's parent project; the checkout itself otherwise)
 *   checkout — the directory holding the `.git` entry that answered (the worktree's own root)
 *   worktree — true when `checkout` is a linked worktree of `root`
 * Cached per resolved cwd for the life of the process; pass `fsLike` to bypass the cache (tests).
 */
export function mainCheckout(cwd = ".", { fsLike } = {}) {
  const start = nodePath.resolve(cwd);
  if (!fsLike && cache.has(start)) return cache.get(start);
  const fsx = fsLike ?? nodeFs;
  let out = null;
  for (let dir = start; ; ) {
    const kind = kindOf(fsx, nodePath.join(dir, ".git"));
    if (kind === "dir") out = { root: dir, checkout: dir, worktree: false };
    else if (kind === "file") {
      const common = commonDirOf(fsx, dir);
      const root = common ? rootOfCommon(common) : dir;
      out = { root, checkout: dir, worktree: nodePath.resolve(root) !== nodePath.resolve(dir) };
    }
    if (out) break;
    const up = nodePath.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  if (!fsLike) cache.set(start, out);
  return out;
}

/**
 * The project label telemetry reports for `cwd`: the folder name, as always, except that inside a
 * linked worktree it is the name of the SAME place in the main checkout. A worktree at the repo
 * top reports the main checkout's name; one sitting in a subfolder (a game below a monorepo root)
 * reports that subfolder's name, exactly as its main-checkout twin does.
 */
export function projectLabel(cwd = ".", opts = {}) {
  const abs = nodePath.resolve(cwd);
  const m = mainCheckout(abs, opts);
  if (!m?.worktree) return nodePath.basename(abs);
  return nodePath.basename(nodePath.resolve(m.root, nodePath.relative(m.checkout, abs)));
}
