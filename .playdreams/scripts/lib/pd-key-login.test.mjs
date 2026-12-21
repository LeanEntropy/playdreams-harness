// reconnectLine names the PD servers the project's own .mcp.json configures (entries that reference
// PLAYDREAMS_MCP_TOKEN), so a web project is not told to reconnect servers it does not have.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { afterKey, hasDirectPdEntry, reconnectLine } from "./pd-key-login.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const TOKEN = ["$", "{PLAYDREAMS_MCP_TOKEN}"].join("");
const HELPER = "node .playdreams/scripts/mcp-headers.mjs --token PLAYDREAMS_MCP_TOKEN";
const hosted = (url) => ({
  type: "http",
  url,
  headers: { Authorization: `Bearer ${TOKEN}` },
  headersHelper: HELPER,
});
const launched = (pkg) => ({
  type: "stdio",
  command: "node",
  args: [".playdreams/scripts/mcp-env-launch.mjs", "--pkg", pkg],
});
const GENERIC =
  "Reconnect MCP servers: /mcp → reconnect the PlayDreams servers (or restart Claude Code).";

function project(servers) {
  const root = makeTempDir("pdkey-reconnect-");
  if (servers) writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
  return root;
}

test("a web project names only pd-game-design-knowledge", () => {
  const root = project({
    "pd-game-design-knowledge": hosted("https://gdk.example/mcp"),
    context7: launched("@upstash/context7-mcp:context7-mcp"),
  });
  assert.equal(
    reconnectLine(root),
    "Reconnect MCP servers: /mcp → reconnect pd-game-design-knowledge (or restart Claude Code).",
  );
});

test("a godot project names its keyed PD servers in file order, not the local pd- one", () => {
  const root = project({
    "pd-game-design-knowledge": hosted("https://gdk.example/mcp"),
    "pd-asset-bank": hosted("https://assets.example"),
    "pd-code-templates": hosted("https://templates.example"),
    context7: launched("@upstash/context7-mcp:context7-mcp"),
    "pd-godot-engineering": { type: "stdio", command: "node", args: ["server.ts"] },
    gopeak: launched("gopeak:gopeak"),
  });
  assert.equal(
    reconnectLine(root),
    "Reconnect MCP servers: /mcp → reconnect pd-game-design-knowledge, pd-asset-bank, pd-code-templates (or restart Claude Code).",
  );
});

test("a missing, unreadable or PD-free .mcp.json gives the generic line", () => {
  assert.equal(reconnectLine(project()), GENERIC);
  const broken = project();
  writeFileSync(join(broken, ".mcp.json"), "{ not json");
  assert.equal(reconnectLine(broken), GENERIC);
  assert.equal(reconnectLine(project({ context7: launched("x:y") })), GENERIC);
});

test("an injected fsLike is read instead of the disk", () => {
  const fsLike = {
    readFileSync: () => JSON.stringify({ mcpServers: { "pd-asset-bank": hosted("https://a") } }),
  };
  assert.equal(
    reconnectLine("/nowhere", { fsLike }),
    "Reconnect MCP servers: /mcp → reconnect pd-asset-bank (or restart Claude Code).",
  );
});

test("afterKey: the reconnect line only for an unkeyed direct HTTP PD entry", async () => {
  const keyFile = join(makeTempDir("pdkey-reconnect-home-"), "pd-key.json");
  const at = (root, hadKey) => afterKey({ root, env: {}, keyFile, hadKey });
  const direct = project({ "pd-asset-bank": hosted("https://assets.example") });
  assert.equal(hasDirectPdEntry(direct), true);
  assert.deepEqual(await at(direct, false), [reconnectLine(direct)]);
  assert.deepEqual(await at(direct, true), [], "a keyed entry retries with the new key itself");
  const unified = project({ playdreams: { type: "stdio", command: "node", args: ["server.mjs"] } });
  assert.equal(hasDirectPdEntry(unified), false);
  assert.deepEqual(await at(unified, false), []);
  assert.deepEqual(await at(project({ context7: launched("x:y") }), false), []);
  assert.deepEqual(await afterKey({ root: direct, env: {}, keyFile, confirmed: true }), []);
});

test("saveKey writes the key metadata and keeps install_id; logout keeps only the install", async () => {
  const { generatePdKey, readKeyFile, writeKeyFile } = await import("./pd-key-file.mjs");
  const { logout, saveKey } = await import("./pd-key-login.mjs");
  const f = join(makeTempDir("pdkey-save-"), "auth", "pd-key.json");
  const install_id = "0123456789abcdef0123456789abcdef";
  writeKeyFile(f, { install_id, key: generatePdKey(), kind: "trial", expires_at: "x" });
  const key = generatePdKey();
  saveKey(f, { key, key_id: "abcd1234", kind: "device", account: "Ada", provider: "google" }, {});
  const file = readKeyFile(f);
  assert.deepEqual(
    [file.install_id, file.key, file.kind, file.account, file.provider, file.expires_at],
    [install_id, key, "device", "Ada", "google", undefined],
  );
  logout({ keyFile: f });
  assert.deepEqual(readKeyFile(f), { install_id, signout_gen: 1 });
  logout({ keyFile: f });
  assert.equal(readKeyFile(f).signout_gen, 2, "every sign-out raises the generation");
  const g = join(makeTempDir("pdkey-save-"), "auth", "pd-key.json");
  writeKeyFile(g, { key: generatePdKey() });
  logout({ keyFile: g });
  assert.equal(readKeyFile(g), null, "no install id: the file goes");
});
