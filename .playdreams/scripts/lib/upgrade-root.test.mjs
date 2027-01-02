// Which project $upgrade-engine works on, and the real command line with a fake Godot-free project.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "./env-child.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";
import { upgradeRoot } from "./upgrade-root.mjs";

const SCRIPT = fileURLToPath(new URL("../upgrade-engine.mjs", import.meta.url));

function put(dir, rel, body = "{}") {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), body);
}
const harness = (dir) => put(dir, ".playdreams/config.json", '{"engine":"godot"}');

/** A main checkout with a harness and a linked worktree of it, in folders with a space. */
function places({ inWorktree = true } = {}) {
  const base = makeTempDir("upgrade root ");
  const main = join(base, "my game");
  const tree = join(base, "my worktree");
  put(main, ".git/HEAD", "ref: refs/heads/main\n");
  put(main, ".git/worktrees/w/commondir", "../..\n");
  put(tree, ".git", `gitdir: ${join(main, ".git/worktrees/w")}\n`);
  harness(main);
  if (inWorktree) harness(tree);
  mkdirSync(join(main, "Game"), { recursive: true });
  mkdirSync(join(tree, "Game"), { recursive: true });
  return { base, main, tree };
}

test("the session's own project, from its root or a subfolder", () => {
  const { main } = places();
  for (const cwd of [main, join(main, "Game")])
    assert.deepEqual(upgradeRoot({ cwd, session: main }), { root: resolve(main) });
});

test("from a worktree: stops, names both folders and prints a quoted command for each", () => {
  const { main, tree } = places();
  const { root, stop } = upgradeRoot({ cwd: join(tree, "Game"), session: main });
  assert.equal(root, undefined);
  for (const dir of [main, tree]) {
    assert.ok(stop.includes(dir), stop);
    assert.ok(stop.includes(`--project "${dir.replaceAll("\\", "/")}"`), stop);
  }
});

test("a worktree without a harness stops too, and never falls back to the main checkout", () => {
  const { main, tree } = places({ inWorktree: false });
  assert.match(upgradeRoot({ cwd: tree, session: main }).stop, /holds no harness/);
});

test("two games in one repository are two projects", () => {
  const { main } = places();
  const [a, b] = [join(main, "games/a"), join(main, "games/b")];
  harness(a);
  harness(b);
  assert.deepEqual(upgradeRoot({ cwd: a, session: a }), { root: resolve(a) });
  assert.match(upgradeRoot({ cwd: b, session: a }).stop, /Nothing was changed/);
});

test("--project decides; without a session the folder it was started in does", () => {
  const { base, main, tree } = places();
  assert.deepEqual(upgradeRoot({ cwd: base, session: main, project: tree }), { root: tree });
  assert.deepEqual(upgradeRoot({ cwd: base, project: "my worktree" }), { root: tree });
  assert.match(upgradeRoot({ cwd: base, project: "nowhere" }).stop, /no harness in/);
  assert.deepEqual(upgradeRoot({ cwd: join(tree, "Game") }), { root: resolve(tree) });
  assert.deepEqual(upgradeRoot({ cwd: base, session: main }), { root: resolve(main) });
});

const cli = (cwd, session, ...args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    env: spawnEnvForTests({
      ...process.env,
      HARNESS_PROJECT_DIR: session,
      GODOT_BIN: "",
      GODOT_EDITOR_PATH: "",
    }),
  });

test("the command line stops in a worktree, and names project, game and Godot first", () => {
  const { base, main, tree } = places();
  const stopped = cli(tree, main, "4.8");
  assert.equal(stopped.status, 2);
  assert.match(stopped.stdout, /this was started in/);
  for (const args of [["4.8"], ["--fix-record"]]) {
    const r = cli(base, main, ...args, "--project", tree);
    assert.equal(r.status, 2, r.stderr);
    assert.ok(r.stdout.startsWith(`[upgrade-engine] project: ${tree}`), r.stdout);
    assert.match(r.stdout, /game folder: /);
    assert.match(r.stdout, /Godot: not found/);
  }
});
