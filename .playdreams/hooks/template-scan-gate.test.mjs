import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "./template-scan-gate.mjs";

const pending = { engine: { engine: "godot" }, templateScan: { status: "pending" } };
const matched = {
  engine: { engine: "godot" },
  templateScan: { status: "matched", templateId: "mahjong-solitaire" },
};
const legacy = { engine: { engine: "godot" } }; // no templateScan field at all
const unity = { engine: { engine: "unity" }, templateScan: { status: "pending" } };

const noFile = () => false; // target file does not exist yet (a NEW write)
const fileThere = () => true; // target already exists (an edit/extend)

const write = (fp) => ({ tool_name: "Write", tool_input: { file_path: fp } });

test("blocks a NEW game-code write while the scan is pending", () => {
  const d = decide(write("scripts/board_manager.gd"), () => pending, noFile);
  assert.equal(d.block, true);
  assert.match(d.reason, /match-template\.mjs/);
});

test("blocks new .tscn scenes too", () => {
  assert.equal(decide(write("scenes/main.tscn"), () => pending, noFile).block, true);
});

test("a legacy state with no templateScan field reads as pending → blocks", () => {
  assert.equal(decide(write("scripts/x.gd"), () => legacy, noFile).block, true);
});

test("allows once the scan is stamped (matched)", () => {
  assert.equal(decide(write("scripts/new_screen.gd"), () => matched, noFile).block, false);
});

test("allows editing/extending an existing file (not a from-scratch start)", () => {
  assert.equal(decide(write("scripts/board_manager.gd"), () => pending, fileThere).block, false);
});

test("never gates the templates themselves under .playdreams/code-templates/", () => {
  assert.equal(
    decide(
      write(".playdreams/code-templates/mahjong-solitaire/scripts/main.gd"),
      () => pending,
      noFile,
    ).block,
    false,
  );
});

test("ignores non-code writes (docs, config)", () => {
  assert.equal(decide(write("docs/game-brief.md"), () => pending, noFile).block, false);
  assert.equal(decide(write("config/levels.json"), () => pending, noFile).block, false);
});

test("allows test files (GUT/unit are not from-scratch game code)", () => {
  assert.equal(decide(write("tests/test_board.gd"), () => pending, noFile).block, false);
});

test("fails open when there is no project state yet", () => {
  assert.equal(decide(write("scripts/x.gd"), () => null, noFile).block, false);
});

test("gates Unity projects too: blocks a new .cs/.unity while the scan is pending", () => {
  assert.equal(decide(write("Assets/Scripts/Player.cs"), () => unity, noFile).block, true);
  assert.equal(decide(write("Assets/Scenes/Main.unity"), () => unity, noFile).block, true);
});

test("allows Unity writes once the scan is stamped", () => {
  const um = {
    engine: { engine: "unity" },
    templateScan: { status: "matched", templateId: "unity-2d-base" },
  };
  assert.equal(decide(write("Assets/Scripts/Player.cs"), () => um, noFile).block, false);
});

test("fails open for engines without a template catalog (e.g. threejs)", () => {
  const other = { engine: { engine: "threejs" }, templateScan: { status: "pending" } };
  assert.equal(decide(write("src/main.ts"), () => other, noFile).block, false);
});

test("handles Windows backslash paths", () => {
  assert.equal(decide(write("scripts\\board.gd"), () => matched, noFile).block, false);
  assert.equal(decide(write("scripts\\board.gd"), () => pending, noFile).block, true);
});
