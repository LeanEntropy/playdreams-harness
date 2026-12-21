// While mcp-base.json (or the engine fragment) has a .harness-new sidecar the unified migration
// cannot compose, so it does not run. Its line said to resolve the sidecar and run mcp-build — but
// never that the MIGRATION must then be re-run, and nothing re-runs it until the next update.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { runMigration, STATE_KEY } from "./playdreams-mcp.mjs";

const put = (root, rel, data) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof data === "string" ? data : JSON.stringify(data, null, 2));
};
const BASE = {
  mcpServers: {
    playdreams: {
      type: "stdio",
      command: "node",
      args: [".playdreams/scripts/playdreams-mcp/server.mjs"],
    },
  },
};
const RERUN = "node .playdreams/scripts/migrations/playdreams-mcp.mjs";

test("a pending fragment sidecar: the did-not-run line says to re-run the migration; nothing changes", async () => {
  const root = join(makeTempDir("pd-mcp-pending-"), "proj");
  put(root, ".playdreams/config.json", { engine: "web", gameDir: "g" });
  put(root, ".playdreams/mcp-base.json", BASE);
  put(root, ".playdreams/mcp-base.json.harness-new", BASE);
  put(root, ".playdreams/engines/web/mcp.json", { mcpServers: {} });
  put(root, ".mcp.json", { mcpServers: { mine: { command: "x" } } });
  const before = readFileSync(join(root, ".mcp.json"), "utf8");
  // The CLI's own formatting of a throw, so a throwing runMigration is judged by the line it prints.
  const r = await runMigration({ root, probe: async () => ({ status: "pass", tools: 3 }) }).catch(
    (e) => ({ state: "pending", lines: [`[playdreams-mcp] migration did not run — ${e.message}`] }),
  );
  const text = r.lines.join("\n");
  assert.equal(r.state, "pending");
  assert.ok(text.includes(".playdreams/mcp-base.json.harness-new"), text);
  assert.ok(text.includes("resolve-sidecars.mjs") && text.includes("mcp-build.mjs"), text);
  assert.ok(text.includes(RERUN), `names the re-run command:\n${text}`);
  assert.equal(readFileSync(join(root, ".mcp.json"), "utf8"), before, ".mcp.json untouched");
  const cfg = JSON.parse(readFileSync(join(root, ".playdreams/config.json"), "utf8"));
  assert.equal(cfg.mcp?.unified, undefined, "config not flipped");
  let state;
  try {
    state = JSON.parse(readFileSync(join(root, ".playdreams/var/state/migrations.json"), "utf8"));
  } catch {
    state = {};
  }
  assert.notEqual(state[STATE_KEY], "done");
});
