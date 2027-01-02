// Every tool id the current upstream Unity-MCP plugin ships (default + hidden) must have a class in
// mcp-tools.json. An unclassified id is treated as MUTATING by unity-mcp-action-gate.mjs, so a
// read-only tool such as `rql-query` would be blocked on a reference project before
// `implementation-authorized` — the gap this test pins shut.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Source: https://github.com/IvanMurzak/Unity-MCP/blob/2.0.1/docs/default-mcp-tools.md
// (plugin and unity-mcp-cli share one version; tag 2.0.1). Default and hidden tools together.
const UPSTREAM_VERSION = "2.0.1";
const UPSTREAM_TOOL_IDS = [
  "rql-query",
  "rql-mutate",
  "rql-schema",
  "screenshot-isolated",
  "screenshot-scene-view",
  "screenshot-game-view",
  "screenshot-camera",
  "csharp-exec",
  "script-execute", // hidden alias of csharp-exec
  "script-read",
  "script-update-or-create",
  "script-delete",
  "tests-run",
  "package-list",
  "package-search",
  "package-add",
  "package-remove",
  "assetstore-library",
  "assetstore-add",
  "unity-tool-list",
  "tool-set-visibility",
  "tool-set-enabled-state", // deprecated alias of tool-set-visibility
];

const inventory = JSON.parse(
  readFileSync(new URL("./mcp-tools.json", import.meta.url), "utf8"),
).tools;

test(`every Unity-MCP ${UPSTREAM_VERSION} tool id has a class`, () => {
  const missing = UPSTREAM_TOOL_IDS.filter(
    (id) => inventory[id] !== "read-only" && inventory[id] !== "mutating",
  );
  assert.deepEqual(missing, [], `unclassified upstream ids: ${missing.join(", ")}`);
});

test("the post-1.0 ids carry the intended classes", () => {
  for (const id of ["rql-query", "rql-schema", "assetstore-library"])
    assert.equal(inventory[id], "read-only", id);
  for (const id of ["rql-mutate", "csharp-exec", "assetstore-add", "tool-set-visibility"])
    assert.equal(inventory[id], "mutating", id);
});
