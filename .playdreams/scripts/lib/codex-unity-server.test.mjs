// The Unity server's table in .codex/config.toml. Made-up addresses and keys; nothing is contacted.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { CODEX_CONFIG_REL, removeCodexServer, upsertCodexServer } from "./codex-mcp-config.mjs";
import {
  removeUnityServer,
  syncUnityServer,
  UNITY_TOOL_SECONDS,
  unityEntryFor,
  upsertUnityServer,
} from "./codex-unity-server.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const src = (rel) => readFileSync(join(HARNESS_ROOT, rel), "utf8");
const SHIPPED = JSON.parse(src(".playdreams/engines/unity/mcp.json"));
const KEY = "made-up-key-123";
const VARS = { UNITY_MCP_URL: "https://relay.example/mcp", UNITY_MCP_TOKEN: KEY };
const MINE = '# mine\r\nmodel = "gpt-x"\r\n\r\n[mcp_servers.other]\r\ncommand = "x"\r\n';

function project(text) {
  const root = makeTempDir("codex-unity-");
  const file = join(root, CODEX_CONFIG_REL);
  mkdirSync(dirname(file), { recursive: true });
  if (text !== undefined) writeFileSync(file, text);
  const read = () => (existsSync(file) ? readFileSync(file, "utf8") : null);
  return {
    read,
    sync: (vars = VARS, from = SHIPPED) => syncUnityServer(root, from, vars).join("\n"),
  };
}

test("the address and the name of the key are written, never the key; a second build is still", () => {
  const p = project(MINE);
  const said = p.sync();
  const text = p.read();
  assert.ok(text.startsWith(MINE), "the user's bytes stay");
  assert.match(
    text,
    /\[mcp_servers\.unity\]\r\n# written by .*\r\nurl = "https:\/\/relay\.example\/mcp"\r\n/,
  );
  assert.match(text, /bearer_token_env_var = "UNITY_MCP_TOKEN"\r\ntool_timeout_sec = 600\r\n$/);
  assert.match(said, /env-run\.mjs --only UNITY_MCP_TOKEN -- codex/);
  assert.ok(!text.includes(KEY) && !said.includes(KEY));
  p.sync();
  assert.equal(p.read(), text);
  p.sync({ ...VARS, UNITY_MCP_URL: "http://localhost:8080" });
  assert.equal(
    p.read(),
    text.replace(/# written.*\r\nurl.*/, /# written.*\r\nurl.*/.exec(p.read())[0]),
  );
  assert.match(p.read(), /url = "http:\/\/localhost:8080"/);
  assert.equal(removeUnityServer(p.read()), MINE);
});

test("our wait is longer than the longest one in the Unity skills", () => {
  const waits = ["unity-validate", "unity-capture", "unity-playmode-smoke"].flatMap((s) =>
    [...src(`.playdreams/engines/unity/skills/${s}/SKILL.md`).matchAll(/--timeout (\d+)/g)].map(
      (m) => Number(m[1]),
    ),
  );
  assert.ok(Math.max(...waits) > 60_000);
  assert.ok(UNITY_TOOL_SECONDS * 1000 > Math.max(...waits));
});

test("a table of the user's stays to the byte, in every way to write one, and we say so", () => {
  const ours = upsertUnityServer("", { url: "https://a.example", keyName: "K" }).text;
  for (const text of [
    '[mcp_servers.unity]\ncommand = "my-unity"\n',
    '[mcp_servers."unity"]\nurl = "https://mine.example"\n',
    '[mcp_servers]\nunity = { command = "x" }\n',
    'mcp_servers.unity.command = "x"\n',
    '[mcp_servers.unity.env]\nA = "b"\n',
    ours.replace("600", "30"),
    `${ours}enabled = false\n`,
    `${ours}\n# later\nenabled = false\n`,
    `${ours}\n[mcp_servers.unity.env]\nA = "b"\n`,
  ]) {
    const p = project(text);
    assert.match(p.sync(), /is yours and was not changed/, text);
    assert.equal(p.read(), text);
    p.sync(VARS, { mcpServers: {} });
    assert.equal(p.read(), text, "another engine does not take it either");
  }
});

test("without a safe address nothing is written, the reason is printed, and no value is", () => {
  const url = (UNITY_MCP_URL) => [{ ...VARS, UNITY_MCP_URL }, SHIPPED];
  const server = (unity) => [VARS, { mcpServers: { unity } }];
  for (const [[vars, from], why] of [
    [url(""), /address is not known\. Set UNITY_MCP_URL in \.env/],
    [url("not an address"), /not a web address/],
    [url("https://relay.example/mcp?token=abc-secret"), /may hold a key/],
    [url("https://me:abc-secret@relay.example"), /may hold a key/],
    [url(`https://relay.example/${KEY}`), /may hold a key/],
    [server({ command: "my-server" }), /codex mcp add/],
    [
      server({ url: "https://a.example", headers: { Authorization: "Bearer abc-secret" } }),
      /key is/,
    ],
  ]) {
    const p = project();
    const said = p.sync(vars, from);
    assert.match(said, why);
    assert.doesNotMatch(said, /abc-secret|made-up-key/);
    assert.equal(p.read(), null);
  }
  const p = project();
  p.sync();
  const text = p.read();
  p.sync({});
  assert.equal(p.read(), text, "a build that does not know the address keeps the last one");
});

test("the table goes with the engine, and lives beside the playdreams one", () => {
  const entry = unityEntryFor(SHIPPED, VARS).entry;
  const play = { command: "node", args: ["a"] };
  const both = upsertUnityServer(upsertCodexServer(MINE, play), entry).text;
  assert.equal(upsertCodexServer(both, play), both);
  assert.equal(removeCodexServer(removeUnityServer(both)), MINE);
  const p = project(both);
  assert.equal(p.sync(VARS, { mcpServers: {} }), "");
  assert.equal(p.read(), upsertCodexServer(MINE, play));
});
