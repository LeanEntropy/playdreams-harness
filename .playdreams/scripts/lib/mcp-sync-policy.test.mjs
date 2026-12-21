import assert from "node:assert/strict";
import { test } from "node:test";
import { HTTP_SYNC_ALLOW, planSync, removalCommands } from "./mcp-sync-policy.mjs";

const CANARY = "fake-canary-2f91d0";
const http = (name) => ({ name, transport: "http", servers: ["s"] });

test("--fix may persist ONLY the one allowlisted publisher HTTP token (OD2); project-scoped vars are refused", () => {
  assert.deepEqual(HTTP_SYNC_ALLOW, ["PLAYDREAMS_MCP_TOKEN"]);
  const classified = [
    http("PLAYDREAMS_MCP_TOKEN"),
    http("UNITY_MCP_TOKEN"),
    http("UNITY_MCP_URL"),
    http("PLAYDREAMS_TEMPLATES_TOKEN"), // retired: refused like any unlisted var
    { name: "FIGMA_PAT", transport: "stdio-shim", servers: ["f"] },
  ];
  const plan = planSync(
    classified,
    {
      PLAYDREAMS_MCP_TOKEN: CANARY,
      PLAYDREAMS_TEMPLATES_TOKEN: CANARY,
      UNITY_MCP_TOKEN: CANARY,
      UNITY_MCP_URL: "http://x",
    },
    {},
  );
  assert.deepEqual(
    plan.sync.map((t) => t.name),
    ["PLAYDREAMS_MCP_TOKEN"],
  );
  assert.deepEqual(
    plan.refused.map((r) => r.name),
    ["UNITY_MCP_TOKEN", "UNITY_MCP_URL", "PLAYDREAMS_TEMPLATES_TOKEN"],
  );
  assert.match(plan.refused[0].reason, /env-run\.mjs --only UNITY_MCP_TOKEN -- claude/);
  assert.deepEqual(plan.skippedShim, ["FIGMA_PAT"]);
  assert.ok(!JSON.stringify(plan).includes(CANARY));
});

test("removal commands per platform, names only", () => {
  assert.deepEqual(removalCommands(["PLAYDREAMS_MCP_TOKEN"], "win32"), [
    "reg delete HKCU\\Environment /v PLAYDREAMS_MCP_TOKEN /f",
  ]);
  assert.match(
    removalCommands(["PLAYDREAMS_MCP_TOKEN"], "linux")[0],
    /remove the line "export PLAYDREAMS_MCP_TOKEN=…"/,
  );
});
