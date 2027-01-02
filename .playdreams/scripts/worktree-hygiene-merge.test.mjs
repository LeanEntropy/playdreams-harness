// worktree-hygiene `merge` (lib/lane-merge.mjs) — real-git temp repos: a finished lane merges,
// verifies, syncs its gitignored contract files back and is removed with its branch; a lane whose
// worktree vanished (before or mid-run) still merges and is pruned; every refusal keeps the lane.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { mergeLane } from "./lib/lane-merge.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { warmWorktree } from "./warm-worktree.mjs";

const quiet = { log() {}, error() {} };
const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const put = (p, text) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};

function repo() {
  const base = makeTempDir("wtm-");
  const root = join(base, "main");
  mkdirSync(root);
  g(root, "init", "-q", "-b", "main");
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
  ])
    g(root, "config", k, v);
  put(join(root, ".gitignore"), "**/.playdreams/var/state/\n");
  put(join(root, "a.txt"), "one\n");
  g(root, "add", ".gitignore", "a.txt");
  g(root, "commit", "-q", "-m", "one");
  put(join(root, SCOPE_STATE), '{"gate":"A"}\n');
  return { base, root };
}

/** A warmed lane worktree on branch `name` with one commit. */
function lane({ base, root }, name, { file = `${name}.txt`, text = `${name}\n` } = {}) {
  const path = join(base, name);
  g(root, "worktree", "add", "-q", "-b", name, path);
  warmWorktree({ destRoot: path, srcRoot: root, logger: quiet });
  put(join(path, file), text);
  g(path, "add", file);
  g(path, "commit", "-q", "-m", name);
  return path;
}

const branches = (root) => g(root, "branch", "--format=%(refname:short)").split("\n").sort();
const linkedCount = (root) =>
  g(root, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree ")).length - 1;
const node = (src, ...args) => ({ cmd: process.execPath, args: ["-e", src, ...args] });

test("a finished lane merges, verifies, syncs gitignored output back and is removed", () => {
  const r = repo();
  const path = lane(r, "feat-x");
  put(join(path, SCOPE_STATE), '{"gate":"B"}\n'); // a stamp made in the lane (gitignored)
  const res = mergeLane({
    root: r.root,
    lane: path,
    verify: node("process.exit(require('fs').existsSync('feat-x.txt')?0:1)"),
  });
  assert.equal(res.status, "pass", res.why);
  assert.equal(readFileSync(join(r.root, "feat-x.txt"), "utf8"), "feat-x\n", "merged");
  assert.equal(readFileSync(join(r.root, SCOPE_STATE), "utf8"), '{"gate":"B"}\n', "synced back");
  assert.ok(!existsSync(path), "worktree removed");
  assert.deepEqual(branches(r.root), ["main"], "branch deleted");
  assert.deepEqual(
    res.steps.map((s) => s.step),
    ["merge", "verify", "sync-back", "remove", "branch"],
  );
});

test("a lane whose worktree already vanished merges by path or branch and is pruned", () => {
  for (const by of ["path", "branch"]) {
    const r = repo();
    const path = lane(r, "gone");
    rmSync(path, { recursive: true, force: true });
    const res = mergeLane({ root: r.root, lane: by === "path" ? path : "gone" });
    assert.equal(res.status, "pass", `${by}: ${res.why}`);
    assert.ok(existsSync(join(r.root, "gone.txt")));
    assert.ok(!existsSync(path), "never recreated");
    assert.equal(readFileSync(join(r.root, SCOPE_STATE), "utf8"), '{"gate":"A"}\n');
    assert.equal(linkedCount(r.root), 0);
    assert.deepEqual(branches(r.root), ["main"]);
    assert.match(res.steps.find((s) => s.step === "sync-back").detail, /gone/);
  }
});

test("a lane vanishing mid-operation (during verify) is skipped for sync and pruned", () => {
  const r = repo();
  const path = lane(r, "mid");
  put(join(path, SCOPE_STATE), '{"gate":"LOST"}\n');
  const res = mergeLane({
    root: r.root,
    lane: path,
    verify: node("require('fs').rmSync(process.argv[1],{recursive:true,force:true})", path),
  });
  assert.equal(res.status, "pass", res.why);
  assert.ok(!existsSync(path), "never recreated");
  assert.equal(readFileSync(join(r.root, SCOPE_STATE), "utf8"), '{"gate":"A"}\n', "main intact");
  assert.equal(linkedCount(r.root), 0);
  assert.deepEqual(branches(r.root), ["main"]);
});

test("a red verify keeps the lane and its gitignored output", () => {
  const r = repo();
  const path = lane(r, "red");
  put(join(path, SCOPE_STATE), '{"gate":"B"}\n');
  const res = mergeLane({ root: r.root, lane: "red", verify: node("process.exit(1)") });
  assert.equal(res.status, "fail");
  assert.match(res.why, /lane kept/);
  assert.ok(existsSync(path));
  assert.equal(readFileSync(join(path, SCOPE_STATE), "utf8"), '{"gate":"B"}\n');
  assert.deepEqual(branches(r.root), ["main", "red"]);
});

test("a conflicting merge is aborted: main unchanged, lane kept", () => {
  const r = repo();
  const path = lane(r, "clash", { file: "a.txt", text: "lane\n" });
  put(join(r.root, "a.txt"), "main\n");
  g(r.root, "commit", "-q", "-am", "main side");
  const head = g(r.root, "rev-parse", "HEAD");
  const res = mergeLane({ root: r.root, lane: path });
  assert.equal(res.status, "fail");
  assert.equal(g(r.root, "rev-parse", "HEAD"), head);
  assert.equal(g(r.root, "status", "--porcelain", "--untracked-files=no"), "");
  assert.ok(existsSync(path));
});

test("a sync-back conflict keeps the lane (a stamp in both trees is never lost)", () => {
  const r = repo();
  const path = lane(r, "both");
  put(join(path, SCOPE_STATE), '{"gate":"lane"}\n');
  put(join(r.root, SCOPE_STATE), '{"gate":"main"}\n');
  const res = mergeLane({ root: r.root, lane: path });
  assert.equal(res.status, "fail");
  assert.match(res.why, /sync-back refused/);
  assert.ok(existsSync(path));
  assert.equal(readFileSync(join(r.root, SCOPE_STATE), "utf8"), '{"gate":"main"}\n');
});

test("refusals: dirty lane, the main checkout, an unknown lane, run from inside the lane", () => {
  const r = repo();
  const dirty = lane(r, "dirty");
  put(join(dirty, "dirty.txt"), "edited\n");
  assert.match(mergeLane({ root: r.root, lane: dirty }).why, /uncommitted/);
  assert.match(mergeLane({ root: r.root, lane: r.root }).why, /main checkout/);
  assert.match(mergeLane({ root: r.root, lane: "nope" }).why, /no linked worktree/);
  const here = lane(r, "here");
  assert.match(mergeLane({ root: r.root, lane: here, cwd: here }).why, /outside the lane/);
  assert.deepEqual(branches(r.root), ["dirty", "here", "main"], "nothing merged or deleted");
});

test("a merge already in progress in main is refused, never aborted (its resolutions survive)", () => {
  const r = repo();
  const path = lane(r, "lane-ok");
  // An unrelated conflicting merge the user is resolving in the main checkout.
  g(r.root, "checkout", "-q", "-b", "other");
  put(join(r.root, "a.txt"), "other\n");
  g(r.root, "commit", "-q", "-am", "other side");
  g(r.root, "checkout", "-q", "main");
  put(join(r.root, "a.txt"), "main\n");
  g(r.root, "commit", "-q", "-am", "main side");
  assert.throws(() => g(r.root, "merge", "--no-edit", "other"));
  put(join(r.root, "a.txt"), "resolved\n");
  g(r.root, "add", "a.txt");
  const mergeHead = g(r.root, "rev-parse", "MERGE_HEAD");
  const res = mergeLane({ root: r.root, lane: path });
  assert.equal(res.status, "fail");
  assert.match(res.why, /merge in progress/);
  assert.equal(g(r.root, "rev-parse", "MERGE_HEAD"), mergeHead, "the user's merge is kept");
  assert.equal(readFileSync(join(r.root, "a.txt"), "utf8"), "resolved\n", "resolution kept");
  assert.match(g(r.root, "diff", "--cached", "--name-only"), /a\.txt/, "staged resolution kept");
  assert.ok(existsSync(path), "lane kept");
});

test("a rebase, cherry-pick or revert in progress in main refuses the merge", () => {
  for (const [marker, word] of [
    ["rebase-merge", "rebase"],
    ["CHERRY_PICK_HEAD", "cherry-pick"],
    ["REVERT_HEAD", "revert"],
  ]) {
    const r = repo();
    const path = lane(r, "lane-op");
    const abs = join(r.root, g(r.root, "rev-parse", "--git-path", marker));
    if (marker === "rebase-merge") mkdirSync(abs, { recursive: true });
    else writeFileSync(abs, `${g(r.root, "rev-parse", "HEAD")}\n`);
    const res = mergeLane({ root: r.root, lane: path });
    assert.equal(res.status, "fail", word);
    assert.match(res.why, new RegExp(`${word} in progress`), word);
    assert.ok(existsSync(abs), `${word} state untouched`);
  }
});
