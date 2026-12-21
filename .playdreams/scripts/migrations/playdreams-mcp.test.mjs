// The unified-server migration (plan, Migration and rollout item 2): probe-gated, idempotent, and a
// failed probe leaves every file as it was. The probe is injected except in the one real-spawn test,
// which boots the real server in probe mode (no studio, no hosted calls: no port, no network).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir, spawnEnvForTests } from "../lib/test-tmp.mjs";
import { probeServer, probeVerdict, runMigration, STATE_KEY } from "./playdreams-mcp.mjs";

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const put = (root, rel, data) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof data === "string" ? data : JSON.stringify(data, null, 2));
};
const PD = {
  type: "stdio",
  command: "node",
  args: [".playdreams/scripts/playdreams-mcp/server.mjs"],
};
const BASE = {
  mcpServers: {
    "pd-asset-bank": { type: "http", url: "https://a.example" },
    context7: { type: "stdio", command: "node", args: ["c.mjs"] },
    playdreams: PD,
  },
};
function project() {
  const root = join(makeTempDir("pd-mcp-mig-"), "proj");
  put(root, ".playdreams/config.json", { engine: "web", gameDir: "g" });
  put(root, ".playdreams/mcp-base.json", BASE);
  put(root, ".playdreams/engines/web/mcp.json", { mcpServers: {} });
  put(root, ".mcp.json", {
    mcpServers: { ...BASE.mcpServers, mine: { command: "x" } },
  });
  put(root, ".claude/settings.json", {
    permissions: { allow: ["mcp__pd-asset-bank__*", "Bash(ls)"] },
    hooks: { keep: true },
  });
  return root;
}
const pass = async () => ({ status: "pass", tools: 7 });
const snapshot = (root) =>
  [".mcp.json", ".playdreams/config.json", ".claude/settings.json", ".codex/config.toml"].map(
    (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : null),
  );

test("a passed probe flips mcp.unified, drops pd- entries, renames settings, writes Codex", async () => {
  const root = project();
  mkdirSync(join(root, ".codex"), { recursive: true }); // Codex in use: the table is written
  const r = await runMigration({ root, probe: pass });
  assert.equal(r.state, "done");
  const cfg = readJson(join(root, ".playdreams/config.json"));
  assert.equal(cfg.mcp.unified, true);
  assert.equal(cfg.gameDir, "g", "other config keys kept");
  const servers = readJson(join(root, ".mcp.json")).mcpServers;
  assert.deepEqual(Object.keys(servers).sort(), ["context7", "mine", "playdreams"]);
  const settings = readJson(join(root, ".claude/settings.json"));
  for (const want of ["mcp__pd-asset-bank__*", "Bash(ls)", "mcp__playdreams__*"])
    assert.ok(settings.permissions.allow.includes(want), want);
  assert.deepEqual(settings.hooks, { keep: true });
  assert.ok(
    readFileSync(join(root, ".codex/config.toml"), "utf8").includes("[mcp_servers.playdreams]"),
  );
  const m = readJson(join(root, ".playdreams/var/state/migrations.json"));
  assert.equal(m[STATE_KEY], "done");
  assert.equal(m.playdreamsMcpProbe.status, "pass");
});

test("a project not using Codex gets no .codex/ dir from the migration", async () => {
  const root = project();
  assert.equal((await runMigration({ root, probe: pass })).state, "done");
  assert.equal(existsSync(join(root, ".codex")), false);
});

test("a failed probe changes nothing but the recorded state", async () => {
  const root = project();
  const before = snapshot(root);
  for (const probe of [
    async () => ({ status: "fail", reason: "no pd_status in tools/list" }),
    async () => {
      throw new Error("spawn ENOENT");
    },
  ]) {
    const r = await runMigration({ root, probe });
    assert.equal(r.state, "pending");
    assert.ok(
      r.lines.some((l) => l.includes("pending")),
      r.lines.join("\n"),
    );
    assert.deepEqual(snapshot(root), before);
    const m = readJson(join(root, ".playdreams/var/state/migrations.json"));
    assert.equal(m[STATE_KEY], "pending");
    assert.notEqual(m.playdreamsMcpProbe.status, "pass");
  }
});

test("idempotent: a second run probes nothing and writes nothing; a hand rollback is re-migrated", async () => {
  const root = project();
  await runMigration({ root, probe: pass });
  const after = snapshot(root);
  let probed = 0;
  const again = await runMigration({
    root,
    probe: async () => {
      probed++;
      return { status: "pass" };
    },
  });
  assert.equal(again.state, "done");
  assert.equal(probed, 0);
  assert.deepEqual(snapshot(root), after);
  const cfg = readJson(join(root, ".playdreams/config.json"));
  put(root, ".playdreams/config.json", { ...cfg, mcp: { unified: false } });
  put(root, ".mcp.json", { mcpServers: { "pd-asset-bank": BASE.mcpServers["pd-asset-bank"] } });
  // The rollback is retired: a hand-rolled-back project migrates again, like a first run.
  const rolled = await runMigration({ root, probe: pass });
  assert.equal(rolled.state, "done");
  assert.equal(readJson(join(root, ".playdreams/config.json")).mcp.unified, true);
  const names = Object.keys(readJson(join(root, ".mcp.json")).mcpServers);
  assert.ok(names.includes("playdreams"), names.join(", "));
  assert.ok(!names.includes("pd-asset-bank"), names.join(", "));
  assert.doesNotMatch(rolled.lines.join("\n"), /Rollback|set mcp\.unified/);
});

test("a hand rollback whose probe fails stays pending with the fix, and is retried", async () => {
  const root = project();
  await runMigration({ root, probe: pass });
  const cfg = readJson(join(root, ".playdreams/config.json"));
  put(root, ".playdreams/config.json", { ...cfg, mcp: { unified: false } });
  const r = await runMigration({ root, probe: async () => ({ status: "fail", reason: "x" }) });
  assert.equal(r.state, "pending");
  assert.match(r.lines[0], /NO PlayDreams MCP tools.*preflight\.mjs.*playdreams-mcp\.mjs/);
  assert.equal((await runMigration({ root, probe: pass })).state, "done");
});

test("a failed probe's line names the subagent consequence and the fix (M3.2)", async () => {
  const root = project();
  put(root, ".playdreams/config.json", { engine: "web", gameDir: "g", mcp: { unified: false } });
  const r = await runMigration({ root, probe: async () => ({ status: "fail", reason: "x" }) });
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /NO PlayDreams MCP tools.*preflight\.mjs.*playdreams-mcp\.mjs/);
});

test("probeVerdict: pd_status listed passes; godot projects also need godot_* tools", () => {
  const out = (tools) =>
    [
      { jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "playdreams" } } },
      { jsonrpc: "2.0", id: 2, result: { tools: tools.map((name) => ({ name })) } },
    ]
      .map((m) => JSON.stringify(m))
      .join("\n");
  assert.equal(probeVerdict(out(["pd_status"]), {}).status, "pass");
  assert.equal(probeVerdict(out(["pd_status"]), { godot: true }).status, "fail");
  assert.equal(
    probeVerdict(out(["pd_status", "godot_validate_gdscript"]), { godot: true }).status,
    "pass",
  );
  assert.equal(probeVerdict("garbage", {}).status, "fail");
});

test("the real probe: one node spawn answers initialize and tools/list", () => {
  const root = project();
  const v = probeServer(root, { env: spawnEnvForTests() });
  assert.equal(v.status, "pass", JSON.stringify(v));
  assert.ok(v.tools >= 1);
});
