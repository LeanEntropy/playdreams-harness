// The Unity build copy: equal to the project, without writing to it, and without deleting a stranger's
// files.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { isInside, syncBuildCopy } from "./unity-build-copy.mjs";

function put(root, files) {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
}
const read = (...p) => readFileSync(join(...p), "utf8");

test("the first copy takes the project without Library, Temp, Logs, Builds and dot folders", () => {
  const dir = makeTempDir("ubc-");
  const p = join(dir, "game");
  const c = join(dir, "copy");
  put(p, {
    "Assets/A.cs": "a",
    "Assets/Library/keep.txt": "nested folders of that name are the game's",
    "ignored.txt": "copied: the game may read it",
    ".editorconfig": "x",
    "Library/x": "",
    "Temp/x": "",
    "Logs/x": "",
    "Builds/x": "",
    ".git/x": "",
  });
  assert.equal(syncBuildCopy(p, c).copied, 4);
  assert.deepEqual(readdirSync(c).sort(), [
    ".editorconfig",
    "Assets",
    "ignored.txt",
    "playdreams-build-copy.json",
  ]);
  assert.equal(read(c, "Assets/Library/keep.txt").slice(0, 6), "nested");
});

test("a later copy takes only what changed, undoes what Unity wrote, and keeps Library", () => {
  const dir = makeTempDir("ubc-");
  const p = join(dir, "game");
  const c = join(dir, "copy");
  put(p, { "Assets/A.cs": "a", "Assets/B.cs": "b", "ProjectSettings/P.asset": "1" });
  syncBuildCopy(p, c);
  put(c, {
    "Library/cache": "kept",
    ".utmp/cmake": "kept",
    "build/log": "Unity's",
    "ProjectSettings/P.asset": "written by Unity",
    "ProjectSettings/New.asset": "written by Unity",
  });
  assert.equal(syncBuildCopy(p, c).copied, 1);
  assert.equal(read(c, "ProjectSettings/P.asset"), "1");
  assert.ok(!existsSync(join(c, "ProjectSettings/New.asset")));
  assert.ok(!existsSync(join(c, "build")));
  assert.equal(read(c, "Library/cache"), "kept");
  assert.equal(read(c, ".utmp/cmake"), "kept");
  rmSync(join(p, "Assets/B.cs"));
  writeFileSync(join(p, "Assets/A.cs"), "a2");
  syncBuildCopy(p, c);
  assert.deepEqual(readdirSync(join(c, "Assets")), ["A.cs"]);
  assert.equal(read(c, "Assets/A.cs"), "a2");
});

test("NEGATIVE CONTROL: a folder that is not this project's copy is refused and left alone", () => {
  const dir = makeTempDir("ubc-");
  put(dir, { "game/Assets/A.cs": "a", "other/Assets/A.cs": "o", "docs/thesis.txt": "mine" });
  assert.throws(() => syncBuildCopy(join(dir, "game"), join(dir, "docs")), /is not empty/);
  assert.equal(read(dir, "docs/thesis.txt"), "mine");
  syncBuildCopy(join(dir, "other"), join(dir, "copy"));
  assert.throws(() => syncBuildCopy(join(dir, "game"), join(dir, "copy")), /not the build copy/);
  assert.equal(read(dir, "copy/Assets/A.cs"), "o");
});

test("a copy inside the project does not copy itself", () => {
  const p = makeTempDir("ubc-");
  put(p, { "Assets/A.cs": "a" });
  const c = join(p, ".playdreams/var/cache/x");
  syncBuildCopy(p, c);
  syncBuildCopy(p, c);
  assert.deepEqual(readdirSync(c).sort(), ["Assets", "playdreams-build-copy.json"]);
});

test("a linked folder is copied as files; a link to its own parent is refused", (t) => {
  const dir = makeTempDir("ubc-");
  put(dir, { "game/Assets/A.cs": "a", "shared/S.cs": "s" });
  try {
    symlinkSync(join(dir, "shared"), join(dir, "game/Assets/Shared"), "junction");
  } catch {
    return t.skip("this machine cannot make links");
  }
  syncBuildCopy(join(dir, "game"), join(dir, "copy"));
  assert.equal(read(dir, "copy/Assets/Shared/S.cs"), "s");
  symlinkSync(join(dir, "game"), join(dir, "game/Assets/Loop"), "junction");
  assert.throws(() => syncBuildCopy(join(dir, "game"), join(dir, "copy")), /link to a folder/);
});

test("a local package outside the project gets an absolute path, in the copy only", () => {
  const dir = makeTempDir("ubc-");
  const text = JSON.stringify({
    dependencies: { a: "file:../../shared", b: "file:inside.tgz", c: "1.0.0" },
  });
  put(dir, { "game/Packages/manifest.json": text });
  syncBuildCopy(join(dir, "game"), join(dir, "copy"));
  const got = JSON.parse(read(dir, "copy/Packages/manifest.json")).dependencies;
  assert.equal(got.a, `file:${join(dir, "shared").replaceAll("\\", "/")}`);
  assert.deepEqual([got.b, got.c], ["file:inside.tgz", "1.0.0"]);
  assert.equal(read(dir, "game/Packages/manifest.json"), text);
});

test("isInside: the folder itself and its contents, not a neighbour with the same start", () => {
  const dir = makeTempDir("ubc-");
  assert.ok(isInside(dir, dir));
  assert.ok(isInside(dir, join(dir, "a/b")));
  assert.ok(!isInside(join(dir, "game"), join(dir, "game2")));
});
