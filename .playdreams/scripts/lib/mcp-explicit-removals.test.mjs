// A server the user removed on purpose (`editorBridge: "none"`, a `null` mcp-user.json entry) is
// applied by mcp-resolve, never held for review; an absent setting keeps today's review path.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { runResolve } from "../mcp-resolve.mjs";
import { explicitRemovals } from "./mcp-explicit-removals.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const ADAPTER = {
  id: "fake-bridge",
  engine: "godot",
  default: true,
  mcpServers: { "fake-bridge": { command: "node", args: ["fake.mjs"] } },
};

function project({ config, user }) {
  const root = makeTempDir("mcp-explicit-");
  const put = (rel, v) => {
    const p = nodePath.join(root, rel);
    nodeFs.mkdirSync(nodePath.dirname(p), { recursive: true });
    nodeFs.writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`);
  };
  put(".playdreams/config.json", config);
  put(".playdreams/editor-bridges/fake-bridge.json", ADAPTER);
  if (user) put(".playdreams/mcp-user.json", { mcpServers: user });
  put(".mcp.json", { mcpServers: { context7: {}, "fake-bridge": {}, mine: {} } });
  put(".mcp.json.harness-new", { mcpServers: { context7: {} } });
  return root;
}
const run = (root, argv) => {
  const lines = [];
  const r = runResolve({ root, argv, out: { write: (s) => lines.push(s) } });
  return { r, text: lines.join("") };
};
const active = (root) =>
  Object.keys(JSON.parse(nodeFs.readFileSync(nodePath.join(root, ".mcp.json"), "utf8")).mcpServers);

test("explicitRemovals: null overlay entries, and inactive bridges only when the setting is explicit", () => {
  const none = project({ config: { engine: "godot", editorBridge: "none" }, user: { mine: null } });
  assert.deepEqual(explicitRemovals(none), ["fake-bridge", "mine"]);
  const absent = project({ config: { engine: "godot" } });
  assert.deepEqual(explicitRemovals(absent), []);
});

test("--auto applies explicit removals instead of holding the update for review", () => {
  const root = project({ config: { engine: "godot", editorBridge: "none" }, user: { mine: null } });
  const { r, text } = run(root, ["--auto"]);
  assert.equal(r.applied, true, text);
  assert.deepEqual(active(root), ["context7"]);
  assert.match(text, /removed as you set it .*fake-bridge, mine/);
  assert.ok(!nodeFs.existsSync(nodePath.join(root, ".mcp.json.harness-new")));
});

test("--auto still holds a server nobody removed (absent setting, no null entry)", () => {
  const root = project({ config: { engine: "godot" } });
  const { r, text } = run(root, ["--auto"]);
  assert.equal(r.applied, false, text);
  assert.deepEqual(r.preserved, ["fake-bridge", "mine"]);
});

test("--apply drops explicit removals and preserves the rest", () => {
  const root = project({ config: { engine: "godot", editorBridge: "none" } });
  const { r } = run(root, ["--apply"]);
  assert.equal(r.applied, true);
  assert.deepEqual(r.preserved, ["mine"]);
  assert.deepEqual(active(root).sort(), ["context7", "mine"]);
});
