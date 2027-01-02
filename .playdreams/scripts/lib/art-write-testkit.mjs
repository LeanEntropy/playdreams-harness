// Fixtures for the write-root suites (plan 2026-11-18 Task 10): git's on-disk worktree layout built
// by hand — a primary tree, a linked worktree OUTSIDE it (A), one NESTED inside it (B, under
// .claude/worktrees/), a pruned one, a foreign repository and an unregistered repository nested in
// A — plus an injected `git worktree list --porcelain` runner (no real git, no spawn); and
// gitWorktrees(), the one REAL-git fixture (art-write-scope.test.mjs).

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { execFileSync } from "./env-child.mjs";
import { makeTempDir, writeTestBudget } from "./test-tmp.mjs";

const rp = (p) => realpathSync.native(p);

function addWorktree(main, name, wt) {
  const admin = join(main, ".git", "worktrees", name);
  mkdirSync(join(admin, "logs"), { recursive: true });
  writeFileSync(join(admin, "commondir"), "../..\n");
  writeFileSync(join(admin, "HEAD"), `ref: refs/heads/${name}\n`);
  writeFileSync(join(admin, "logs", "HEAD"), "y\n");
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(admin, "gitdir"), `${join(wt, ".git")}\n`);
  writeFileSync(join(wt, ".git"), `gitdir: ${admin}\n`);
  return wt;
}

/**
 * { base, main, a, b, pruned, foreign, nestedRepo, runGit, calls } — every path a realpath.
 * `runGit` answers `worktree list --porcelain` for main, A, B (and the pruned entry, marked
 * prunable); `calls` counts its invocations.
 */
export function worktreeLayout(prefix = "art-write-") {
  const base = rp(makeTempDir(prefix));
  const main = join(base, "main");
  mkdirSync(join(main, ".git", "logs"), { recursive: true });
  writeFileSync(join(main, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(main, ".git", "logs", "HEAD"), "x\n");
  const a = addWorktree(main, "agent-a1", join(base, "wt-a"));
  const b = addWorktree(main, "agent-b2", join(main, ".claude", "worktrees", "b"));
  const pruned = join(base, "wt-gone");
  const foreign = join(base, "other");
  mkdirSync(join(foreign, ".git"), { recursive: true });
  writeFileSync(join(foreign, ".git", "HEAD"), "ref: refs/heads/main\n");
  const nestedRepo = join(a, "vendor", "lib");
  mkdirSync(join(nestedRepo, ".git"), { recursive: true });
  writeFileSync(join(nestedRepo, ".git", "HEAD"), "ref: refs/heads/main\n");
  const calls = { n: 0 };
  const porcelain = [
    `worktree ${main}\nHEAD ${"1".repeat(40)}\nbranch refs/heads/main\n`,
    `worktree ${a}\nHEAD ${"2".repeat(40)}\nbranch refs/heads/agent-a1\n`,
    `worktree ${b}\nHEAD ${"3".repeat(40)}\nbranch refs/heads/agent-b2\n`,
    `worktree ${pruned}\nHEAD ${"4".repeat(40)}\ndetached\nprunable gitdir file points to non-existent location\n`,
  ].join("\n");
  const runGit = () => {
    calls.n++;
    return porcelain;
  };
  return { base, main, a, b, pruned, foreign, nestedRepo, runGit, calls };
}

/** Every file under `root` (skipping `.git`) as rel → bytes, for byte-identical before/after checks. */
export function snapshotTree(root, skip = []) {
  const out = new Map();
  const walk = (dir) => {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(dir, n);
      const rel = relative(root, p).replaceAll("\\", "/");
      if (n === ".git" || skip.some((s) => rel === s || rel.startsWith(`${s}/`))) continue;
      if (statSync(p).isDirectory()) walk(p);
      else out.set(rel, readFileSync(p).toString("base64"));
    }
  };
  walk(root);
  return out;
}

/**
 * A REAL git repository with real worktrees (the one real-git fixture of the Task 10 suites):
 * `main` (primary, harness state ignored), `a` (a linked worktree outside it), `b` (one nested
 * under main/.claude/worktrees/) and a `foreign` repository. Temp repos only: signing is off there.
 */
export function gitWorktrees(prefix = "art-write-git-") {
  const base = rp(makeTempDir(prefix));
  const main = join(base, "main");
  mkdirSync(main);
  const g = (cwd, ...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  g(main, "init", "-q", "-b", "main");
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
  ])
    g(main, "config", k, v);
  writeFileSync(join(main, ".gitignore"), "**/.playdreams/var/\n.claude/\n");
  mkdirSync(join(main, "art"), { recursive: true });
  writeFileSync(join(main, "art", "keep.txt"), "main art\n");
  writeTestBudget(main);
  g(main, "add", "-A");
  g(main, "commit", "-q", "-m", "init");
  g(main, "worktree", "add", "-q", "-b", "wa", join(base, "wt-a"));
  g(main, "worktree", "add", "-q", "-b", "wb", join(main, ".claude", "worktrees", "b"));
  const foreign = join(base, "other");
  mkdirSync(foreign);
  g(foreign, "init", "-q", "-b", "main");
  return {
    base,
    main: rp(main),
    a: rp(join(base, "wt-a")),
    b: rp(join(main, ".claude", "worktrees", "b")),
    foreign: rp(foreign),
    git: g,
  };
}
