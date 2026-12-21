// art-git-paths.mjs: one `git status` per home per TTL gives the ignored and untracked path facts
// the Art Studio scan and Gallery read (plan 2026-12-13 gallery flood, task 1).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  clearGitPathsMemo,
  GIT_PATHS_TTL_MS,
  GIT_UNKNOWN,
  gitPaths,
  unignoredSince,
} from "./art-git-paths.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const env = spawnEnvForTests();
let hasGit = true;
try {
  execFileSync("git", ["--version"], { windowsHide: true, stdio: "ignore" });
} catch {
  hasGit = false;
}
const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], { windowsHide: true, encoding: "utf8", env });
const put = (root, rel, body = "x") => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
};

function fixtureRepo() {
  const root = makeTempDir("git-paths-");
  g(root, "init", "-q");
  g(root, "config", "user.email", "t@t");
  g(root, "config", "user.name", "t");
  g(root, "config", "core.autocrlf", "false");
  put(root, ".gitignore", "captures/\n*.tmp.png\n");
  put(root, "p/x/public/hero.png");
  put(root, "p/x/keep.tmp.png");
  g(root, "add", ".gitignore", "p/x/public/hero.png");
  g(root, "add", "-f", "p/x/keep.tmp.png");
  g(root, "commit", "-q", "-m", "init");
  for (let i = 0; i < 50; i++) put(root, `p/x/captures/c${i}.png`);
  put(root, "p/x/loose.png");
  put(root, "p/x/sheets/s1.png");
  put(root, "p/x/sheets/s2.png");
  put(root, "p/x/fresh.tmp.png");
  return root;
}

test("real repo: ignored, untracked and tracked facts from one status", { skip: !hasGit }, () => {
  clearGitPathsMemo();
  const root = fixtureRepo();
  const gp = gitPaths(root);
  assert.equal(gp.ok, true);
  assert.equal(gp.reason, null);
  assert.equal(gp.statusOf("p/x/captures/a.png"), "ignored");
  assert.equal(gp.statusOf("p/x/captures/_"), "ignored", "the dir probe");
  assert.equal(gp.statusOf("p/x/fresh.tmp.png"), "ignored", "an individually ignored file");
  assert.equal(gp.statusOf("p/x/loose.png"), "untracked");
  assert.equal(gp.statusOf("p/x/sheets/s1.png"), "untracked", "a file in an untracked dir");
  assert.equal(gp.statusOf("p/x/public/hero.png"), "tracked");
  assert.equal(gp.statusOf("p\\x\\public\\hero.png"), "tracked", "backslashes normalised");
  assert.equal(gp.statusOf("p/x/keep.tmp.png"), "tracked", "committed despite the ignore rule");
  assert.ok(gp.ignoredDirs.length > 0);
  assert.equal(gp.ignoredDirs.filter((d) => d === "p/x/captures").length, 1);
  assert.ok(!gp.ignoredDirs.some((d) => d.startsWith("p/x/captures/")), "collapsed, not 50 files");
  assert.ok(gp.ignoredDirs.every((d) => !d.endsWith("/")));
  assert.deepEqual([...gp.ignoredDirs], [...gp.ignoredDirs].sort());
});

test("real repo: home in a subdir strips the prefix and drops outside entries", {
  skip: !hasGit,
}, () => {
  clearGitPathsMemo();
  const root = fixtureRepo();
  put(root, "outside/captures/o.png");
  const gp = gitPaths(join(root, "p"));
  assert.equal(gp.ok, true);
  assert.equal(gp.statusOf("x/captures/a.png"), "ignored");
  assert.equal(gp.statusOf("x/loose.png"), "untracked");
  assert.equal(gp.statusOf("x/public/hero.png"), "tracked");
  assert.ok(gp.ignoredDirs.includes("x/captures"));
  assert.ok(!gp.ignoredDirs.some((d) => d.startsWith("outside") || d.startsWith("p/")));
});

const failing = (err) => (args) => {
  if (args.includes("rev-parse")) return "\n";
  throw err;
};

test("injected runSync: failures fail open with their reason", () => {
  clearGitPathsMemo();
  const enoent = Object.assign(new Error("spawnSync git ENOENT"), { code: "ENOENT" });
  const notRepo = Object.assign(new Error("Command failed"), {
    status: 128,
    stderr: "fatal: not a git repository (or any of the parent directories): .git",
  });
  const timeout = Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" });
  const other = Object.assign(new Error("boom"), { status: 1, stderr: "weird" });
  const cases = [
    [enoent, "git-missing"],
    [notRepo, "not-a-git-repo"],
    [timeout, "git-timeout"],
    [other, "git-failed"],
  ];
  for (const [i, [err, reason]] of cases.entries()) {
    const gp = gitPaths(`/fake/fail-${i}`, { runSync: failing(err), now: () => 0 });
    assert.equal(gp.ok, false);
    assert.equal(gp.reason, reason);
    assert.equal(gp.statusOf("a/b.png"), "unknown");
  }
  assert.equal(GIT_UNKNOWN.ok, false);
  assert.equal(GIT_UNKNOWN.statusOf("x"), "unknown");
  assert.ok(Object.isFrozen(GIT_UNKNOWN));
});

test("injected runSync: memoised per home for the TTL, retried after it", () => {
  clearGitPathsMemo();
  let statusRuns = 0;
  let t = 1000;
  const runSync = (args) => {
    if (args.includes("rev-parse")) return "\n";
    statusRuns++;
    return "!! captures/\0?? loose.png\0";
  };
  const a = gitPaths("/fake/memo", { runSync, now: () => t });
  t += GIT_PATHS_TTL_MS - 1;
  const b = gitPaths("/fake/memo", { runSync, now: () => t });
  assert.equal(statusRuns, 1);
  assert.equal(a, b);
  assert.equal(b.statusOf("captures/z.png"), "ignored");
  t += 2;
  gitPaths("/fake/memo", { runSync, now: () => t });
  assert.equal(statusRuns, 2);

  let failRuns = 0;
  let healthy = false;
  const flaky = (args) => {
    if (args.includes("rev-parse")) return "\n";
    failRuns++;
    if (!healthy) throw Object.assign(new Error("t"), { code: "ETIMEDOUT" });
    return "!! captures/\0";
  };
  t = 0;
  assert.equal(gitPaths("/fake/flaky", { runSync: flaky, now: () => t }).reason, "git-timeout");
  healthy = true;
  assert.equal(gitPaths("/fake/flaky", { runSync: flaky, now: () => t }).ok, false, "within TTL");
  assert.equal(failRuns, 1);
  t += GIT_PATHS_TTL_MS + 1;
  assert.equal(gitPaths("/fake/flaky", { runSync: flaky, now: () => t }).ok, true, "retried");
  assert.equal(failRuns, 2);
});

test("win32: lookups are case-folded", () => {
  clearGitPathsMemo();
  const runSync = (args) => (args.includes("rev-parse") ? "\n" : "!! p/x/captures/\0?? p/y.png\0");
  const gp = gitPaths("/fake/win", { runSync, platform: "win32" });
  assert.equal(gp.statusOf("P/X/Captures/a.png"), "ignored");
  assert.equal(gp.statusOf("P/Y.PNG"), "untracked");
  const posix = gitPaths("/fake/posix", { runSync, platform: "linux" });
  assert.equal(posix.statusOf("P/X/Captures/a.png"), "tracked", "posix stays case-sensitive");
});

test("unignoredSince: true only when a previously ignored dir is no longer ignored", () => {
  assert.equal(unignoredSince(["a", "b"], { ignoredDirs: ["a"] }), true);
  assert.equal(unignoredSince(["a", "b"], { ignoredDirs: ["a", "b", "c"] }), false);
  assert.equal(unignoredSince(["a/b"], { ignoredDirs: ["a"] }), false, "parent still ignored");
  assert.equal(unignoredSince(undefined, { ignoredDirs: [] }), false);
});

// Character studio completion plan, task 3: `--ignored=matching`, a per-status memo of statusOf, and
// a stale-while-revalidate refresh off the event loop.
test("status runs with --ignored=matching", () => {
  clearGitPathsMemo();
  const seen = [];
  const runSync = (args) => {
    if (args.includes("rev-parse")) return "\n";
    seen.push(...args);
    return "!! captures/\0";
  };
  gitPaths("/fake/matching", { runSync, now: () => 0 });
  assert.ok(seen.includes("--ignored=matching"), seen.join(" "));
  assert.ok(!seen.includes("--ignored=traditional"));
});

test("real repo: matching and traditional give the same per-path answer on nested ignored dirs", {
  skip: !hasGit,
}, () => {
  const root = fixtureRepo();
  put(root, "p/x/deep/.gitignore", "cache/\n");
  put(root, "p/x/deep/kept.png");
  g(root, "add", "p/x/deep/.gitignore", "p/x/deep/kept.png");
  g(root, "commit", "-q", "-m", "deep");
  put(root, "p/x/deep/cache/a/b.png");
  put(root, "p/x/deep/cache/c.png");
  put(root, "p/x/captures/nested/more/d.png");
  put(root, "p/x/only/z.tmp.png"); // a dir whose every file is ignored, the dir itself not
  put(root, "p/x/deep/new.png");
  const real = (args, { cwd }) =>
    execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, env });
  const traditional = (args, o) =>
    real(
      args.map((a) => (a === "--ignored=matching" ? "--ignored=traditional" : a)),
      o,
    );
  clearGitPathsMemo();
  const m = gitPaths(root, { runSync: real });
  clearGitPathsMemo();
  const t = gitPaths(root, { runSync: traditional });
  assert.equal(m.ok, true);
  assert.equal(m.statusOf("p/x/deep/cache/a/b.png"), "ignored", "an ignored dir's nested child");
  assert.equal(m.statusOf("p/x/captures/nested/more/d.png"), "ignored");
  assert.equal(m.statusOf("p/x/only/z.tmp.png"), "ignored");
  const paths = [
    "p/x/deep/cache/a/b.png",
    "p/x/deep/cache/c.png",
    "p/x/captures/nested/more/d.png",
    "p/x/captures/c1.png",
    "p/x/only/z.tmp.png",
    "p/x/fresh.tmp.png",
    "p/x/deep/new.png",
    "p/x/deep/kept.png",
    "p/x/loose.png",
    "p/x/sheets/s1.png",
    "p/x/public/hero.png",
    "p/x/keep.tmp.png",
  ];
  for (const p of paths) assert.equal(m.statusOf(p), t.statusOf(p), p);
});

test("statusOf memoises each path: a second call does not re-walk", () => {
  clearGitPathsMemo();
  const runSync = (args) => (args.includes("rev-parse") ? "\n" : "!! a/b/\0?? c/\0");
  const gp = gitPaths("/fake/walks", { runSync, now: () => 0 });
  assert.equal(gp.walks, 0);
  assert.equal(gp.statusOf("a/b/c/d/e.png"), "ignored");
  assert.equal(gp.walks, 1);
  assert.equal(gp.statusOf("a/b/c/d/e.png"), "ignored");
  assert.equal(gp.walks, 1, "the second call is a memo hit");
  assert.equal(gp.statusOf("c/x.png"), "untracked");
  assert.equal(gp.walks, 2);
});

test("expired TTL: the last answer is served and ONE async refresh is scheduled", () => {
  clearGitPathsMemo();
  let t = 0;
  let syncRuns = 0;
  const runSync = (args) => {
    if (args.includes("rev-parse")) return "\n";
    syncRuns++;
    return "!! captures/\0";
  };
  const pending = [];
  const runAsync = (args, _opts, cb) => {
    assert.ok(args.includes("--ignored=matching"));
    pending.push(cb);
  };
  const deps = { runSync, runAsync, now: () => t };
  const first = gitPaths("/fake/swr", deps);
  assert.equal(syncRuns, 1, "the first query of a home runs inline");
  t += GIT_PATHS_TTL_MS + 1;
  assert.equal(gitPaths("/fake/swr", deps), first, "stale answer served");
  assert.equal(gitPaths("/fake/swr", deps), first, "still stale while refreshing");
  assert.equal(syncRuns, 1, "no inline query once an answer exists");
  assert.equal(pending.length, 1, "never two refreshes for one home");
  pending[0](null, "!! other/\0");
  const fresh = gitPaths("/fake/swr", deps);
  assert.notEqual(fresh, first);
  assert.equal(fresh.statusOf("other/a.png"), "ignored");
  assert.equal(fresh.statusOf("captures/a.png"), "tracked");

  // A failed refresh keeps the last good answer.
  t += GIT_PATHS_TTL_MS + 1;
  assert.equal(gitPaths("/fake/swr", deps), fresh);
  assert.equal(pending.length, 2);
  pending[1](Object.assign(new Error("t"), { code: "ETIMEDOUT" }), "");
  const kept = gitPaths("/fake/swr", deps);
  assert.equal(kept, fresh);
  assert.equal(kept.ok, true);
  assert.equal(pending.length, 2, "the failure reset the TTL: no new refresh yet");
});
