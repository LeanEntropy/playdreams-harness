// levels/** belongs to Civi (plan 6.1, owner decision D7); audio/** stays shared (no audio agent).
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyPath, ownershipDecision } from "./ownership.mjs";

const LEVELS = ["levels/level_01.json", "levels/world2/level_07.tres", "levels\\pack\\a.json"];

test("levels/** classifies as civi, also under a gameDir", () => {
  for (const p of LEVELS) assert.equal(classifyPath(p), "civi", p);
  assert.equal(classifyPath("Game/levels/level_01.json", "Game"), "civi");
});

test("only a root levels/ dir is Civi's: scene and data paths keep their owners", () => {
  assert.equal(classifyPath("scenes/levels/level_01.tscn"), "dev");
  assert.equal(classifyPath("data/levels.json"), "shared");
  assert.equal(classifyPath("levels.json"), "shared");
});

test("Civi may write levels/**; Jen, Dani and dev are denied with Civi named", () => {
  for (const p of LEVELS) assert.equal(ownershipDecision("civi", p).block, false, p);
  for (const track of ["jen", "dani", "dev"]) {
    const d = ownershipDecision(track, "levels/level_01.json");
    assert.equal(d.block, true, track);
    assert.equal(d.cls, "civi");
    assert.match(d.reason, /Civi \(design docs/);
  }
});

test("audio/** stays shared: every track may write it", () => {
  assert.equal(classifyPath("audio/music/theme.ogg"), "shared");
  for (const track of ["civi", "jen", "dani", "dev"])
    assert.equal(ownershipDecision(track, "audio/sfx/jump.wav").block, false, track);
});
