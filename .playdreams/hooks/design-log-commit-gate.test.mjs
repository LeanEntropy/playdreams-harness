// design-log-commit-gate: a commit of the design log may not drop rulings committed at HEAD (a stale
// working copy deleting other lanes' rulings, I172 I179 I254) nor introduce a duplicate ruling (I255).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { DESIGN_LOG } from "../scripts/paths.mjs";
import { decide } from "./design-log-commit-gate.mjs";

const LOG = "# Design log\n## DL-085\n336. Grabs break on a hit.\n337. Throws cost stamina.\n";

function repo() {
  const root = makeTempDir("dl-gate-");
  const git = (...a) => execFileSync("git", a, { windowsHide: true, cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  mkdirSync(join(root, ".playdreams", "var", "civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), LOG);
  writeFileSync(join(root, "a.txt"), "a\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  return { root, git };
}
const run = (root, command, tool = "Bash") =>
  decide({ tool_name: tool, cwd: root, tool_input: { command } });

test("a pathspec commit of a stale working copy that drops committed rulings is denied", () => {
  const { root } = repo();
  writeFileSync(join(root, DESIGN_LOG), "# Design log\n## DL-085\n336. Grabs break on a hit.\n");
  for (const c of [
    `git commit -m "x" -- ${DESIGN_LOG}`,
    `git commit -m x ${DESIGN_LOG}`,
    "git commit -m x -- .playdreams",
    "git commit -am x",
    `git add ${DESIGN_LOG} && git commit -m x`,
  ]) {
    const d = run(root, c);
    assert.equal(d.block, true, c);
    assert.match(d.reason, /337/);
    assert.match(d.reason, /design-ruling\.mjs next/);
  }
  assert.equal(run(root, "git commit -m x -- a.txt").block, false, "the log is not in the commit");
});

test("a staged copy that drops rulings is denied; appending a ruling is allowed", () => {
  const { root, git } = repo();
  writeFileSync(join(root, DESIGN_LOG), "# Design log\n");
  git("add", DESIGN_LOG);
  assert.equal(run(root, "git commit -m x").block, true);
  writeFileSync(join(root, DESIGN_LOG), `${LOG}338. Parry window is 6 frames.\n`);
  git("add", DESIGN_LOG);
  assert.equal(run(root, "git commit -m x").block, false);
  assert.equal(run(root, `git commit -m x -- ${DESIGN_LOG}`).block, false);
});

test("a commit introducing a duplicate ruling is denied", () => {
  const { root } = repo();
  writeFileSync(join(root, DESIGN_LOG), `${LOG}## DL-146\n337. Another lane's ruling.\n`);
  const d = run(root, `git commit -m x -- ${DESIGN_LOG}`, "PowerShell");
  assert.equal(d.block, true);
  assert.match(d.reason, /duplicate/i);
});

test("non-commit commands and projects without a design log pass at no cost", () => {
  const { root } = repo();
  assert.equal(run(root, "git status").block, false);
  assert.equal(run(root, "echo 'git commit -- design-log.md'").block, false);
  const bare = makeTempDir("dl-none-");
  assert.equal(run(bare, "git commit -m x").block, false);
  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: "x" } }).block, false);
});

test("committing the log's DELETION is denied (working rm + -a, git rm, rm + pathspec)", () => {
  for (const [prep, command] of [
    [(r) => rmSync(join(r, DESIGN_LOG)), "git commit -am x"],
    [(r) => rmSync(join(r, DESIGN_LOG)), `git commit -m x -- ${DESIGN_LOG}`],
    [(r) => rmSync(join(r, DESIGN_LOG)), "git add -A && git commit -m x"],
    [(_r, git) => git("rm", "-q", DESIGN_LOG), "git commit -m x"],
  ]) {
    const { root, git } = repo();
    prep(root, git);
    const d = run(root, command);
    assert.equal(d.block, true, command);
    assert.match(d.reason, /336, 337/);
  }
  const { root } = repo();
  rmSync(join(root, DESIGN_LOG));
  assert.equal(run(root, "git commit -m x -- a.txt").block, false, "deletion not in the commit");
  assert.equal(run(root, "git commit -m x").block, false, "deletion unstaged, index still has it");
});

test("a commit run from a subdirectory (cwd, cd, -C) still judges the repo's log", () => {
  const { root, git } = repo();
  mkdirSync(join(root, "Game"));
  writeFileSync(join(root, "Game", "g.txt"), "g\n");
  git("add", "-A");
  git("commit", "-qm", "game");
  writeFileSync(join(root, DESIGN_LOG), "# Design log\n");
  const game = join(root, "Game");
  assert.equal(run(game, "git commit -am x").block, true, "cwd in a subdirectory");
  assert.equal(run(root, "cd Game && git commit -am x").block, true, "cd into a subdirectory");
  assert.equal(run(root, "git -C Game commit -am x").block, true, "git -C subdirectory");
  assert.equal(run(game, "git commit -m x -- ../.playdreams").block, true, "relative pathspec");
  assert.equal(run(game, "git commit -m x -- .").block, false, "`.` in Game/ leaves the log out");
  assert.equal(run(game, "git commit -m x -- g.txt").block, false);
});
