// mcp-probe against a fixture stdio MCP server (written to a temp dir, run with real node): a clean
// pass with nextCursor pagination, a hang past the deadline (the child is killed), a stderr flood
// (capped), a missing tool, a changed schema, an unsupported protocol version, and the pure judge.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawn } from "./lib/env-child.mjs";
import { killTree } from "./lib/mcp-probe-client.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { judge, migrationProbe, probeServer, schemaProblems } from "./mcp-probe.mjs";

const SERVER = `
import { writeFileSync } from "node:fs";
const mode = process.argv[2] ?? "ok";
const tool = (name, schema) => ({ name, inputSchema: schema });
const A = tool("alpha", { type: "object", properties: { q: { type: "string" } }, required: ["q"] });
const B = mode === "changed"
  ? tool("beta", { type: "object", properties: { id: { type: "number" }, extra: { type: "string" } }, required: ["id", "extra"] })
  : tool("beta", { type: "object", properties: { id: { type: "string" } } });
const C = tool("gamma", { type: "object", properties: {} });
const pages = mode === "missing" ? [[A], [C]] : [[A], [B], [C]];
let buf = "";
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
process.stdin.on("data", (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const m = JSON.parse(buf.slice(0, nl));
    buf = buf.slice(nl + 1);
    if (m.method === "initialize")
      out({ id: m.id, result: { protocolVersion: mode === "oldproto" ? "2023-01-01" : m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1.0.0" } } });
    else if (m.method === "tools/list") {
      if (mode === "hang") continue;
      const i = Number(m.params?.cursor ?? 0);
      out({ id: m.id, result: { tools: pages[i], ...(i + 1 < pages.length ? { nextCursor: String(i + 1) } : {}) } });
    }
  }
});
// Booted and listening: tell the test, which only then starts the probe's clocks.
if (process.argv[3]) writeFileSync(process.argv[3], "");
if (mode === "flood") process.stderr.write("x".repeat(200000));
setInterval(() => {}, 1000);
`;

const dir = makeTempDir("mcp-probe-");
const entry = join(dir, "server.mjs");
writeFileSync(entry, SERVER);
const EXPECT = {
  expectTools: ["alpha", "beta", "gamma"],
  toolArgs: { alpha: { q: "string" }, beta: { id: "string" } },
};
// The step timers judge the PROTOCOL exchange. Launched by the probe itself, the fixture's node
// boot counted against the initialize step: seconds under a loaded full suite, so "initialize timed
// out after 4000 ms" failed the tests that are about pagination, schemas and the stderr cap. Boot the
// fixture first (no clock), hand the live child to the probe through its spawnFn seam, and time
// only the probe. `ms` is that probe's own wall time.
async function boot(mode) {
  const ready = join(dir, `ready-${randomUUID()}`);
  const child = spawn(process.execPath, [entry, mode, ready], {
    cwd: dir,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
    shell: false,
  });
  const until = Date.now() + 120_000;
  while (!existsSync(ready)) {
    if (child.exitCode !== null || Date.now() > until) {
      killTree(child);
      throw new Error(`fixture server (${mode}) never booted`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return child;
}
const run = async (mode, extra = {}) => {
  const child = await boot(mode);
  const t0 = Date.now();
  const v = await probeServer({
    args: [entry, mode],
    cwd: dir,
    ...EXPECT,
    stepMs: 4000,
    deadlineMs: 8000,
    ...extra,
    spawnFn: () => child,
  });
  return { ...v, ms: Date.now() - t0 };
};

test("pass: initialize, notifications/initialized, tools/list over three nextCursor pages", async () => {
  const v = await run("ok");
  assert.equal(v.status, "pass", v.reason);
  assert.equal(v.pages, 3);
  assert.deepEqual(v.tools, ["alpha", "beta", "gamma"]);
  assert.deepEqual(Object.keys(v.checks), ["probe:init", "probe:tools", "probe:schemas"]);
  assert.equal(v.serverInfo.name, "fixture");
});

test("a server that hangs on tools/list fails at the step timeout, inside the deadline", async () => {
  const v = await run("hang", { stepMs: 3000, deadlineMs: 30_000 });
  assert.equal(v.status, "fail");
  assert.equal(v.failedCheck, "probe:tools");
  assert.match(v.reason, /tools\/list timed out after 3000 ms/);
  // The reason names the timer that fired; the wall bound is the timer it beat. `ms` also holds the
  // synchronous taskkill tree kill (~1 s idle, 3.5-7 s measured under load), so a bound between the
  // two timers judged the kill's spawn cost, not which timer ended the probe.
  assert.ok(v.ms < 30_000, `${v.ms} ms: ended before the 30 s deadline`);
  // The overall deadline cuts a slow step short (under load it may land during initialize).
  const d = await run("hang", { stepMs: 60_000, deadlineMs: 4000 });
  assert.match(d.reason, /overall deadline 4000 ms passed during (initialize|tools\/list)/);
  assert.ok(d.ms < 60_000, `${d.ms} ms: the deadline, not the 60 s step timeout, ended it`);
});

test("a stderr flood is captured up to the cap and the rest counted", async () => {
  const v = await run("flood", { stderrCap: 1000 });
  assert.equal(v.status, "pass", v.reason);
  assert.equal(v.stderr.length, 1000);
  assert.ok(v.stderrDropped >= 199_000);
});

test("a missing tool fails probe:tools and names it", async () => {
  const v = await run("missing");
  assert.equal(v.failedCheck, "probe:tools");
  assert.match(v.reason, /missing: beta/);
  assert.equal(v.checks["probe:schemas"], undefined, "schemas are not judged without the tools");
});

test("a changed schema fails probe:schemas with each problem", async () => {
  const v = await run("changed");
  assert.equal(v.failedCheck, "probe:schemas");
  assert.match(v.reason, /requires "extra"/);
  assert.match(v.reason, /"id" is number, harness sends string/);
});

test("an unsupported protocol version fails probe:init; a dead command fails at launch", async () => {
  assert.equal((await run("oldproto")).failedCheck, "probe:init");
  const v = await probeServer({
    args: [join(dir, "nope.mjs")],
    cwd: dir,
    ...EXPECT,
    // A liveness bound, not the subject: the probe launches this one itself (node boot included),
    // and it ends the moment the child exits.
    deadlineMs: 45_000,
  });
  assert.equal(v.failedCheck, "probe:init");
  assert.match(v.reason, /server exited/);
});

test("schemaProblems / judge are pure", () => {
  assert.deepEqual(schemaProblems({ inputSchema: { type: "object" } }, {}), []);
  assert.deepEqual(
    schemaProblems({ inputSchema: { properties: { n: { type: "number" } } } }, { n: "integer" }),
    [],
  );
  assert.match(schemaProblems(undefined, {})[0], /no inputSchema/);
  const j = judge({ init: null, tools: null, error: "boom" });
  assert.equal(j.failedCheck, "probe:init");
});

test("the migration probe hook: a CLI is not probed; an uninstalled or keyless server does not hold it", () => {
  const root = makeTempDir("mcp-probe-mig-");
  assert.equal(migrationProbe(root, "unity-mcp-cli"), null);
  const v = migrationProbe(root, "figma-developer-mcp");
  assert.equal(v.ok, true);
  assert.equal(v.status, "unverifiable");
});
