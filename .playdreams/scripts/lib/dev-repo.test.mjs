// The dev-repo marker the lesson policy keys on: one file is never enough to impersonate it.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { inHarnessRepo } from "../paths.mjs";
import { markAsDevRepo } from "./dev-repo.fixtures.test.mjs";
import { inHarnessDevRepo } from "./dev-repo.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("the old two-file probe is spoofable; the dev-repo marker is not", () => {
  const root = makeTempDir("pd-devrepo-");
  mkdirSync(join(root, ".playdreams", "personas"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "playdreams-harness" }));
  assert.equal(inHarnessRepo(root), true, "the weak probe is fooled");
  assert.equal(inHarnessDevRepo(root), false);
  mkdirSync(join(root, "harness-dev"), { recursive: true });
  writeFileSync(join(root, "harness-dev", "_harness-dev.md"), "x");
  assert.equal(inHarnessDevRepo(root), false, "no git remote yet");
  mkdirSync(join(root, ".git"), { recursive: true });
  writeFileSync(
    join(root, ".git", "config"),
    '[remote "origin"]\n\turl = https://github.com/me/my-game.git\n',
  );
  assert.equal(inHarnessDevRepo(root), false, "a game's own remote");
  markAsDevRepo(root);
  assert.equal(inHarnessDevRepo(root), true);
});

test("this checkout (a worktree or the main one) is the dev repo", () => {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  assert.equal(inHarnessDevRepo(repo), true);
});

test("only the exact playdreams-harness-dev origin counts (https and ssh); look-alikes do not", () => {
  const root = makeTempDir("pd-devrepo-url-");
  markAsDevRepo(root);
  const withOrigin = (url) => {
    writeFileSync(join(root, ".git", "config"), `[remote "origin"]\n\turl = ${url}\n`);
    return inHarnessDevRepo(root);
  };
  for (const ok of [
    "https://github.com/playdreams-org/playdreams-harness-dev.git",
    "https://github.com/playdreams-org/playdreams-harness-dev",
    "git@github.com:playdreams-org/playdreams-harness-dev.git",
    "ssh://git@github.com/playdreams-org/playdreams-harness-dev.git",
  ])
    assert.equal(withOrigin(ok), true, ok);
  for (const no of [
    "https://github.com/playdreams-org/playdreams-harness.git",
    "git@github.com:playdreams-org/playdreams-harness.git",
    "https://github.com/LeanEntropy/playdreams-harness-public.git",
    "https://github.com/me/my-playdreams-harness-dev.git",
    "https://github.com/me/playdreams-harness-dev-fork.git",
  ])
    assert.equal(withOrigin(no), false, no);
});
