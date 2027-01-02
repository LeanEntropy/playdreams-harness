import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { declaredPublisherFiles, resolveEnv } from "./env-layers.mjs";
import { mainCheckoutRootFs, mainEnvDirs } from "./env-worktree.mjs";
import { ownerEnv } from "./owner-env.mjs";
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

// A game in a subfolder of its repo, opened in a worktree. `files`: { "<checkout>/<folder>/.env": text }.
function subfolderGame(files) {
  const t = linked();
  mkdirSync(join(t.wt, "games", "one"), { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(t.base, rel)), { recursive: true });
    writeFileSync(join(t.base, rel), text);
  }
  const root = join(t.wt, "games", "one");
  return { ...t, root, load: (at = root) => resolveEnv({ root: at, osEnv: {}, warn: quiet }) };
}

test("a game in a subfolder reads the main checkout's .env of the SAME subfolder before the top one", () => {
  const g = subfolderGame({
    "main/.env": "A=top\nB=top\nC=top\n",
    "main/games/one/.env": "A=game\nB=game\n",
    "main/games/one/.env.local": "B=not used\nD=game local\n",
    "main/games/two/.env": "E=another game\n",
    "wt/games/one/.env": "A=worktree\n",
  });
  const { env, sources } = g.load();
  assert.deepEqual(
    [env.A, env.B, env.C, env.D, env.E],
    ["worktree", "game", "top", "game local", undefined],
  );
  assert.deepEqual([sources.B, sources.C], ["main-game", "main-project"]);
  // The owner's own limits follow the same order.
  const own = ownerEnv(g.root, ["B", "C"]);
  assert.deepEqual([own.B.value, own.C.value], ["game", "top"]);
  // From the main checkout itself the same files give the same answer.
  const inMain = g.load(join(g.main, "games", "one")).env;
  assert.deepEqual([inMain.B, inMain.C, inMain.D], ["game", "top", "game local"]);
});

test("only the top-level .env exists: a game in a subfolder still reads it, as before", () => {
  const g = subfolderGame({ "main/.env": "A=top\n" });
  assert.equal(g.load().env.A, "top");
  assert.equal(ownerEnv(g.root, ["A"]).A.value, "top");
});

test("a game at the top of its repo: the same layers as before", () => {
  const { wt, main } = linked();
  assert.deepEqual(mainEnvDirs(wt, ["game", "top"], undefined, quiet), [["top", resolve(main)]]);
  const names = resolveEnv({ root: wt, osEnv: {}, warn: quiet }).layers.map((l) => l.name);
  assert.ok(!names.some((n) => n.startsWith("main-game")), names.join(" "));
});

test("a fallback root in a subfolder follows the same rule", () => {
  const g = subfolderGame({ "main/.env": "A=top\n", "main/games/one/.env": "A=game\n" });
  const elsewhere = makeTempDir("env-wt-other-");
  const r = resolveEnv({ root: elsewhere, fallbackRoots: [g.root], osEnv: {}, warn: quiet });
  assert.deepEqual([r.env.A, r.sources.A], ["game", "fallback-main-game"]);
});

test("the subfolder's .env may name the publisher file, and the read guard knows that file", () => {
  const file = join(makeTempDir("env-wt-studio-"), "studio.env");
  writeFileSync(file, "P=studio\n");
  const g = subfolderGame({ "main/games/one/.env": `PUBLISHER_ENV_FILE=${file}\n` });
  assert.deepEqual(declaredPublisherFiles({ root: g.root }), [file]);
});

test("broken worktree metadata is reported once", () => {
  const { wt, admin } = linked();
  rmSync(admin, { recursive: true });
  const { warn, out } = collect();
  resolveEnv({ root: wt, osEnv: {}, warn });
  assert.equal(out.length, 1);
});
