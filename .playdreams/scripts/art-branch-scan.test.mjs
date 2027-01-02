// The one real-git file for art-branch-scan.mjs (plan 2026-11-20 §4.3, task I1): temp repositories
// with real branches and a real linked worktree.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  branchChanges,
  clearBranchMemo,
  listBranchTips,
  MAX_BRANCHES,
} from "./art-branch-scan.mjs";
import { gitFailed } from "./art-checkout-git-io.mjs";
import { pathKey } from "./art-registry.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const env = spawnEnvForTests();
const g = (cwd, args, extraEnv = {}, input) =>
  execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    input,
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
  return { base, root: realpathSync.native(root) };
}
// commit(root, msg, at seconds, { rel: text | null (delete) })
const commit = (root, msg, at, files = {}) => {
  for (const [rel, text] of Object.entries(files)) {
    if (text === null) g(root, ["rm", "-q", rel]);
    else {
      mkdirSync(join(root, rel, ".."), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
  }
  g(root, ["add", "-A"]);
  const when = `${at} +0000`;
  g(root, ["commit", "-q", "--allow-empty", "-m", msg], {
    GIT_COMMITTER_DATE: when,
    GIT_AUTHOR_DATE: when,
  });
  return g(root, ["rev-parse", "HEAD"]);
};
const T0 = 1_790_000_000;

/** main with art; feat (unmerged) adds, modifies and deletes art; merged, lagging and wt branches. */
function fixture() {
  const { base, root } = repo("i1-branch-");
  commit(root, "base", T0, { "art/a.png": "a", "art/b.png": "b", "docs/x.md": "x" });
  const lagTip = g(root, ["rev-parse", "HEAD"]);
  g(root, ["branch", "lags"]); // only lags main once main moves on
  g(root, ["checkout", "-q", "-b", "feat"]);
  commit(root, "add c", T0 + 100, { "art/c.png": "c" });
  commit(root, "modify a, delete b", T0 + 200, { "art/a.png": "a2", "art/b.png": null });
  const featTip = commit(root, "unrelated", T0 + 300, { "docs/x.md": "x2" });
  g(root, ["checkout", "-q", "main"]);
  g(root, ["checkout", "-q", "-b", "done"]);
  commit(root, "merged work", T0 + 400, { "art/d.png": "d" });
  g(root, ["checkout", "-q", "main"]);
  g(root, ["merge", "-q", "--no-ff", "--no-edit", "done"], {
    GIT_COMMITTER_DATE: `${T0 + 500} +0000`,
  });
  const head = g(root, ["rev-parse", "HEAD"]);
  const wt = join(base, "wt");
  g(root, ["worktree", "add", "-q", wt, "-b", "wtb"]);
  commit(wt, "wt work", T0 + 600, { "art/w.png": "w" });
  return { root, head, featTip, lagTip };
}

test("listBranchTips skips worktree, merged and lagging branches; dates in ms", {
  skip: !hasGit,
}, async () => {
  clearBranchMemo();
  const { root, head, featTip } = fixture();
  const tips = await listBranchTips(root, { runGit, canonicalHead: head });
  assert.deepEqual(
    tips.map((t) => t.ref),
    ["refs/heads/feat"],
    "wtb has a worktree, done is merged, lags and main are ancestors of main",
  );
  assert.equal(tips[0].tip, featTip);
  assert.equal(tips[0].committedAt, (T0 + 300) * 1000);
});

test("branchChanges reports added, modified and deleted art dated by the last touching commit", {
  skip: !hasGit,
}, async () => {
  clearBranchMemo();
  const { root, head, featTip, lagTip } = fixture();
  const base = g(root, ["merge-base", head, featTip]);
  const changes = await branchChanges(root, base, featTip, ["art"], { runGit });
  const blob = (rel) => g(root, ["rev-parse", `${featTip}:${rel}`]);
  assert.deepEqual(Object.fromEntries(changes), {
    [pathKey("art/c.png")]: {
      kind: "added",
      gitId: blob("art/c.png"),
      changedAt: (T0 + 100) * 1000,
      rel: "art/c.png",
    },
    [pathKey("art/a.png")]: {
      kind: "modified",
      gitId: blob("art/a.png"),
      changedAt: (T0 + 200) * 1000,
      rel: "art/a.png",
    },
    [pathKey("art/b.png")]: {
      kind: "deleted",
      gitId: null,
      changedAt: (T0 + 200) * 1000,
      rel: "art/b.png",
    },
  });
  // a branch that only lags main: its tip is the merge-base, nothing changed on it
  const lag = await branchChanges(root, lagTip, lagTip, ["art"], { runGit });
  assert.equal(lag.size, 0);
  assert.equal(gitFailed(lag), false);
});

test("branchChanges keeps the real-case path from git beside its pathKey", {
  skip: !hasGit,
}, async () => {
  clearBranchMemo();
  const { root } = repo("i1-case-");
  const base = commit(root, "base", T0, { "art/a.png": "a" });
  const tip = commit(root, "hero", T0 + 100, { "Sprites/Hero.PNG": "h" });
  const changes = await branchChanges(root, base, tip, ["Sprites", "art"], { runGit });
  assert.deepEqual([...changes.keys()], [pathKey("Sprites/Hero.PNG")]);
  assert.equal(changes.get(pathKey("Sprites/Hero.PNG")).rel, "Sprites/Hero.PNG");
  clearBranchMemo();
  const disk = await branchChanges(root, base, tip, ["Sprites", "art"], { runGit });
  assert.equal(
    disk.get(pathKey("Sprites/Hero.PNG")).rel,
    "Sprites/Hero.PNG",
    "the disk cache keeps it",
  );
});

test("branchChanges is cached by (base, tip): a hit runs zero git processes, memo or disk", {
  skip: !hasGit,
}, async () => {
  clearBranchMemo();
  const { root, head, featTip } = fixture();
  const base = g(root, ["merge-base", head, featTip]);
  const first = await branchChanges(root, base, featTip, ["art"], { runGit });
  assert.equal(first.size, 3);
  calls.length = 0;
  const memoHit = await branchChanges(root, base, featTip, ["art"], { runGit });
  clearBranchMemo();
  const diskHit = await branchChanges(root, base, featTip, ["art"], { runGit });
  assert.equal(calls.length, 0, "no git process on a cache hit");
  assert.deepEqual(Object.fromEntries(memoHit), Object.fromEntries(first));
  assert.deepEqual(Object.fromEntries(diskHit), Object.fromEntries(first));
});

test(`the ${MAX_BRANCHES} cap keeps the most recently committed branches`, {
  skip: !hasGit,
}, async () => {
  clearBranchMemo();
  const { root } = repo("i1-cap-");
  const head = commit(root, "base", T0);
  const n = MAX_BRANCHES + 5;
  let stream = "";
  for (let i = 0; i < n; i++)
    stream += `commit refs/heads/b${i}\ncommitter T <t@example.com> ${T0 + 10 + i} +0000\ndata 1\nx\nfrom ${head}\n\n`;
  g(root, ["fast-import", "--quiet"], {}, stream);
  const tips = await listBranchTips(root, { runGit, canonicalHead: head });
  assert.equal(MAX_BRANCHES, 200);
  assert.equal(tips.length, MAX_BRANCHES);
  assert.equal(tips[0].ref, `refs/heads/b${n - 1}`, "newest first");
  assert.ok(
    !tips.some((t) => ["refs/heads/b0", "refs/heads/b4"].includes(t.ref)),
    "oldest dropped",
  );
  assert.equal(tips.at(-1).ref, "refs/heads/b5");
});

test("git failure → empty answer, never cached", { skip: !hasGit }, async () => {
  clearBranchMemo();
  const { root, head, featTip } = fixture();
  const base = g(root, ["merge-base", head, featTip]);
  const broken = () => Promise.reject(Object.assign(new Error("boom"), { code: 128 }));
  const tips = await listBranchTips(root, { runGit: broken, canonicalHead: head });
  assert.deepEqual(tips, []);
  assert.equal(gitFailed(tips), true);
  const ch = await branchChanges(root, base, featTip, ["art"], { runGit: broken });
  assert.equal(ch.size, 0);
  assert.equal(gitFailed(ch), true);
  const real = await branchChanges(root, base, featTip, ["art"], { runGit });
  assert.equal(real.size, 3, "the failure was not cached");
  const bad = await branchChanges(root, "not-a-commit", featTip, ["art"], { runGit });
  assert.equal(bad.size, 0);
});
