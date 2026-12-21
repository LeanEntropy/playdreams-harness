import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  autoloadPath,
  installDecision,
  installPopupKit,
  KIT_RES_DIR,
  withUISkinAutoload,
} from "./install-popup-kit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

test("autoloadPath points at the installed res:// location", () => {
  assert.equal(autoloadPath(), 'UISkin="*res://ui/popup_kit/skin_manager.gd"');
});

test("withUISkinAutoload appends into an existing [autoload] section, before the next section", () => {
  const src = [
    "[application]",
    'config/name="X"',
    "",
    "[autoload]",
    "",
    'GameState="*res://autoload/game_state.gd"',
    "",
    "[display]",
    "window/size/viewport_width=720",
    "",
  ].join("\n");
  const out = withUISkinAutoload(src);
  assert.match(out, /UISkin="\*res:\/\/ui\/popup_kit\/skin_manager\.gd"/);
  // UISkin must land inside [autoload], i.e. before [display].
  assert.ok(out.indexOf("UISkin=") < out.indexOf("[display]"));
  assert.ok(out.indexOf("[autoload]") < out.indexOf("UISkin="));
  // The other section survives intact.
  assert.match(out, /\[display\]\nwindow\/size\/viewport_width=720/);
});

test("withUISkinAutoload is idempotent (already registered → unchanged)", () => {
  const src = ["[autoload]", "", 'UISkin="*res://ui/popup_kit/skin_manager.gd"', ""].join("\n");
  assert.equal(withUISkinAutoload(src), src);
});

test("withUISkinAutoload creates an [autoload] section when the file has none", () => {
  const src = '[application]\nconfig/name="X"\n';
  const out = withUISkinAutoload(src);
  assert.match(out, /\[autoload\]\n\nUISkin="\*res:\/\/ui\/popup_kit\/skin_manager\.gd"\n/);
});

test("installDecision: absent→copy, present→skip, present+force→overwrite", () => {
  assert.equal(installDecision({ destExists: false }), "copy");
  assert.equal(installDecision({ destExists: true }), "skip");
  assert.equal(installDecision({ destExists: true, force: true }), "overwrite");
});

test("installPopupKit copies the tree into <gameDir>/ui/popup_kit and registers the autoload", () => {
  const root = makeTempDir("popupkit-");
  try {
    // Fake harness kit source with a nested file.
    const kit = join(root, ".playdreams", "code-templates", "popup_kit");
    mkdirSync(join(kit, "components"), { recursive: true });
    writeFileSync(join(kit, "skin_manager.gd"), "extends Node\n");
    writeFileSync(join(kit, "components", "cta_button.tscn"), "[gd_scene]\n");
    // Fake game project under gameDir "Game".
    mkdirSync(join(root, "Game"), { recursive: true });
    writeFileSync(join(root, "Game", "project.godot"), "[autoload]\n\n");

    const report = installPopupKit({ repoRoot: root, gameDir: "Game" });
    assert.equal(report.ok, true);
    assert.equal(report.decision, "copy");
    assert.ok(existsSync(join(root, "Game", "ui", "popup_kit", "skin_manager.gd")));
    assert.ok(existsSync(join(root, "Game", "ui", "popup_kit", "components", "cta_button.tscn")));
    assert.equal(report.autoloadChanged, true);
    const pg = readFileSync(join(root, "Game", "project.godot"), "utf8");
    assert.match(pg, /UISkin="\*res:\/\/ui\/popup_kit\/skin_manager\.gd"/);

    // Second run is a no-op: kit present → skip, autoload already there.
    const again = installPopupKit({ repoRoot: root, gameDir: "Game" });
    assert.equal(again.decision, "skip");
    assert.equal(again.autoloadChanged, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("installPopupKit fails cleanly when the kit source is missing", () => {
  const root = makeTempDir("popupkit-nosrc-");
  try {
    const report = installPopupKit({ repoRoot: root, gameDir: "." });
    assert.equal(report.ok, false);
    assert.match(report.error, /kit source missing/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("KIT_RES_DIR is the fixed conventional path", () => {
  assert.equal(KIT_RES_DIR, "ui/popup_kit");
});
