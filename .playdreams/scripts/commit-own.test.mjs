// commit-own — the hunk-safe commit helper, proven against a real throwaway repo.
//
// Each case builds a fresh temp repo, so nothing here touches the harness checkout. The claims under
// test are the ones a shared tree depends on: a foreign hunk in the SAME file stays uncommitted,
// another lane's staged index entry survives, a HEAD that moves mid-flight is retried (nothing is
// lost), and a gitignored path is refused with the -f hint.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { commitOwn } from "./commit-own.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "commit-own.mjs");

function repo() {
  const dir = makeTempDir("commit-own-");
  const git = (...args) =>
    execFileSync("git", args, {
      windowsHide: true,
      cwd: dir,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(dir, "shared.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n");
  writeFileSync(join(dir, "other.txt"), "other\n");
  writeFileSync(join(dir, ".gitignore"), "ignored/\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { dir, git, done: () => rmSync(dir, { recursive: true, force: true }) };
}

// Two lanes edit shared.txt: "mine" changes line 1, "theirs" changes line 8. The patch carries only mine.
function twoHunks(r) {
  writeFileSync(join(r.dir, "shared.txt"), "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n");
  const patch = r.git("diff", "--", "shared.txt");
  writeFileSync(join(r.dir, "shared.txt"), "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\nEIGHT\n");
  const patchFile = join(r.dir, "..", `${Date.now()}-${Math.random()}.patch`);
  writeFileSync(patchFile, patch);
  return patchFile;
}

test("a foreign hunk in the same file stays uncommitted; the working tree is untouched", () => {
  const r = repo();
  try {
    const patchFile = twoHunks(r);
    const res = commitOwn({ repo: r.dir, patch: readFileSync(patchFile, "utf8"), message: "mine" });
    assert.equal(res.ok, true, res.error);
    assert.equal(r.git("show", "HEAD:shared.txt").split("\n")[0], "ONE");
    assert.equal(
      r.git("show", "HEAD:shared.txt").split("\n")[7],
      "eight",
      "foreign hunk committed",
    );
    assert.match(readFileSync(join(r.dir, "shared.txt"), "utf8"), /EIGHT/, "working tree changed");
    assert.equal(r.git("log", "-1", "--format=%s").trim(), "mine");
    // The foreign hunk shows as an UNSTAGED change; nothing is staged (no reverse-staged revert).
    assert.equal(r.git("diff", "--cached", "--name-only").trim(), "");
    assert.match(r.git("diff", "--", "shared.txt"), /\+EIGHT/);
    rmSync(patchFile, { force: true });
  } finally {
    r.done();
  }
});

test("another lane's staged index entry is untouched", () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, "other.txt"), "other lane staged this\n");
    r.git("add", "other.txt");
    const stagedBefore = r.git("ls-files", "-s", "--", "other.txt");
    writeFileSync(join(r.dir, "mine.txt"), "mine\n");
    const res = commitOwn({ repo: r.dir, paths: ["mine.txt"], message: "add mine" });
    assert.equal(res.ok, true, res.error);
    assert.deepEqual(r.git("show", "--name-only", "--format=", "HEAD").trim().split("\n"), [
      "mine.txt",
    ]);
    assert.equal(r.git("ls-files", "-s", "--", "other.txt"), stagedBefore);
    assert.equal(r.git("diff", "--cached", "--name-only").trim(), "other.txt");
  } finally {
    r.done();
  }
});

test("a HEAD that moves between read and update is retried — no commit is lost", () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, "mine.txt"), "mine\n");
    let raced = 0;
    const res = commitOwn({
      repo: r.dir,
      paths: ["mine.txt"],
      message: "mine",
      beforeUpdate: () => {
        if (raced++) return;
        // Another lane lands a commit on the branch mid-flight.
        r.git("commit", "-q", "--allow-empty", "-m", "theirs");
      },
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.attempts, 2);
    assert.equal(r.git("log", "--format=%s").trim().split("\n").join(","), "mine,theirs,base");
  } finally {
    r.done();
  }
});

test("a HEAD that keeps moving aborts after one retry and lands nothing", () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, "mine.txt"), "mine\n");
    const res = commitOwn({
      repo: r.dir,
      paths: ["mine.txt"],
      message: "mine",
      beforeUpdate: () => r.git("commit", "-q", "--allow-empty", "-m", "theirs"),
    });
    assert.equal(res.ok, false);
    assert.match(res.error, /HEAD moved/);
    assert.equal(r.git("log", "--format=%s").trim().split("\n").join(","), "theirs,theirs,base");
  } finally {
    r.done();
  }
});

test("a gitignored path is refused with the -f hint; --force commits it", () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, "mine.txt"), "mine\n");
    const p = join("ignored", "x.txt");
    mkdirSync(join(r.dir, "ignored"));
    writeFileSync(join(r.dir, p), "x\n");
    const head = r.git("rev-parse", "HEAD");
    const res = commitOwn({ repo: r.dir, paths: ["mine.txt", p], message: "m" });
    assert.equal(res.ok, false);
    assert.match(res.error, /gitignored/);
    assert.match(res.error, /-f/);
    assert.equal(r.git("rev-parse", "HEAD"), head, "a refused commit lands nothing");
    const forced = commitOwn({ repo: r.dir, paths: [p], message: "forced", force: true });
    assert.equal(forced.ok, true, forced.error);
  } finally {
    r.done();
  }
});

// The index sync re-reads and writes under git's own index.lock. A lane that stages the SAME path
// between our read and our write is refused by git (lock held) instead of being silently overwritten;
// once we release, its retry lands and its blob is what the index holds.
test("a same-path stage racing the index sync is never overwritten", () => {
  const r = repo();
  try {
    const patchFile = twoHunks(r);
    let raced = null;
    const res = commitOwn({
      repo: r.dir,
      patch: readFileSync(patchFile, "utf8"),
      message: "mine",
      onIndexLocked: () => {
        try {
          r.git("add", "shared.txt"); // the other lane stages its (both-hunk) shared.txt now
          raced = "landed";
        } catch (e) {
          raced = String(e.stderr || e.message);
        }
      },
    });
    assert.equal(res.ok, true, res.error);
    assert.match(raced, /index\.lock/, "the other lane must be held off by the index lock");
    r.git("add", "shared.txt"); // its retry after we release
    const theirs = r.git("hash-object", "shared.txt").trim();
    assert.equal(r.git("ls-files", "-s", "--", "shared.txt").split(/\s+/)[1], theirs);
    rmSync(patchFile, { force: true });
  } finally {
    r.done();
  }
});

test("a stage that landed before the sync took the lock survives (entry != old HEAD blob)", () => {
  const r = repo();
  try {
    const patchFile = twoHunks(r);
    const res = commitOwn({
      repo: r.dir,
      patch: readFileSync(patchFile, "utf8"),
      message: "mine",
      beforeUpdate: () => r.git("add", "shared.txt"),
    });
    assert.equal(res.ok, true, res.error);
    const theirs = r.git("hash-object", "shared.txt").trim();
    assert.equal(r.git("ls-files", "-s", "--", "shared.txt").split(/\s+/)[1], theirs);
    rmSync(patchFile, { force: true });
  } finally {
    r.done();
  }
});

test("an index.lock held by someone else skips the sync with a warning; the commit stands", () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, "other.txt"), "changed\n");
    const lock = join(r.dir, ".git", "index.lock");
    writeFileSync(lock, "someone-else");
    const res = commitOwn({ repo: r.dir, paths: ["other.txt"], message: "m" });
    assert.equal(res.ok, true, res.error);
    assert.match(res.warning, /locked/);
    assert.equal(readFileSync(lock, "utf8"), "someone-else", "a foreign lock is never touched");
    rmSync(lock);
    assert.equal(r.git("log", "-1", "--format=%s").trim(), "m");
  } finally {
    r.done();
  }
});

test("CLI: --paths commits, prints the new SHA, exit 0; a missing message exits 1", () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, "mine.txt"), "mine\n");
    const ok = spawnSync(process.execPath, [CLI, "--paths", "mine.txt", "-m", "cli"], {
      windowsHide: true,
      cwd: r.dir,
      encoding: "utf8",
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), r.git("rev-parse", "HEAD").trim());
    const bad = spawnSync(process.execPath, [CLI, "--paths", "mine.txt"], {
      windowsHide: true,
      cwd: r.dir,
      encoding: "utf8",
    });
    assert.equal(bad.status, 1);
  } finally {
    r.done();
  }
});
