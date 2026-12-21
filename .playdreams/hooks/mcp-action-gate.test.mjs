// The MCP write-action gate: the 11 writers of pd-godot-engineering run the
// SAME cores as the Write path, the 5 read-only tools are untouched, and a
// caller-supplied project_path outside the game root fails CLOSED.
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import {
  baseAction,
  decide,
  isGodotMcpTool,
  READ_ONLY_ACTIONS,
  targetForAction,
  WRITE_ACTIONS,
} from "./mcp-action-gate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === "win32";
// A synthetic cwd: every I/O the gate does is injected below, so no disk is touched.
const CWD = WIN ? "C:\\repo" : "/repo";
const OUTSIDE = WIN ? "C:\\elsewhere\\other-game" : "/elsewhere/other-game";

const SCANNED = () => ({ engine: { engine: "godot" }, templateScan: { status: "matched" } });
const PENDING = () => ({ engine: { engine: "godot" }, templateScan: { status: "pending" } });

// Defaults: game at the repo root, scan stamped, no persona adopted, nothing on disk.
function call(tool_name, tool_input, opts = {}) {
  return decide(
    { tool_name: `mcp__pd_godot_engineering__${tool_name}`, tool_input },
    {
      cwd: CWD,
      gameRoot: ".",
      gameDir: ".",
      getState: SCANNED,
      fileExists: () => false,
      track: "orchestrator",
      ...opts,
    },
  );
}

// ── tool classification ───────────────────────────────────────────────────────

test("baseAction strips both the underscore and the hyphen server-id forms", () => {
  assert.equal(baseAction("mcp__pd_godot_engineering__create_scene"), "create_scene");
  assert.equal(baseAction("mcp__pd-godot-engineering__create_scene"), "create_scene");
  assert.equal(baseAction("mcp__pd_asset_bank__search_assets"), null);
  assert.equal(baseAction("Write"), null);
  assert.equal(isGodotMcpTool("mcp__godot_game_engineering__validate_project"), true); // legacy
  assert.equal(isGodotMcpTool("Write"), false);
});

test("the hyphen tool-id form is gated identically (form-drift insurance)", (t) => {
  // No injected track: the ownership core resolves writers from `root`. An empty temp root holds no
  // active-track marker or claims, so the live session's adopted persona can never leak in.
  const root = makeTempDir("mcp-action-gate-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const d = decide(
    {
      tool_name: "mcp__pd-godot-engineering__create_scene",
      tool_input: { project_path: ".", scene_path: "scenes/new.tscn" },
    },
    { cwd: CWD, gameRoot: ".", gameDir: ".", getState: PENDING, fileExists: () => false, root },
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /Template scan not recorded/);
});

test("every tool in action-tools.ts is classified as a writer or read-only (drift guard)", () => {
  const src = readFileSync(
    join(HERE, "..", "mcp-servers", "godot-game-engineering", "action-tools.ts"),
    "utf8",
  );
  const names = [...src.matchAll(/\bname: "([a-z_]+)"/g)].map((m) => m[1]);
  assert.equal(names.length, 16, "action-tools.ts should declare 16 tools");
  assert.equal(WRITE_ACTIONS.size, 11);
  assert.equal(READ_ONLY_ACTIONS.size, 5);
  for (const n of names) {
    assert.ok(
      WRITE_ACTIONS.has(n) || READ_ONLY_ACTIONS.has(n),
      `tool "${n}" is in neither WRITE_ACTIONS nor READ_ONLY_ACTIONS` +
        ` — classify it in mcp-action-gate.mjs`,
    );
  }
});

test("the 5 read-only tools pass through untouched, even with the scan pending", () => {
  for (const t of READ_ONLY_ACTIONS) {
    const d = call(t, { project_path: OUTSIDE, error_log: "boom" }, { getState: PENDING });
    assert.equal(d.block, false, `${t} must not be gated`);
  }
});

test("a tool from another MCP server is not this gate's business", () => {
  const d = decide(
    { tool_name: "mcp__pd_asset_bank__import_assets", tool_input: { project_path: OUTSIDE } },
    { cwd: CWD, gameRoot: ".", getState: PENDING },
  );
  assert.equal(d.block, false);
});

// ── the 11-writer path-mapping table ──────────────────────────────────────────

const MAPPING = [
  ["create_scene", { scene_path: "scenes/player.tscn" }, "scenes/player.tscn"],
  ["add_node_to_scene", { scene_path: "scenes/level.tscn" }, "scenes/level.tscn"],
  ["connect_signal", { scene_path: "scenes/hud.tscn" }, "scenes/hud.tscn"],
  ["instance_scene", { target_scene_path: "scenes/world.tscn" }, "scenes/world.tscn"],
  ["remove_node_from_scene", { scene_path: "scenes/level.tscn" }, "scenes/level.tscn"],
  ["set_node_property", { scene_path: "scenes/level.tscn" }, "scenes/level.tscn"],
  ["create_resource", { resource_path: "resources/ui.tres" }, "resources/ui.tres"],
  ["set_project_setting", {}, "project.godot"],
  ["register_autoload", {}, "project.godot"],
  ["add_input_action", {}, "project.godot"],
  ["set_collision_layers", {}, "project.godot"],
];

test("each of the 11 writers maps its args to the file the handler actually writes", () => {
  assert.equal(MAPPING.length, 11);
  for (const [tool, args, expected] of MAPPING) {
    assert.equal(targetForAction(tool, args), expected, `${tool} target`);
    // and the resolved repo-relative file the gate hands to the cores:
    const d = call(tool, { project_path: ".", ...args });
    assert.equal(d.block, false, `${tool} should pass with a stamped scan`);
    assert.equal(d.file, expected, `${tool} resolved file`);
  }
});

test("a game under config.gameDir maps the target under that subdir", () => {
  const d = call(
    "create_scene",
    { project_path: "Game", scene_path: "scenes/player.tscn" },
    { gameRoot: "Game", gameDir: "Game" },
  );
  assert.equal(d.block, false);
  assert.equal(d.file, "Game/scenes/player.tscn");
});

test("an ABSOLUTE project_path inside the game root is accepted and mapped", () => {
  const d = call(
    "create_resource",
    { project_path: resolve(CWD, "Game"), resource_path: "resources/theme.tres" },
    { gameRoot: "Game", gameDir: "Game" },
  );
  assert.equal(d.block, false);
  assert.equal(d.file, "Game/resources/theme.tres");
});

// ── the fail-closed boundary (review M3/MN2) ──────────────────────────────────

test("project_path OUTSIDE the game root fails CLOSED (the gate-bypass hole)", () => {
  const d = call("create_scene", { project_path: OUTSIDE, scene_path: "scenes/x.tscn" });
  assert.equal(d.block, true);
  assert.match(d.reason, /outside the game root/);
  assert.match(d.reason, /BLOCKED \(mcp-action\)/);
});

test("the repo root fails closed when the game lives in a gameDir subdir", () => {
  const d = call(
    "set_project_setting",
    { project_path: ".", section: "application", key: "config/name", value: '"X"' },
    { gameRoot: "Game", gameDir: "Game" },
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /outside the game root/);
});

test("a scene_path that escapes the project with ../.. fails closed", () => {
  const d = call("create_scene", {
    project_path: ".",
    scene_path: "../../evil/pwn.tscn",
  });
  assert.equal(d.block, true);
  assert.match(d.reason, /escapes the game root/);
});

test("a missing project_path fails closed", () => {
  const d = call("create_scene", { scene_path: "scenes/x.tscn" });
  assert.equal(d.block, true);
  assert.match(d.reason, /no project_path/);
});

test("a missing target arg fails closed", () => {
  const d = call("create_scene", { project_path: "." });
  assert.equal(d.block, true);
  assert.match(d.reason, /missing its target path \(scene_path\)/);
});

// ── the reused Write-path cores ───────────────────────────────────────────────

test("reference-production core: a synthesized .tscn write on a reference project is blocked", () => {
  // A reference ledger (mode under project.mode, the shape the route writes) with the template scan
  // stamped so THAT core allows — the reference-production core is the one that must fire, refusing a
  // game-code write whose intake/absence preconditions are unmet.
  const REF = () => ({
    project: { mode: "reference" },
    engine: { engine: "godot" },
    templateScan: { status: "matched" },
  });
  const d = call(
    "create_scene",
    { project_path: ".", scene_path: "scenes/player.tscn", root_name: "P" },
    { getState: REF },
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /reference lane/i);
});

test("template-scan gate: pending blocks the first NEW .tscn, a stamped scan allows it", () => {
  const args = { project_path: ".", scene_path: "scenes/player.tscn", root_name: "P" };
  const blocked = call("create_scene", args, { getState: PENDING });
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /Template scan not recorded/);
  assert.match(blocked.reason, /match-template\.mjs/);

  assert.equal(call("create_scene", args, { getState: SCANNED }).block, false);
  // ...and stamping "none"/"skipped-by-user" also unlocks it.
  const none = () => ({ engine: { engine: "godot" }, templateScan: { status: "none" } });
  assert.equal(call("create_scene", args, { getState: none }).block, false);
});

test("template-scan gate does not block an EXISTING scene (add_node_to_scene)", () => {
  const d = call(
    "add_node_to_scene",
    { project_path: ".", scene_path: "scenes/level.tscn", node_name: "N", node_type: "Timer" },
    { getState: PENDING, fileExists: (p) => p === "scenes/level.tscn" },
  );
  assert.equal(d.block, false);
});

test("template-scan gate does not block project.godot mutators (not game code)", () => {
  const d = call(
    "register_autoload",
    { project_path: ".", name: "GameManager", script_path: "res://scripts/gm.gd" },
    { getState: PENDING },
  );
  assert.equal(d.block, false);
});

test("ownership guard: an adopted civi creating a UI scene is blocked", () => {
  const d = call(
    "create_scene",
    { project_path: ".", scene_path: "scenes/ui/hud.tscn", root_name: "HUD" },
    { track: "civi" },
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /BLOCKED \(ownership\): active track 'civi'/);
});

test("ownership guard: an adopted jen setting a gameplay scene property is blocked", () => {
  const d = call(
    "set_node_property",
    {
      project_path: ".",
      scene_path: "scenes/level.tscn",
      node_path: ".",
      property: "x",
      value: "1",
    },
    { track: "jen", fileExists: () => true },
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /BLOCKED \(ownership\)/);
});

test("ownership guard: jen creating a UI scene is allowed (her partition)", () => {
  const d = call(
    "create_scene",
    { project_path: ".", scene_path: "scenes/ui/menu.tscn", root_name: "Menu" },
    { track: "jen" },
  );
  assert.equal(d.block, false);
});

test("ownership guard under a gameDir subdir strips the prefix before classifying", () => {
  const d = call(
    "create_scene",
    { project_path: "Game", scene_path: "scenes/ui/hud.tscn", root_name: "HUD" },
    { gameRoot: "Game", gameDir: "Game", track: "civi" },
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /BLOCKED \(ownership\)/);
  assert.match(d.reason, /Game\/scenes\/ui\/hud\.tscn/);
});

test("guard-generated: an MCP write into a GENERATED projection is blocked", () => {
  const d = call("create_resource", {
    project_path: ".",
    resource_path: ".claude/skills/x/theme.tres",
    resource_type: "Theme",
    config: {},
  });
  assert.equal(d.block, true);
  assert.match(d.reason, /GENERATED projection/);
});

test("guard-generated: an MCP write into vendored _bmad/ is blocked", () => {
  const d = call("create_scene", { project_path: ".", scene_path: "_bmad/gds/x.tscn" });
  assert.equal(d.block, true);
  assert.match(d.reason, /vendored BMAD module/);
});

test("a `..name` target is a child of the game root, not an escape", () => {
  const ok = call("create_scene", { project_path: ".", scene_path: "..levels/x.tscn" });
  assert.doesNotMatch(ok.reason ?? "", /escapes the game root/);
  const bad = call("create_scene", { project_path: ".", scene_path: "../levels/x.tscn" });
  assert.equal(bad.block, true);
  assert.match(bad.reason, /escapes the game root/);
});
