import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  ENGINES,
  engineOwnerOf,
  isEngineForeign,
  SHARED_ENGINE_FILES,
  settleForeignCopies,
} from "./engine-files.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const seedEngineTag = (rel) => (rel === "autoloads/screenshot.gd" ? "godot" : null);

test("ENGINES names the three supported engines", () => {
  assert.deepEqual(ENGINES, ["godot", "unity", "web"]);
});

test("engineOwnerOf: one row per ownership rule", () => {
  const rows = [
    // engines/<e>/** -> e
    [".playdreams/engines/godot/agent-extensions/_android-export.md", "godot"],
    [".playdreams/engines/unity/mcp-wrap/cli.mjs", "unity"],
    [".playdreams/engines/web/templates/phaser-vite/package.json", "web"],
    [".playdreams/engines/web/settings.json", "web"],
    // switch metadata shared code reads for ANY engine stays shared
    [".playdreams/engines/godot/mcp.json", null],
    [".playdreams/engines/web/track.json", null],
    [".playdreams/engines/unity/mcp.json", null],
    // a file at the engines/ root is not under any engine
    [".playdreams/engines/PARITY.md", null],
    // an unknown engine dir is not an owner
    [".playdreams/engines/unreal/x.md", null],
    // the bundled Godot engineering MCP server tree
    [".playdreams/mcp-servers/godot-game-engineering/server.ts", "godot"],
    [".playdreams/mcp-servers/godot-game-engineering/resources/_index.json", "godot"],
    // ... but the shared mcp-servers package root is not
    [".playdreams/mcp-servers/package.json", null],
    // the Godot-only code-templates tree
    [".playdreams/code-templates/popup_kit/popup.gd", "godot"],
    // engine-tagged game-facing seeds take their tag
    ["autoloads/screenshot.gd", "godot"],
    // a command only one engine can use; the other commands are nobody's
    [".claude/commands/upgrade-engine.md", "godot"],
    [".claude/commands/game-status.md", null],
    // shared framework
    [".playdreams/scripts/run-web-smoke.mjs", null],
    [".playdreams/scripts/install-into.mjs", null],
    ["CLAUDE.md", null],
  ];
  for (const [rel, owner] of rows) assert.equal(engineOwnerOf(rel, { seedEngineTag }), owner, rel);
  assert.equal(
    engineOwnerOf(".playdreams\\engines\\godot\\VERSION.md"),
    "godot",
    "windows separators normalize",
  );
  assert.equal(engineOwnerOf("autoloads/screenshot.gd"), null, "no seed lookup -> not a seed");
  assert.ok(SHARED_ENGINE_FILES.has("mcp.json") && SHARED_ENGINE_FILES.has("track.json"));
});

test("isEngineForeign: known engine vs another owner; unknown engine fails open", () => {
  const g = ".playdreams/engines/godot/README.md";
  assert.equal(isEngineForeign(g, "web"), true);
  assert.equal(isEngineForeign(g, "unity"), true);
  assert.equal(isEngineForeign(g, "godot"), false);
  for (const e of [null, undefined, "", "unreal"])
    assert.equal(isEngineForeign(g, e), false, `engine ${e} ships everything`);
  assert.equal(isEngineForeign(".playdreams/engines/godot/mcp.json", "web"), false, "shared");
  assert.equal(isEngineForeign(".playdreams/scripts/a.mjs", "web"), false, "framework");
  assert.equal(isEngineForeign("autoloads/screenshot.gd", "web", { seedEngineTag }), true);
});

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test("settleForeignCopies: stock removed (and emptied dirs), customized kept, dry run removes nothing", () => {
  const root = makeTempDir("engine-files-");
  try {
    put(root, "a/b/stock.txt", "STOCK");
    put(root, "a/b/custom.txt", "MINE");
    put(root, "c/d/only.txt", "STOCK");
    const isStock = (t) => String(t) === "STOCK";
    const dry = settleForeignCopies({
      targetRoot: root,
      dests: ["a/b/stock.txt", "c/d/only.txt", "a/b/custom.txt", "absent.txt"],
      isStock,
      dryRun: true,
    });
    assert.deepEqual(dry.removed, ["a/b/stock.txt", "c/d/only.txt"]);
    assert.deepEqual(dry.kept, ["a/b/custom.txt"]);
    assert.ok(existsSync(join(root, "a/b/stock.txt")), "dry run removes nothing");

    const real = settleForeignCopies({
      targetRoot: root,
      dests: ["a/b/stock.txt", "c/d/only.txt", "a/b/custom.txt"],
      isStock,
    });
    assert.deepEqual(real.removed, ["a/b/stock.txt", "c/d/only.txt"]);
    assert.ok(!existsSync(join(root, "a/b/stock.txt")));
    assert.equal(readFileSync(join(root, "a/b/custom.txt"), "utf8"), "MINE");
    assert.ok(!existsSync(join(root, "c")), "dirs emptied by the removal are removed");
    assert.ok(existsSync(join(root, "a/b")), "a dir still holding a kept file stays");
    assert.ok(existsSync(root), "never removes the target root itself");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
