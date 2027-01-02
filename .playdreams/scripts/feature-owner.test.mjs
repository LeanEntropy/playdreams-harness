import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { resolveFiles, resolveOwners } from "./feature-owner.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function project() {
  const root = makeTempDir("pd-fown-");
  const w = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), typeof body === "string" ? body : JSON.stringify(body));
  };
  w(".playdreams/config.json", { engine: "godot", gameDir: "Game" });
  const contract = (feature, own, shared = []) =>
    w(`docs/features/${feature}.contract.json`, {
      schema: "feature-contract/1",
      feature,
      paths: { own, shared },
    });
  contract("F-STREAK", ["scripts/streak/**"], ["scripts/hud/*.gd"]);
  contract("F-SHOP", ["scripts/shop/**", "scenes/shop.tscn"], ["scripts/hud/coins.gd"]);
  w("docs/features/_unowned.json", {
    globs: ["addons/**", { glob: "project.godot", reason: "engine config" }],
  });
  return root;
}

test("resolve: owned, shared by two features, unowned, unresolved and outside the game dir", () => {
  const root = project();
  const r = resolveFiles(root, [
    "Game/scripts/streak/streak.gd",
    "Game/scripts/hud/coins.gd",
    "Game/scenes/shop.tscn",
    "Game/addons/gut/plugin.cfg",
    path.join(root, "Game", "project.godot"),
    "Game/scripts/mystery.gd",
    "docs/GDD.md",
  ]);
  assert.deepEqual(r.byFeature, {
    "F-STREAK": ["Game/scripts/streak/streak.gd", "Game/scripts/hud/coins.gd"],
    "F-SHOP": ["Game/scripts/hud/coins.gd", "Game/scenes/shop.tscn"],
  });
  assert.deepEqual(r.shared, { "Game/scripts/hud/coins.gd": ["F-SHOP", "F-STREAK"] });
  assert.deepEqual(r.unowned, ["Game/addons/gut/plugin.cfg", "Game/project.godot"]);
  assert.deepEqual(r.unresolved, ["Game/scripts/mystery.gd"], "never a silent 'no feature'");
  assert.deepEqual(r.outside, ["docs/GDD.md"]);
});

test("resolveOwners with gameDir '.': every path is a game path; brace globs alternate", () => {
  const r = resolveOwners(["a/x.gd", "b/y.gd", "c/z.gd"], {
    features: { "F-A": ["{a,b}/*.gd"] },
    unowned: [],
    gameRel: ".",
  });
  assert.deepEqual(r.byFeature, { "F-A": ["a/x.gd", "b/y.gd"] });
  assert.deepEqual(r.unresolved, ["c/z.gd"]);
  assert.deepEqual(r.outside, []);
});
