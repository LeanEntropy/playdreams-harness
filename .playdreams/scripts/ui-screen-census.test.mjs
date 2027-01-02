import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SCOPE_STATE, STATE_DIR } from "./paths.mjs";
import {
  canonicalScreenId,
  census,
  uiConsolidationReady,
  uiConsolidationReadyVerdict,
} from "./ui-screen-census.mjs";

test("canonicalScreenId collapses naming-convention variants to ONE id", () => {
  // the exact cases gpt-5.5 flagged as the double-count risk
  for (const raw of [
    "pause",
    "pause_screen",
    "PauseScreen",
    "scenes/ui/pause_screen.tscn",
    "docs/ui/instances/pause.instance.json",
  ]) {
    assert.equal(canonicalScreenId(raw), "pause", `"${raw}" should normalize to "pause"`);
  }
  assert.equal(canonicalScreenId("gameOver"), "game_over");
  assert.equal(canonicalScreenId("exit_confirm_screen.gd"), "exit_confirm");
});

function tmp() {
  return makeTempDir("ui-census-");
}

test("census unions instances + scenes + code screens, de-duped by canonical id", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, "docs/ui/instances"), { recursive: true });
    mkdirSync(join(root, "scenes/ui"), { recursive: true });
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(
      join(root, "docs/ui/instances/pause.instance.json"),
      JSON.stringify({ screen: "pause_screen", extends: "confirm" }),
    );
    writeFileSync(join(root, "scenes/ui/game_over.tscn"), "[gd_scene]");
    writeFileSync(join(root, "scripts/exit_confirm_screen.gd"), "extends CanvasLayer\n");
    const r = census({ root });
    assert.equal(r.count, 3);
    assert.deepEqual(r.screens.map((s) => s.id).sort(), ["exit_confirm", "game_over", "pause"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the SAME screen across sources counts once (instance + .tscn -> 1)", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, "docs/ui/instances"), { recursive: true });
    mkdirSync(join(root, "scenes/ui"), { recursive: true });
    writeFileSync(
      join(root, "docs/ui/instances/pause.instance.json"),
      JSON.stringify({ screen: "pause_screen" }),
    );
    writeFileSync(join(root, "scenes/ui/pause_screen.tscn"), "[gd_scene]");
    const r = census({ root });
    assert.equal(r.count, 1);
    assert.deepEqual(r.screens[0].sources.sort(), ["instance", "scene"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a *_screen.gd that doesn't extend a UI root is NOT counted", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts/loading_screen.gd"), "extends Node\n"); // not a UI root
    writeFileSync(join(root, "scripts/win_screen.gd"), "extends Control\n"); // counts
    const r = census({ root });
    assert.equal(r.count, 1);
    assert.equal(r.screens[0].id, "win");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("empty project -> count 0 (no crash)", () => {
  const root = tmp();
  try {
    assert.deepEqual(census({ root }), { count: 0, screens: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- consolidation readiness (lane-aware) ---

function threeScreens(root) {
  mkdirSync(join(root, "scenes/ui"), { recursive: true });
  for (const s of ["pause_screen", "game_over", "settings"])
    writeFileSync(join(root, `scenes/ui/${s}.tscn`), "[gd_scene]");
}
const writeState = (root, state) => {
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify({ schemaVersion: 1, ...state }));
};

test("uiConsolidationReadyVerdict: under 3 screens -> not ready; 3+ in production -> ready", () => {
  assert.equal(uiConsolidationReadyVerdict({ count: 2 }).ready, false);
  assert.equal(uiConsolidationReadyVerdict({ count: 3 }).ready, true);
});

test("uiConsolidationReadyVerdict: prototype lane defers to /promote", () => {
  const v = uiConsolidationReadyVerdict({ count: 5, lane: "prototype" });
  assert.equal(v.ready, false);
  assert.match(v.reason, /prototype lane.*\/promote/);
});

test("uiConsolidationReady: prototype lane -> no nudge; production lane unchanged", () => {
  const root = tmp();
  try {
    threeScreens(root);
    const v = uiConsolidationReady({ root });
    assert.deepEqual({ ready: v.ready, count: v.count }, { ready: true, count: 3 });
    writeState(root, { lane: "prototype" });
    assert.equal(uiConsolidationReady({ root }).ready, false);
    writeState(root, { lane: "production" });
    assert.equal(uiConsolidationReady({ root }).ready, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
