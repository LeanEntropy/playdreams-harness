import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { spriteStudioContext } from "./sprite-studio-mount.mjs";
import { IGNORE_RULE } from "./sprite-studio-paths.mjs";

const hasGit = spawnSync("git", ["--version"], { windowsHide: true }).status === 0;

// The product bug the fix closes: `git check-ignore` resolves paths against the PROCESS cwd's
// repository, but spriteStudioContext serves an arbitrary repoRoot. Bound to the served root the
// check is accurate; bound to the process cwd (the harness worktree here) a served temp repo is
// "outside repository" and wrongly reads as not-ignored.
test("spriteStudioContext ignore-checks the SERVED repo, not the process cwd", {
  skip: !hasGit && "no git",
}, () => {
  const dir = join(makeTempDir("ss-cwd-"), "repo");
  mkdirSync(dir, { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", dir], { windowsHide: true }).status, 0);
  writeFileSync(join(dir, ".gitignore"), `${IGNORE_RULE}\n`);
  const ss = spriteStudioContext({ root: dir, port: 4178 });
  assert.match(ss.token, /^[0-9a-f]{64}$/);
});
