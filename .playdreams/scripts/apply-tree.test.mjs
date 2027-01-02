import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { applyTree, isCriticalUnityPath } from "./apply-tree.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function makeTree(files) {
  const root = makeTempDir("apply-tree-src-");
  for (const [rel, body] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  return root;
}
function makeDest(files = {}) {
  const root = makeTempDir("apply-tree-dst-");
  for (const [rel, body] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  return root;
}
const clean = (...roots) => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
};

test("godot apply copies the WHOLE tree (not just scripts/scenes) into an empty project", () => {
  const src = makeTree({
    "scripts/main.gd": "m",
    "addons/plugin/tool.gd": "t",
    "project.godot": "p",
  });
  const dst = makeDest();
  try {
    const { copied, skipped } = applyTree({ srcRoot: src, destRoot: dst, engine: "godot" });
    assert.equal(skipped.length, 0);
    assert.deepEqual(copied.sort(), ["addons/plugin/tool.gd", "project.godot", "scripts/main.gd"]);
    assert.ok(
      existsSync(join(dst, "addons", "plugin", "tool.gd")),
      "non-standard dir copied (proves no INCLUDE_DIRS gate)",
    );
  } finally {
    clean(src, dst);
  }
});

test("godot apply is non-destructive: existing files are preserved", () => {
  const src = makeTree({ "scripts/main.gd": "TEMPLATE" });
  const dst = makeDest({ "scripts/main.gd": "MY WORK" });
  try {
    const { copied, skipped } = applyTree({ srcRoot: src, destRoot: dst, engine: "godot" });
    assert.deepEqual(skipped, ["scripts/main.gd"]);
    assert.equal(copied.length, 0);
    assert.equal(readFileSync(join(dst, "scripts", "main.gd"), "utf8"), "MY WORK");
  } finally {
    clean(src, dst);
  }
});

test("isCriticalUnityPath flags ProjectSettings, manifest, scenes, asmdefs", () => {
  for (const p of [
    "ProjectSettings/ProjectSettings.asset",
    "Packages/manifest.json",
    "Assets/Scenes/Main.unity",
    "Assets/Game.asmdef",
  ]) {
    assert.equal(isCriticalUnityPath(p), true, p);
  }
  assert.equal(isCriticalUnityPath("Assets/Scripts/Player.cs"), false);
});

test("unity apply copies an asset together with its .meta into an empty project", () => {
  const src = makeTree({
    "Assets/Scripts/Player.cs": "class P{}",
    "Assets/Scripts/Player.cs.meta": "guid: abc",
  });
  const dst = makeDest();
  try {
    const { copied } = applyTree({ srcRoot: src, destRoot: dst, engine: "unity" });
    assert.ok(copied.includes("Assets/Scripts/Player.cs"));
    assert.ok(copied.includes("Assets/Scripts/Player.cs.meta"), ".meta copied alongside its asset");
  } finally {
    clean(src, dst);
  }
});

test("unity apply skips a whole asset+.meta pair atomically when either member already exists", () => {
  const src = makeTree({
    "Assets/Scripts/Player.cs": "TEMPLATE",
    "Assets/Scripts/Player.cs.meta": "guid: NEW",
  });
  const dst = makeDest({ "Assets/Scripts/Player.cs": "MY WORK" }); // .meta absent in dest
  try {
    const { copied, skipped } = applyTree({ srcRoot: src, destRoot: dst, engine: "unity" });
    assert.deepEqual(skipped.sort(), ["Assets/Scripts/Player.cs", "Assets/Scripts/Player.cs.meta"]);
    assert.equal(
      copied.length,
      0,
      "must NOT copy the .meta while skipping the asset (would orphan the GUID)",
    );
    assert.equal(existsSync(join(dst, "Assets/Scripts/Player.cs.meta")), false);
  } finally {
    clean(src, dst);
  }
});

test("unity apply FAILS LOUDLY on a critical-file conflict instead of half-merging", () => {
  const src = makeTree({ "ProjectSettings/ProjectSettings.asset": "NEW", "Assets/A.cs": "a" });
  const dst = makeDest({ "ProjectSettings/ProjectSettings.asset": "EXISTING" });
  try {
    assert.throws(
      () => applyTree({ srcRoot: src, destRoot: dst, engine: "unity" }),
      /conflict|ProjectSettings/i,
    );
    assert.equal(
      existsSync(join(dst, "Assets", "A.cs")),
      false,
      "nothing copied when a critical conflict aborts the apply",
    );
  } finally {
    clean(src, dst);
  }
});
