import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  generatePortFromDirectory,
  isCloudMode,
  resolveConnectionFromConfig,
  resolveConnection,
  resolveDefaultProjectPath,
  serializeArgs,
  classifyError,
} from "./client.mjs";

// ---- resolveDefaultProjectPath -------------------------------------------------------------
test("resolveDefaultProjectPath prefers MCPWRAP_PROJECT_PATH env over everything else", () => {
  const p = resolveDefaultProjectPath({
    env: { MCPWRAP_PROJECT_PATH: "/env/override" },
    cwd: "/cwd/root",
    readFileFn: () => { throw new Error("should not read config when env is set"); },
  });
  assert.equal(p, "/env/override");
});

test("resolveDefaultProjectPath reads unityProjectDir from .playdreams/config.json under cwd", () => {
  const p = resolveDefaultProjectPath({
    env: {},
    cwd: "/repo",
    readFileFn: (path) => {
      assert.ok(path.includes(".playdreams"));
      assert.ok(path.includes("config.json"));
      return JSON.stringify({ unityProjectDir: "unity-project" });
    },
  });
  assert.equal(p, join("/repo", "unity-project"));
});

test("resolveDefaultProjectPath falls back to cwd when config.json is missing/unreadable", () => {
  const p = resolveDefaultProjectPath({
    env: {},
    cwd: "/repo",
    readFileFn: () => { throw new Error("ENOENT"); },
  });
  assert.equal(p, "/repo");
});

test("resolveDefaultProjectPath falls back to cwd when config.json has no unityProjectDir", () => {
  const p = resolveDefaultProjectPath({
    env: {},
    cwd: "/repo",
    readFileFn: () => JSON.stringify({ engine: "unity" }),
  });
  assert.equal(p, "/repo");
});

test("resolveDefaultProjectPath never hardcodes a fixed project path literal", () => {
  const p = resolveDefaultProjectPath({ env: {}, cwd: "/anywhere", readFileFn: () => { throw new Error("no config"); } });
  assert.equal(p, "/anywhere");
});

// ---- generatePortFromDirectory (deterministic port hash) -----------------------------------
test("generatePortFromDirectory is deterministic and in the documented 20000-29999 range", () => {
  const p1 = generatePortFromDirectory("/some/project");
  const p2 = generatePortFromDirectory("/some/project");
  assert.equal(p1, p2);
  assert.ok(p1 >= 20000 && p1 < 30000);
});

test("generatePortFromDirectory is case-insensitive (matches the CLI's .toLowerCase())", () => {
  assert.equal(generatePortFromDirectory("/Some/Project"), generatePortFromDirectory("/some/project"));
});

test("generatePortFromDirectory differs across distinct directories (not a constant)", () => {
  assert.notEqual(generatePortFromDirectory("/project/a"), generatePortFromDirectory("/project/b"));
});

// ---- isCloudMode / resolveConnectionFromConfig ----------------------------------------------
test("isCloudMode recognizes both the string and numeric cloud sentinels", () => {
  assert.equal(isCloudMode({ connectionMode: "Cloud" }), true);
  assert.equal(isCloudMode({ connectionMode: 1 }), true);
  assert.equal(isCloudMode({ connectionMode: "Custom" }), false);
  assert.equal(isCloudMode({ connectionMode: 0 }), false);
});

test("resolveConnectionFromConfig picks host/token for local, cloud URL/cloudToken for cloud", () => {
  const local = resolveConnectionFromConfig({ connectionMode: "Custom", host: "http://localhost:1234", token: "tok" });
  assert.deepEqual(local, { url: "http://localhost:1234", token: "tok" });

  const cloud = resolveConnectionFromConfig({ connectionMode: "Cloud", cloudToken: "cloud-tok" });
  assert.deepEqual(cloud, { url: "https://ai-game.dev/mcp", token: "cloud-tok" });
});

// ---- resolveConnection (opts.url short-circuit; no filesystem/config needed) ----------------
test("resolveConnection returns the explicit opts.url verbatim (trailing slash stripped)", () => {
  const r = resolveConnection({ url: "http://localhost:9999/", token: "t" });
  assert.deepEqual(r, { url: "http://localhost:9999", token: "t" });
});

// ---- serializeArgs ---------------------------------------------------------------------------
test("serializeArgs: undefined/null become '{}'", () => {
  assert.equal(serializeArgs(undefined), "{}");
  assert.equal(serializeArgs(null), "{}");
});

test("serializeArgs: a plain object is JSON.stringify'd", () => {
  assert.equal(serializeArgs({ a: 1 }), JSON.stringify({ a: 1 }));
});

test("serializeArgs: a string arg is validated as JSON and passed through unchanged", () => {
  assert.equal(serializeArgs('{"a":1}'), '{"a":1}');
  assert.throws(() => serializeArgs("not json"));
});

// ---- classifyError -----------------------------------------------------------------------
test("classifyError maps timeout/connection/network errors to the documented reason codes", () => {
  assert.equal(classifyError({ isTimeout: true }), "timeout");
  assert.equal(classifyError({ code: "ECONNREFUSED" }), "connection-refused");
  assert.equal(classifyError({ code: "ECONNRESET" }), "connection-reset");
  assert.equal(classifyError({ code: "ENOTFOUND" }), "network-error");
  assert.equal(classifyError({ code: "EAI_AGAIN" }), "network-error");
  assert.equal(classifyError({ code: "SOMETHING_ELSE" }), "unknown");
  assert.equal(classifyError({ cause: { code: "ECONNREFUSED" } }), "connection-refused");
});

// ---- tool-level errors never fall back (plugin 1.x answers 422 "Tool execution failed") ------
test("call: a 422 tool error is returned as-is, not re-run through the CLI", async () => {
  const { createServer } = await import("node:http");
  const { call, isToolError } = await import("./client.mjs");
  let hits = 0;
  const srv = createServer((req, res) => {
    hits++;
    res.writeHead(422, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Tool execution failed for 'Script / Execute'" }));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${srv.address().port}`;
    const r = await call("script-execute", { csharpCode: "x" }, { url, noHealthGate: true });
    assert.equal(r.via, "direct");
    assert.equal(r.httpStatus, 422);
    assert.equal(isToolError(r), true);
    assert.equal(hits, 1);
    assert.equal(isToolError({ reason: "http-error", httpStatus: 401 }), false);
  } finally {
    srv.close();
  }
});
