import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { mainCheckoutRootFs } from "./env-worktree.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const quiet = () => {};
function collect() {
  const out = [];
  return { warn: (m) => out.push(m), out };
}

// main/.git/worktrees/wt/{commondir,gitdir} + wt/.git ("gitdir: …") — git's own layout.
function linked({ relativeGitdir = false } = {}) {
  const base = makeTempDir("env-wt-");
  const main = join(base, "main");
  const admin = join(main, ".git", "worktrees", "wt");
  mkdirSync(admin, { recursive: true });
  writeFileSync(join(admin, "commondir"), "../..\n");
  const wt = join(base, "wt");
  mkdirSync(wt);
  writeFileSync(
    join(wt, ".git"),
    `gitdir: ${relativeGitdir ? "../main/.git/worktrees/wt" : admin}\n`,
  );
  return { base, main, wt, admin };
}

test("linked worktree, absolute gitdir → main checkout", () => {
  const { main, wt } = linked();
  assert.equal(mainCheckoutRootFs(wt, undefined, quiet), resolve(main));
});

test("linked worktree, RELATIVE gitdir → main checkout", () => {
  const { main, wt } = linked({ relativeGitdir: true });
  assert.equal(mainCheckoutRootFs(wt, undefined, quiet), resolve(main));
});

test("a nested cwd inside a worktree still finds the main checkout", () => {
  const { main, wt } = linked();
  const nested = join(wt, "a", "b");
  mkdirSync(nested, { recursive: true });
  assert.equal(mainCheckoutRootFs(nested, undefined, quiet), resolve(main));
});

test("a normal checkout is its own main root, from any depth", () => {
  const base = makeTempDir("env-wt-");
  mkdirSync(join(base, ".git"));
  mkdirSync(join(base, "x", "y"), { recursive: true });
  assert.equal(mainCheckoutRootFs(join(base, "x", "y"), undefined, quiet), resolve(base));
});

// True when some ancestor of `dir` has a .git entry (a machine whose home directory is a repo).
function insideRepo(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return true;
    if (dirname(d) === d) return false;
  }
}

test("off-repo → null, no warning", (t) => {
  const dir = makeTempDir("env-wt-");
  if (insideRepo(dir)) return t.skip("os.tmpdir() is inside a git repository on this machine");
  const { warn, out } = collect();
  assert.equal(mainCheckoutRootFs(dir, undefined, warn), null);
  assert.deepEqual(out, []);
});

test("a submodule (.git file, no commondir) → the submodule root", () => {
  const base = makeTempDir("env-wt-");
  const modules = join(base, "super", ".git", "modules", "sub");
  mkdirSync(modules, { recursive: true });
  const sub = join(base, "super", "sub");
  mkdirSync(sub);
  writeFileSync(join(sub, ".git"), `gitdir: ${modules}\n`);
  assert.equal(mainCheckoutRootFs(sub, undefined, quiet), resolve(sub));
});

test("a worktree OF a submodule → core.worktree of the common dir", () => {
  const base = makeTempDir("env-wt-");
  const common = join(base, "super", ".git", "modules", "sub");
  const admin = join(common, "worktrees", "w2");
  mkdirSync(admin, { recursive: true });
  writeFileSync(join(admin, "commondir"), "../..\n");
  writeFileSync(join(common, "config"), "[core]\n\tbare = false\n\tworktree = ../../../sub\n");
  mkdirSync(join(base, "super", "sub"), { recursive: true });
  const w2 = join(base, "w2");
  mkdirSync(w2);
  writeFileSync(join(w2, ".git"), `gitdir: ${admin}\n`);
  assert.equal(mainCheckoutRootFs(w2, undefined, quiet), resolve(base, "super", "sub"));
});

test("a .git file pointing at a missing gitdir → null plus ONE warning naming the path", () => {
  const { wt, admin } = linked();
  rmSync(admin, { recursive: true });
  const { warn, out } = collect();
  assert.equal(mainCheckoutRootFs(wt, undefined, warn), null);
  assert.equal(out.length, 1);
  assert.match(out[0], /stale worktree metadata/);
  assert.ok(out[0].includes("wt"));
});

test("a commondir whose main checkout is gone → null plus a warning", () => {
  const { wt, admin } = linked();
  // admin = <base>/main/.git/worktrees/wt, so this names <base>/gone/.git, whose parent is absent.
  writeFileSync(join(admin, "commondir"), "../../../../gone/.git\n");
  const { warn, out } = collect();
  assert.equal(mainCheckoutRootFs(wt, undefined, warn), null);
  assert.equal(out.length, 1);
});

test("a malformed .git file → null plus a warning", () => {
  const base = makeTempDir("env-wt-");
  writeFileSync(join(base, ".git"), "not a gitdir line\n");
  const { warn, out } = collect();
  assert.equal(mainCheckoutRootFs(base, undefined, warn), null);
  assert.equal(out.length, 1);
});
