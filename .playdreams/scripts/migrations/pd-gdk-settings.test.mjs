// The PD MCP rename migration's .claude/settings{,.local}.json step: additive renames, both
// spellings, server lists, and the manual line for anything that is not plain JSON. The base is
// injected, never read from mcp-base.json.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { GDK_NEW } from "../lib/mcp-renamed.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { addPdGdkEntries } from "./pd-gdk.mjs";

const GLOBS = ["mcp__pd-game-design-knowledge__*", "mcp__pd_game_design_knowledge__*"];
const BASE = { mcpServers: { [GDK_NEW]: { type: "http", url: "https://pd-gdk.example/mcp" } } };
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const put = (root, rel, data) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof data === "string" ? data : JSON.stringify(data, null, 2));
};
function project(settings) {
  const root = join(makeTempDir("pdgdk-settings-"), "proj");
  mkdirSync(root, { recursive: true });
  put(root, ".mcp.json", { mcpServers: {} });
  if (settings !== undefined) put(root, ".claude/settings.json", settings);
  return root;
}

test("settings.json and settings.local.json gain the new names, both spellings, additively", () => {
  const settings = {
    permissions: {
      allow: ["mcp__asset-bank__search_assets", "mcp__pd_gdk__*", "mcp__templates__list", "x"],
    },
    enabledMcpjsonServers: ["asset-bank", "context7"],
  };
  const root = project(settings);
  put(root, ".claude/settings.local.json", {
    permissions: { allow: ["mcp__godot_game_engineering__validate_gdscript"] },
    disabledMcpjsonServers: ["game-design-knowledge"],
  });
  const added = addPdGdkEntries(root, { base: BASE });
  const main = readJson(join(root, ".claude/settings.json"));
  assert.deepEqual(main.permissions.allow, [
    ...settings.permissions.allow,
    "mcp__pd-asset-bank__search_assets",
    "mcp__pd_game_design_knowledge__*",
    "mcp__pd-code-templates__list",
    "mcp__pd-game-design-knowledge__*",
  ]);
  assert.deepEqual(main.enabledMcpjsonServers, ["asset-bank", "context7", "pd-asset-bank"]);
  const local = readJson(join(root, ".claude/settings.local.json"));
  assert.deepEqual(local.permissions.allow, [
    "mcp__godot_game_engineering__validate_gdscript",
    "mcp__pd_godot_engineering__validate_gdscript",
  ]);
  assert.deepEqual(local.disabledMcpjsonServers, ["game-design-knowledge", GDK_NEW]);
  assert.equal(added.settingsAdded, true);
  assert.ok(added.permsAdded.includes("mcp__pd_godot_engineering__validate_gdscript"));
  assert.deepEqual(added.manual, []);
});

test("a settings.json without permissions gains the new GDK globs", () => {
  const root = project({ model: "x" });
  addPdGdkEntries(root, { base: BASE });
  const main = readJson(join(root, ".claude/settings.json"));
  assert.deepEqual(main, { model: "x", permissions: { allow: GLOBS } });
});

test("JSONC settings are never written; each gets one manual line", () => {
  const text = '{\n  // my notes\n  "permissions": { "allow": [] }\n}\n';
  const root = project(text);
  put(root, ".claude/settings.local.json", text);
  const added = addPdGdkEntries(root, { base: BASE });
  assert.equal(readFileSync(join(root, ".claude/settings.json"), "utf8"), text);
  assert.equal(readFileSync(join(root, ".claude/settings.local.json"), "utf8"), text);
  assert.equal(added.settingsAdded, false);
  const main = added.manual.filter((l) => l.includes("settings.json"));
  const local = added.manual.filter((l) => l.includes("settings.local.json"));
  assert.equal(main.length, 1, added.manual.join("\n"));
  assert.equal(local.length, 1, added.manual.join("\n"));
  for (const g of GLOBS) assert.ok(main[0].includes(g), `${g} in manual`);
});

test("an absent settings.local.json adds nothing; an absent settings.json one manual line", () => {
  const root = project({ permissions: { allow: [] } });
  assert.deepEqual(addPdGdkEntries(root, { base: BASE }).manual, []);
  assert.ok(!existsSync(join(root, ".claude/settings.local.json")));
  const bare = project();
  const manual = addPdGdkEntries(bare, { base: BASE }).manual;
  assert.equal(manual.length, 1, manual.join("\n"));
  assert.match(manual[0], /^\[mcp-rename\] manual: add mcp__pd-game-design-knowledge__\*/);
  assert.ok(!existsSync(join(bare, ".claude/settings.json")), "never created");
});

test("the unified layout (no pd-game-design-knowledge server) leaves a stock settings.json byte-identical", () => {
  const text =
    '{\n  "permissions": {\n    "allow": ["mcp__playdreams__*"],\n    "deny": ["Read(./.env)"]\n  }\n}\n';
  const root = project(text);
  const added = addPdGdkEntries(root, { base: { mcpServers: {} } });
  assert.equal(readFileSync(join(root, ".claude/settings.json"), "utf8"), text);
  assert.equal(added.settingsAdded, false);
  assert.deepEqual(added.manual, []);
});
