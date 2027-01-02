// Opt-in live smoke (not part of `npm test`: it starts a real MCP server and studio host).
//   node --test .playdreams/studio-plugins/characters/harness-patch/startup.mjs
// Copies this harness's stock .playdreams tree into a disposable project (no live state, no user
// configuration, no credentials), starts the real playdreams MCP server there, and checks that the
// tool list carries every character action and that the studio serves the Characters tab. The
// studio binds a free port (a fresh project has no remembered one), never the user's studio port.
import assert from "node:assert/strict";
import { readJson } from "../server/node-compat.mjs";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
const manifest = readJson("plugin.json");

const harnessRoot = resolve(import.meta.dirname, "../../../..");

test("real MCP startup lists every character action and serves the Characters deep link", async t => {
  const root = makeTempDir("studio-mcp-");
  t.after(() => rmSync(root, { recursive:true, force:true, maxRetries:5 }));
  const pd = join(root, ".playdreams");
  for (const name of ["scripts", "studio-plugins", "ui-schemas", "schemas", "stock-hashes.json", "harness-version.json"]) {
    if (!existsSync(join(harnessRoot, ".playdreams", name))) continue;
    cpSync(join(harnessRoot, ".playdreams", name), join(pd, name), {
      recursive:true, filter: path => !/^\.env|^node_modules$|^dist$|\.(pem|key)$/i.test(basename(path)),
    });
  }
  writeFileSync(join(pd, "config.json"), JSON.stringify({engine:"godot"}));
  // The char_ tools are listed only for a project with a character, the Sketchfab two only with
  // the key in the project .env, char_extensions only with a studio extension, and
  // char_extension_preview only in Unity and Godot: seed all of them.
  cpSync(join(import.meta.dirname, "../fixtures/fox"), join(root, "art/characters/fox"), {recursive:true});
  writeFileSync(join(root, [".", "env"].join("")), "SKETCHFAB_API_KEY=fake-token-for-smoke\n");
  mkdirSync(join(pd, "studio-extensions/local-coat"), {recursive:true});
  writeFileSync(join(pd, "studio-extensions/local-coat/extension.json"), "{}");
  execFileSync("git", ["init", "--quiet"], {cwd:root});
  writeFileSync(join(root, ".gitignore"), "**/.playdreams/var/jen/sprite-studio/\n**/.playdreams/var/state/\n");
  const child = spawn(process.execPath, [".playdreams/scripts/playdreams-mcp/server.mjs"], {
    cwd:root, windowsHide:true, timeout:60000,
    env:{ PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, HOME:root, USERPROFILE:root,
      TEMP:root, TMP:root, HARNESS_PROJECT_DIR:root },
  });
  const closed = once(child, "close");
  let failure = "";
  child.stderr.on("data", chunk => {
    const group = /unknown group: (\w+)/.exec(chunk.toString());
    if (group) failure = group[0];
  });
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  function send(method, params, id) {
    child.stdin.write(JSON.stringify({jsonrpc:"2.0", id, method, params}) + "\n");
  }
  async function request(method, params, id) {
    send(method, params, id);
    while (true) {
      const line = await lines.next();
      assert(!line.done, failure || "MCP stopped during " + method);
      const message = JSON.parse(line.value);
      if (message.id !== id) continue;
      assert(message.result, method + " failed");
      return message.result;
    }
  }
  try {
    await request("initialize", {protocolVersion:"2025-06-18", capabilities:{},
      clientInfo:{name:"studio-test",version:"1"}}, 1);
    send("notifications/initialized", {});
    const { tools } = await request("tools/list", {}, 2);
    const listed = tools.map(tool => tool.name).filter(n => /^(char|sketchfab)_/.test(n)).sort();
    assert.deepEqual(listed, [...manifest.actions].sort());
    t.diagnostic("character tools: " + listed.join(", "));
    const host = join(pd, "var/state/studio/host.json");
    for (let id = 3; !existsSync(host) && id < 30; id++) {
      await delay(1000);
      const { structuredContent: status } = await request("tools/call", {name:"pd_status",arguments:{}}, id);
      assert.notEqual(status.role, "standalone", status.studioError);
    }
    assert(existsSync(host), "No disposable studio host");
    const { port, pid } = JSON.parse(readFileSync(host));
    assert.equal(pid, child.pid);
    const response = await fetch("http://127.0.0.1:" + port + "/art-studio/characters",
      {redirect:"error", signal:AbortSignal.timeout(5000)});
    assert.equal(response.status, 200);
    const html = await response.text();
    assert(html.includes("3D Character Studio") && html.includes("characters/main.js"));
    const nav = html.indexOf('href="/art-studio/characters"');
    assert(nav > html.indexOf('href="/art-studio"'), "Characters tab follows Sprites");
    const main = await fetch("http://127.0.0.1:" + port + "/art-studio/assets/characters/main.js",
      {redirect:"error", signal:AbortSignal.timeout(5000)});
    t.diagnostic("port " + port + ", main.js HTTP " + main.status);
    const sprites = await fetch("http://127.0.0.1:" + port + "/art-studio",
      {redirect:"error", signal:AbortSignal.timeout(5000)});
    assert.equal(sprites.status, 200);
    assert((await sprites.text()).includes("studio.js"));
    t.diagnostic(listed.length + " character tools listed, Characters HTTP 200");
  } finally {
    child.stdin.end();
    await closed;
  }
  assert.equal(child.exitCode, 0);
});
