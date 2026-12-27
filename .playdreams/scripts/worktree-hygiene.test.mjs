// worktree-hygiene — real-git temp repos: which linked worktrees are merged, clean and unowned, and
// that `--apply` removes exactly those (with their merged branch) and nothing else.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { classifyWorktrees, worktreesBanner } from "./lib/worktree-hygiene-core.mjs";
import { repoRoot } from "./paths.mjs";
import { applyHygiene } from "./worktree-hygiene.mjs";

const CLI = join(repoRoot(import.meta.url), ".playdreams/scripts/worktree-hygiene.mjs");

const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

function repo() {
  const base = makeTempDir("wth-");
  const root = join(base, "main");
  mkdirSync(root);
  g(root, "init", "-q", "-b", "main");
  g(root, "config", "user.email", "t@example.com");
  g(root, "config", "user.name", "T");
  g(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "one\n");
  g(root, "add", "a.txt");
  g(root, "commit", "-q", "-m", "one");
  return { base, root };
}

/** A linked worktree on branch `name`, with one commit; merged into main when `merge`. */
function worktree({ base, root }, name, { merge = true } = {}) {
  const path = join(base, name);
  g(root, "worktree", "add", "-q", "-b", name, path);
  writeFileSync(join(path, `${name}.txt`), `${name}\n`);
  g(path, "add", `${name}.txt`);
  g(path, "commit", "-q", "-m", name);
  if (merge) g(root, "merge", "-q", "--ff-only", name);
  return path;
}

function deadPid() {
  for (let pid = 4_194_000; ; pid += 4) {
    try {
      process.kill(pid, 0);
    } catch (e) {
      if (e.code === "ESRCH") return pid;
    }
  }
}

const byName = (res) => Object.fromEntries(res.worktrees.map((w) => [basename(w.path), w]));
const branches = (root) => g(root, "branch", "--format=%(refname:short)").split("\n").sort();
const snapshot = (root) => [g(root, "worktree", "list", "--porcelain"), branches(root)].join("\n");

test("merged + clean is removable; --apply removes it and deletes its branch", () => {
  const r = repo();
  const path = worktree(r, "done");
  const w = byName(classifyWorktrees(r.root)).done;
  assert.equal(w.verdict, "removable");
  const out = applyHygiene(r.root);
  assert.deepEqual(
    out.removed.map((x) => basename(x.path)),
    ["done"],
  );
  assert.ok(!existsSync(path));
  assert.deepEqual(branches(r.root), ["main"]);
  assert.equal(classifyWorktrees(r.root).worktrees.length, 0);
});

test("unmerged and dirty worktrees are kept with their reason", () => {
  const r = repo();
  worktree(r, "wip", { merge: false });
  const dirty = worktree(r, "dirty");
  writeFileSync(join(dirty, "a.txt"), "edited\n");
  const ws = byName(classifyWorktrees(r.root));
  assert.deepEqual([ws.wip.verdict, ws.wip.reason], ["keep", "unmerged"]);
  assert.deepEqual([ws.dirty.verdict, ws.dirty.reason], ["keep", "dirty"]);
  const out = applyHygiene(r.root);
  assert.equal(out.removed.length, 0);
  assert.ok(existsSync(dirty));
  assert.deepEqual(branches(r.root), ["dirty", "main", "wip"]);
});

test("a new file keeps a worktree and its links; removal never deletes what a link points at", () => {
  const r = repo();
  const real = join(r.base, "real_modules");
  mkdirSync(real);
  writeFileSync(join(real, "index.js"), "real\n");
  writeFileSync(join(r.root, ".git/info/exclude"), "node_modules\n");
  const [done, fresh] = ["done", "fresh"].map((n) => worktree(r, n));
  for (const wt of [done, fresh]) symlinkSync(real, join(wt, "node_modules"), "junction");
  writeFileSync(join(fresh, "idea.txt"), "new\n");
  const out = applyHygiene(r.root);
  assert.deepEqual(
    out.kept.map((w) => [basename(w.path), w.reason]),
    [["fresh", "dirty"]],
  );
  assert.ok(existsSync(join(fresh, "node_modules/index.js")), "the kept one is as it was");
  assert.ok(!existsSync(done), "no folder stays behind");
  assert.ok(existsSync(join(real, "index.js")));
});

test("the adopted playable checkout is kept even though it is merged and clean", () => {
  const r = repo();
  const path = join(r.base, "play");
  g(r.root, "worktree", "add", "-q", "--detach", path, "HEAD");
  mkdirSync(join(r.root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(r.root, ".playdreams/var/state/playable-worktree.json"),
    JSON.stringify({ schemaVersion: 1, path }),
  );
  const w = byName(classifyWorktrees(r.root)).play;
  assert.deepEqual([w.verdict, w.reason], ["keep", "playable"]);
  applyHygiene(r.root);
  assert.ok(existsSync(path));
});

test("a lock held by a dead pid is stale and removed; a live one is kept", () => {
  const r = repo();
  const stale = worktree(r, "stale");
  const live = worktree(r, "live");
  g(r.root, "worktree", "lock", "--reason", `claude agent agent-1 (pid ${deadPid()})`, stale);
  g(r.root, "worktree", "lock", "--reason", `claude agent agent-2 (pid ${process.pid})`, live);
  const ws = byName(classifyWorktrees(r.root));
  assert.equal(ws.stale.verdict, "removable");
  assert.deepEqual([ws.live.verdict, ws.live.reason], ["keep", "locked-live"]);
  const out = applyHygiene(r.root);
  assert.deepEqual(
    out.removed.map((x) => basename(x.path)),
    ["stale"],
  );
  assert.ok(!existsSync(stale));
  assert.ok(existsSync(live));
  assert.deepEqual(branches(r.root), ["live", "main"]);
});

test("a worktree directory deleted by hand is pruned without an error", () => {
  const r = repo();
  const path = worktree(r, "gone");
  rmSync(path, { recursive: true, force: true });
  const w = byName(classifyWorktrees(r.root)).gone;
  assert.equal(w.verdict, "removable");
  assert.equal(w.missing, true);
  const out = applyHygiene(r.root);
  assert.equal(out.failed.length, 0);
  assert.equal(g(r.root, "worktree", "list", "--porcelain").includes("gone"), false);
  assert.deepEqual(branches(r.root), ["main"]);
});

test("`list` (the default) never mutates; --json reports verdicts and exits 0", () => {
  const r = repo();
  worktree(r, "done");
  worktree(r, "wip", { merge: false });
  const before = snapshot(r.root);
  const out = execFileSync(process.execPath, [CLI, "--json", "--root", r.root], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const json = JSON.parse(out);
  assert.deepEqual(json.worktrees.map((w) => [basename(w.path), w.verdict]).sort(), [
    ["done", "removable"],
    ["wip", "keep"],
  ]);
  execFileSync(process.execPath, [CLI, "list", "--root", r.root], {
    windowsHide: true,
    env: spawnEnvForTests(),
    stdio: "ignore",
  });
  assert.equal(snapshot(r.root), before);
  assert.ok(existsSync(join(r.base, "done")));
});

test("the SessionStart banner line appears only when at least one worktree is removable", () => {
  const r = repo();
  assert.equal(worktreesBanner(r.root), null, "no linked worktrees");
  worktree(r, "wip", { merge: false });
  assert.equal(worktreesBanner(r.root), null, "only an unmerged worktree");
  worktree(r, "done");
  assert.match(
    worktreesBanner(r.root),
    /^\[worktrees\] 1 merged worktree\(s\) can be removed: node \.playdreams\/scripts\/worktree-hygiene\.mjs --apply$/,
  );
  assert.match(worktreesBanner(r.root), /^\[worktrees\] 1 /, "a warm cache gives the same answer");
  applyHygiene(r.root);
  assert.equal(worktreesBanner(r.root), null, "nothing left to remove");
});
