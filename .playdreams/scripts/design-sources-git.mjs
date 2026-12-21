// design-sources-git — the git half of design-sources.mjs: unmerged branches and other worktrees
// that touch a screen's paths, and the history of those paths. execFileSync, never a shell.
// Every helper degrades to an empty answer outside a git repo (a lookup, never a gate).
import { resolve } from "node:path";
import { execFileSync } from "./lib/env-child.mjs";

export function git(root, args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

const lines = (s) => (s ?? "").split(/\r?\n/).filter(Boolean);

export const isGitRepo = (root) =>
  git(root, ["rev-parse", "--is-inside-work-tree"])?.trim() === "true";

/** Local and remote branches not merged into HEAD (remote HEAD aliases dropped). */
export function unmergedBranches(root) {
  const out = git(root, [
    "for-each-ref",
    "--no-merged",
    "HEAD",
    "--format=%(refname:short)",
    "refs/heads",
    "refs/remotes",
  ]);
  return lines(out).filter((b) => !/\/HEAD$/.test(b) && b !== "HEAD");
}

/** Paths a branch changed since it forked from HEAD (three-dot diff). */
export const branchPaths = (root, ref) =>
  lines(git(root, ["diff", "--name-only", `HEAD...${ref}`, "--"]));

/** A file's text at a ref, or null. */
export const showAt = (root, ref, path) => git(root, ["show", `${ref}:${path}`]);

// Windows paths compare case-insensitively; POSIX filesystems may not.
const pathKey = (p) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));

/** Other worktrees of this repo: [{ path, branch }] (the root's own worktree excluded). */
export function otherWorktrees(root) {
  const self = pathKey(git(root, ["rev-parse", "--show-toplevel"])?.trim() || root);
  const out = [];
  let cur = null;
  for (const l of lines(git(root, ["worktree", "list", "--porcelain"]))) {
    if (l.startsWith("worktree ")) {
      cur = { path: l.slice(9), branch: "" };
      out.push(cur);
    } else if (cur && l.startsWith("branch "))
      cur.branch = l.slice(7).replace(/^refs\/heads\//, "");
  }
  return out.filter((w) => pathKey(w.path) !== self);
}

/** Uncommitted paths in a worktree (porcelain v1, rename targets kept). */
export const dirtyPaths = (wtPath) =>
  lines(git(wtPath, ["status", "--porcelain", "--untracked-files=all"])).map((l) =>
    l
      .slice(3)
      .replace(/^.* -> /, "")
      .replace(/^"|"$/g, ""),
  );

/** Recent commits on ANY ref touching the paths: [{ sha, refs, subject }]. */
export function historyOf(root, paths, max = 20) {
  if (!paths.length) return [];
  const out = git(root, ["log", "--all", `-n${max}`, "--format=%h%x09%D%x09%s", "--", ...paths]);
  return lines(out).map((l) => {
    const [sha, refs, ...rest] = l.split("\t");
    return { sha, refs, subject: rest.join("\t") };
  });
}
