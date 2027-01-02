// worktree-remove-gate: a FORCED `git worktree remove` of a worktree nested in the main checkout is
// denied (I223: on Windows it followed a junction and deleted 1016 tracked files of the main tree).
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dispatch, loadGroups } from "./pretool-dispatch.mjs";
import { decide, forcedRemoveTarget, mainCheckout } from "./worktree-remove-gate.mjs";

const ROOT = "C:/projects/game";
const REPO = fileURLToPath(new URL("../..", import.meta.url));
// git answers for the repo at ROOT (its main checkout), nothing elsewhere; no real git is spawned.
const fakeGit = (_args, cwd) => {
  if (String(cwd).toLowerCase().startsWith(ROOT.toLowerCase())) return `${ROOT}/.git`;
  throw new Error("not a git repository");
};
const run = (command, tool = "Bash", cwd = ROOT, projectDir = ROOT) =>
  decide({ tool_name: tool, cwd, tool_input: { command } }, { git: fakeGit, projectDir });

test("a forced remove of a nested worktree is denied, in every flag and path spelling", () => {
  for (const c of [
    "git worktree remove --force .worktrees/feat",
    "git worktree remove -f .claude/worktrees/agent-1",
    "git worktree remove -f -f .worktrees/locked",
    "git worktree remove .worktrees/feat --force",
    "git -C C:/projects/game worktree remove --force .worktrees/feat",
    "git worktree remove --force C:\\projects\\game\\.worktrees\\feat",
    "git worktree remove --force /c/projects/game/.worktrees/feat",
    "cd .worktrees && git worktree remove --force feat",
    "git status && git worktree remove --force ./.worktrees/x/",
    '"C:/Program Files/Git/bin/git.exe" worktree remove --force .worktrees/x',
    "git worktree remove --force $WT",
  ]) {
    for (const tool of ["Bash", "PowerShell"]) {
      const d = run(c, tool);
      assert.equal(d.block, true, `${tool}: ${c}`);
      assert.match(d.reason, /worktree-hygiene\.mjs/);
      assert.match(d.reason, /junction/);
    }
  }
});

test("an unforced remove, a worktree outside the tree and other subcommands pass", () => {
  for (const c of [
    "git worktree remove .worktrees/feat",
    "git worktree remove --force C:/work/standalone/wt",
    "git worktree remove --force ../sibling-checkout",
    "git worktree prune",
    "git worktree list --porcelain",
    "git worktree add .worktrees/feat -b feat",
    "node .playdreams/scripts/worktree-hygiene.mjs --apply",
    "echo 'git worktree remove --force .worktrees/x'",
    "git commit -m 'never git worktree remove --force' -- a.mjs",
  ])
    assert.equal(run(c).block, false, c);
  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: "x" } }).block, false);
});

test("forcedRemoveTarget returns the resolved target, or null for an unforced remove", () => {
  assert.equal(
    forcedRemoveTarget(["git", "worktree", "remove", "-f", "a"], ROOT).target,
    `${ROOT}/a`,
  );
  assert.equal(forcedRemoveTarget(["git", "worktree", "remove", "a"], ROOT), null);
  assert.equal(forcedRemoveTarget(["git", "worktree", "remove", "--force"], ROOT), null);
});

test("abbreviated, clustered or unknown options all count as force (fail closed)", () => {
  for (const opt of ["--f", "--fo", "--for", "--forc", "-ff", "-qf", "-q", "--frobnicate"])
    assert.equal(run(`git worktree remove ${opt} .worktrees/x`).block, true, opt);
  assert.equal(run("git worktree remove -- -odd-name").block, false, "after --, an operand");
});

test("repeated -C values apply cumulatively", () => {
  // -C C:/projects -C game == C:/projects/game: the target lands in the main checkout.
  assert.equal(run("git -C C:/projects -C game worktree remove --force .worktrees/x").block, true);
  assert.equal(
    run("git -C C:/projects -C other worktree remove --force .worktrees/x", "Bash", ROOT, null)
      .block,
    false,
    "C:/projects/other is outside every protected tree",
  );
});

test("the protected tree comes from git and the project dir, not from a drifted cwd", () => {
  // cwd drifted to another directory: the absolute target in the main checkout is still blocked.
  assert.equal(
    run(`git worktree remove --force ${ROOT}/.worktrees/x`, "Bash", "C:/elsewhere", ROOT).block,
    true,
  );
  // No project dir: git's main checkout (asked from the -C base) still protects it.
  assert.equal(
    run(`git -C ${ROOT} worktree remove --force .worktrees/x`, "Bash", "C:/elsewhere", null).block,
    true,
  );
});

test("pretool-dispatch routes Bash and PowerShell through the gate", async () => {
  await loadGroups(["shell"]);
  for (const tool of ["Bash", "PowerShell"]) {
    // The real repo (real git): a path nested in its MAIN checkout, whatever HARNESS_PROJECT_DIR says.
    // The suite may itself run in a linked worktree (the push gate does), which is not that tree.
    const d = dispatch({
      tool_name: tool,
      cwd: mainCheckout(REPO) ?? REPO,
      tool_input: { command: "git worktree remove --force .worktrees/feat" },
    });
    assert.equal(d.block, true, tool);
    assert.equal(d.gate, "worktree-remove-gate");
  }
});
