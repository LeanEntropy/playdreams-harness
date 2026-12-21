// A worktree reports the project it belongs to: file-only resolution of the main checkout.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { mainCheckout, projectLabel } from "./worktree-main.mjs";

const norm = (p) => resolve(p).replaceAll("\\", "/").toLowerCase();

/** A main checkout `game/` with a real `.git` dir, and a linked worktree admin dir for `name`. */
function repo(name = "wt") {
  const base = makeTempDir("wtmain-");
  const main = join(base, "game");
  mkdirSync(join(main, ".git", "worktrees", name), { recursive: true });
  writeFileSync(join(main, ".git", "worktrees", name, "commondir"), "../..\n");
  return { base, main, admin: join(main, ".git", "worktrees", name) };
}

function linkWorktree(dir, gitdirLine) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".git"), `gitdir: ${gitdirLine}\n`);
}

test("the main checkout (and any subfolder of it) answers itself", () => {
  const { main } = repo();
  mkdirSync(join(main, "scenes"));
  const m = mainCheckout(join(main, "scenes"), { fsLike: undefined });
  assert.equal(norm(m.root), norm(main));
  assert.equal(m.worktree, false);
  assert.equal(projectLabel(main), "game");
});

test("a worktree nested inside the main checkout reports the main project", () => {
  const { main, admin } = repo("agent-1a2b3c4d");
  const wt = join(main, ".claude", "worktrees", "agent-1a2b3c4d");
  linkWorktree(wt, admin);
  const m = mainCheckout(wt);
  assert.equal(norm(m.root), norm(main));
  assert.equal(norm(m.checkout), norm(wt));
  assert.equal(m.worktree, true);
  assert.equal(projectLabel(wt), "game");
});

test("a sibling worktree outside the main checkout, with a relative gitdir, reports the main project", () => {
  const { base, main } = repo("feature-x");
  const wt = join(base, "game-feature-x");
  linkWorktree(wt, "../game/.git/worktrees/feature-x");
  assert.equal(norm(mainCheckout(wt).root), norm(main));
  assert.equal(projectLabel(wt), "game");
});

test("a game below a monorepo root keeps its own folder name from a worktree", () => {
  const base = makeTempDir("wtmain-mono-");
  const main = join(base, "mono");
  mkdirSync(join(main, ".git", "worktrees", "w"), { recursive: true });
  writeFileSync(join(main, ".git", "worktrees", "w", "commondir"), "../..");
  mkdirSync(join(main, "games", "puzzle"), { recursive: true });
  const wt = join(base, "mono-w");
  linkWorktree(wt, join(main, ".git", "worktrees", "w"));
  mkdirSync(join(wt, "games", "puzzle"), { recursive: true });
  assert.equal(projectLabel(join(wt, "games", "puzzle")), "puzzle");
  assert.equal(projectLabel(join(main, "games", "puzzle")), "puzzle", "same label as its twin");
});

test("a pruned/vanished worktree admin dir still resolves from the gitdir path's shape", () => {
  const base = makeTempDir("wtmain-gone-");
  const main = join(base, "game");
  mkdirSync(join(main, ".git"), { recursive: true }); // no worktrees/<name> dir left
  const wt = join(main, ".worktrees", "gone");
  linkWorktree(wt, join(main, ".git", "worktrees", "gone"));
  assert.equal(norm(mainCheckout(wt).root), norm(main));
  assert.equal(projectLabel(wt), "game");
});

test("a garbage .git file or a submodule gitdir answers the directory itself, never throws", () => {
  const base = makeTempDir("wtmain-bad-");
  const junk = join(base, "junk");
  mkdirSync(junk);
  writeFileSync(join(junk, ".git"), "not a gitdir line\n");
  assert.deepEqual(
    { ...mainCheckout(junk), root: norm(mainCheckout(junk).root) },
    { root: norm(junk), checkout: resolve(junk), worktree: false },
  );
  const sub = join(base, "sub");
  linkWorktree(sub, join(base, "super", ".git", "modules", "sub"));
  assert.equal(mainCheckout(sub).worktree, false);
  assert.equal(projectLabel(sub), "sub");
});

test("no git anywhere: null, and the label is the folder name", () => {
  const dir = makeTempDir("wtmain-none-");
  assert.equal(mainCheckout(dir), null);
  assert.equal(projectLabel(dir), resolve(dir).split(/[\\/]/).at(-1));
});

test("resolution is cached per cwd; an injected fs bypasses the cache", () => {
  const { main, admin } = repo("c");
  const wt = join(main, ".worktrees", "c");
  linkWorktree(wt, admin);
  const first = mainCheckout(wt);
  assert.equal(mainCheckout(wt), first, "same object from the cache");
  let stats = 0;
  const fsLike = {
    statSync: () => {
      stats++;
      throw new Error("ENOENT");
    },
    readFileSync: () => {
      throw new Error("ENOENT");
    },
  };
  assert.equal(mainCheckout(wt, { fsLike }), null);
  assert.ok(stats > 0, "the injected fs was consulted, not the cache");
});
