// @policy-exempt: installs the real source tree (slow); the full suite runs it
// A committed build output the shipped runtime LOADS must ship, while every other dist/ dir stays
// build junk. The unified `playdreams` server's Godot bridge imports the committed bundle
// mcp-servers/godot-game-engineering/dist/dispatch.mjs; the segment deny-list once dropped it from
// every install, so the migration probe saw no godot_* tools and never passed.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { install, isExcludedPath, STOCK_HASHES_PATH } from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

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

test("a real godot install ships dispatch.mjs (and the web install withholds it)", () => {
  for (const [engine, expected] of [
    ["godot", true],
    ["web", false],
  ]) {
    const tgt = makeTempDir(`bundle-${engine}-`);
    try {
      install({
        sourceRoot: REPO_ROOT,
        targetRoot: tgt,
        engine,
        includeCodeTemplates: false,
      });
      assert.equal(existsSync(join(tgt, BUNDLE)), expected, `${engine}: bundle shipped?`);
      assert.equal(
        existsSync(
          join(tgt, ".playdreams/mcp-servers/godot-game-engineering/dist/dispatch.sources.json"),
        ),
        false,
      );
    } finally {
      rmSync(tgt, { recursive: true, force: true });
    }
  }
});

test("stock-hashes.json keys the bundle, so an updater can refresh a stale stock copy", () => {
  const stock = JSON.parse(readFileSync(join(REPO_ROOT, STOCK_HASHES_PATH), "utf8"));
  assert.ok(Array.isArray(stock[BUNDLE]) && stock[BUNDLE].length > 0, "bundle has stock hashes");
});
