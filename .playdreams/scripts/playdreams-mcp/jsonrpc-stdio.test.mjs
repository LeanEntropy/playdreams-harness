import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../lib/test-tmp.mjs";
import { exitOf } from "./hosted-testkit.mjs";
import { startServer } from "./server.mjs";

const SERVER = join(dirname(fileURLToPath(import.meta.url)), "server.mjs");

function project(config = { engine: "godot" }) {
  const root = makeTempDir("pd-mcp-rpc-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify(config));
  return root;
}

// In-process server on PassThrough streams. `raw` keeps every stdout line as written.
async function harness({ config, extraTools = [], guardConsole = false } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const errorOutput = new PassThrough();
  const raw = [];
  const frames = [];
  let buf = "";
  let err = "";
  output.on("data", (c) => {
    buf += c;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      raw.push(buf.slice(0, i));
      buf = buf.slice(i + 1);
      try {
        frames.push(JSON.parse(raw.at(-1)));
      } catch {
        frames.push({ unparsable: raw.at(-1) });
      }
    }
  });
  errorOutput.on("data", (c) => {
    err += c;
  });
  const server = await startServer({
    root: project(config),
    input,
    output,
    errorOutput,
    extraTools,
    watch: false,
    guardConsole,
  });
  let nextId = 1;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`no reply to ${method}`)), 3000);
      const check = () => {
        const f = frames.find((x) => x.id === id);
        if (!f) return;
        clearTimeout(timer);
        output.off("data", check);
        resolve(f);
      };
      output.on("data", check);
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const init = (protocolVersion = "2025-11-25", extra = {}) =>
    request("initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "test-client", version: "0" },
      ...extra,
    });
  const stop = async () => {
    input.end();
    await server.done;
  };
  return { server, request, init, raw, frames, stderr: () => err, stop };
}

test("initialize never answers 2026-07-28", async () => {
  const a = await harness();
  assert.equal((await a.init("2026-07-28")).result.protocolVersion, "2025-11-25");
  await a.stop();
  const b = await harness();
  assert.equal((await b.init("2025-06-18")).result.protocolVersion, "2025-06-18");
  await b.stop();
});

test("capabilities carry the channel flag and no permission relay", async () => {
  const h = await harness();
  const { result } = await h.init();
  assert.deepEqual(result.capabilities.experimental["claude/channel"], {});
  assert.equal(result.capabilities.tools.listChanged, true);
  assert.ok(!JSON.stringify(result).includes("claude/channel/permission"));
  assert.equal(result.serverInfo.name, "playdreams");
  await h.stop();
});

test("instructions are at most 4096 characters and name chat_reply", async () => {
  const h = await harness();
  const { instructions } = (await h.init()).result;
  assert.equal(typeof instructions, "string");
  assert.ok(instructions.length > 0 && instructions.length <= 4096, `${instructions.length}`);
  for (const s of ["chat_reply", "chat_read", '<channel source="playdreams">', "messages[].text"])
    assert.ok(instructions.includes(s), `instructions must mention ${s}`);
  await h.stop();
});

test("initialize records the client info and capabilities", async () => {
  const h = await harness();
  await h.init("2025-11-25", {
    capabilities: { roots: { listChanged: true } },
    clientInfo: { name: "claude-code", version: "9" },
  });
  const c = h.server.front.getClient();
  assert.equal(c.clientInfo.name, "claude-code");
  assert.deepEqual(c.capabilities, { roots: { listChanged: true } });
  assert.equal(c.protocolVersion, "2025-11-25");
  await h.stop();
});

test("stdout carries only JSON-RPC frames", async () => {
  const noisy = {
    name: "pd_noisy",
    description: "logs",
    inputSchema: { type: "object" },
    handler: (_args, ctx) => {
      console.log("noise-from-console");
      ctx.log("noise-from-ctx");
      return { content: [{ type: "text", text: "ok" }] };
    },
  };
  const h = await harness({ extraTools: [noisy], guardConsole: true });
  await h.init();
  const r = await h.request("tools/call", { name: "pd_noisy", arguments: {} });
  assert.notEqual(r.result.isError, true);
  await h.stop();
  assert.ok(h.raw.length >= 2);
  for (const line of h.raw) assert.equal(JSON.parse(line).jsonrpc, "2.0", line);
  assert.match(h.stderr(), /noise-from-console/);
  assert.match(h.stderr(), /noise-from-ctx/);
});

test("unknown method returns -32601", async () => {
  const h = await harness();
  await h.init();
  assert.equal((await h.request("no/such/method", {})).error.code, -32601);
  await h.stop();
});

test("tools/call on an unknown tool returns isError", async () => {
  const h = await harness();
  await h.init();
  const r = await h.request("tools/call", { name: "nope_tool", arguments: {} });
  assert.equal(r.result.isError, true);
  await h.stop();
});

test("a handler that throws returns isError and the process keeps serving", async () => {
  const boom = {
    name: "pd_boom",
    description: "throws",
    inputSchema: { type: "object" },
    handler: () => {
      throw new Error("kaboom");
    },
  };
  const h = await harness({ extraTools: [boom] });
  await h.init();
  const r = await h.request("tools/call", { name: "pd_boom", arguments: {} });
  assert.equal(r.result.isError, true);
  const after = await h.request("tools/call", { name: "pd_status", arguments: {} });
  assert.notEqual(after.result.isError, true);
  assert.ok((await h.request("tools/list", {})).result.tools.length > 0);
  await h.stop();
});

test("a malformed line returns -32700 and the server keeps serving", async () => {
  const h = await harness();
  await h.init();
  h.server.front.handle("{not json");
  const ping = await h.request("ping", {});
  assert.deepEqual(ping.result, {});
  assert.ok(h.frames.some((f) => f.error?.code === -32700));
  await h.stop();
});

test("acceptance: initialize + tools/list on stdin prints two JSON lines and nothing else", async () => {
  const root = project();
  const child = spawn(process.execPath, [SERVER], {
    env: spawnEnvForTests({ ...process.env, CLAUDE_PROJECT_DIR: root }),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let out = "";
  child.stdout.on("data", (c) => {
    out += c;
  });
  const exit = exitOf(child);
  const init = { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t" } };
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: init })}\n`,
  );
  child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
  const code = await exit.after(20_000);
  assert.equal(code, 0);
  const lines = out.split("\n").filter((l) => l !== "");
  assert.equal(lines.length, 2, out);
  const [a, b] = lines.map((l) => JSON.parse(l));
  assert.equal(a.id, 1);
  assert.equal(b.id, 2);
  assert.ok(b.result.tools.some((t) => t.name === "pd_status"));
});
