// @policy-test
// A session inside a worktree, or in a subfolder, may put a new worktree in the main checkout's own
// `.worktrees` folder, found from Git's files. Judged only: no worktree is ever created.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { decide } from "./worktree-scope-gate.mjs";

const base = makeTempDir("wt-main-").replaceAll("\\", "/");
const MAIN = `${base}/main`;
const A = `${MAIN}/.worktrees/a`;
const OUT = `${base}/out`; // a worktree made elsewhere earlier
for (const dir of [
  `${MAIN}/docs`,
  `${MAIN}/.git/worktrees/a`,
  `${MAIN}/.git/worktrees/out`,
  A,
  OUT,
])
  mkdirSync(dir, { recursive: true });
for (const [id, at] of [
  ["a", A],
  ["out", OUT],
]) {
  writeFileSync(`${MAIN}/.git/worktrees/${id}/commondir`, "../..");
  writeFileSync(`${at}/.git`, `gitdir: ${MAIN}/.git/worktrees/${id}`);
}
const at = (cwd, command) =>
  decide({ tool_name: "Bash", tool_input: { command }, cwd }, { standalone: null });

test("the main checkout's .worktrees folder is allowed from a worktree and from a subfolder", () => {
  for (const [cwd, command] of [
    [A, `git worktree add ${MAIN}/.worktrees/b -b b`],
    [A, "git worktree add ../b -b b"],
    [`${MAIN}/docs`, `git worktree add ${MAIN}/.worktrees/b -b b`],
    [`${MAIN}/docs`, "git worktree add ../.worktrees/b -b b"],
    [OUT, `git worktree add ${MAIN}/.worktrees/b -b b`],
    [A, `cd ${MAIN} && git worktree add .worktrees/b`],
  ])
    assert.equal(at(cwd, command).block, false, `${cwd}: ${command}`);
});

test("everywhere else stays refused", () => {
  for (const [cwd, command] of [
    [A, "git worktree add /tmp/b -b b"],
    [A, `git worktree add ${MAIN}/src/b -b b`],
    [A, "git worktree add ../../../b -b b"],
    [A, `git worktree add ${MAIN}/.worktrees/../b -b b`],
    [A, `git worktree add ${MAIN}/.worktrees-b/b -b b`],
    [`${MAIN}/docs`, `git worktree add ${MAIN}/src/b -b b`],
    [MAIN, "git worktree add ../b -b b"],
  ]) {
    const r = at(cwd, command);
    assert.equal(r.block, true, `${cwd}: ${command}`);
    assert.ok(
      r.reason.includes(`git worktree add ${MAIN}/.worktrees/<name>`),
      "offers the real folder",
    );
  }
});

test("without Git's files the project folder alone decides, and nothing is printed", () => {
  rmSync(`${MAIN}/.git/worktrees/out`, { recursive: true });
  assert.equal(at(OUT, `git worktree add ${MAIN}/.worktrees/c`).block, true);
  assert.equal(at(OUT, "git worktree add .worktrees/c").block, false);
});
