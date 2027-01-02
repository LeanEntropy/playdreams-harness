// @policy-test
// The hosted forwarder keeps its cache inside the project and never shows the PD key (plan, Cache
// paths; No secrets to the model). A real server process, a fake upstream on 127.0.0.1 named by the
// project's upstreams file, TEMP/TMP/TMPDIR on a sentinel: after a session start, a cached call and
// an offline call, every file the forwarder wrote is under .playdreams/var/cache/hosted/, the
// sentinel is empty, and the key appears in no tool result, stderr line or cache file.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../lib/test-tmp.mjs";
import { UPSTREAMS_REL } from "./hosted-forward.mjs";
import { FAKE_KEY, fakeUpstream, tool, upstreamPreload } from "./hosted-testkit.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function walk(dir) {
  const out = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

// Each wait is a wall-clock deadline, not an attempt count: the server's boot alone (~1 s of module
// load when idle) runs past 5 s when the release guard runs 15 files at once.
const WAIT_MS = 30_000;

test("runtime: hosted cache stays under .playdreams/var/cache/hosted/ and the key is never shown", async (t) => {
  const up = await fakeUpstream({ key: FAKE_KEY, tools: [tool("get_taxonomy")] });
  let child = null;
  // A failed step must not leave the server or the fake upstream holding this process open: that
  // turned a timed-out wait into a hang until the runner's --test-timeout.
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    await up.close();
  });
  const sentinel = makeTempDir("pd-hs-sentinel-");
  const root = makeTempDir("pd-hs-proj-");
  mkdirSync(join(root, dirname(UPSTREAMS_REL)), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify({ engine: "web" }));
  writeFileSync(
    join(root, UPSTREAMS_REL),
    JSON.stringify({
      upstreams: [{ group: "gdk", server: "pd-game-design-knowledge", url: up.pdUrl }],
    }),
  );
  const before = new Set(walk(root));
  const preload = upstreamPreload(makeTempDir("pd-hs-route-"), [up]);
  child = spawn(process.execPath, ["--import", preload, join(HERE, "server.mjs")], {
    env: spawnEnvForTests({
      ...process.env,
      TEMP: sentinel,
      TMP: sentinel,
      TMPDIR: sentinel,
      HARNESS_PROJECT_DIR: root,
      PLAYDREAMS_MCP_TOKEN: FAKE_KEY,
    }),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (c) => {
    out += c;
  });
  child.stderr.on("data", (c) => {
    err += c;
  });
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  const reply = (id) =>
    out
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .find((f) => f.id === id);
  const until = async (fn, label) => {
    for (const end = Date.now() + WAIT_MS; Date.now() < end; ) {
      const v = await fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`timed out: ${label}; stdout ${out.slice(-400)}`);
  };
  send({
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "x" } },
  });
  send({ method: "notifications/initialized" });
  await until(() => up.requests.some((r) => r.method === "tools/list"), "session start");
  let id = 10;
  const listed = async () => {
    send({ id: ++id, method: "tools/list" });
    const r = await until(() => reply(id), "tools/list");
    return r.result.tools.map((t) => t.name);
  };
  await until(async () => (await listed()).includes("gdk_get_taxonomy"), "gdk listed");
  send({ id: 2, method: "tools/call", params: { name: "gdk_get_taxonomy", arguments: {} } });
  await until(() => reply(2), "live call");
  await up.close();
  send({ id: 3, method: "tools/call", params: { name: "gdk_get_taxonomy", arguments: {} } });
  const offline = await until(() => reply(3), "offline call");
  assert.equal(offline.result._meta["playdreams/stale"], true);
  send({ id: 4, method: "tools/call", params: { name: "pd_status", arguments: {} } });
  await until(() => reply(4), "pd_status");
  child.stdin.end();
  assert.equal(await new Promise((r) => child.on("close", r)), 0);

  assert.deepEqual(readdirSync(sentinel), []);
  const written = walk(root)
    .filter((p) => !before.has(p))
    .map((p) => relative(root, p).replaceAll("\\", "/"));
  const hosted = written.filter((p) => p.startsWith(".playdreams/var/cache/hosted/"));
  assert.ok(hosted.includes(".playdreams/var/cache/hosted/gdk/tools.json"), written.join("\n"));
  assert.ok(
    hosted.some((p) =>
      /^\.playdreams\/var\/cache\/hosted\/gdk\/calls\/[0-9a-f]{64}\.json$/.test(p),
    ),
  );
  for (const p of hosted) assert.ok(!readFileSync(join(root, p), "utf8").includes(FAKE_KEY), p);
  assert.ok(!out.includes(FAKE_KEY), "the key reached stdout");
  assert.ok(!err.includes(FAKE_KEY), "the key reached stderr");
});
