// clean-baseline — real-git temp repos: the baseline runs in a disposable checkout pinned to a
// commit, leaves another lane's uncommitted files (and the shared stash) untouched, reports the
// clean commit's result, and turns a checkout that vanishes mid-run into `unverifiable`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runBaseline } from "./clean-baseline.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

function repo() {
  const root = join(makeTempDir("cbl-"), "main");
  mkdirSync(root);
  g(root, "init", "-q", "-b", "main");
  g(root, "config", "user.email", "t@example.com");
  g(root, "config", "user.name", "T");
  g(root, "config", "commit.gpgsign", "false");
  g(root, "config", "core.autocrlf", "false");
  writeFileSync(join(root, "a.txt"), "committed\n");
  g(root, "add", "a.txt");
  g(root, "commit", "-q", "-m", "one");
  return root;
}

const node = (src) => ({ cmd: process.execPath, args: ["-e", src] });
const worktrees = (root) =>
  g(root, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "));

test("another lane's uncommitted files stay untouched; the clean commit's result is reported", () => {
  const root = repo();
  writeFileSync(join(root, "a.txt"), "OTHER LANE EDIT\n");
  writeFileSync(join(root, "other-lane.txt"), "untracked work\n");
  const res = runBaseline({
    root,
    ...node(
      "const fs=require('fs');" +
        "const clean=fs.readFileSync('a.txt','utf8')==='committed\\n'&&!fs.existsSync('other-lane.txt');" +
        "console.log(clean?'CLEAN':'DIRTY');process.exit(clean?0:1)",
    ),
  });
  assert.equal(res.status, "pass", res.why ?? res.stdout);
  assert.match(res.stdout, /CLEAN/);
  assert.equal(res.commit, g(root, "rev-parse", "HEAD"));
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "OTHER LANE EDIT\n");
  assert.equal(readFileSync(join(root, "other-lane.txt"), "utf8"), "untracked work\n");
  assert.equal(g(root, "stash", "list"), "", "the shared stash is never used");
  assert.ok(!existsSync(res.checkout), "the disposable checkout is removed");
  assert.equal(worktrees(root).length, 1, "no worktree registration is left behind");
});

test("pinned to the feature's start commit, not HEAD", () => {
  const root = repo();
  const start = g(root, "rev-parse", "HEAD");
  writeFileSync(join(root, "a.txt"), "later\n");
  g(root, "commit", "-q", "-am", "two");
  const res = runBaseline({
    root,
    commit: start,
    ...node("process.exit(require('fs').readFileSync('a.txt','utf8')==='committed\\n'?0:1)"),
  });
  assert.equal(res.status, "pass", res.why);
  assert.equal(res.commit, start);
});

test("a failing suite is `fail` with its exit code and output (the baseline failing set)", () => {
  const root = repo();
  const res = runBaseline({ root, ...node("console.log('FAILED: test_x');process.exit(3)") });
  assert.equal(res.status, "fail");
  assert.equal(res.exitCode, 3);
  assert.match(res.stdout, /FAILED: test_x/);
  assert.ok(!existsSync(res.checkout));
});

test("the checkout vanishing mid-run is unverifiable — never a pass, never re-run in the tree", () => {
  const root = repo();
  const res = runBaseline({
    root,
    ...node(
      "const d=process.cwd();process.chdir(require('path').parse(d).root);" +
        "require('fs').rmSync(d,{recursive:true,force:true});process.exit(0)",
    ),
  });
  assert.equal(res.status, "unverifiable");
  assert.equal(res.ok, false);
  assert.match(res.why, /vanished mid-run/);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "committed\n");
  assert.equal(worktrees(root).length, 1, "the vanished registration is pruned");
});

test("an unknown commit or a vanished root is unverifiable", () => {
  const root = repo();
  assert.equal(runBaseline({ root, commit: "nope", ...node("") }).status, "unverifiable");
  const gone = runBaseline({ root: join(root, "missing"), ...node("") });
  assert.equal(gone.status, "unverifiable");
  assert.match(gone.why, /vanished/);
});

test("runs in the caller's subdirectory of the clean checkout", () => {
  const root = repo();
  mkdirSync(join(root, "game"));
  writeFileSync(join(root, "game", "g.txt"), "g\n");
  g(root, "add", "game/g.txt");
  g(root, "commit", "-q", "-m", "game");
  const res = runBaseline({
    root: join(root, "game"),
    ...node("process.exit(require('fs').existsSync('g.txt')?0:1)"),
  });
  assert.equal(res.status, "pass", res.why);
});

// Git for Windows' `worktree remove --force` deletes THROUGH a junction (probed on 2.45.2): a link
// left in the disposable checkout (a cache copy fallback, a package manager, the command itself)
// would erase whatever it points at — the main checkout's data included.
test("disposal never deletes through a junction or symlink left in the checkout", () => {
  const root = repo();
  const data = join(root, "main-data");
  mkdirSync(data);
  writeFileSync(join(data, "keep.txt"), "main checkout data\n");
  const res = runBaseline({
    root,
    ...node(
      `const fs=require('fs');fs.mkdirSync('.godot');` +
        `fs.symlinkSync(${JSON.stringify(data)},'.godot/junc','junction');` +
        `fs.symlinkSync(${JSON.stringify(data)},'link','junction')`,
    ),
  });
  assert.equal(res.status, "pass", res.why);
  assert.ok(existsSync(join(data, "keep.txt")), "the linked main-checkout data survives");
  assert.ok(!existsSync(res.checkout), "the checkout is still removed");
  assert.equal(worktrees(root).length, 1);
});
