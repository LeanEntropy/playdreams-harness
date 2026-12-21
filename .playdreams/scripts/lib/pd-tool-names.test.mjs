import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fromUnified, LOCAL_SERVER, toUnified, UNIFIED_GROUPS } from "./pd-tool-names.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CATALOGUE = join(HERE, "..", "playdreams-mcp", "pinned-catalogue.json");

test("a forwarded tool gets its group prefix and maps back exactly", () => {
  assert.equal(toUnified("pd-godot-engineering", "create_scene"), "godot_create_scene");
  assert.equal(toUnified("pd-asset-bank", "search_assets"), "assets_search_assets");
  assert.equal(toUnified("pd-game-design-knowledge", "search_genres"), "gdk_search_genres");
  assert.equal(toUnified("pd-code-templates", "list_templates"), "templates_list_templates");
  assert.deepEqual(fromUnified("godot_create_scene"), {
    group: "godot",
    server: "pd-godot-engineering",
    tool: "create_scene",
  });
});

test("an old server name normalises through the rename table", () => {
  assert.equal(toUnified("godot-game-engineering", "validate_gdscript"), "godot_validate_gdscript");
  assert.equal(toUnified("pd_godot_engineering", "validate_gdscript"), "godot_validate_gdscript");
  assert.equal(toUnified("pd-gdk", "get_taxonomy"), "gdk_get_taxonomy");
});

test("the server's own tools keep their names and map to the local server", () => {
  assert.equal(toUnified(LOCAL_SERVER, "studio_open"), "studio_open");
  assert.deepEqual(fromUnified("art_list"), {
    group: "art",
    server: LOCAL_SERVER,
    tool: "art_list",
  });
  assert.deepEqual(fromUnified("pd_status"), {
    group: "pd",
    server: LOCAL_SERVER,
    tool: "pd_status",
  });
});

test("fromUnified accepts the full mcp__playdreams__ tool id in both spellings", () => {
  const want = { group: "assets", server: "pd-asset-bank", tool: "search_assets" };
  assert.deepEqual(fromUnified("mcp__playdreams__assets_search_assets"), want);
});

test("unknown servers, groups and malformed names are refused, never guessed", () => {
  assert.equal(toUnified("context7", "query-docs"), null);
  assert.equal(toUnified("pd-asset-bank", ""), null);
  assert.equal(toUnified(LOCAL_SERVER, "nogroup"), null);
  assert.equal(toUnified(LOCAL_SERVER, "godot_create_scene"), null);
  assert.equal(fromUnified("bogus_tool"), null);
  assert.equal(fromUnified("godot_"), null);
  assert.equal(fromUnified("mcp__context7__query-docs"), null);
  assert.equal(fromUnified(42), null);
  assert.equal(fromUnified("constructor_x"), null);
  assert.equal(toUnified("constructor", "x"), null);
});

test("every forwarded group names a distinct upstream server", () => {
  const servers = Object.values(UNIFIED_GROUPS);
  assert.equal(new Set(servers).size, servers.length);
  assert.deepEqual(Object.keys(UNIFIED_GROUPS).sort(), ["assets", "gdk", "godot", "templates"]);
});

test("the round trip is exact for every name in the pinned catalogue", () => {
  const { tools } = JSON.parse(readFileSync(CATALOGUE, "utf8"));
  assert.ok(tools.length > 0);
  for (const { name } of tools) {
    const parsed = fromUnified(name);
    assert.ok(parsed, `fromUnified refused ${name}`);
    assert.equal(toUnified(parsed.server, parsed.tool), name);
  }
});
