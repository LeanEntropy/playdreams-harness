// Where the web tests find Vite and the rest. A run that silently skips them reads as "proved".
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { findWebModules } from "./web-lab-testkit.mjs";

const NAMES = ["vite", "typescript", "phaser", "three", "@playwright/test"];
function install(dir, names = NAMES) {
  const modules = join(dir, "playdreams-web-prototypes", "node_modules");
  for (const n of names) {
    mkdirSync(join(modules, n), { recursive: true });
    writeFileSync(join(modules, n, "package.json"), "{}");
  }
  return modules;
}

test("a worktree uses the packages beside its main checkout, as the push run does", () => {
  const home = makeTempDir("web-modules-");
  const modules = install(home);
  const main = join(home, "harness");
  const tree = join(main, ".worktrees", "test-1");
  const gitdir = join(main, ".git", "worktrees", "test-1");
  for (const d of [tree, gitdir]) mkdirSync(d, { recursive: true });
  writeFileSync(join(tree, ".git"), `gitdir: ${gitdir}\n`);
  writeFileSync(join(gitdir, "commondir"), "../..\n");
  assert.equal(findWebModules({ env: {}, root: tree }), modules);
  assert.equal(findWebModules({ env: {}, root: main }), modules);
});

test("nothing found and nothing asked for: undefined, so the tests skip with a reason", () => {
  assert.equal(findWebModules({ env: {}, root: makeTempDir("web-modules-none-") }), undefined);
});

test("PD_TEST_WEB_MODULES without the packages fails and names the path and what is missing", () => {
  const modules = install(makeTempDir("web-modules-part-"), ["vite", "typescript"]);
  const root = makeTempDir("web-modules-none-");
  assert.throws(
    () => findWebModules({ env: { PD_TEST_WEB_MODULES: modules }, root }),
    (e) => e.message.includes(modules) && /phaser, three, @playwright\/test/.test(e.message),
  );
});
