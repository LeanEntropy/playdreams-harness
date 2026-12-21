import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { withProjectFacts } from "./char-tools-gate.mjs";
import { channelPushEnabled, installProfileOf, projectRoot, readConfig } from "./config.mjs";
import { startServer } from "./server.mjs";
import { createRegistry, GROUPS, groupEnabled, groupOf } from "./tool-registry.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

const fixture = (name) => ({
  name,
  description: `fixture ${name}`,
  inputSchema: { type: "object" },
  handler: () => ({ content: [{ type: "text", text: name }] }),
});
const FIXTURES = [
  "pd_status",
  "chat_x",
  "studio_x",
  "art_x",
  "char_x",
  "godot_x",
  "gdk_x",
  "assets_x",
  "templates_x",
  "civcharts_x",
].map(fixture);
const groupsListed = (config) =>
  [
    ...new Set(
      createRegistry({ config, tools: FIXTURES })
        .list()
        .map((t) => groupOf(t.name)),
    ),
  ].sort();

function project(config) {
  const root = makeTempDir("pd-mcp-reg-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify(config));
  return root;
}

test("group membership follows the contract table", () => {
  assert.deepEqual([...GROUPS].sort(), [
    "art",
    "assets",
    "char",
    "chat",
    "civcharts",
    "gdk",
    "godot",
    "pd",
    "studio",
    "templates",
  ]);
  const cases = [
    [
      { engine: "godot" },
      ["art", "assets", "chat", "civcharts", "gdk", "godot", "pd", "studio", "templates"],
    ],
    [
      { engine: "unity" },
      ["art", "assets", "chat", "civcharts", "gdk", "pd", "studio", "templates"],
    ],
    [{ engine: "web" }, ["art", "assets", "chat", "civcharts", "gdk", "pd", "studio"]],
    [
      { engine: "godot", installProfile: "art" },
      ["art", "assets", "chat", "civcharts", "pd", "studio"],
    ],
    [{}, ["art", "assets", "chat", "civcharts", "gdk", "pd", "studio"]],
    // char_ is off by default: on only with the project facts (a character in art/characters).
    [
      withProjectFacts({ engine: "web" }, { characters: true }),
      ["art", "assets", "char", "chat", "civcharts", "gdk", "pd", "studio"],
    ],
    [
      withProjectFacts({ engine: "godot", installProfile: "lite" }, { characters: true }),
      ["art", "assets", "chat", "civcharts", "pd", "studio"],
    ],
  ];
  for (const [config, want] of cases)
    assert.deepEqual(groupsListed(config), want, JSON.stringify(config));
  assert.equal(groupEnabled("nosuch", { engine: "godot" }), false);
});

test("groups follow config", () => {
  const web = createRegistry({ config: { engine: "web" }, tools: FIXTURES }).list();
  assert.ok(!web.some((t) => t.name.startsWith("godot_")));
  assert.deepEqual(groupsListed({ engine: "godot", installProfile: "art" }), [
    "art",
    "assets",
    "chat",
    "civcharts",
    "pd",
    "studio",
  ]);
  const listed = createRegistry({ config: { engine: "godot" }, tools: FIXTURES }).list();
  for (const t of listed) assert.equal(t.handler, undefined, "list() never exposes handlers");
});

test("setConfig reports a change only when the listed set changes", () => {
  const r = createRegistry({ config: { engine: "godot" }, tools: FIXTURES });
  assert.equal(r.setConfig({ engine: "godot", lsp: { enabled: false } }), false);
  assert.equal(r.setConfig({ engine: "web" }), true);
  assert.equal(r.setConfig({ engine: "web" }), false);
  assert.equal(r.has("godot_x"), false);
});

test("a disabled group's tool is an unknown tool on call", async () => {
  const r = createRegistry({ config: { engine: "web" }, tools: FIXTURES });
  assert.equal((await r.call("godot_x", {}, {})).isError, true);
  assert.notEqual((await r.call("art_x", {}, {})).isError, true);
});

test("a config change emits exactly one notifications/tools/list_changed", async () => {
  const root = project({ engine: "godot" });
  const input = new PassThrough();
  const output = new PassThrough();
  let out = "";
  output.on("data", (c) => {
    out += c;
  });
  const server = await startServer({
    root,
    input,
    output,
    errorOutput: new PassThrough(),
    extraTools: [fixture("godot_x")],
  });
  const cfg = join(root, ".playdreams", "config.json");
  await sleep(100);
  // Several writes in a burst, as editors do: still one notification.
  writeFileSync(cfg, JSON.stringify({ engine: "web" }));
  writeFileSync(cfg, JSON.stringify({ engine: "web", note: 1 }));
  writeFileSync(cfg, JSON.stringify({ engine: "web", note: 2 }));
  await sleep(900);
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" })}\n`);
  await sleep(100);
  input.end();
  await server.done;
  const frames = out
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const notes = frames.filter((f) => f.method === "notifications/tools/list_changed");
  assert.equal(notes.length, 1, out);
  const list = frames.find((f) => f.id === 9);
  assert.ok(!list.result.tools.some((t) => t.name === "godot_x"));
});

test("channelPushEnabled is false unless studio.channelPush is exactly true", () => {
  assert.equal(channelPushEnabled({}), false);
  assert.equal(channelPushEnabled(undefined), false);
  assert.equal(channelPushEnabled({ studio: { channelPush: "true" } }), false);
  assert.equal(channelPushEnabled({ studio: { channelPush: true } }), true);
});

test("installProfile defaults to full; a missing config reads as {}", () => {
  assert.equal(installProfileOf({}), "full");
  assert.equal(installProfileOf({ installProfile: "art" }), "art");
  assert.deepEqual(readConfig(makeTempDir("pd-mcp-empty-")), {});
});

test("projectRoot prefers CLAUDE_PROJECT_DIR, else three levels above the module", () => {
  const dir = makeTempDir("pd-mcp-root-");
  assert.equal(projectRoot({ CLAUDE_PROJECT_DIR: dir }), resolve(dir));
  assert.equal(projectRoot({}), resolve(HERE, "..", "..", ".."));
});

test("pd_status reports role, port, links, channel and upstreams, and no secrets", async () => {
  const root = project({ engine: "godot" });
  const input = new PassThrough();
  const output = new PassThrough();
  let out = "";
  output.on("data", (c) => {
    out += c;
  });
  const server = await startServer({
    root,
    input,
    output,
    errorOutput: new PassThrough(),
    watch: false,
  });
  const send = (o) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...o })}\n`);
  send({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "claude-code" },
    },
  });
  send({ id: 2, method: "tools/call", params: { name: "pd_status", arguments: {} } });
  await sleep(150);
  input.end();
  await server.done;
  const reply = out
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .find((f) => f.id === 2);
  const s = reply.result.structuredContent;
  for (const k of ["role", "port", "links", "channel", "upstreams"]) assert.ok(k in s, k);
  assert.ok(["standalone", "none"].includes(s.role));
  assert.equal(s.channel.pushEnabled, false);
  assert.equal(s.channel.client, "claude-code");
  assert.doesNotMatch(JSON.stringify(reply), /pdk_|token|pageKey|bootstrap/i);
});
