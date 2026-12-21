// The old pd-* layout warning (M3.2): a project whose .mcp.json still serves pd-* servers gets one
// [mcp] line naming the lost subagent access and the migration fix (the rollback is retired); a
// named install profile or a project with no pd-* server gets none.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { legacyLayoutLine, legacyLayoutServers } from "./mcp-legacy-layout.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const put = (root, rel, data) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), JSON.stringify(data));
};
const LEGACY_MCP = {
  mcpServers: {
    "pd-godot-engineering": { command: "node" },
    "pd-asset-bank": { type: "http", url: "https://a.example" },
    context7: { command: "node" },
  },
};
function project(config, mcp = LEGACY_MCP) {
  const root = makeTempDir("pd-legacy-layout-");
  put(root, ".playdreams/config.json", config);
  if (mcp) put(root, ".mcp.json", mcp);
  return root;
}

test("unified off + pd-* servers: the line names them, the lost access and the migration fix", () => {
  const root = project({ engine: "godot" });
  assert.deepEqual(legacyLayoutServers(root), ["pd-godot-engineering", "pd-asset-bank"]);
  const line = legacyLayoutLine(root);
  assert.match(line, /^\[mcp\] .*pd-godot-engineering, pd-asset-bank/);
  assert.match(line, /NO PlayDreams MCP tools/);
  assert.match(line, /migrations\/playdreams-mcp\.mjs/);
});

test("a hand rollback (migration done) gets the same migration fix, never a flip-back", () => {
  const root = project({ engine: "godot", mcp: { unified: false } });
  put(root, ".playdreams/var/state/migrations.json", { playdreamsMcp: "done" });
  const line = legacyLayoutLine(root);
  assert.match(line, /migrations\/playdreams-mcp\.mjs/);
  assert.doesNotMatch(line, /set mcp\.unified|mcp-build\.mjs/);
});

test("pd-* servers still in .mcp.json warn even when mcp.unified is on", () => {
  assert.match(legacyLayoutLine(project({ mcp: { unified: true } })), /pd-godot-engineering/);
});

test("silent on a named profile, with no pd-* server, or with no config", () => {
  assert.equal(legacyLayoutLine(project({ installProfile: "art" })), null);
  assert.equal(legacyLayoutLine(project({}, { mcpServers: { context7: {} } })), null);
  assert.equal(legacyLayoutLine(project({}, null)), null);
  assert.equal(legacyLayoutLine(makeTempDir("pd-legacy-none-")), null);
});
