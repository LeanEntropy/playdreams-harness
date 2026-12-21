#!/usr/bin/env node
// clean-baseline — run a test suite in a DISPOSABLE clean checkout pinned to a commit, so a
// "pre-existing failure" claim is proven against that commit and nothing else.
//
//   node .playdreams/scripts/clean-baseline.mjs [--commit <rev>] [--root <dir>] [--cwd <rel>]
//        [--warm] [--json] -- <command> [args...]
//
//   --commit <rev>  the feature's start commit (default HEAD); resolved to a sha and pinned.
//   --root <dir>    the checkout whose repository is used (default: the current directory's).
//   --cwd <rel>     where to run inside the clean checkout (default: the caller's path relative to
//                   its checkout root, so running from the game dir runs in the game dir).
//   --warm          copy the engine import cache in first (warm-worktree), for Godot/Unity suites
//                   that need it to resolve class names.
//
// Why not `git stash -u` → suite → `git stash pop`: the stash is shared by every worktree and every
// session, and in a shared tree it sweeps up ANOTHER lane's uncommitted files — they vanish for the
// whole run, and a pop that collides loses them. This never touches the working tree: it adds a
// detached worktree at <root>/.playdreams/var/tmp/baseline-*, runs the command there (no shell),
// then removes it. The disposable checkout can vanish mid-run (worktrees get deleted suddenly):
// that is `unverifiable`, never a pass, and the command is never re-run anywhere else.
// Exit codes (verdict.mjs): 0 the suite passed at that commit / 1 it failed there (the output is the
// baseline failing set) / 2 unverifiable (bad commit, checkout gone, command could not start).
import "./lib/script-run.mjs";
import { existsSync, rmSync } from "node:fs";
import { join, normalize, relative, resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { spawnSyncCmd } from "./lib/env-child.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { unlinkLinks } from "./lib/unlink-links.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { runGit } from "./lib/worktree-hygiene-core.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";
import { warmWorktree } from "./warm-worktree.mjs";

const TOOL = "clean-baseline";
const UNIT = "baseline run(s)";
const MAX_BUFFER = 256 * 1024 * 1024;
const silent = { log() {}, error() {} };
// The checkout nests under <root>/.playdreams/var/tmp, so deep repo paths pass Windows' 260-char
// limit; Git for Windows honours core.longpaths, every other git ignores it.
const LONG = ["-c", "core.longpaths=true"];

/**
 * Remove the disposable checkout and its worktree registration. Never throws. Git for Windows'
 * `worktree remove --force` deletes THROUGH a junction, so every link a command (or a cache-copy
 * fallback) left in the checkout comes out first; if any survives, nothing is removed and the
 * survivors are returned for the caller to report.
 */
function dispose(abs, commonDir, dir) {
  const left = unlinkLinks(dir);
  if (left.length) return left;
  const r = existsSync(abs)
    ? runGit(abs, [...LONG, "worktree", "remove", "--force", dir])
    : { ok: false };
  if (!r.ok) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* already gone, or held open: prune below forgets it either way once it is gone */
    }
  }
  runGit(commonDir, ["worktree", "prune"]);
  return [];
}

/**
 * Run `cmd args` in a clean checkout of `commit`. → { ok, status: pass|fail|unverifiable, why?,
 * commit, checkout, exitCode, stdout, stderr }. Never modifies `root`'s working tree or the stash.
 */
export function runBaseline({
  root = ".",
  commit = "HEAD",
  cmd,
  args = [],
  cwdRel,
  warm = false,
  env,
} = {}) {
  const out = { ok: false, status: "unverifiable", commit: null, checkout: null, exitCode: null };
  Object.assign(out, { stdout: "", stderr: "" });
  const fail = (why) => Object.assign(out, { why });
  if (!cmd) return fail("no command given (pass it after --)");
  const abs = resolve(root);
  if (!existsSync(abs)) return fail(`${abs} does not exist — the checkout vanished`);
  const top = runGit(abs, ["rev-parse", "--show-toplevel"]);
  const common = runGit(abs, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!top.ok || !common.ok) return fail(`${abs} is not inside a git checkout`);
  const sha = runGit(abs, ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]);
  if (!sha.ok || !sha.out) return fail(`cannot resolve commit ${commit}`);
  out.commit = sha.out;
  const rel = cwdRel ?? relative(resolve(top.out), abs);
  if (escapesDir(normalize(rel || "."))) return fail(`--cwd ${rel} is outside the checkout`);

  const dir = makeProjectTempDir("baseline-", { root: top.out });
  out.checkout = dir;
  const commonDir = common.out;
  try {
    const add = runGit(abs, [...LONG, "worktree", "add", "--detach", "--quiet", dir, out.commit]);
    if (!add.ok) return fail(`git worktree add failed: ${add.why}`);
    if (warm) warmWorktree({ destRoot: dir, srcRoot: top.out, logger: silent });
    const runDir = join(dir, rel);
    if (!existsSync(runDir)) return fail(`${rel || "."} does not exist at ${out.commit}`);
    const r = spawnSyncCmd(cmd, args, {
      cwd: runDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
      ...(env ? { env } : {}),
    });
    Object.assign(out, { stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") });
    // Vanished mid-run: whatever the command printed is not a result for this commit.
    if (!existsSync(join(dir, ".git")))
      return fail(
        "the baseline checkout vanished mid-run — no result (re-run; never run elsewhere)",
      );
    if (r.error || r.status === null)
      return fail(`the command did not run to completion: ${r.error?.message ?? r.signal}`);
    out.exitCode = r.status;
    out.status = r.status === 0 ? "pass" : "fail";
    out.ok = true;
    return out;
  } finally {
    const left = dispose(abs, commonDir, dir);
    if (left.length) {
      out.leftLinks = left;
      console.error(
        `[X] ${TOOL}: kept ${dir} — ${left.length} link(s) would not unlink, so it was NOT force-removed (a forced remove deletes through them): ${left.join(", ")}`,
      );
    }
  }
}

function verdictOf(res) {
  if (res.status === "unverifiable") return unverifiable(res.why, { unit: UNIT });
  const at = `at ${res.commit.slice(0, 12)}`;
  return verdict({
    status: res.status,
    checked: 1,
    of: 1,
    unit: UNIT,
    ...(res.status === "pass"
      ? { detail: `the suite passed ${at}` }
      : {
          reason: `the suite failed ${at} (exit ${res.exitCode}) — that is the baseline failing set`,
        }),
  });
}

function main(argv) {
  const dd = argv.indexOf("--");
  const head = dd < 0 ? argv : argv.slice(0, dd);
  const [cmd, ...args] = dd < 0 ? [] : argv.slice(dd + 1);
  const o = { commit: "HEAD", root: ".", cwdRel: undefined, warm: false, json: false };
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === "--commit" && head[i + 1]) o.commit = head[++i];
    else if (a === "--root" && head[i + 1]) o.root = head[++i];
    else if (a === "--cwd" && head[i + 1]) o.cwdRel = head[++i];
    else if (a === "--warm") o.warm = true;
    else if (a === "--json") o.json = true;
    else {
      console.error(
        `[X] unrecognised argument: ${a} (usage: clean-baseline.mjs [--commit <rev>] [--root <dir>] [--cwd <rel>] [--warm] [--json] -- <command> [args...])`,
      );
      return 2;
    }
  }
  const res = runBaseline({ ...o, cmd, args });
  const v = verdictOf(res);
  if (o.json) console.log(JSON.stringify({ ...res, verdict: v }, null, 2));
  else {
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
  }
  return report(TOOL, v, o.json ? { log: console.error, error: console.error } : console);
}

if (isEntrypoint(import.meta.url)) process.exit(main(process.argv.slice(2)));
