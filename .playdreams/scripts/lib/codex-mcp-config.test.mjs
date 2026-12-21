import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  CODEX_CONFIG_REL,
  codexChangeLine,
  codexEntryFor,
  codexInUse,
  syncCodexConfig,
  upsertCodexServer,
} from "./codex-mcp-config.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const ENTRY = { command: "node", args: [".playdreams/scripts/playdreams-mcp/server.mjs"] };
const BLOCK = [
  "[mcp_servers.playdreams]",
  'command = "node"',
  'args = [".playdreams/scripts/playdreams-mcp/server.mjs"]',
].join("\n");

test("an empty file gets the playdreams table", () => {
  assert.equal(upsertCodexServer("", ENTRY), `${BLOCK}\n`);
});

test("other keys and tables are kept byte for byte; the table's own extra keys stay", () => {
  const cur = [
    'model = "gpt-x"',
    "",
    "[mcp_servers.other]",
    'command = "other"',
    "",
    "[mcp_servers.playdreams]",
    'command = "old"',
    "args = [",
    '  "a.mjs",',
    "]",
    "startup_timeout_sec = 20",
    "",
    "[mcp_servers.playdreams.env]",
    'X = "1"',
    "",
  ].join("\n");
  const out = upsertCodexServer(cur, ENTRY);
  assert.ok(out.startsWith('model = "gpt-x"\n\n[mcp_servers.other]\ncommand = "other"\n'), out);
  assert.ok(out.includes(`${BLOCK}\nstartup_timeout_sec = 20\n`), out);
  assert.ok(out.includes('[mcp_servers.playdreams.env]\nX = "1"\n'), out);
  assert.ok(!out.includes('"old"') && !out.includes('"a.mjs"'), out);
  assert.equal(upsertCodexServer(out, ENTRY), out, "idempotent");
});

test("an existing file without the table gains it at the end", () => {
  const out = upsertCodexServer('model = "m"\n', ENTRY);
  assert.equal(out, `model = "m"\n\n${BLOCK}\n`);
});

test("the entry wraps the composed playdreams args in the cwd-independent launcher", () => {
  const composed = { mcpServers: { playdreams: { type: "stdio", ...ENTRY } } };
  const e = codexEntryFor(composed);
  assert.equal(e.command, "node");
  assert.equal(e.args[0], "-e");
  assert.deepEqual(e.args.slice(2), ["--", ...ENTRY.args]);
  assert.equal(codexEntryFor({ mcpServers: {} }), null);
});

// Codex spawns a stdio server in the SESSION cwd, which is any folder inside the project (it reads
// .codex/config.toml from parent folders too). A bare relative script path then fails to resolve.
function stubProject() {
  const root = realpathSync(makeTempDir("codex-launch-"));
  const dir = join(root, ".playdreams/scripts/playdreams-mcp");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "server.mjs"),
    [
      'import { pathToFileURL } from "node:url";',
      "const isEntry = import.meta.url === pathToFileURL(process.argv[1]).href;",
      "console.log(JSON.stringify({ cwd: process.cwd(), isEntry, rest: process.argv.slice(2) }));",
    ].join("\n"),
  );
  mkdirSync(join(root, "Game/scenes"), { recursive: true });
  return root;
}

test("the launcher starts the server from a project subfolder, as the entry, in the project root", () => {
  const root = stubProject();
  const { args } = codexEntryFor({
    mcpServers: { playdreams: { args: [...ENTRY.args, "--flag"] } },
  });
  const out = execFileSync(process.execPath, args, {
    windowsHide: true,
    cwd: join(root, "Game/scenes"),
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(out), { cwd: root, isEntry: true, rest: ["--flag"] });
});

test("outside any project the launcher exits non-zero and names the missing script", () => {
  const empty = makeTempDir("codex-launch-none-");
  const { args } = codexEntryFor({ mcpServers: { playdreams: ENTRY } });
  const r = spawnSync(process.execPath, args, { windowsHide: true, cwd: empty, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /playdreams-mcp\/server\.mjs/);
});

test("syncCodexConfig propagates EACCES without writing or removing the config", () => {
  const denied = Object.assign(new Error("access denied"), { code: "EACCES" });
  const changes = [];
  const fsLike = {
    readFileSync() {
      throw denied;
    },
    statSync: () => ({}), // .codex exists, so a missing file would be created
    mkdirSync() {},
    writeFileSync: () => changes.push("write"),
    rmSync: () => changes.push("remove"),
  };
  for (const mcpServers of [{ playdreams: ENTRY }, {}]) {
    let error;
    try {
      syncCodexConfig("project", { mcpServers }, { fsLike });
    } catch (e) {
      error = e;
    }
    assert.deepEqual(changes, []);
    assert.equal(error, denied);
  }
});

test("syncCodexConfig writes once, keeps other keys, and --check reports drift", () => {
  const root = makeTempDir("codex-cfg-");
  const composed = { mcpServers: { playdreams: ENTRY } };
  mkdirSync(join(root, ".codex"), { recursive: true });
  writeFileSync(join(root, CODEX_CONFIG_REL), 'approval_policy = "never"\n');
  assert.deepEqual(syncCodexConfig(root, composed, { check: true }), {
    inSync: false,
    wrote: false,
  });
  assert.deepEqual(syncCodexConfig(root, composed), { inSync: false, wrote: true });
  const text = readFileSync(join(root, CODEX_CONFIG_REL), "utf8");
  assert.ok(text.startsWith('approval_policy = "never"\n'), text);
  assert.deepEqual(syncCodexConfig(root, composed, { check: true }), {
    inSync: true,
    wrote: false,
  });
});

test("no playdreams server composed: the Codex file is never created", () => {
  const root = makeTempDir("codex-cfg-");
  assert.deepEqual(syncCodexConfig(root, { mcpServers: {} }), { inSync: true, wrote: false });
});

test("codexChangeLine: the legacy layout (rollback) says removed, even though it lists playdreams", () => {
  const pd = { command: "node", args: [ENTRY.args[0]] };
  const legacy = { mcpServers: { "pd-asset-bank": { type: "http", url: "u" }, playdreams: pd } };
  const unified = { mcpServers: { playdreams: pd } };
  assert.equal(
    codexChangeLine(legacy),
    `[mcp] removed ${CODEX_CONFIG_REL} [mcp_servers.playdreams]`,
  );
  assert.equal(
    codexChangeLine(unified),
    `[mcp] wrote ${CODEX_CONFIG_REL} [mcp_servers.playdreams]`,
  );
  assert.equal(
    codexChangeLine({ mcpServers: {} }),
    `[mcp] removed ${CODEX_CONFIG_REL} [mcp_servers.playdreams]`,
  );
});

test("B5: a project not using Codex gets no .codex/ dir; --check stays in sync", () => {
  const root = makeTempDir("codex-off-");
  const composed = { mcpServers: { playdreams: ENTRY } };
  assert.equal(codexInUse(root), false);
  assert.deepEqual(syncCodexConfig(root, composed, { check: true }), {
    inSync: true,
    wrote: false,
    skipped: true,
  });
  assert.deepEqual(syncCodexConfig(root, composed), { inSync: true, wrote: false, skipped: true });
  assert.equal(existsSync(join(root, ".codex")), false);
});

const putCfg = (root, rel, text) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test("B5: each opt-in signal makes the project a Codex project and the table is written", () => {
  const signals = {
    dir: (r) => mkdirSync(join(r, ".codex"), { recursive: true }),
    reviewer: (r) => putCfg(r, ".playdreams/var/state/codex-models.json", "{}"),
    config: (r) => putCfg(r, ".playdreams/config.json", '{"codex":{"mcp":true}}'),
    artProfile: (r) => putCfg(r, ".playdreams/config.json", '{"installProfile":"art"}'),
  };
  for (const [name, seed] of Object.entries(signals)) {
    const root = makeTempDir(`codex-on-${name}-`);
    seed(root);
    assert.equal(codexInUse(root), true, name);
    const r = syncCodexConfig(root, { mcpServers: { playdreams: ENTRY } });
    assert.deepEqual(r, { inSync: false, wrote: true }, name);
    assert.match(readFileSync(join(root, CODEX_CONFIG_REL), "utf8"), /\[mcp_servers\.playdreams\]/);
  }
  const off = makeTempDir("codex-off-cfg-");
  putCfg(off, ".playdreams/config.json", '{"engine":"godot","codex":{"mcp":false}}');
  assert.equal(codexInUse(off), false, "an explicit false or a game project is not opted in");
});
