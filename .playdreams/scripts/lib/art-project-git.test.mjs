// The one real-git file for lib/art-project.mjs: a temp repository with real linked worktrees.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkoutIdFor,
  checkoutSignature,
  listCheckouts,
  matchCheckout,
  projectIdentity,
} from "./art-project.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: spawnEnvForTests(),
  }).trim();
const runGit = (args, opts) =>
  execFileSync("git", args, {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
    ...opts,
  });

let hasGit = true;
try {
  execFileSync("git", ["--version"], { windowsHide: true, stdio: "ignore" });
} catch {
  hasGit = false;
}

function repo() {
  const base = makeTempDir("art-project-git-");
  const root = join(base, "main");
  mkdirSync(root);
  g(root, "init", "-q", "-b", "main");
  g(root, "config", "user.email", "t@example.com");
  g(root, "config", "user.name", "T");
  g(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "one\n");
  g(root, "add", "a.txt");
  g(root, "commit", "-q", "-m", "one");
  return { base, root };
}
const rp = (p) => realpathSync.native(p);

test("real git: identity, discovery, signature, matching", { skip: !hasGit }, () => {
  const { base, root } = repo();
  const nested = join(root, ".claude", "worktrees", "nest");
  const outside = join(base, "elsewhere", "out");
  const sig0 = checkoutSignature(root);
  g(root, "worktree", "add", "-q", nested, "-b", "nest");
  const sig1 = checkoutSignature(root);
  assert.notEqual(sig1, sig0, "add moves the signature");
  g(root, "worktree", "add", "-q", "--detach", outside);
  g(root, "worktree", "lock", "--reason", "claude agent agent-1", outside);

  const ids = [root, nested, outside].map((p) => projectIdentity(p));
  for (const id of ids) {
    assert.equal(id.git, true);
    assert.equal(id.commonDir, ids[0].commonDir);
    assert.equal(id.home, rp(root));
  }
  assert.equal(ids[0].launchCheckoutId, "w-main");
  assert.equal(ids[1].launchCheckoutId, checkoutIdFor("nest"));
  assert.equal(ids[2].launchCheckoutId, checkoutIdFor("out"));

  const sub = join(root, "art");
  mkdirSync(sub);
  assert.deepEqual(projectIdentity(sub), { git: false, home: sub }, "never walks up");

  const r = listCheckouts(root, { runGit });
  assert.equal(r.available, true);
  assert.deepEqual(
    r.checkouts.map((c) => [c.id, c.root, c.branch, c.detached, c.locked, c.primary]),
    [
      ["w-main", rp(root), "main", false, false, true],
      [checkoutIdFor("out"), rp(outside), null, true, true, false],
      [checkoutIdFor("nest"), rp(nested), "nest", false, false, false],
    ],
  );
  assert.match(r.checkouts[0].head, /^[0-9a-f]{40,64}$/);
  // Same list whichever checkout asks (the home is resolved first).
  assert.deepEqual(listCheckouts(outside, { runGit }).checkouts, r.checkouts);

  assert.equal(matchCheckout(r.checkouts, join(nested, "art", "x.png")), checkoutIdFor("nest"));
  assert.equal(matchCheckout(r.checkouts, join(root, "art", "x.png")), "w-main");
  assert.equal(matchCheckout(r.checkouts, join(outside, "x.png")), checkoutIdFor("out"));

  const sig2 = checkoutSignature(root);
  writeFileSync(join(nested, "b.txt"), "two\n");
  g(nested, "add", "b.txt");
  g(nested, "commit", "-q", "-m", "two");
  const sig3 = checkoutSignature(root);
  assert.notEqual(sig3, sig2, "a commit in a worktree moves the signature");
  g(root, "commit", "-q", "--allow-empty", "-m", "three");
  const sig4 = checkoutSignature(root);
  assert.notEqual(sig4, sig3, "a commit in the primary tree moves the signature");
  g(root, "worktree", "remove", "--force", nested);
  assert.notEqual(checkoutSignature(root), sig4, "remove moves the signature");
  assert.deepEqual(
    listCheckouts(root, { runGit }).checkouts.map((c) => c.id),
    ["w-main", checkoutIdFor("out")],
  );
});

test("real git: a missing worktree directory is skipped", { skip: !hasGit }, async () => {
  const { base, root } = repo();
  const wt = join(base, "wt");
  g(root, "worktree", "add", "-q", wt, "-b", "wt");
  const { rmSync } = await import("node:fs");
  rmSync(wt, { recursive: true, force: true });
  const r = listCheckouts(root, { runGit });
  assert.equal(r.available, true);
  assert.deepEqual(
    r.checkouts.map((c) => c.id),
    ["w-main"],
  );
});
