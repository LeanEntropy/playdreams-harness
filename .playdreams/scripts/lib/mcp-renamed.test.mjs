import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRenamed, GDK_NEW, GDK_OLD, gdkRenameState, RENAMED } from "./mcp-renamed.mjs";

const OLD = { type: "stdio", command: "node", args: ["server.ts"] };
const PD_GDK = { type: "http", url: "https://pd-gdk.example/mcp" };
const NEW = { type: "http", url: "https://pd-gdk.example/mcp", v: 2 };
const gdk = () => ({
  "game-design-knowledge": OLD,
  "pd-gdk": PD_GDK,
  [GDK_NEW]: NEW,
  context7: { command: "x" },
});
const kept = (old) => `${old}: kept (pending ${GDK_NEW} migration)`;
const IMMEDIATE = {
  "asset-bank": "pd-asset-bank",
  templates: "pd-code-templates",
  "godot-game-engineering": "pd-godot-engineering",
};

test("RENAMED is the one table of old → new names", () => {
  assert.deepEqual(
    { ...RENAMED },
    {
      "game-design-knowledge": GDK_NEW,
      "pd-gdk": GDK_NEW,
      ...IMMEDIATE,
    },
  );
  assert.ok(Object.isFrozen(RENAMED));
  assert.deepEqual([...GDK_OLD], ["game-design-knowledge", "pd-gdk"]);
});

for (const [from, to] of Object.entries(IMMEDIATE)) {
  test(`${from} moves to ${to} when the new name is absent`, () => {
    const entry = { type: "http", url: `https://${from}.example` };
    const r = applyRenamed({ [from]: entry, context7: {} }, { state: "pending" });
    assert.deepEqual(r.servers, { context7: {}, [to]: entry });
    assert.deepEqual(r.notes, [`${from}: renamed to ${to}`]);
  });
  test(`${from} is dropped when ${to} is present`, () => {
    const r = applyRenamed({ [from]: { old: 1 }, [to]: { new: 1 } }, {});
    assert.deepEqual(r.servers, { [to]: { new: 1 } });
    assert.deepEqual(r.notes, [`${from}: renamed to ${to}`]);
  });
}

test("done drops both old design-knowledge entries", () => {
  const r = applyRenamed(gdk(), { state: "done", oldDirPresent: true });
  assert.deepEqual(Object.keys(r.servers).sort(), ["context7", GDK_NEW]);
  assert.deepEqual(r.notes, []);
});

test("pending keeps both with a note each", () => {
  const r = applyRenamed(gdk(), { state: "pending", oldDirPresent: false });
  assert.deepEqual(r.servers["game-design-knowledge"], OLD);
  assert.deepEqual(r.servers["pd-gdk"], PD_GDK);
  assert.deepEqual(r.notes, [kept("game-design-knowledge"), kept("pd-gdk")]);
});

test("no state: pd-gdk is kept; game-design-knowledge only with the old directory", () => {
  const without = applyRenamed(gdk(), { state: undefined, oldDirPresent: false });
  assert.ok(!("game-design-knowledge" in without.servers));
  assert.deepEqual(without.servers["pd-gdk"], PD_GDK);
  assert.deepEqual(without.notes, [kept("pd-gdk")]);
  const withDir = applyRenamed(gdk(), { state: undefined, oldDirPresent: true });
  assert.deepEqual(withDir.servers["game-design-knowledge"], OLD);
  assert.deepEqual(withDir.notes, [kept("game-design-knowledge"), kept("pd-gdk")]);
});

test("done never drops an old entry while the replacement is absent", () => {
  const only = { "game-design-knowledge": OLD, "pd-gdk": PD_GDK };
  const r = applyRenamed(only, { state: "done", oldDirPresent: false });
  assert.deepEqual(r.servers, only);
});

test("gdkRenameState: recorded wins; legacy pdGdk pending is pending; legacy done is not done", () => {
  assert.equal(gdkRenameState({ gdkRename: "done", pdGdk: "pending" }), "done");
  assert.equal(gdkRenameState({ gdkRename: "pending" }), "pending");
  assert.equal(gdkRenameState({ pdGdk: "pending" }), "pending");
  assert.equal(gdkRenameState({ pdGdk: "done" }), undefined);
  assert.equal(gdkRenameState({}), undefined);
});

test("TOOL_RENAMED: every pd- server moves to the playdreams server under its group prefix", async () => {
  const { TOOL_RENAMED, UNIFIED_SERVER } = await import("./mcp-renamed.mjs");
  assert.equal(UNIFIED_SERVER, "playdreams");
  assert.deepEqual(TOOL_RENAMED, {
    "pd-godot-engineering": "godot_",
    "pd-game-design-knowledge": "gdk_",
    "pd-asset-bank": "assets_",
    "pd-code-templates": "templates_",
  });
});

test("renameSettings unified: tool names map to mcp__playdreams__, old entries kept", async () => {
  const { renameSettings } = await import("./mcp-renamed.mjs");
  const allow = [
    "mcp__pd-godot-engineering__validate_gdscript",
    "mcp__pd_asset_bank__*",
    "mcp__game-design-knowledge__search_genres",
    "mcp__context7__*",
  ];
  const { settings, added } = renameSettings(
    { permissions: { allow }, enabledMcpjsonServers: ["pd-asset-bank"] },
    ["mcp__playdreams__*"],
    { unified: true },
  );
  for (const old of allow) assert.ok(settings.permissions.allow.includes(old), old);
  for (const want of [
    "mcp__playdreams__godot_validate_gdscript",
    "mcp__playdreams__*",
    "mcp__playdreams__gdk_search_genres",
  ])
    assert.ok(added.includes(want), `${want} in ${added}`);
  assert.ok(!added.some((a) => a.startsWith("mcp__playdreams__context7")));
  assert.deepEqual(settings.enabledMcpjsonServers, ["pd-asset-bank", "playdreams"]);
  // Idempotent.
  assert.deepEqual(renameSettings(settings, ["mcp__playdreams__*"], { unified: true }).added, []);
});

test("renameSettings without unified adds no playdreams names (the pd-gdk step is unchanged)", async () => {
  const { renameSettings } = await import("./mcp-renamed.mjs");
  const r = renameSettings({ permissions: { allow: ["mcp__pd-asset-bank__*"] } });
  assert.deepEqual(r.added, []);
});
