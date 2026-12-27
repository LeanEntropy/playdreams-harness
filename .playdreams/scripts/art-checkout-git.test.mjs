// The one real-git file for art-checkout-git.mjs: temp repositories with real linked worktrees.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  aheadSubject,
  canonicalChanges,
  clearGitMemo,
  commitGraph,
  commitTree,
  gitIds,
  ignoredIn,
} from "./art-checkout-git.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const env = spawnEnvForTests();
const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env,
  }).trim();
const tryG = (cwd, ...args) => {
  try {
    return g(cwd, ...args);
  } catch {
    return "";
  }
};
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
const CTX = { gameDir: ".", gameDirMode: "unset", devRepo: false };

let hasGit = true;
try {
  execFileSync("git", ["--version"], { windowsHide: true, stdio: "ignore" });
} catch {
  hasGit = false;
}

function repo(prefix) {
  const base = makeTempDir(prefix);
  const root = join(base, "main");
  mkdirSync(root);
  g(root, "init", "-q", "-b", "main");
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
  ])
    g(root, "config", k, v);
  return { base, root: realpathSync.native(root) };
}
const put = (root, rel, text) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const commit = (root, msg, files = {}) => {
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  g(root, "add", "-A");
  g(root, "commit", "-q", "--allow-empty", "-m", msg);
  return g(root, "rev-parse", "HEAD");
};

test("commitGraph equals git merge-base --all and rev-list for linear, merged, criss-cross, unrelated", {
  skip: !hasGit,
}, async () => {
  clearGitMemo();
  const { root } = repo("art-git-graph-");
  const r0 = commit(root, "r0");
  const r1 = commit(root, "r1");
  g(root, "checkout", "-q", "-b", "feat");
  const f1 = commit(root, "f1");
  g(root, "checkout", "-q", "main");
  commit(root, "r2");
  g(root, "merge", "-q", "--no-edit", "feat");
  const M = g(root, "rev-parse", "HEAD");
  g(root, "checkout", "-q", "-b", "ahead");
  const a1 = commit(root, "a1");
  g(root, "checkout", "-q", "feat");
  const f2 = commit(root, "f2");
  // criss-cross: x and y from r0, each merges the other's first commit
  g(root, "checkout", "-q", "-b", "x", r0);
  const x1 = commit(root, "x1");
  g(root, "checkout", "-q", "-b", "y", r0);
  const y1 = commit(root, "y1");
  g(root, "merge", "-q", "--no-edit", x1);
  const y2 = g(root, "rev-parse", "HEAD");
  g(root, "checkout", "-q", "x");
  g(root, "merge", "-q", "--no-edit", y1);
  const x2 = g(root, "rev-parse", "HEAD");
  g(root, "checkout", "-q", "--orphan", "lone");
  const o1 = commit(root, "o1");
  g(root, "checkout", "-q", "main");

  const expectBases = (c, h) =>
    tryG(root, "merge-base", "--all", c, h).split(/\s+/).filter(Boolean).sort();
  const expectAfter = (c, bases) =>
    bases.length
      ? g(root, "rev-list", c, ...bases.map((b) => `^${b}`))
          .split(/\s+/)
          .filter(Boolean)
          .sort()
      : [];
  const check = async (canonical, heads) => {
    const graph = await commitGraph(root, canonical, heads, { runGit });
    for (const h of heads) {
      const bases = expectBases(canonical, h);
      assert.deepEqual(graph.get(h).bases, bases, `bases of ${h.slice(0, 7)}`);
      assert.deepEqual(
        [...graph.get(h).after].sort(),
        expectAfter(canonical, bases),
        `after of ${h.slice(0, 7)}`,
      );
    }
    return graph;
  };
  const related = await check(M, [M, r1, a1, f2]); // octopus-restricted walk
  assert.deepEqual(related.get(f2).bases, [f1], "merged: the base is the merged commit");
  const withLone = await check(M, [r1, a1, f2, o1]); // no common ancestor: full walk
  assert.deepEqual(withLone.get(o1).bases, []);
  const cc = await check(x2, [y2, r0]);
  assert.equal(cc.get(y2).bases.length, 2, "criss-cross has two merge-bases");
});

test("commitTree is filtered to scope and never re-run for a cached commit", {
  skip: !hasGit,
}, async () => {
  clearGitMemo();
  const { root } = repo("art-git-tree-");
  const c = commit(root, "c", {
    "art/x.png": "x",
    "src/main.gd": "pass",
    "node_modules/pkg/y.png": "y",
    ".playdreams/var/z.png": "z",
  });
  const n0 = calls.length;
  const tree = await commitTree(root, c, CTX, { runGit });
  assert.deepEqual([...tree.keys()], ["art/x.png"]);
  assert.equal(tree.get("art/x.png"), g(root, "rev-parse", `${c}:art/x.png`));
  await commitTree(root, c, CTX, { runGit });
  clearGitMemo();
  assert.equal((await commitTree(root, c, CTX, { runGit })).size, 1);
  assert.equal(calls.length - n0, 1, "one ls-tree for the commit, ever");
});

test("gitIds equals the tree id for a CRLF-checked-out SVG and a clean-filtered file", {
  skip: !hasGit,
}, async () => {
  clearGitMemo();
  const { root } = repo("art-git-ids-");
  g(root, "config", "core.autocrlf", "true");
  g(root, "config", "filter.up.clean", "tr a-z A-Z");
  g(root, "config", "filter.up.smudge", "cat");
  put(root, ".gitattributes", "*.webp filter=up\n");
  const c = commit(root, "c", { "art/a.svg": "<svg>\n<g/>\n</svg>\n", "art/f.webp": "abc\n" });
  rmSync(join(root, "art", "a.svg"));
  g(root, "checkout", "--", "art/a.svg"); // re-checked-out with CRLF
  const raw = g(root, "hash-object", "--no-filters", "art/a.svg");
  const inTree = g(root, "rev-parse", `${c}:art/a.svg`);
  assert.notEqual(raw, inTree, "the working bytes really differ from the blob");
  const checkout = { id: "w-main", root };
  const ids = await gitIds(checkout, ["art/a.svg", "art/f.webp", "art/missing.png"], {
    runGit,
    home: root,
  });
  assert.equal(ids.get("art/a.svg"), inTree);
  assert.equal(ids.get("art/f.webp"), g(root, "rev-parse", `${c}:art/f.webp`));
  assert.equal(ids.has("art/missing.png"), false);
  const n0 = calls.length;
  await gitIds(checkout, ["art/a.svg"], { runGit, home: root });
  assert.equal(calls.length, n0, "cached by size+mtime");
});

test("canonicalChanges records squash merges and deletions; the key moves with an older base", {
  skip: !hasGit,
}, async () => {
  clearGitMemo();
  const { base, root } = repo("art-git-changes-");
  const b0 = commit(root, "b0", { "art/old.png": "o1" });
  const b1 = commit(root, "b1", { "art/old.png": "o2", "art/s.png": "s1", "art/d.png": "d1" });
  const wt = join(base, "wt");
  g(root, "worktree", "add", "-q", wt, "-b", "w");
  const h = commit(wt, "w work", { "art/s.png": "s2" });
  g(root, "merge", "-q", "--squash", "w");
  g(root, "commit", "-q", "-m", "squash w");
  g(root, "rm", "-q", "art/d.png");
  const head = commit(root, "drop d");
  const n0 = calls.length;
  const ch = await canonicalChanges(root, b1, head, ["art"], { runGit });
  assert.ok(ch.get("art/s.png").some((x) => x.gitId === g(root, "rev-parse", `${h}:art/s.png`)));
  assert.deepEqual(
    ch.get("art/d.png").map((x) => x.gitId),
    [null],
  );
  assert.equal(ch.has("art/old.png"), false);
  await canonicalChanges(root, b1, head, ["art"], { runGit });
  assert.equal(calls.length - n0, 1, "same key → cached");
  // An older checkout appears (HEAD unchanged): the oldest base moves, so the key does.
  const older = await canonicalChanges(root, b0, head, ["art"], { runGit });
  assert.equal(calls.length - n0, 2);
  assert.ok(older.has("art/old.png"));
  assert.equal(await aheadSubject(root, b1, h), "w work", "the default runner");
  assert.equal(await aheadSubject(root, h, h, { runGit }), null);
});

test("ignoredIn follows an uncommitted un-ignore and a force-add", { skip: !hasGit }, async () => {
  clearGitMemo();
  const { base, root } = repo("art-git-ignore-");
  commit(root, "c", { ".gitignore": "*.tmp.png\n", "art/keep.png": "k" });
  const wt = join(base, "wt");
  g(root, "worktree", "add", "-q", wt, "-b", "w");
  const checkout = { id: "w-abc", root: realpathSync.native(wt) };
  put(wt, "art/a.tmp.png", "a");
  put(wt, "art/b.tmp.png", "b");
  const rels = ["art/a.tmp.png", "art/b.tmp.png"];
  assert.deepEqual([...(await ignoredIn(checkout, rels, { runGit, home: root }))].sort(), rels);
  put(wt, ".gitignore", "# nothing ignored any more\n");
  assert.equal((await ignoredIn(checkout, rels, { runGit, home: root })).size, 0, "un-ignore seen");
  put(wt, ".gitignore", "*.tmp.png\n");
  g(wt, "add", "-f", "art/b.tmp.png");
  assert.deepEqual(
    [...(await ignoredIn(checkout, rels, { runGit, home: root }))],
    ["art/a.tmp.png"],
  );
});
