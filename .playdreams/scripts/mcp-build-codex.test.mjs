// The Codex project config follows the composed layout: the unified layout (the only one mcp-build
// composes now) writes the owned `[mcp_servers.playdreams]` table. A hand-written .mcp.json that
// still serves pd-* servers (LEGACY below; nothing composes it any more) gets no Codex MCP table, so
// syncing it removes ours. Every other key and table in the user's file is kept byte for byte, and
// --check reports drift either way.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import nodePath, { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CODEX_CONFIG_REL, syncCodexConfig } from "./lib/codex-mcp-config.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { buildMcpConfig } from "./mcp-build.mjs";

const REPO_ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");
const shippedFs = (config) => ({
  readFileSync: (p, enc) =>
    p.replaceAll("\\", "/").endsWith(".playdreams/config.json")
      ? JSON.stringify(config)
      : readFileSync(p, enc),
  existsSync,
});
const compose = (config) => buildMcpConfig({ fsLike: shippedFs(config), root: REPO_ROOT });
// The old per-server layout, as a hand-kept .mcp.json may still hold it.
const LEGACY = {
  mcpServers: { "pd-asset-bank": { type: "http", url: "https://a.example" }, context7: {} },
};
const USER = [
  'model = "gpt-x"',
  'approval_policy = "never"',
  "",
  "[mcp_servers.mine]",
  'command = "my-server"',
  "",
  "[profiles.fast]",
  'model = "gpt-y"',
  "",
].join("\n");

function project(text = USER) {
  const root = makeTempDir("codex-rollback-");
  mkdirSync(join(root, ".codex"), { recursive: true });
  writeFileSync(join(root, CODEX_CONFIG_REL), text);
  return { root, read: () => readFileSync(join(root, CODEX_CONFIG_REL), "utf8") };
}

test("a pd-* .mcp.json after unified leaves Codex on the legacy surface, user tables intact", () => {
  const p = project();
  syncCodexConfig(p.root, compose({ engine: "godot", mcp: { unified: true } }));
  assert.match(p.read(), /\[mcp_servers\.playdreams\]/);
  assert.ok(p.read().startsWith(USER), "the user's tables are kept");
  const legacy = LEGACY;
  assert.deepEqual(syncCodexConfig(p.root, legacy, { check: true }), {
    inSync: false,
    wrote: false,
  });
  assert.deepEqual(syncCodexConfig(p.root, legacy), { inSync: false, wrote: true });
  assert.equal(p.read(), USER, "byte for byte the user's file before the unified layout");
  assert.doesNotMatch(p.read(), /mcp_servers\.(playdreams|"playdreams"|pd-)/);
  assert.deepEqual(syncCodexConfig(p.root, legacy, { check: true }), {
    inSync: true,
    wrote: false,
  });
  syncCodexConfig(p.root, compose({ engine: "godot", mcp: { unified: true } }));
  assert.match(p.read(), /\[mcp_servers\.playdreams\]/, "and back again");
  assert.ok(p.read().startsWith(USER));
});

test("a pd-* .mcp.json drops the playdreams table and its subtables only, mid-file too", () => {
  const p = project(
    [
      'model = "m"',
      "",
      "[mcp_servers.playdreams]",
      'command = "node"',
      'args = ["s.mjs"]',
      "",
      "[mcp_servers.playdreams.env]",
      'X = "1"',
      "",
      "[mcp_servers.mine]",
      'command = "mine"',
      "",
    ].join("\n"),
  );
  syncCodexConfig(p.root, LEGACY);
  assert.equal(p.read(), 'model = "m"\n\n[mcp_servers.mine]\ncommand = "mine"\n');
});

test("legacy with no Codex file creates none; a file holding only our table is removed", () => {
  const none = makeTempDir("codex-none-");
  assert.deepEqual(syncCodexConfig(none, LEGACY), {
    inSync: true,
    wrote: false,
  });
  assert.equal(existsSync(join(none, CODEX_CONFIG_REL)), false);
  const only = project("");
  syncCodexConfig(only.root, compose({ engine: "unity", mcp: { unified: true } }));
  syncCodexConfig(only.root, LEGACY);
  assert.equal(existsSync(join(only.root, CODEX_CONFIG_REL)), false);
});

test("mcp.unified false no longer composes a pd-* layout: the Codex table is still written", () => {
  const p = project();
  syncCodexConfig(p.root, compose({ engine: "godot", mcp: { unified: false } }));
  assert.match(p.read(), /\[mcp_servers\.playdreams\]/);
});

test("the art profile is unified: its Codex table is written", () => {
  const p = project();
  syncCodexConfig(p.root, compose({ installProfile: "art" }));
  assert.match(p.read(), /\[mcp_servers\.playdreams\]/);
});

test("a CRLF config.toml keeps CRLF in both directions and round-trips byte for byte", () => {
  const crlf = USER.replace(/\n/g, "\r\n");
  const p = project(crlf);
  const unified = compose({ engine: "godot", mcp: { unified: true } });
  const legacy = LEGACY;
  syncCodexConfig(p.root, unified);
  const up = p.read();
  assert.ok(up.startsWith(crlf), "the user's lines keep CRLF");
  assert.match(up, /\[mcp_servers\.playdreams\]\r\n/, "the table is written with CRLF");
  assert.doesNotMatch(up, /[^\r]\n/, "no bare LF anywhere");
  assert.deepEqual(syncCodexConfig(p.root, unified, { check: true }), {
    inSync: true,
    wrote: false,
  });
  syncCodexConfig(p.root, legacy);
  assert.equal(p.read(), crlf, "the pd-* layout restores the CRLF file exactly");
  assert.deepEqual(syncCodexConfig(p.root, legacy, { check: true }), {
    inSync: true,
    wrote: false,
  });
});

test("an LF-only or mixed file without the table is left unchanged; mixed round-trips", () => {
  const mixed = 'model = "m"\r\napproval_policy = "never"\n\n[profiles.x]\r\nmodel = "y"\n';
  for (const text of [USER, mixed]) {
    const p = project(text);
    assert.deepEqual(syncCodexConfig(p.root, LEGACY), {
      inSync: true,
      wrote: false,
    });
    assert.equal(p.read(), text);
  }
  const p = project(mixed);
  syncCodexConfig(p.root, compose({ engine: "godot", mcp: { unified: true } }));
  assert.ok(p.read().startsWith(mixed), "the mixed lines are kept as they were");
  syncCodexConfig(p.root, LEGACY);
  assert.equal(p.read(), mixed);
});

test("mcp-build.mjs reconciles and checks the Codex table on every run", () => {
  const src = readFileSync(join(REPO_ROOT, ".playdreams/scripts/mcp-build.mjs"), "utf8");
  assert.doesNotMatch(src, /unifiedOf\(config\)\s*\?\s*syncCodexConfig/, "no unified-only gate");
  assert.match(src, /syncCodexConfig\(root, composed/);
});
