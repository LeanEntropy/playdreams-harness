// gdk-cache against a fake fetchFn serving the Worker's /health and /v1/catalogue shapes. Every case
// has its own temp root and a temp key-file path in a minimal env, so nothing reads a real key,
// .env or the network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { eventFromHookInput } from "../hooks/log-mcp.mjs";
import {
  CATALOGUE_REL,
  discoveryLine,
  ensureCatalogue,
  MAX_AGE_MS,
  readCatalogue,
  refreshCatalogue,
} from "./gdk-cache.mjs";
import { writeKeyFile } from "./lib/pd-key-file.mjs";
import { PD_GDK_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { TELEMETRY_LOG } from "./paths.mjs";
import { makeEvent } from "./telemetry.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "gdk-cache.mjs");
const ORIGIN = PD_GDK_ORIGIN;
const UPSTREAMS_REL = join(".playdreams", "scripts", "playdreams-mcp", "hosted-upstreams.json");

function writeUpstream(root, url) {
  const p = join(root, UPSTREAMS_REL);
  mkdirSync(dirname(p), { recursive: true });
  const upstreams = [{ group: "gdk", server: "pd-game-design-knowledge", url }];
  writeFileSync(p, JSON.stringify({ upstreams }));
}
const KEY = ["pdk", "_", "A".repeat(43)].join("");
const T0 = Date.parse("2026-11-11T12:00:00.000Z");
const HOUR = 3600000;

const cat = (v, extra = []) => ({
  contentVersion: v,
  genres: [{ id: "casual/puzzle/match-3", name: "Match-3", tags: ["swap"] }, ...extra],
  ids: ["casual", "casual/puzzle", "casual/puzzle/match-3", ...extra.map((g) => g.id)],
});

function setup() {
  const root = makeTempDir("pd-gdk-cache-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeUpstream(root, `${ORIGIN}/mcp`);
  const keyFile = join(makeTempDir("pd-gdk-cache-key-"), "pd-key.json");
  const env = { PLAYDREAMS_TEST_CHILD: "1", PLAYDREAMS_MCP_TOKEN_FILE: keyFile };
  const addKey = () => writeKeyFile(keyFile, { key: KEY, key_id: "abcd1234", identity: {} });
  return { root, keyFile, env, addKey };
}

/** A fake Worker: `live` is the active catalogue; `health` may be "throw" or "hang". */
function fakeWorker(live, { health } = {}) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const path = new URL(url).pathname;
    calls.push({
      path,
      origin: new URL(url).origin,
      redirect: init.redirect,
      auth: init.headers?.Authorization ?? null,
    });
    if (path === "/health") {
      if (health === "throw") throw new Error("offline");
      if (health === "hang") return new Promise(() => {});
      return Response.json({
        status: "ok",
        service: "pd-gdk",
        contentVersion: live.v.contentVersion,
      });
    }
    if (path === "/v1/catalogue") {
      if (init.headers?.Authorization !== `Bearer ${KEY}`)
        return Response.json({ error: "unauthorized", reason: "unknown" }, { status: 401 });
      return Response.json(live.v);
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  };
  return { fetchFn, calls };
}

const writeCache = (root, data) => {
  const p = join(root, CATALOGUE_REL);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(data));
};

test("a fresh install has no catalogue until a key arrives", async () => {
  const ctx = setup();
  const w = fakeWorker({ v: cat("v1") });
  const none = await ensureCatalogue({ ...ctx, fetchFn: w.fetchFn, now: () => T0 });
  assert.equal(none.state, "unavailable");
  assert.equal(none.catalogue, null);
  assert.equal(none.reason, "missing");
  assert.ok(!existsSync(join(ctx.root, CATALOGUE_REL)));
  ctx.addKey();
  const r = await ensureCatalogue({ ...ctx, fetchFn: w.fetchFn, now: () => T0 });
  assert.equal(r.state, "refreshed");
  const onDisk = JSON.parse(readFileSync(join(ctx.root, CATALOGUE_REL), "utf8"));
  assert.deepEqual(Object.keys(onDisk).sort(), ["contentVersion", "fetchedAt", "genres", "ids"]);
  assert.equal(onDisk.contentVersion, "v1");
  assert.equal(onDisk.fetchedAt, new Date(T0).toISOString());
  assert.deepEqual(r.catalogue, onDisk);
  assert.deepEqual(readCatalogue(ctx.root), onDisk);
});

test("the key goes only to a canonical pd-gdk origin; PLAYDREAMS_PD_GDK_URL is ignored", async () => {
  const ctx = setup();
  ctx.addKey();
  const env = { ...ctx.env, PLAYDREAMS_PD_GDK_URL: "http://127.0.0.1:9/mcp" };
  const w = fakeWorker({ v: cat("v1") });
  const r = await refreshCatalogue({ ...ctx, env, fetchFn: w.fetchFn, now: () => T0 });
  assert.equal(r.ok, true);
  assert.deepEqual(
    w.calls.map((c) => [c.origin, c.path, c.redirect]),
    [[ORIGIN, "/v1/catalogue", "error"]],
  );
  // A non-canonical upstream in hosted-upstreams.json gets no request at all, key or not.
  writeUpstream(ctx.root, "https://gdk.example/mcp");
  const off = fakeWorker({ v: cat("v2") });
  const r2 = await refreshCatalogue({ ...ctx, env, fetchFn: off.fetchFn, now: () => T0 });
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, "unreachable");
  const later = () => T0 + 2 * MAX_AGE_MS;
  const e = await ensureCatalogue({ ...ctx, env, fetchFn: off.fetchFn, now: later });
  assert.equal(e.state, "stale");
  assert.deepEqual(off.calls, []);
});

test("a stale cache refreshes when the published version changed", async () => {
  const ctx = setup();
  ctx.addKey();
  const old = new Date(T0 - 25 * HOUR).toISOString();
  writeCache(ctx.root, { ...cat("v1"), fetchedAt: old });
  const extra = [{ id: "casual/puzzle/new-thing", name: "New Thing", tags: [] }];
  const w = fakeWorker({ v: cat("v2", extra) });
  const r = await ensureCatalogue({ ...ctx, fetchFn: w.fetchFn, now: () => T0 });
  assert.equal(r.state, "refreshed");
  assert.equal(r.catalogue.contentVersion, "v2");
  assert.ok(r.catalogue.ids.includes("casual/puzzle/new-thing"));

  writeCache(ctx.root, { ...cat("v1"), fetchedAt: old });
  const same = fakeWorker({ v: cat("v1") });
  const f = await ensureCatalogue({ ...ctx, fetchFn: same.fetchFn, now: () => T0 });
  assert.equal(f.state, "fresh");
  assert.equal(f.catalogue.fetchedAt, new Date(T0).toISOString());
  assert.equal(readCatalogue(ctx.root).fetchedAt, new Date(T0).toISOString());
  assert.deepEqual(
    same.calls.map((c) => c.path),
    ["/health"],
  );
  assert.equal(same.calls[0].auth, null, "health is open: no key sent");

  const quiet = fakeWorker({ v: cat("v9") });
  const q = await ensureCatalogue({ ...ctx, fetchFn: quiet.fetchFn, now: () => T0 + HOUR });
  assert.equal(q.state, "fresh");
  assert.deepEqual(quiet.calls, [], "under 24 h nothing is asked");
  assert.ok(MAX_AGE_MS === 24 * HOUR);
});

test("offline uses the stale cache, labelled", async () => {
  const ctx = setup();
  ctx.addKey();
  const stale = { ...cat("v1"), fetchedAt: new Date(T0 - 30 * HOUR).toISOString() };
  writeCache(ctx.root, stale);
  const w = fakeWorker({ v: cat("v2") }, { health: "throw" });
  const r = await ensureCatalogue({ ...ctx, fetchFn: w.fetchFn, now: () => T0 });
  assert.equal(r.state, "stale");
  assert.equal(r.reason, "unreachable");
  assert.deepEqual(r.catalogue, stale);
});

test("the health check times out at 3 seconds", async () => {
  const ctx = setup();
  ctx.addKey();
  writeCache(ctx.root, { ...cat("v1"), fetchedAt: new Date(T0 - 30 * HOUR).toISOString() });
  const w = fakeWorker({ v: cat("v2") }, { health: "hang" });
  const t = Date.now();
  const r = await ensureCatalogue({ ...ctx, fetchFn: w.fetchFn, now: () => T0 });
  const took = Date.now() - t;
  assert.equal(r.state, "stale");
  assert.ok(took < 3500, `resolved in ${took} ms`);
  assert.ok(took >= 2900, `waited for the timeout (${took} ms)`);
});

test("discoveryLine reports use of either name", () => {
  const since = "2026-11-01T00:00:00.000Z";
  const catalogue = cat("v1");
  const ev = (server, ok, ts = "2026-11-05T00:00:00.000Z") => ({
    ts,
    kind: "mcp",
    server,
    tool: "search_genres",
    ok,
  });
  assert.equal(
    discoveryLine({ events: [ev("game-design-knowledge", true)], catalogue, since }),
    "discovery used pd-game-design-knowledge v1",
  );
  assert.equal(
    discoveryLine({ events: [ev("pd-gdk", true)], catalogue: null, since }),
    "discovery used pd-game-design-knowledge unknown version",
  );
  assert.equal(
    discoveryLine({ events: [ev("pd_game_design_knowledge", true)], catalogue, since }),
    "discovery used pd-game-design-knowledge v1",
  );
  assert.equal(
    discoveryLine({ events: [], catalogue, since }),
    "discovery ran WITHOUT pd-game-design-knowledge",
  );
  assert.equal(
    discoveryLine({ events: [ev("pd-game-design-knowledge", false)], catalogue, since }),
    "discovery ran WITHOUT pd-game-design-knowledge",
  );
  assert.equal(
    discoveryLine({ events: [ev("pd-gdk", true, "2026-10-01T00:00:00.000Z")], catalogue, since }),
    "discovery ran WITHOUT pd-game-design-knowledge",
    "a call before `since` does not count",
  );
});

test("the CLI: --help writes nothing; refresh without a key exits 1 with the fix line", () => {
  const ctx = setup();
  const env = spawnEnvForTests({
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    ...ctx.env,
  });
  const run = (args) =>
    spawnSync(process.execPath, [CLI, ...args, "--root", ctx.root], {
      windowsHide: true,
      env,
      encoding: "utf8",
    });
  const h = run(["--help"]);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /gdk-cache\.mjs refresh\|status\|discovery/);
  const r = run(["refresh"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^\[gdk-cache\] missing\nFix: /);
  const s = run(["status", "--json"]);
  assert.equal(s.status, 0);
  assert.equal(JSON.parse(s.stdout).catalogue, null);
  assert.ok(!existsSync(join(ctx.root, CATALOGUE_REL)));
  assert.ok(!/pdk_/.test(h.stdout + r.stdout + r.stderr + s.stdout));
});

test("the discovery CLI prints one line", () => {
  const { root } = setup();
  const env = spawnEnvForTests({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot });
  const run = () =>
    spawnSync(process.execPath, [CLI, "discovery", "--root", root], {
      windowsHide: true,
      env,
      encoding: "utf8",
    });
  mkdirSync(dirname(join(root, CATALOGUE_REL)), { recursive: true });
  writeFileSync(
    join(root, CATALOGUE_REL),
    JSON.stringify({ ...cat("v7"), fetchedAt: new Date().toISOString() }),
  );
  const before = run();
  assert.equal(before.status, 0);
  assert.equal(
    before.stdout,
    "discovery ran WITHOUT pd-game-design-knowledge\n",
    "no event: the negative control",
  );
  const hook = {
    tool_name: "mcp__pd-game-design-knowledge__search_genres",
    tool_input: { query: "match" },
    tool_response: [{ type: "text", text: '[{"id":"casual/puzzle/match-3"}]' }],
  };
  const log = join(root, TELEMETRY_LOG);
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, `${JSON.stringify(makeEvent("mcp", eventFromHookInput(hook)))}\n`);
  const r = run();
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "discovery used pd-game-design-knowledge v7\n");
  assert.equal(r.stderr, "");
});
