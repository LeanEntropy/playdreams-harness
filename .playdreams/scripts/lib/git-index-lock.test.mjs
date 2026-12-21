import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gitProcessRunning, indexLockLines, indexLockPath } from "./git-index-lock.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function repo({ lock = false, worktree = false } = {}) {
  const root = makeTempDir("git-index-lock-");
  if (worktree) {
    const gitdir = join(root, "real-gitdir");
    mkdirSync(gitdir, { recursive: true });
    writeFileSync(join(root, ".git"), "gitdir: real-gitdir\n");
    if (lock) writeFileSync(join(gitdir, "index.lock"), "");
  } else {
    mkdirSync(join(root, ".git"), { recursive: true });
    if (lock) writeFileSync(join(root, ".git", "index.lock"), "");
  }
  return root;
}

test("no lock, or no repo: nothing to report and no process check", () => {
  let checked = false;
  const running = () => {
    checked = true;
    return false;
  };
  assert.deepEqual(indexLockLines(repo(), { running }), []);
  assert.deepEqual(indexLockLines(makeTempDir("no-git-"), { running }), []);
  assert.equal(checked, false, "the process list is only read when a lock exists");
});

test("a lock with no git running is reported as stale, with its path and the safe fix", () => {
  const root = repo({ lock: true });
  const lines = indexLockLines(root, { running: () => false });
  assert.match(lines[0], /stale git lock/);
  assert.ok(lines[0].includes(join(root, ".git", "index.lock")));
  assert.match(lines.join("\n"), /no git process is running/);
  assert.match(lines.join("\n"), /delete that one file/);
});

test("a lock while git runs is a note, not a stale verdict; unknown says so", () => {
  const root = repo({ lock: true });
  assert.match(indexLockLines(root, { running: () => true })[0], /a git process is running/);
  assert.match(indexLockLines(root, { running: () => null })[0], /could not be checked/);
});

test("a worktree's .git file is followed to its gitdir", () => {
  const root = repo({ lock: true, worktree: true });
  assert.equal(indexLockPath(root), join(root, "real-gitdir", "index.lock"));
  assert.equal(indexLockLines(root, { running: () => false }).length, 2);
});

test("gitProcessRunning reads tasklist on Windows and ps elsewhere; a failure is unknown", () => {
  const win = (out) => () => out;
  assert.equal(gitProcessRunning({ platform: "win32", exec: win('"git.exe","123"') }), true);
  assert.equal(gitProcessRunning({ platform: "win32", exec: win("INFO: No tasks") }), false);
  assert.equal(gitProcessRunning({ platform: "linux", exec: win("bash\n/usr/bin/git\n") }), true);
  assert.equal(gitProcessRunning({ platform: "darwin", exec: win("zsh\ngitk\n") }), false);
  const boom = () => {
    throw new Error("no ps");
  };
  assert.equal(gitProcessRunning({ platform: "linux", exec: boom }), null);
});
