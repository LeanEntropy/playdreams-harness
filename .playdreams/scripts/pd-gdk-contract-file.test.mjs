import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CONTRACT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "mcp-contracts",
  "pd-gdk.tools.json",
);
const TOOLS = [
  "get_taxonomy",
  "search_genres",
  "get_genre_details",
  "get_camera_guide",
  "get_available_cameras",
  "get_feature_template",
  "get_game_design_guide",
  "get_server_info",
];

test("the shipped pd-gdk contract lists the eight tools with input schemas and no content", () => {
  assert.ok(existsSync(CONTRACT), `missing ${CONTRACT}`);
  const text = readFileSync(CONTRACT, "utf8");
  const contract = JSON.parse(text);
  assert.equal(contract.server, "pd-gdk");
  assert.deepEqual(contract.tools.map((t) => t.name).sort(), [...TOOLS].sort());
  assert.equal(contract.tools.length, TOOLS.length);
  for (const tool of contract.tools) {
    assert.ok(
      tool.inputSchema && typeof tool.inputSchema === "object" && !Array.isArray(tool.inputSchema),
      `${tool.name} has no inputSchema object`,
    );
  }
  assert.ok(statSync(CONTRACT).size < 20 * 1024, "contract is 20 KB or more");
  assert.ok(!text.includes("##"), "contract contains document text (##)");
});
