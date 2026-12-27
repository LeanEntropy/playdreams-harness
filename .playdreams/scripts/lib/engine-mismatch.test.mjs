import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  alignNewGame,
  alignTemplateClone,
  editorWarning,
  firstSighting,
  godotMismatch,
  mismatchContext,
  mismatchStatusLine,
  mismatchText,
  SEEN_REL,
} from "./engine-mismatch.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { unityMismatchWarning } from "./unity-mismatch.mjs";

const MAP = ".playdreams/engine-maps/godot.json";
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const read = (root, rel) => readFileSync(join(root, rel), "utf8");
const godot = (features, scene = "res://main.tscn") =>
  `config_version=5\n[application]\nrun/main_scene="${scene}"\nconfig/features=PackedStringArray(${features})\n`;
function game(features, scene) {
  const root = makeTempDir("engine-mismatch-");
  put(root, ".playdreams/config.json", '{"engine":"godot","engineVersions":{}}');
  put(root, MAP, '{"engine":"godot","engineVersion":null}');
  put(root, "project.godot", godot(features, scene));
  return root;
}
const M = { game: "4.7", computer: "4.8" };

test("another minor version is a difference; a patch, an equal or an unknown one is not", () => {
  assert.deepEqual(godotMismatch({ root: game('"4.7"'), installed: "4.8" }), M);
  assert.deepEqual(godotMismatch({ root: game('"C#", "4.7"'), installed: "4.8" }), M);
  assert.equal(godotMismatch({ root: game('"4.8.0"'), installed: "4.8" }), null);
  assert.equal(godotMismatch({ root: game('"4.8"'), installed: "4.8" }), null);
  assert.equal(godotMismatch({ root: game('"4.7"'), installed: undefined }), null);
  assert.equal(godotMismatch({ root: game('"Mobile"'), installed: "4.8" }), null);
});

test("the empty starter project is not a game on 4.7 yet", () => {
  assert.equal(godotMismatch({ root: game('"4.7"', ""), installed: "4.8" }), null);
});

test("the message: both versions, nothing changed, the two choices", () => {
  assert.equal(
    mismatchText(M),
    "This game is on Godot 4.7, but this computer has Godot 4.8. Nothing was changed. You choose: stay on 4.7 (set GODOT_BIN in .env to a Godot 4.7 program, then restart Claude Code), or move to 4.8 (run /upgrade-engine 4.8, then test the game).",
  );
  assert.match(mismatchContext(M), /^\[engine\] This game .*ask the user which one; never decide/);
  assert.match(mismatchStatusLine(M), /game is on Godot 4\.7, this computer has Godot 4\.8/);
  assert.equal(mismatchStatusLine(null), "");
});

test("an older Godot needs --downgrade; one below the minimum offers no move", () => {
  assert.match(mismatchText({ game: "4.8", computer: "4.7" }), /\/upgrade-engine 4\.7 --downgrade/);
  assert.doesNotMatch(mismatchText({ game: "4.7", computer: "4.5" }), /upgrade-engine/);
});

test("said once per pair of versions, beside the untested-version records", () => {
  const root = game('"4.7"');
  put(root, SEEN_REL, '{"godot@4.9":"t"}');
  assert.equal(firstSighting({ root, mismatch: M }), true);
  assert.equal(firstSighting({ root, mismatch: M }), false);
  assert.equal(firstSighting({ root, mismatch: { game: "4.7", computer: "4.9" } }), true);
  assert.equal(JSON.parse(read(root, SEEN_REL))["godot@4.9"], "t");
});

test("a new game's starter files take the chosen version; an existing game never does", () => {
  const fresh = game('"4.7", "GL Compatibility"', "");
  assert.deepEqual(alignNewGame({ root: fresh, version: "4.8" }), ["project.godot", MAP]);
  assert.match(read(fresh, "project.godot"), /PackedStringArray\("4\.8", "GL Compatibility"\)/);
  assert.equal(JSON.parse(read(fresh, MAP)).engineVersion, "4.8");
  assert.deepEqual(alignNewGame({ root: fresh, version: "4.8" }), []);
  const real = game('"4.7"');
  const before = [read(real, "project.godot"), read(real, MAP)];
  assert.deepEqual(alignNewGame({ root: real, version: "4.8" }), []);
  assert.deepEqual([read(real, "project.godot"), read(real, MAP)], before);
});

test("a fresh clone of an older template takes the project's version, a newer one keeps its own", () => {
  const older = game('"4.7"');
  assert.equal(alignTemplateClone({ root: older, version: "4.8" }), true);
  assert.match(read(older, "project.godot"), /"4\.8"/);
  const newer = game('"4.8"');
  assert.equal(alignTemplateClone({ root: newer, version: "4.7" }), false);
  assert.equal(alignTemplateClone({ root: newer, version: null, installed: () => null }), false);
  const unset = game('"4.7"');
  assert.equal(alignTemplateClone({ root: unset, version: null, installed: () => "4.8" }), true);
  assert.match(read(newer, "project.godot"), /"4\.8"/);
});

test("editorWarning names both versions; none when they agree", () => {
  assert.match(editorWarning(M), /on Godot 4\.7.*is Godot 4\.8.*without saving/);
  assert.equal(editorWarning(null), "");
});

test("Unity: another minor version warns; a patch or a path without a version does not", () => {
  const root = makeTempDir("engine-mismatch-u-");
  put(root, "ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.3.21f1\n");
  const at = (v) => ({ project: root, unity: `C:/Hub/Editor/${v}/Editor/Unity.exe` });
  assert.match(unityMismatchWarning(at("6000.7.1f1")), /on Unity 6000\.3\.21f1.*6000\.7\.1f1/);
  assert.equal(unityMismatchWarning(at("6000.3.22f1")), "");
  assert.equal(unityMismatchWarning({ project: root, unity: "Unity" }), "");
  assert.equal(unityMismatchWarning({ project: join(root, "no"), unity: "x" }), "");
});
