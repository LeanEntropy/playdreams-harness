// @policy-test
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { spawnSync } from "./lib/env-child.mjs";
import { isolatedUserEnv, userDataRoot } from "./lib/isolated-user-dir.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const recipePath = new URL(
  "../mcp-servers/godot-game-engineering/resources/recipes/save-load-json.json",
  import.meta.url,
);
const recipe = JSON.parse(readFileSync(recipePath, "utf8"));
const body = (name) => recipe.gdscript.split("func " + name + "(")[1]?.split("\nfunc ")[0] ?? "";

test("the save recipe is unverified and explains recovery without discarding the file", () => {
  assert.notEqual(recipe.confidence, "verified");
  assert.equal(recipe.confidence, "unverified");
  const recovery = JSON.stringify(recipe.error_recovery);
  assert.doesNotMatch(recovery, /delete/i);
  assert.match(recovery, /kept|preserved/i);
  assert.match(recovery, /refus/i);
});

test("a nonempty invalid save is copied to a timestamped backup and returns null", () => {
  const load = body("_load_raw");
  assert.match(load, /get_length\(\) == 0/);
  assert.match(load, /JSON\.parse_string[\s\S]+\.corrupt-[\s\S]+Time\.get_unix_time_from_system/);
  assert.match(load, /DirAccess\.copy_absolute\([\s\S]+return null/);
  assert.doesNotMatch(load, /FileAccess\.WRITE|\.remove\(/);
});

for (const name of ["save_game", "save_json"]) {
  test(name + " refuses to write after a failed load", () => {
    const fn = body(name);
    assert.match(fn, /-> bool:/);
    assert.doesNotMatch(fn, /FileAccess\.WRITE/);
    const write = fn.indexOf("_save_raw(");
    assert.ok(write > 0);
    assert.match(
      fn.slice(0, write),
      /_load_raw\(\)[\s\S]*== null:\s+push_error\(.+\)\s+return false/,
    );
    assert.match(fn, /return _save_raw\(/);
  });
}

test("live save recipe preserves the original bytes and backup for both writers", (t) => {
  const bin = process.env.GODOT_BIN;
  if (!bin) return t.skip("GODOT_BIN is unset");
  const root = makeTempDir("save-recipe-");
  const env = isolatedUserEnv(spawnEnvForTests(), root);
  const dir = path.join(userDataRoot(root), "SaveRecipeTest");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(root, "project.godot"), '[application]\nconfig/name="SaveRecipeTest"\n');
  writeFileSync(path.join(root, "save_manager.gd"), recipe.gdscript);
  const file = path.join(dir, "savegame.json");
  const bytes = Buffer.from('{"progress": 19,\r\n');
  writeFileSync(file, bytes);
  writeFileSync(path.join(root, "check.gd"), `extends SceneTree
func _initialize() -> void:
	var manager = preload("res://save_manager.gd").new()
	if OS.get_user_data_dir().simplify_path() != ${JSON.stringify(dir.replaceAll("\\", "/"))}:
		quit(2)
		return
	var full = manager.save_game({})
	var single = manager.save_json("score", 42)
	manager.free()
	print("REFUSED=", full == false and single == false)
	quit()
`);
  const run = spawnSync(bin, ["--headless", "--path", root, "--script", "res://check.gd"], {
    env,
    encoding: "utf8",
    timeout: 30000,
  });
  if (run.error?.code === "ENOENT") return t.skip("GODOT_BIN unavailable");
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /REFUSED=true/, run.stderr);
  assert.deepEqual(readFileSync(file), bytes);
  const backups = readdirSync(dir).filter((f) => /^savegame\.json\.corrupt-\d+/.test(f));
  assert.ok(backups.length > 0);
  for (const backup of backups) assert.deepEqual(readFileSync(path.join(dir, backup)), bytes);
});
