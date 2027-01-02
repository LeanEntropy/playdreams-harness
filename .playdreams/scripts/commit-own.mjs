#!/usr/bin/env node
// commit-own — commit EXACTLY your patch (or your paths) on a shared checkout, without touching
// anybody else's work (I211 + I014/I170/I186/I189/I213/I256/I258/I283/I289/I304).
//
//   node .playdreams/scripts/commit-own.mjs --patch <diff-file|-> -m <msg> [--repo <dir>]
//   node .playdreams/scripts/commit-own.mjs --paths <p1> [p2 …] -m <msg> [-f] [--repo <dir>]
//
// WHY. On one checkout shared by several agents, `git add <file> && git commit` commits a foreign
// hunk sitting in the same file, a pathspec-less commit sweeps another lane's staged paths, and
// `--amend` re-reads an index someone else just wrote to. commit-own never reads that state:
//   1. reads HEAD, builds a PRIVATE index from it (GIT_INDEX_FILE + read-tree), and stages only the
//      patch (`apply --cached`) or the named paths (`add -A -- <paths>` into the private index);
//   2. write-tree + commit-tree -p <that HEAD>;
//   3. update-ref <branch> <new> <old> — a compare-and-swap. If another commit landed mid-flight the
//      swap fails; it rebuilds on the new HEAD and retries ONCE, then aborts. Nothing is lost.
//   4. refuses gitignored paths (`check-ignore`) unless -f/--force.
//   5. never writes the working tree; in the SHARED index it only re-points entries for the
//      committed paths that were NOT staged (entry == old HEAD blob), so the tree does not show your
//      commit as a staged revert. A path another lane had staged is left exactly as it was.
// Prints the new commit SHA on stdout. Exit 0 = committed, 1 = refused/failed (reason on stderr).

import "./lib/script-run.mjs";
import {
  closeSync,
  copyFileSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { EXIT } from "./verdict.mjs";

function gitIn(cwd, env) {
  return (args, input) =>
    execFileSync("git", args, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      encoding: "utf8",
      input,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
}

const slash = (p) => p.replaceAll("\\", "/");

/** Paths a unified diff touches (both sides of a rename), from its `+++`/`---` headers. */
export function patchPaths(patch) {
  const out = new Set();
  for (const line of String(patch).split(/\r?\n/)) {
    const m = /^(?:\+\+\+|---) (?:[ab]\/)?(.+?)\t?$/.exec(line);
    if (m && m[1] !== "/dev/null") out.add(m[1]);
  }
  return [...out];
}

function ignoredAmong(git, paths) {
  if (!paths.length) return [];
  try {
    return git(["check-ignore", "--", ...paths])
      .split(/\r?\n/)
      .filter(Boolean);
  } catch (e) {
    if (e.status === 1) return []; // exit 1 = none ignored
    throw e;
  }
}

// One attempt: private index from HEAD -> tree -> commit -> CAS update-ref. Returns
// { ok, sha, old } | { moved: true } | { ok: false, error }.
function attempt({ git, top, branch, patch, paths, message, force, beforeUpdate }) {
  const old = git(["rev-parse", "--verify", "HEAD"]);
  const scratch = makeProjectTempDir("commit-own-", { root: top });
  try {
    const priv = gitIn(top, { GIT_INDEX_FILE: join(scratch, "index") });
    priv(["read-tree", old]);
    if (patch != null) priv(["apply", "--cached", "--whitespace=nowarn", "-"], patch);
    else priv(["add", "-A", ...(force ? ["-f"] : []), "--", ...paths]);
    const tree = priv(["write-tree"]);
    if (tree === git(["rev-parse", `${old}^{tree}`]))
      return { ok: false, error: "nothing to commit: the patch/paths match HEAD" };
    const sha = git(["commit-tree", tree, "-p", old, "-F", "-"], message);
    beforeUpdate?.();
    try {
      git(["update-ref", "-m", `commit-own: ${message.split("\n")[0]}`, branch, sha, old]);
    } catch {
      return { moved: true };
    }
    return { ok: true, sha, old };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Re-point shared-index entries for committed paths that were NOT staged by anyone (entry == old
// HEAD blob) to the new HEAD blob. Entries someone staged are left alone. The whole re-read + compare
// + write runs under git's OWN index.lock (created exclusively, as git does), so no other git process
// can stage between our read and our write: the edit happens on a private copy of the index that is
// written into the lock and renamed onto the index. A lock held by someone else skips the sync with a
// warning — the commit already landed via the CAS. Returns a warning string, or null.
function syncSharedIndex(git, top, old, sha, onIndexLocked) {
  let changed = [];
  let lockPath;
  let indexPath;
  try {
    changed = git(["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", old, sha])
      .split("\0")
      .filter(Boolean);
    lockPath = resolve(top, git(["rev-parse", "--git-path", "index.lock"]));
    indexPath = resolve(top, git(["rev-parse", "--git-path", "index"]));
  } catch {
    return "could not resolve the shared index; not synced (git status may show a stale entry)";
  }
  if (!changed.length || !existsSync(indexPath)) return null;
  let fd;
  try {
    fd = openSync(lockPath, "wx");
  } catch {
    return `shared index is locked (${lockPath}); not synced — git status may show your commit as a staged revert of ${changed.join(", ")}`;
  }
  const blob = (rev, p) => {
    const [mode, , id] = git(["ls-tree", rev, "--", p]).split(/\s+/);
    return id ? { mode, id } : null;
  };
  const scratch = makeProjectTempDir("commit-own-idx-", { root: top });
  let renamed = false;
  try {
    const copy = join(scratch, "index");
    copyFileSync(indexPath, copy);
    const priv = gitIn(top, { GIT_INDEX_FILE: copy });
    let updates = 0;
    for (const p of changed) {
      const indexId = priv(["ls-files", "-s", "--", p]).split(/\s+/)[1] ?? null;
      onIndexLocked?.(p);
      if ((blob(old, p)?.id ?? null) !== indexId) continue; // someone staged this path: leave it
      const after = blob(sha, p);
      if (after) priv(["update-index", "--add", "--cacheinfo", `${after.mode},${after.id},${p}`]);
      else priv(["update-index", "--force-remove", "--", p]);
      updates++;
    }
    if (!updates) return null;
    writeFileSync(fd, readFileSync(copy));
    closeSync(fd);
    fd = undefined;
    renameSync(lockPath, indexPath);
    renamed = true;
    return null;
  } catch (e) {
    return `shared index not synced: ${String(e.stderr || e.message).trim()}`;
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (!renamed) rmSync(lockPath, { force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * @param {{repo?: string, patch?: string, paths?: string[], message: string, force?: boolean,
 *   beforeUpdate?: Function, onIndexLocked?: Function}} opts  test seams: beforeUpdate runs between
 *   commit-tree and CAS; onIndexLocked(path) runs inside the index lock, between re-read and write
 * @returns {{ok: true, sha: string, attempts: number, warning?: string} | {ok: false, error: string}}
 */
export function commitOwn({
  repo = process.cwd(),
  patch,
  paths,
  message,
  force,
  beforeUpdate,
  onIndexLocked,
}) {
  if (!message) return { ok: false, error: "a commit message is required (-m <msg>)" };
  if ((patch == null) === !paths?.length)
    return { ok: false, error: "give exactly one of --patch <diff> or --paths <p…>" };
  const git = gitIn(repo);
  let top;
  let branch;
  try {
    top = git(["rev-parse", "--show-toplevel"]);
    branch = git(["symbolic-ref", "-q", "HEAD"]);
  } catch {
    return { ok: false, error: "not on a branch in a git repo (detached HEAD is refused)" };
  }
  const gitTop = gitIn(top);
  const rel = paths?.map(slash);
  const touched = patch != null ? patchPaths(patch) : rel;
  const ignored = force ? [] : ignoredAmong(patch != null ? gitTop : git, touched);
  if (ignored.length)
    return {
      ok: false,
      error: `refusing gitignored path(s): ${ignored.join(", ")} — re-run with -f/--force if you really mean to commit an ignored file`,
    };
  // --paths are relative to the caller's cwd; the private index runs at the top, so anchor them.
  const prefix = patch == null ? git(["rev-parse", "--show-prefix"]) : "";
  const anchored = rel?.map((p) => `${prefix}${p}`);
  for (let attempts = 1; attempts <= 2; attempts++) {
    let r;
    try {
      r = attempt({
        git: gitTop,
        top,
        branch,
        patch,
        paths: anchored,
        message,
        force,
        beforeUpdate,
      });
    } catch (e) {
      return { ok: false, error: String(e.stderr || e.message).trim() };
    }
    if (r.moved) continue;
    if (!r.ok) return r;
    const warning = syncSharedIndex(gitTop, top, r.old, r.sha, onIndexLocked);
    return { ok: true, sha: r.sha, attempts, ...(warning ? { warning } : {}) };
  }
  return {
    ok: false,
    error: `HEAD moved twice during the commit on ${branch}; aborted, nothing landed`,
  };
}

export function parseArgs(argv) {
  const o = { paths: [], message: null, patch: null, force: false, repo: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-m" || a === "--message") o.message = argv[++i] ?? null;
    else if (a === "-F" || a === "--file") o.message = readFileSync(argv[++i], "utf8");
    else if (a === "--patch") o.patch = argv[++i] ?? null;
    else if (a === "--repo") o.repo = argv[++i];
    else if (a === "-f" || a === "--force") o.force = true;
    else if (a === "--paths")
      while (argv[i + 1] && !argv[i + 1].startsWith("-")) o.paths.push(argv[++i]);
    else if (a === "--") {
      o.paths.push(...argv.slice(i + 1)); // `--paths -- -odd-name` style escape
      break;
    }
  }
  return o;
}

if (isEntrypoint(import.meta.url)) {
  const o = parseArgs(process.argv.slice(2));
  let patch;
  if (o.patch != null)
    patch = o.patch === "-" ? readFileSync(0, "utf8") : readFileSync(o.patch, "utf8");
  const r = commitOwn({
    repo: o.repo,
    patch,
    paths: patch == null ? o.paths : undefined,
    message: o.message,
    force: o.force,
  });
  if (!r.ok) {
    process.stderr.write(`commit-own: ${r.error}\n`);
    process.exit(EXIT.fail);
  }
  if (r.warning) process.stderr.write(`commit-own: WARNING ${r.warning}\n`);
  process.stdout.write(`${r.sha}\n`);
}
