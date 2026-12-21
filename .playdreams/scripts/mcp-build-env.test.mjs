// requiresEnv: a server entry that cannot start without a key composes only when the key is set.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEnvRequirements, buildMcpConfig } from "./mcp-build.mjs";
import { projectUses, TOOLS } from "./tool-registry.mjs";

const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
function fakeFs(files) {
  return {
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error(`ENOENT ${k}`);
    },
    existsSync: (p) => norm(p) in files,
  };
}

const FIGMA = { command: "node", args: ["x"], requiresEnv: ["FIGMA_PAT"] };
const files = (user) => ({
  ".playdreams/config.json": JSON.stringify({ engine: "web" }),
  ".playdreams/mcp-base.json": JSON.stringify({ mcpServers: { context7: {}, figma: FIGMA } }),
  ".playdreams/engines/web/mcp.json": JSON.stringify({ mcpServers: {} }),
  ...(user ? { ".playdreams/mcp-user.json": JSON.stringify({ mcpServers: user }) } : {}),
});

test("applyEnvRequirements keeps a server whose keys are set and strips the requiresEnv key", () => {
  const { config, dropped } = applyEnvRequirements({ mcpServers: { figma: FIGMA } }, () => true);
  assert.deepEqual(config.mcpServers.figma, { command: "node", args: ["x"] });
  assert.deepEqual(dropped, []);
});

test("applyEnvRequirements drops a server when any key is missing; others pass untouched", () => {
  const both = { requiresEnv: ["A", "B"] };
  const { config, dropped } = applyEnvRequirements(
    { mcpServers: { plain: { command: "node" }, both } },
    (v) => v === "A",
  );
  assert.deepEqual(Object.keys(config.mcpServers), ["plain"]);
  assert.deepEqual(dropped, ["both"]);
});

test("buildMcpConfig: no FIGMA_PAT leaves the server out and reports it", () => {
  const dropped = [];
  const out = buildMcpConfig({ fsLike: fakeFs(files()), root: ".", env: {}, dropped });
  assert.deepEqual(Object.keys(out.mcpServers), ["context7"]);
  assert.deepEqual(dropped, ["figma"]);
});

test("buildMcpConfig: an empty FIGMA_PAT counts as unset; a value composes it", () => {
  const fsLike = fakeFs(files());
  const empty = buildMcpConfig({ fsLike, root: ".", env: { FIGMA_PAT: "" } });
  assert.equal(empty.mcpServers.figma, undefined);
  const set = buildMcpConfig({ fsLike, root: ".", env: { FIGMA_PAT: "figd_x" } });
  assert.deepEqual(set.mcpServers.figma, { command: "node", args: ["x"] });
  assert.ok(!JSON.stringify(set).includes("figd_x"), "the value never reaches .mcp.json");
});

test("buildMcpConfig: a user entry without requiresEnv always composes", () => {
  const out = buildMcpConfig({ fsLike: fakeFs(files({ figma: { command: "mine" } })), env: {} });
  assert.deepEqual(out.mcpServers.figma, { command: "mine" });
});

test("tool-currency installs figma-developer-mcp only when .mcp.json launches framelink-figma", () => {
  const figma = TOOLS["figma-developer-mcp"];
  assert.equal(projectUses(figma, { mcpServers: ["context7", "playdreams"] }), false);
  assert.equal(projectUses(figma, { mcpServers: ["framelink-figma"] }), true);
  assert.equal(
    projectUses(figma, { mcpServers: null }),
    true,
    "unreadable .mcp.json hides nothing",
  );
  assert.equal(projectUses(TOOLS.context7, { mcpServers: [] }), true, "no mcpServer rule, no gate");
});

test("the shipped Framelink entry requires FIGMA_PAT", async () => {
  const { readFileSync } = await import("node:fs");
  const base = JSON.parse(readFileSync(new URL("../mcp-base.json", import.meta.url), "utf8"));
  assert.deepEqual(base.mcpServers["framelink-figma"].requiresEnv, ["FIGMA_PAT"]);
});
