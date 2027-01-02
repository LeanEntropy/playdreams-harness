// Where IS the harness, when the shell is parked in a git worktree?
//
// Nothing in the harness answered that, and three separate defects followed from the gap: a gate
// that rejected the very path form its own deny message recommends, a gate that read every write
// into `.worktrees/<name>/.playdreams/…` as a harness file inside the game directory, and an
// insight queue that landed in a worktree's gitignored `var/` and died with the worktree.
//
// Two primitives, both pure enough to test:
//   harnessRoot()        — the MAIN checkout's root, even from inside a linked worktree.
//   normalizeDrivePath() — one path spelling, whichever shell typed it.
//
// Distinct from `paths.mjs`'s HARNESS_ROOT, which is MODULE-relative (the tree this file was loaded
// from). That is the right default for a WRITE by a hook; this is the right answer for "which
// checkout is the director actually looking at", which is a property of the cwd, not of the module.
import nodePath from "node:path";
import { execFileSync } from "./env-child.mjs";

/**
 * Fold separators to `/` and rewrite a Git-Bash or WSL absolute path to its Windows spelling:
 * `/c/projects/x` and `/mnt/c/projects/x` both become `C:/projects/x`.
 *
 * The drive rewrite fires ONLY on a single-letter first segment followed by `/` or end-of-string,
 * so ordinary POSIX paths (`/usr/bin`, `/home/user`) pass through untouched. A genuine POSIX
 * directory literally named `/c` is the one ambiguity, and it is not one any harness path has.
 */
export function normalizeDrivePath(p) {
  const s = String(p ?? "")
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/");
  const m = /^\/(?:mnt\/)?([A-Za-z])(?=\/|$)/.exec(s);
  if (!m) return s;
  const rest = s.slice(m[0].length);
  return `${m[1].toUpperCase()}:${rest || "/"}`;
}

function isAbsoluteish(p) {
  return /^[A-Za-z]:\//.test(p) || p.startsWith("/");
}

/**
 * The root of the MAIN harness checkout, resolved from `cwd`.
 *
 * `git rev-parse --git-common-dir` is the one git question whose answer differs between a linked
 * worktree and its main checkout: inside a worktree it points at the MAIN checkout's `.git`, which
 * is exactly the tree whose `var/` survives `git worktree remove`.
 *
 * FAILS SOFT: no git, not a repo, or any error at all returns `cwd`. This resolves a destination
 * for a log line — it must never be the reason a command dies.
 *
 * `runGit` is injectable so the behaviour is testable without a real repository.
 */
export function harnessRoot(cwd = process.cwd(), { runGit } = {}) {
  const run =
    runGit ??
    ((args, options) =>
      execFileSync("git", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        ...options,
      }));
  let raw;
  try {
    raw = String(run(["rev-parse", "--git-common-dir"], { cwd }) ?? "").trim();
  } catch {
    return cwd;
  }
  if (!raw) return cwd;
  let dir = normalizeDrivePath(raw);
  // git answers `.git` (relative) at the top of an ordinary checkout and an absolute path from a
  // linked worktree; only the relative form needs the cwd to mean anything.
  if (!isAbsoluteish(dir)) dir = normalizeDrivePath(nodePath.resolve(cwd, dir));
  // `<root>/.git` -> `<root>`. A bare repo has no worktree above it, so it is its own answer.
  return dir.endsWith("/.git") ? dir.slice(0, -"/.git".length) : dir;
}
