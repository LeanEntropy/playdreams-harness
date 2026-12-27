// @policy-exempt: installs the real source tree (slow); the full suite runs it
// A committed build output the shipped runtime LOADS must ship, while every other dist/ dir stays
// build junk. The unified `playdreams` server's Godot bridge imports the committed bundle
// mcp-servers/godot-game-engineering/dist/dispatch.mjs; the segment deny-list once dropped it from
// every install, so the migration probe saw no godot_* tools and never passed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isExcludedPath, STOCK_HASHES_PATH } from "./install-into.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BUNDLE = ".playdreams/mcp-servers/godot-game-engineering/dist/dispatch.mjs";

test("isExcludedPath: the committed Godot dispatch bundle ships; other dist/ files do not", () => {
  assert.equal(isExcludedPath(BUNDLE), false);
  assert.equal(isExcludedPath(BUNDLE.replaceAll("/", "\\")), false);
  assert.equal(
    isExcludedPath(".playdreams/mcp-servers/godot-game-engineering/dist/other.mjs"),
    true,
  );
  assert.equal(
    isExcludedPath(".playdreams/mcp-servers/godot-game-engineering/dist/dispatch.sources.json"),
    true,
  );
  assert.equal(
    isExcludedPath(".playdreams/engines/web/templates/phaser-vite/dist/index.html"),
    true,
  );
  assert.equal(isExcludedPath("Game/dist/dispatch.mjs"), true);
  assert.equal(
    isExcludedPath(".playdreams/mcp-servers/godot-game-engineering/node_modules/dist/dispatch.mjs"),
    true,
  );
});

test("the Godot bridge's import target is exactly the allowlisted bundle", () => {
  const bridge = readFileSync(
    join(REPO_ROOT, ".playdreams/scripts/playdreams-mcp/godot-bridge.mjs"),
    "utf8",
  );
  assert.ok(bridge.includes('"../../mcp-servers/godot-game-engineering/dist/dispatch.mjs"'));
});

test("stock-hashes.json keys the bundle, so an updater can refresh a stale stock copy", () => {
  const stock = JSON.parse(readFileSync(join(REPO_ROOT, STOCK_HASHES_PATH), "utf8"));
  assert.ok(Array.isArray(stock[BUNDLE]) && stock[BUNDLE].length > 0, "bundle has stock hashes");
});

test("stock-hashes.json still knows the oldest shipped version of a module", () => {
  // Without its old hashes an update takes untouched old files for the project's edits.
  const stock = JSON.parse(readFileSync(join(REPO_ROOT, STOCK_HASHES_PATH), "utf8"));
  const oldest = "ac53b2338577d01ace00fbb2084cfa5ce284cb76b557c806857c3e9bb33fa50d"; // git blob 8f2662a9
  assert.ok(stock[".playdreams/scripts/emit-godot.mjs"].includes(oldest));
});
