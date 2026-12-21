import assert from "node:assert/strict";
import cp from "node:child_process";
import nodeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { branchNames, gitUserNamesFs, projectTokens } from "./capability-tokens.mjs";

const TMP = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".tmp");
const SHA = "a".repeat(40);
const roots = [];
after(() => {
  for (const r of roots) nodeFs.rmSync(r, { recursive: true, force: true });
});

function put(root, rel, content) {
  const p = join(root, rel);
  nodeFs.mkdirSync(dirname(p), { recursive: true });
  nodeFs.writeFileSync(p, typeof content === "string" ? content : JSON.stringify(content));
}

// A fixture game project at <tmp>/c4-tok-XXXX/starlance with every section 8.5 token source.
function project() {
  nodeFs.mkdirSync(TMP, { recursive: true });
  const parent = nodeFs.mkdtempSync(join(TMP, "c4-tok-"));
  roots.push(parent);
  const root = join(parent, "starlance");
  put(root, ".git/HEAD", "ref: refs/heads/feature/nightshade-boss\n");
  put(root, ".git/refs/heads/main", `${SHA}\n`);
  put(root, ".git/refs/heads/dev", `${SHA}\n`);
  put(root, ".git/refs/heads/feature/nightshade-boss", `${SHA}\n`);
  put(
    root,
    ".git/packed-refs",
    `# pack-refs with: peeled fully-peeled sorted\n${SHA} refs/heads/emberfall\n${SHA} refs/tags/v1.0\n^${SHA}\n${SHA} refs/remotes/origin/remotebranch\n`,
  );
  put(root, ".git/worktrees/wt1/HEAD", "ref: refs/heads/glimmerwood\n");
  put(root, ".git/worktrees/wt1/commondir", "../..\n");
  put(root, ".git/worktrees/wt2/HEAD", `${SHA}\n`);
  put(
    root,
    ".git/config",
    '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:nebulaowner/aurora-repo.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[user]\n\tname = Quillon Vex\n',
  );
  put(root, "package.json", { name: "aurora-pkg" });
  put(root, ".playdreams/config.json", { gameDir: "Game" });
  put(root, "Game/package.json", { name: "game" });
  put(root, "Game/project.godot", '[application]\n\nconfig/name="Aurora Drift"\n');
  put(
    root,
    "Game/ProjectSettings/ProjectSettings.asset",
    "PlayerSettings:\n  companyName: Moonbeam Studio\n  productName: Starfall Quest\n",
  );
  put(
    root,
    "Game/export_presets.cfg",
    '[preset.0.options]\npackage/unique_name="com.moonbeam.aurora"\n[preset.1.options]\napplication/bundle_identifier="com.moonbeam.iosaurora"\n',
  );
  put(
    root,
    "fastlane/Appfile",
    'package_name("com.moonbeam.droid")\napp_identifier "com.moonbeam.apple"\n',
  );
  put(root, ".playdreams/mcp-user.json", {
    mcpServers: { "rig-forge": { command: "node" }, db: { command: "x" } },
  });
  return root;
}

const has = (tokens, token, kind) => tokens.some((t) => t.token === token && t.kind === kind);

test("tokens come from every section 8.5 source", () => {
  const root = project();
  const tokens = projectTokens(root);
  assert.ok(has(tokens, "starlance", "project"), "repo directory name");
  assert.ok(has(tokens, "aurora-pkg", "project"), "package.json name");
  assert.ok(has(tokens, "Aurora Drift", "project"), "project.godot config/name");
  assert.ok(has(tokens, "Starfall Quest", "project"), "Unity productName");
  assert.ok(has(tokens, "Moonbeam Studio", "project"), "Unity companyName");
  assert.ok(has(tokens, "com.moonbeam.aurora", "package-id"), "export_presets unique_name");
  assert.ok(has(tokens, "com.moonbeam.iosaurora", "package-id"), "export_presets bundle id");
  assert.ok(has(tokens, "com.moonbeam.droid", "package-id"), "fastlane package_name");
  assert.ok(has(tokens, "com.moonbeam.apple", "package-id"), "fastlane app_identifier");
  assert.ok(has(tokens, "feature/nightshade-boss", "branch"), "HEAD branch");
  assert.ok(has(tokens, "nightshade-boss", "branch"), "the branch's last segment");
  assert.ok(has(tokens, "emberfall", "branch"), "packed branch");
  assert.ok(has(tokens, "glimmerwood", "branch"), "linked worktree branch");
  assert.ok(has(tokens, "rig-forge", "mcp-server"), "mcp-user.json server");
  assert.ok(has(tokens, "nebulaowner", "remote"), "origin owner");
  assert.ok(has(tokens, "aurora-repo", "remote"), "origin repository");
});

test("generic words and tokens under 3 characters are skipped", () => {
  const tokens = projectTokens(project()).map((t) => t.token.toLowerCase());
  for (const generic of ["main", "dev", "game", "db", "feature"])
    assert.ok(!tokens.includes(generic), `${generic} must be skipped`);
});

test("branch names come from loose refs, packed refs and linked worktree HEADs", () => {
  const root = project();
  assert.deepEqual(branchNames(root), [
    "dev",
    "emberfall",
    "feature/nightshade-boss",
    "glimmerwood",
    "main",
  ]);
});

test("branch names from inside a linked worktree read the common git dir", () => {
  const main = project();
  const wt = join(dirname(main), "wt1");
  put(wt, ".git", `gitdir: ${join(main, ".git", "worktrees", "wt1")}\n`);
  assert.deepEqual(branchNames(wt), branchNames(main));
  assert.ok(has(projectTokens(wt), "emberfall", "branch"));
});

test("no git metadata gives no branches and no throw", () => {
  nodeFs.mkdirSync(TMP, { recursive: true });
  const root = nodeFs.mkdtempSync(join(TMP, "c4-tok-"));
  roots.push(root);
  assert.deepEqual(branchNames(root), []);
  assert.ok(Array.isArray(projectTokens(root)));
});

test("git user names come from the repo and global config without git", () => {
  const root = project();
  const home = join(dirname(root), "home");
  put(home, ".gitconfig", '[user]\n\temail = x@example.com\n\tname = "Global Person"\n');
  assert.deepEqual(gitUserNamesFs(root, { home, env: {} }), ["Quillon Vex", "Global Person"]);
});

test("a broken mcp-user.json throws instead of hiding server names", () => {
  const root = project();
  put(root, ".playdreams/mcp-user.json", "{ not json");
  assert.throws(() => projectTokens(root));
});

test("projectTokens and branchNames never spawn a process", () => {
  const names = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  const saved = Object.fromEntries(names.map((k) => [k, cp[k]]));
  for (const k of names)
    cp[k] = () => {
      throw new Error(`spawned via ${k}`);
    };
  syncBuiltinESMExports();
  try {
    const root = project();
    assert.ok(projectTokens(root).length > 10);
    assert.equal(branchNames(root).length, 5);
    assert.ok(gitUserNamesFs(root, { home: root, env: {} }).length === 1);
  } finally {
    Object.assign(cp, saved);
    syncBuiltinESMExports();
  }
});
