// Real git, not a mocked layout: mainCheckoutRootFs must agree with `git rev-parse --git-common-dir`
// for a linked worktree, a nested directory in it, and a normal checkout. The one documented
// divergence (a submodule) is asserted, not hidden.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { mainCheckoutRootFs } from "./lib/env-worktree.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: spawnEnvForTests(),
  }).trim();

let hasGit = true;
try {
  execFileSync("git", ["--version"], { windowsHide: true, stdio: "ignore" });
} catch {
  hasGit = false;
}

function repo(name) {
  const root = join(makeTempDir("env-git-"), name);
  mkdirSync(root);
  g(root, "init", "-q", "-b", "main");
  g(root, "config", "user.email", "t@example.com");
  g(root, "config", "user.name", "T");
  g(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "one\n");
  g(root, "add", "a.txt");
  g(root, "commit", "-q", "-m", "one");
  return root;
}
const viaGit = (p) => dirname(resolve(p, g(p, "rev-parse", "--git-common-dir")));
const same = (a, b) => assert.equal(resolve(a).toLowerCase(), resolve(b).toLowerCase());

test("parity with git: normal checkout, linked worktree, nested dir", { skip: !hasGit }, () => {
  const main = repo("main");
  const wt = join(dirname(main), "wt");
  g(main, "worktree", "add", "-q", wt, "-b", "wt");
  const nested = join(wt, "n1", "n2");
  mkdirSync(nested, { recursive: true });
  for (const p of [main, wt, nested])
    same(
      mainCheckoutRootFs(p, undefined, () => {}),
      viaGit(p),
    );
});

test("documented divergence: a submodule resolves to its own root, git to .git/modules/<x>", {
  skip: !hasGit,
}, () => {
  const sup = repo("super");
  const child = repo("child");
  g(sup, "-c", "protocol.file.allow=always", "submodule", "add", "-q", child, "sub");
  const sub = join(sup, "sub");
  same(
    mainCheckoutRootFs(sub, undefined, () => {}),
    sub,
  );
  assert.match(viaGit(sub).replaceAll("\\", "/"), /\/\.git\/modules$/);
});
