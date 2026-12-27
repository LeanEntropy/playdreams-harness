// The dev-repo marker the lesson policy keys on: one file is never enough to impersonate it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { inHarnessRepo } from "../paths.mjs";
import { markAsDevRepo, markAsPublicClone, skipInPublicClone } from "./dev-repo.fixtures.test.mjs";
import { gitConfigText, inContributorClone, inHarnessDevRepo, originUrl } from "./dev-repo.mjs";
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

test("this checkout (a worktree or the main one) is the dev repo", (t) => {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  if (!existsSync(join(repo, "harness-dev"))) return t.skip("a public clone or a project");
  // The test runner tests in a local clone, whose origin is the checkout it was made from.
  const origin = originUrl(gitConfigText(repo)) ?? "";
  assert.equal(inHarnessDevRepo(isAbsolute(origin) ? origin : repo), true);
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

test("a released clone of the public repo or a fork is a contributor's, until a game is set up in it", () => {
  const clone = (opts) => {
    const root = makeTempDir("pd-public-");
    markAsPublicClone(root, opts);
    return root;
  };
  assert.equal(inContributorClone(clone()), true);
  assert.equal(inHarnessDevRepo(clone()), false);
  assert.equal(
    inContributorClone(clone({ url: "git@github.com:me/playdreams-harness.git" })),
    true,
  );
  for (const url of [
    "https://github.com/me/my-game.git",
    "https://github.com/me/playdreams-harness-game.git",
    "C:/work/playdreams-harness",
  ])
    assert.equal(inContributorClone(clone({ url })), false, url);

  const config = (change) =>
    JSON.stringify({ engine: "godot", gameDir: ".", gameDirMode: "repo-root", ...change });
  for (const [rel, text] of [
    [".playdreams/var/state/scope-state.json", "{}"], // /new-game
    [".playdreams/harness-version.json", "{}"], // an update
    [".playdreams/config.json", config({ engine: "web" })], // the web track, /select-engine
    [".playdreams/config.json", config({ gameDir: "Game", gameDirMode: "subdir" })],
    [".playdreams/config.json", "not json"],
    ["docs/GDD.md", ""],
    ["project.godot", 'run/main_scene="res://main.tscn"\n'],
    ["my-game/project.godot", ""],
    ["my-game/package.json", "{}"],
  ]) {
    const root = clone();
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
    assert.equal(inContributorClone(root), false, `${rel}: ${text}`);
  }
});

test("a worktree of a clone is judged with its main checkout, whose game state Git ignores", () => {
  const main = makeTempDir("pd-public-main-");
  markAsPublicClone(main);
  const tree = makeTempDir("pd-public-tree-");
  markAsPublicClone(tree);
  rmSync(join(tree, ".git"), { recursive: true });
  const gitDir = join(main, ".git/worktrees/t");
  mkdirSync(gitDir, { recursive: true });
  writeFileSync(join(gitDir, "commondir"), "../..\n");
  writeFileSync(join(tree, ".git"), `gitdir: ${gitDir.replaceAll("\\", "/")}\n`);
  assert.equal(inContributorClone(tree), true);
  mkdirSync(join(main, ".playdreams/var/state"), { recursive: true });
  writeFileSync(join(main, ".playdreams/var/state/scope-state.json"), "{}");
  assert.equal(inContributorClone(tree), false);
});

test("a test that reads private files skips in a public clone only", () => {
  const [pub, dev] = [makeTempDir("pd-private-pub-"), makeTempDir("pd-private-dev-")];
  markAsPublicClone(pub);
  markAsDevRepo(dev);
  const said = [];
  const t = { skip: (why) => said.push(why) };
  assert.equal(skipInPublicClone(t, pub), true);
  assert.equal(skipInPublicClone(t, dev), false);
  assert.equal(skipInPublicClone(t, makeTempDir("pd-private-none-")), false, "no sign: it fails");
  assert.deepEqual(said, ["reads reference files that are not in the public repo"]);
});
