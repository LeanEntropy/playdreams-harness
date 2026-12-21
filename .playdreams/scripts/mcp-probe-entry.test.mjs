// hostedEntry: .mcp.json and the composed base no longer carry the pd- hosted entries, so the probe
// falls back to the shipped upstream (playdreams-mcp/hosted-upstreams.json) the playdreams server
// forwards to. A pd- entry a hand-kept .mcp.json still holds wins by default. Pure fs, no network.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { PD_GDK_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { hostedEntry } from "./mcp-probe.mjs";

const URL = `${PD_GDK_ORIGIN}/mcp`;
const GDK = {
  type: "http",
  url: URL,
  headersHelper: "node .playdreams/scripts/mcp-headers.mjs --token PLAYDREAMS_MCP_TOKEN",
};
const put = (root, rel, data) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), JSON.stringify(data));
};

function unifiedProject(mcp = { mcpServers: { playdreams: { command: "node" } } }) {
  const root = makeTempDir("probe-entry-");
  put(root, ".playdreams/scripts/playdreams-mcp/hosted-upstreams.json", {
    upstreams: [{ group: "gdk", server: "pd-game-design-knowledge", url: URL }],
  });
  put(root, ".mcp.json", mcp);
  return root;
}

test("the hosted entry comes from the shipped upstream, by default or with --from-base", () => {
  const root = unifiedProject();
  assert.deepEqual(hostedEntry(root, "pd-game-design-knowledge"), GDK);
  assert.deepEqual(hostedEntry(root, "pd-game-design-knowledge", { fromBase: true }), GDK);
  assert.deepEqual(hostedEntry(root, "pd-gdk"), GDK, "an old name resolves too");
});

test("a pd- entry still in .mcp.json wins by default; --from-base reads the shipped upstream", () => {
  const own = { type: "http", url: "https://own.example/mcp" };
  const root = unifiedProject({ mcpServers: { "pd-game-design-knowledge": own } });
  assert.deepEqual(hostedEntry(root, "pd-game-design-knowledge"), own);
  assert.deepEqual(hostedEntry(root, "pd-game-design-knowledge", { fromBase: true }), GDK);
});

test("an explicit --entry still wins; an unknown server is null", () => {
  const root = unifiedProject();
  assert.deepEqual(hostedEntry(root, "x", { entry: JSON.stringify({ url: "u" }) }), { url: "u" });
  assert.equal(hostedEntry(root, "nope"), null);
});
