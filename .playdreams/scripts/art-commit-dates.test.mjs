// The one real-git file for art-commit-dates.mjs (plan 2026-11-20 §6.8, task I3): temp repositories
// with real commits, a real merge and the real index read path.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { clearBranchMemo } from "./art-branch-scan.mjs";
import { clearGitMemo } from "./art-checkout-git.mjs";
import { checkoutsDir, gitFailed } from "./art-checkout-git-io.mjs";
import {
  COMMIT_DATES_FILE,
  commitDateQuestions,
  commitDates,
  readCommitDates,
} from "./art-commit-dates.mjs";
import { createGitJobs } from "./art-index-jobs.mjs";
import { refreshIndex } from "./art-index-refresh.mjs";
import { pathKey } from "./art-registry.mjs";
import { CTX } from "./lib/art-index-testkit.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const env = spawnEnvForTests();
const g = (cwd, args, extraEnv = {}) =>
  execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...env, ...extraEnv },
  }).trim();
const calls = [];
const runGit = (args, { cwd, input, signal } = {}) =>
  new Promise((resolve, reject) => {
    calls.push(args);
    const child = execFile(
      "git",
      args,
      { windowsHide: true, cwd, env, signal, encoding: "utf8", maxBuffer: 64 << 20 },
      (e, out) => (e ? reject(e) : resolve(out)),
    );
    child.stdin.on("error", () => {}); // EPIPE: a git that exits without reading its input
    child.stdin.end(input ?? "");
  });

let hasGit = true;
try {
  execFileSync("git", ["--version"], { windowsHide: true, stdio: "ignore" });
} catch {
  hasGit = false;
}
const bases = [];
after(() => {
  for (const b of bases) rmSync(b, { recursive: true, force: true });
});

const T0 = 1_790_000_000;
const ms = (s) => s * 1000;

function repo(prefix) {
  const base = makeTempDir(prefix);
  bases.push(base);
  const root = join(base, "main");
  mkdirSync(root);
  g(root, ["init", "-q", "-b", "main"]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
  ])
    g(root, ["config", k, v]);
  return realpathSync.native(root);
}
const write = (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
};
const at = (s) => ({ GIT_COMMITTER_DATE: `${s} +0000`, GIT_AUTHOR_DATE: `${s} +0000` });
const commit = (root, msg, s, files = {}) => {
  write(root, files);
  g(root, ["add", "-A"]);
  g(root, ["commit", "-q", "--allow-empty", "-m", msg], at(s));
  return g(root, ["rev-parse", "HEAD"]);
};
const obj = (m) => Object.fromEntries(m);

test("linear history: each path dated by the last commit that changed it", {
  skip: !hasGit,
}, async () => {
  const root = repo("i3-linear-");
  commit(root, "c1", T0, { "art/a.png": "a1", "art/b.png": "b1", "docs/x.md": "x" });
  commit(root, "c2", T0 + 100, { "art/a.png": "a2" });
  commit(root, "c3", T0 + 200, { "docs/x.md": "x2", "art/Hero.PNG": "h" });
  commit(root, "c4", T0 + 300, { "docs/x.md": "x3" });
  const tip = g(root, ["rev-parse", "HEAD"]);
  const dates = await commitDates(root, tip, ["art", "docs"], { runGit });
  assert.deepEqual(obj(dates), {
    [pathKey("art/a.png")]: ms(T0 + 100),
    [pathKey("art/b.png")]: ms(T0),
    [pathKey("art/Hero.PNG")]: ms(T0 + 200),
  });
  assert.deepEqual(obj(readCommitDates(root, tip, ["art", "docs"])), obj(dates));
});

test("a merge: bytes from the side branch keep their commit date; merge-made bytes take the merge's", {
  skip: !hasGit,
}, async () => {
  const root = repo("i3-merge-");
  commit(root, "base", T0, { "art/a.png": "a1", "art/b.png": "b1", "art/c.png": "c1" });
  g(root, ["checkout", "-q", "-b", "side"]);
  commit(root, "side b", T0 + 300, { "art/b.png": "b2" });
  g(root, ["checkout", "-q", "main"]);
  commit(root, "main a", T0 + 400, { "art/a.png": "a2" });
  g(root, ["merge", "-q", "--no-ff", "--no-commit", "side"], at(T0 + 500));
  write(root, { "art/c.png": "c-merge" }); // changed by the merge itself (both parents differ)
  g(root, ["add", "-A"]);
  g(root, ["commit", "-q", "--no-edit"], at(T0 + 500));
  const head = g(root, ["rev-parse", "HEAD"]);
  const dates = await commitDates(root, head, ["art"], { runGit });
  assert.deepEqual(obj(dates), {
    [pathKey("art/a.png")]: ms(T0 + 400),
    [pathKey("art/b.png")]: ms(T0 + 300),
    [pathKey("art/c.png")]: ms(T0 + 500),
  });
});

test("cached per head; a new commit runs one `git log old..new`; a rewritten head re-reads all", {
  skip: !hasGit,
}, async () => {
  const root = repo("i3-incr-");
  commit(root, "c1", T0, { "art/a.png": "a1", "art/b.png": "b1" });
  const c2 = commit(root, "c2", T0 + 100, { "art/b.png": "b2" });
  await commitDates(root, c2, ["art"], { runGit });
  calls.length = 0;
  const hit = await commitDates(root, c2, ["art"], { runGit });
  assert.equal(calls.length, 0, "same head: answered from the cache");
  assert.equal(hit.get(pathKey("art/b.png")), ms(T0 + 100));

  const c3 = commit(root, "c3", T0 + 200, { "art/a.png": "a3", "art/n.png": "n" });
  calls.length = 0;
  const next = await commitDates(root, c3, ["art"], { runGit });
  assert.equal(calls.length, 1, "one git process");
  assert.equal(calls[0][0], "log");
  assert.ok(calls[0].includes(`${c2}..${c3}`), "the incremental range old..new");
  assert.deepEqual(obj(next), {
    [pathKey("art/a.png")]: ms(T0 + 200),
    [pathKey("art/b.png")]: ms(T0 + 100),
    [pathKey("art/n.png")]: ms(T0 + 200),
  });

  // The cached head is no ancestor of the new one (history rewritten): one full re-read.
  g(root, ["reset", "-q", "--hard", c2]);
  const c4 = commit(root, "c4", T0 + 400, { "art/z.png": "z" });
  calls.length = 0;
  const rewritten = await commitDates(root, c4, ["art"], { runGit });
  assert.equal(rewritten.has(pathKey("art/n.png")), false, "n is not in this history");
  assert.equal(rewritten.get(pathKey("art/z.png")), ms(T0 + 400));
  assert.equal(rewritten.get(pathKey("art/a.png")), ms(T0));
});

test("git failure → empty answer, nothing cached, file time applies", {
  skip: !hasGit,
}, async () => {
  const root = repo("i3-fail-");
  const head = commit(root, "c1", T0, { "art/a.png": "a1" });
  const broken = () => Promise.reject(Object.assign(new Error("boom"), { code: 128 }));
  const failed = await commitDates(root, head, ["art"], { runGit: broken });
  assert.equal(failed.size, 0);
  assert.equal(gitFailed(failed), true);
  assert.equal(existsSync(join(checkoutsDir(root), COMMIT_DATES_FILE)), false);
  assert.equal(readCommitDates(root, head, ["art"]).size, 0, "no dates: rule 3 (file time)");
  assert.equal(commitDateQuestions(root, { canonicalHead: head, scopeDirs: ["art"] }).length, 1);
  const real = await commitDates(root, head, ["art"], { runGit });
  assert.equal(real.get(pathKey("art/a.png")), ms(T0), "the failure was not cached");
  assert.equal((await commitDates(root, "not-a-commit", ["art"], { runGit })).size, 0);
});

test("read path: no git process on a read; the index refresh queues the job and dates land", {
  skip: !hasGit,
}, async () => {
  clearGitMemo();
  clearBranchMemo();
  const home = repo("i3-read-");
  commit(home, "base", T0, { "art/a.png": "a1", ".gitignore": ".playdreams/\n" });
  const head = commit(home, "more", T0 + 100, { "art/b.png": "b1" });
  const jobs = createGitJobs({ runGit, timeoutMs: 10_000 });
  calls.length = 0;
  refreshIndex(home, { jobs, ctx: CTX, budgetMs: 5000 });
  assert.equal(readCommitDates(home, head, ["art"]).size, 0);
  assert.equal(calls.length, 0, "neither the refresh nor the date read spawns git");
  for (let i = 0; i < 12 && readCommitDates(home, head, ["art"]).size === 0; i++) {
    refreshIndex(home, { jobs, ctx: CTX, budgetMs: 5000 });
    await jobs.idle();
  }
  assert.deepEqual(obj(readCommitDates(home, head, ["art"])), {
    [pathKey("art/a.png")]: ms(T0),
    [pathKey("art/b.png")]: ms(T0 + 100),
  });
  calls.length = 0;
  assert.deepEqual(commitDateQuestions(home, { canonicalHead: head, scopeDirs: ["art"] }), []);
  refreshIndex(home, { jobs, ctx: CTX, budgetMs: 5000 });
  await jobs.idle();
  assert.equal(calls.length, 0, "dates current: nothing asked");
});
