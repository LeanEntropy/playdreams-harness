import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { compareCandidate, isSecretPath, makeCandidate, stateOf } from "./update-candidate.mjs";

const put = (root, rel, text) => {
  fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
  fs.writeFileSync(join(root, rel), text);
};
const git = (root, ...a) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
function project({ repo = true } = {}) {
  const root = makeTempDir("candidate-");
  put(root, ".playdreams/scripts/a.mjs", "export const a = 1;\r\n");
  put(root, ".playdreams/scripts/node_modules/dep/index.js", "module.exports = 1;\n");
  put(root, ".playdreams/var/state/scope-state.json", "{}\n");
  put(root, ".playdreams/var/cache/big.json", "{}\n");
  put(root, ".env", "EXAMPLE_ONLY=made-up\n");
  put(root, ".env.example", "EXAMPLE_ONLY=\n");
  put(root, "Game/project.godot", "[application]\n");
  put(root, "Game/hero.png", "not text");
  put(root, "README.md", "hello\n");
  if (repo) {
    put(root, ".gitignore", ".env\nnode_modules/\n");
    git(root, "init", "-q");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "start");
  }
  return root;
}

test("the copy holds what an update reads, byte for byte, and no key or cache file", () => {
  const root = project();
  const c = makeCandidate(root);
  try {
    for (const rel of [
      ".playdreams/scripts/a.mjs",
      "Game/project.godot",
      "README.md",
      ".env.example",
    ])
      assert.equal(stateOf(c.dir, rel), stateOf(root, rel), rel);
    for (const rel of [".env", "Game/hero.png", ".playdreams/var/cache/big.json"])
      assert.equal(stateOf(c.dir, rel), null, rel);
    assert.match(git(c.dir, "log", "--format=%s"), /start/);
    assert.deepEqual(compareCandidate(c), []);
  } finally {
    c.remove();
  }
  assert.ok(!fs.existsSync(c.dir));
  assert.ok(fs.existsSync(join(root, ".playdreams/scripts/node_modules/dep/index.js")));
});

test("only what the update changed is reported; the project itself stays as it was", () => {
  const root = project();
  const before = stateOf(root, "README.md");
  const c = makeCandidate(root);
  try {
    put(c.dir, "README.md", "new\n");
    put(c.dir, "NOTICE", "n\n");
    put(c.dir, ".env", "EXAMPLE_ONLY=\n");
    put(c.dir, ".playdreams/scripts/a.mjs", "export const a = 1;\r\n"); // written again, same bytes
    fs.rmSync(join(c.dir, "Game/project.godot"));
    const got = compareCandidate(c);
    assert.deepEqual(
      got.map((x) => [x.path, x.before !== null, x.after !== null]),
      [
        ["Game/project.godot", true, false],
        ["NOTICE", false, true],
        ["README.md", true, true],
      ],
    );
    assert.equal(stateOf(root, "README.md"), before);
    assert.equal(git(root, "status", "--porcelain").trim(), "");
  } finally {
    c.remove();
  }
});

test("a project without Git is copied without Git", () => {
  const root = project({ repo: false });
  const c = makeCandidate(root);
  try {
    assert.ok(!fs.existsSync(join(c.dir, ".git")));
    assert.equal(stateOf(c.dir, "README.md"), stateOf(root, "README.md"));
  } finally {
    c.remove();
  }
});

test("key files by name; examples and harness scripts are none", () => {
  for (const p of [".env", ".env.local", "a/release.keystore", "a/my-service-account.json", "x.p8"])
    assert.ok(isSecretPath(p), p);
  for (const p of [
    ".env.example",
    ".env.publisher.example",
    ".playdreams/scripts/secret-in-build.mjs",
  ])
    assert.ok(!isSecretPath(p), p);
});
