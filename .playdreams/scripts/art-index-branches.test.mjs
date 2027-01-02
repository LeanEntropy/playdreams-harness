// Branch versions in the project index (plan 2026-11-20 §4.3, task I2): the pure fold over the
// testkit world, then the read path against a real repository (git runs only in the job queue).
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { clearBranchMemo } from "./art-branch-scan.mjs";
import { clearGitMemo } from "./art-checkout-git.mjs";
import { foldIndexDetailed } from "./art-index.mjs";
import { branchIdOf } from "./art-index-branches.mjs";
import { createGitJobs } from "./art-index-jobs.mjs";
import { loadIndex, refreshIndex } from "./art-index-refresh.mjs";
import { pathKey } from "./art-registry.mjs";
import { CTX, G, MAIN, S, world, wt } from "./lib/art-index-testkit.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const REF = "refs/heads/feat";
const branch = (paths, ref = REF, tip = "c-tip") => ({
  ref,
  tip,
  paths: new Map(Object.entries(paths).map(([rel, v]) => [pathKey(rel), v])),
});
const fold = (input, list) => foldIndexDetailed({ ...input, branches: { list } });

test("a branch-only version appears with branchOnly: true and counts In Progress", () => {
  const input = world({ canon: { "art/a.png": ["a1"] }, linked: [] });
  const { index } = fold(input, [
    branch({
      "art/a.png": { kind: "modified", gitId: G("a2"), changedAt: 5000 },
      "art/n.png": { kind: "added", gitId: G("n1"), changedAt: 7000 },
      "art/gone.png": { kind: "deleted", gitId: null, changedAt: 6000 },
    }),
  ]);
  const id = branchIdOf(REF);
  assert.match(id, /^b-[0-9a-f]{12}$/);
  const a = index.assets[pathKey("art/a.png")];
  assert.equal(a.current.sha256, S("a1"));
  assert.equal(a.default, S("a1"), "the primary tree's bytes stay the default");
  assert.deepEqual(a.versions, [
    {
      sha256: null,
      kind: "modified",
      committed: true,
      rev: null,
      bytes: null,
      oldestMtimeMs: 5000,
      checkouts: [],
      branchOnly: true,
      gitId: G("a2"),
      branches: [id],
      changedAt: 5000,
    },
  ]);
  const n = index.assets[pathKey("art/n.png")];
  assert.equal(n.current, null);
  assert.equal(n.default, null, "no bytes on disk: no default");
  assert.equal(n.versions[0].kind, "added");
  assert.equal(
    index.assets[pathKey("art/gone.png")],
    undefined,
    "a deletion of what canonical never had is nothing",
  );
  assert.deepEqual(index.counts, { inProgress: 2, multiVersion: 1 });
  assert.deepEqual(Object.keys(index.assets), Object.keys(index.assets).sort(), "sorted keys");
});

test("the same content in a worktree is one version with both holders", () => {
  const w1 = wt(1, "c-w1");
  const input = world({
    canon: { "art/p.png": ["v1"] },
    linked: [
      {
        co: w1,
        files: { "art/p.png": ["v2"] },
        head: { "art/p.png": "v1" },
        base: "c-b",
        baseTree: { "art/p.png": "v1" },
      },
    ],
  });
  const plain = foldIndexDetailed(input).index;
  assert.equal(plain.assets[pathKey("art/p.png")].versions.length, 1);
  const other = "refs/heads/other";
  const { index } = fold(input, [
    branch({ "art/p.png": { kind: "modified", gitId: G("v2"), changedAt: 9000 } }),
    branch({ "art/p.png": { kind: "modified", gitId: G("v2"), changedAt: 8000 } }, other, "c-t2"),
  ]);
  const p = index.assets[pathKey("art/p.png")];
  assert.equal(p.versions.length, 1);
  const [v] = p.versions;
  assert.equal(v.sha256, S("v2"));
  assert.deepEqual(v.checkouts, [w1.id]);
  assert.deepEqual(v.branches, [branchIdOf(REF), branchIdOf(other)].sort());
  assert.equal(v.gitId, G("v2"));
  assert.equal(v.branchOnly, undefined, "it has a file on disk");
  assert.deepEqual(index.counts, plain.counts);
});

test("canonical content on a branch is not a version; an unknown canonical tree is asked for", () => {
  const input = world({ canon: { "art/a.png": ["a1"] }, linked: [] });
  const same = { "art/a.png": { kind: "modified", gitId: G("a1"), changedAt: 1 } };
  const r1 = fold(input, [branch(same)]);
  assert.deepEqual(r1.index.assets, {});
  assert.deepEqual(r1.index.counts, { inProgress: 0, multiVersion: 0 });
  input.gitFacts.trees = new Map();
  const changed = { "art/a.png": { kind: "modified", gitId: G("a9"), changedAt: 1 } };
  const r2 = fold(input, [branch(changed)]);
  assert.deepEqual(r2.index.assets, {}, "nothing folded before the canonical tree is known");
  assert.ok(r2.needs.trees.includes(MAIN.head));
  assert.deepEqual(r2.needs.branches, { canonicalHead: MAIN.head, scopeDirs: ["art"] });
});

// ---- the read path, real git ------------------------------------------------------------------

const env = spawnEnvForTests();
let hasGit = true;
try {
  execFileSync("git", ["--version"], { windowsHide: true, stdio: "ignore" });
} catch {
  hasGit = false;
}
const g = (cwd, args, extraEnv = {}) =>
  execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...env, ...extraEnv },
  }).trim();
const calls = [];
const runGit = (args, { cwd, input, signal } = {}) =>
  new Promise((resolve, reject) => {
    calls.push(args.join(" "));
    const child = execFile(
      "git",
      args,
      { windowsHide: true, cwd, env, signal, encoding: "utf8", maxBuffer: 64 << 20 },
      (e, out) => (e ? reject(e) : resolve(out)),
    );
    child.stdin.on("error", () => {}); // EPIPE: a git that exits without reading its input
    child.stdin.end(input ?? "");
  });
const T0 = 1_790_000_000;
const commit = (root, msg, at, files) => {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  g(root, ["add", "-A"]);
  const when = `${at} +0000`;
  g(root, ["commit", "-q", "-m", msg], { GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when });
  return g(root, ["rev-parse", "HEAD"]);
};

async function settle(root, jobs, max = 12) {
  for (let i = 0; i < max; i++) {
    refreshIndex(root, { jobs, ctx: CTX, budgetMs: 5000 });
    await jobs.idle();
  }
  return refreshIndex(root, { jobs, ctx: CTX, budgetMs: 5000 });
}

test("read path: no git on a read, branch versions land, rev moves only when a tip moves", {
  skip: !hasGit,
}, async () => {
  clearGitMemo();
  clearBranchMemo();
  const root = join(makeTempDir("i2-branches-"), "main");
  mkdirSync(root);
  g(root, ["init", "-q", "-b", "main"]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
  ])
    g(root, ["config", k, v]);
  const home = realpathSync.native(root);
  commit(home, "base", T0, { "art/a.png": "a1", ".gitignore": ".playdreams/\n" });
  g(home, ["checkout", "-q", "-b", "feat"]);
  commit(home, "feat work", T0 + 100, { "art/a.png": "a2", "art/n.png": "n1" });
  g(home, ["checkout", "-q", "main"]);
  const jobs = createGitJobs({ runGit, timeoutMs: 10_000 });

  calls.length = 0;
  refreshIndex(home, { jobs, ctx: CTX, budgetMs: 5000 });
  assert.equal(calls.length, 0, "the read itself spawns no git process");
  const r1 = await settle(home, jobs);
  const idx = loadIndex(home);
  const a = idx.assets[pathKey("art/a.png")];
  const n = idx.assets[pathKey("art/n.png")];
  assert.ok(a && n, "both branch paths are in the index");
  assert.deepEqual(
    [a.versions[0].branchOnly, a.versions[0].kind, a.versions[0].branches],
    [true, "modified", [branchIdOf("refs/heads/feat")]],
  );
  assert.equal(a.versions[0].changedAt, (T0 + 100) * 1000);
  assert.equal(n.versions[0].kind, "added");
  assert.equal(r1.counts.inProgress, 2);

  calls.length = 0;
  const r2 = refreshIndex(home, { jobs, ctx: CTX });
  await jobs.idle();
  const r3 = refreshIndex(home, { jobs, ctx: CTX });
  await jobs.idle();
  assert.equal(calls.length, 0, "zero processes when no tip moved");
  assert.deepEqual([r2.rev, r3.rev], [r1.rev, r1.rev]);

  g(home, ["branch", "-q", "other", "main"]); // a new ref with nothing on it: no new version
  await settle(home, jobs);
  assert.equal(loadIndex(home).rev, r1.rev, "a ref that adds no version leaves the rev alone");

  g(home, ["checkout", "-q", "feat"]);
  commit(home, "more", T0 + 200, { "art/a.png": "a3" });
  g(home, ["checkout", "-q", "main"]);
  calls.length = 0;
  const r4 = await settle(home, jobs);
  assert.ok(calls.length > 0, "a moved tip is asked about");
  assert.equal(r4.rev, r1.rev + 1, "the tip moved: rev moves once (no blink while asking)");
  const a2 = loadIndex(home).assets[pathKey("art/a.png")].versions[0];
  assert.equal(a2.changedAt, (T0 + 200) * 1000);
});
