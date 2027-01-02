// Which checkout owns the gitignored `.env` when a command runs inside a git worktree? The answer
// is read from `.git` metadata with `fs` — the same answer `git rev-parse --git-common-dir` gives
// (proved against real git in env-worktree-git.test.mjs) without the ~450 ms spawn per load on
// Windows. Stale or malformed metadata returns null with ONE warning naming the path, which matches
// today's failing `git rev-parse` (null). It never throws: the main checkout is a fallback layer.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isCeiling } from "./git-ceiling.mjs";

const stderrLine = (m) => process.stderr.write(`${m}\n`);
const readText = (fs, p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
const exists = (fs, p) => {
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
};

function findDotGit(start, fs) {
  let dir = nodePath.resolve(start);
  for (;;) {
    const p = nodePath.join(dir, ".git");
    try {
      return { dir, path: p, isDir: fs.statSync(p).isDirectory() };
    } catch {
      /* keep walking up */
    }
    const up = nodePath.dirname(dir);
    if (up === dir || isCeiling(up)) return null;
    dir = up;
  }
}

export function mainCheckoutRootFs(root, fs = nodeFs, warn = stderrLine) {
  const found = findDotGit(root, fs);
  if (!found) return null;
  if (found.isDir) return found.dir;
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(fs, found.path) ?? "");
  if (!m) {
    warn(
      `[env] unreadable worktree metadata: ${found.path} — the main checkout's .env is not consulted`,
    );
    return null;
  }
  const gitdir = nodePath.resolve(found.dir, m[1]);
  if (!exists(fs, gitdir)) {
    warn(
      `[env] stale worktree metadata: ${gitdir} (from ${found.path}) — the main checkout's .env is not consulted`,
    );
    return null;
  }
  const commondir = readText(fs, nodePath.join(gitdir, "commondir"));
  if (commondir === null) return found.dir; // a submodule: its own root holds its .env
  const common = nodePath.resolve(gitdir, commondir.trim());
  let main;
  if (nodePath.basename(common) === ".git") main = nodePath.dirname(common);
  else {
    // A worktree of a submodule: the common dir is .git/modules/<x>; its config names the checkout.
    const cfg = nodePath.join(common, "config");
    const wt = /^\s*worktree\s*=\s*(.+?)\s*$/m.exec(readText(fs, cfg) ?? "");
    if (!wt) {
      warn(`[env] no core.worktree in ${cfg} — the main checkout's .env is not consulted`);
      return null;
    }
    main = nodePath.resolve(common, wt[1]);
  }
  if (!exists(fs, main)) {
    warn(`[env] main checkout ${main} does not exist — its .env is not consulted`);
    return null;
  }
  return main;
}

/**
 * The main checkout's folders whose `.env` pair counts for `root`, as [name, dir], nearest first: the
 * same subfolder (a game that is not at the top of its repo), then the top. `names` labels the two.
 */
export function mainEnvDirs(root, names, fs = nodeFs, warn = stderrLine) {
  const main = mainCheckoutRootFs(root, fs, warn);
  if (!main) return [];
  const sub = nodePath.relative(findDotGit(root, fs).dir, nodePath.resolve(root));
  return [...(sub ? [[names[0], nodePath.join(main, sub)]] : []), [names[1], main]];
}
