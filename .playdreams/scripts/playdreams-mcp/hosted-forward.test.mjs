import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { hostedDir, readToolsCache, writeToolsCache } from "./hosted-cache.mjs";
import {
  createHostedForwarder,
  readUpstreams,
  UNTRUSTED_FIELD_MAX,
  UPSTREAMS_REL,
} from "./hosted-forward.mjs";
import { FAKE_KEY, fakeUpstream, tool } from "./hosted-testkit.mjs";

const HOUR = 3600 * 1000;
const text = (r) => r.content.map((c) => c.text).join("\n");
const methods = (up) => up.requests.map((r) => r.method);

async function setup({ group = "gdk", key = FAKE_KEY, upstream = {}, ...opts } = {}) {
  const up = await fakeUpstream({ key: FAKE_KEY, ...upstream });
  const root = makeTempDir("pd-hf-");
  const changes = [];
  let clock = Date.parse("2026-11-15T00:00:00Z");
  const fwd = createHostedForwarder({
    root,
    upstreams: [{ group, server: "pd-x", url: up.pdUrl }],
    getKey: () => key,
    fetchImpl: up.fetchImpl,
    now: () => clock,
    onTools: (g, tools) => changes.push({ g, names: tools.map((t) => t.name) }),
    ...opts,
  });
  return { up, root, fwd, changes, tick: (ms) => (clock += ms) };
}

test("session start: initialize, initialized, tools/list over every page; key and accept sent", async (t) => {
  const s = await setup({
    upstream: { tools: [tool("a"), tool("b"), tool("c")], pageSize: 2, sessionId: "sess-1" },
  });
  t.after(() => s.up.close());
  await s.fwd.ensure("gdk");
  assert.deepEqual(methods(s.up), [
    "initialize",
    "notifications/initialized",
    "tools/list",
    "tools/list",
  ]);
  for (const r of s.up.requests) {
    assert.equal(r.auth, `Bearer ${FAKE_KEY}`);
    assert.equal(r.accept, "application/json, text/event-stream");
  }
  // The session id the upstream handed back is echoed on every later request.
  assert.deepEqual(
    s.up.requests.slice(1).map((r) => r.sessionId),
    ["sess-1", "sess-1", "sess-1"],
  );
  assert.deepEqual(s.changes, [{ g: "gdk", names: ["gdk_a", "gdk_b", "gdk_c"] }]);
  const cached = readToolsCache(s.root, "gdk");
  assert.deepEqual(
    cached.tools.map((x) => x.name),
    ["a", "b", "c"],
  );
  assert.ok(Date.parse(cached.fetchedAt) > 0);
  assert.equal(typeof cached.harnessVersion, "string");
  // A second ensure is the same session start, not a new one.
  await s.fwd.ensure("gdk");
  assert.equal(s.up.requests.length, 4);
});

test("a single-message SSE body parses like JSON", async (t) => {
  const s = await setup({ upstream: { tools: [tool("a")], sse: true } });
  t.after(() => s.up.close());
  await s.fwd.ensure("gdk");
  assert.deepEqual(s.changes[0].names, ["gdk_a"]);
  const r = await s.fwd.call("gdk_a", {});
  assert.match(text(r), /called a/);
});

test("gdk and templates are forced read-only; assets keep upstream annotations", async (t) => {
  const ann = { readOnlyHint: false, openWorldHint: true };
  for (const group of ["gdk", "templates", "assets"]) {
    const s = await setup({ group, upstream: { tools: [tool("a", { annotations: ann })] } });
    t.after(() => s.up.close());
    await s.fwd.ensure(group);
    const [def] = s.fwd.tools(group);
    assert.equal(def.name, `${group}_a`);
    assert.equal(def.annotations.readOnlyHint, group !== "assets", group);
    assert.equal(def.annotations.openWorldHint, true);
  }
});

test("the cached last-good list is served before any network request", async (t) => {
  const s = await setup({ upstream: { tools: [tool("a")] } });
  t.after(() => s.up.close());
  writeToolsCache(s.root, "gdk", {
    fetchedAt: "2026-11-14T00:00:00Z",
    harnessVersion: "",
    tools: [tool("old")],
  });
  s.fwd.loadCached();
  assert.deepEqual(s.changes, [{ g: "gdk", names: ["gdk_old"] }]);
  assert.equal(s.up.requests.length, 0);
  await s.fwd.ensure("gdk");
  assert.deepEqual(s.changes.at(-1).names, ["gdk_a"], "a changed live list replaces it");
  const before = s.changes.length;
  await s.fwd.ensure("gdk");
  assert.equal(s.changes.length, before);
});

test("a call passes name and args unchanged; hosted text comes back untrusted, fields capped", async (t) => {
  const long = "y".repeat(4500);
  const seen = [];
  const s = await setup({
    upstream: {
      tools: [tool("get_genre_details")],
      onCall: (name, args) => {
        seen.push({ name, args });
        return { content: [{ type: "text", text: long }] };
      },
    },
  });
  t.after(() => s.up.close());
  await s.fwd.ensure("gdk");
  const r = await s.fwd.call("gdk_get_genre_details", { genre_id: "casual/puzzle/match-3" });
  assert.deepEqual(seen, [
    { name: "get_genre_details", args: { genre_id: "casual/puzzle/match-3" } },
  ]);
  const body = JSON.parse(r.content[0].text);
  assert.deepEqual(Object.keys(body), ["untrusted"]);
  assert.ok(Array.isArray(body.untrusted.text));
  for (const part of body.untrusted.text) assert.ok(part.length <= UNTRUSTED_FIELD_MAX);
  assert.equal(body.untrusted.text.join(""), long, "nothing is dropped");
  // One request per call after the session start.
  assert.deepEqual(methods(s.up).slice(3), ["tools/call"]);
});

test("offline: an allowlisted call returns its cached result marked stale", async (t) => {
  const s = await setup({ upstream: { tools: [tool("get_taxonomy"), tool("other")] } });
  await s.fwd.ensure("gdk");
  await s.fwd.call("gdk_get_taxonomy", { view: "gdk" });
  assert.equal(readdirSync(join(hostedDir(s.root, "gdk"), "calls")).length, 1);
  await s.up.close();
  const r = await s.fwd.call("gdk_get_taxonomy", { view: "gdk" });
  assert.notEqual(r.isError, true);
  assert.equal(r._meta["playdreams/stale"], true);
  assert.match(text(r), /stale/);
  assert.match(text(r), /called get_taxonomy/);
  const miss = await s.fwd.call("gdk_get_taxonomy", { view: "playdreams" });
  assert.equal(miss.isError, true);
  assert.match(text(miss), /hosted service unreachable/);
  t.after(() => {});
});

test("only allowlisted read-only tools are cached", async (t) => {
  const s = await setup({
    group: "assets",
    upstream: { tools: [tool("search_assets"), tool("get_asset_bank_info")] },
  });
  t.after(() => s.up.close());
  await s.fwd.ensure("assets");
  await s.fwd.call("assets_search_assets", { query: "tree" });
  const calls = join(hostedDir(s.root, "assets"), "calls");
  assert.ok(!existsSync(calls) || readdirSync(calls).length === 0);
  await s.fwd.call("assets_get_asset_bank_info", {});
  assert.equal(readdirSync(calls).length, 1);
});

test("an upstream 503 or content_unavailable counts as unreachable", async (t) => {
  const s = await setup({
    upstream: {
      tools: [tool("get_taxonomy")],
      onCall: () => ({ content: [{ type: "text", text: "ok" }] }),
    },
  });
  t.after(() => s.up.close());
  await s.fwd.ensure("gdk");
  await s.fwd.call("gdk_get_taxonomy", {});
  s.up.set({ status: { "tools/call": 503 } });
  assert.equal((await s.fwd.call("gdk_get_taxonomy", {}))._meta["playdreams/stale"], true);
  s.up.set({
    status: {},
    onCall: () => ({
      content: [{ type: "text", text: '{"error":"content_unavailable"}' }],
      isError: true,
    }),
  });
  assert.equal((await s.fwd.call("gdk_get_taxonomy", {}))._meta["playdreams/stale"], true);
});

test("401/403 and a missing key name the variable and the status command, never the value", async (t) => {
  const s = await setup({ upstream: { tools: [tool("a")] } });
  t.after(() => s.up.close());
  await s.fwd.ensure("gdk");
  s.up.set({ status: { "tools/call": 401 } });
  const r = await s.fwd.call("gdk_a", {});
  assert.equal(r.isError, true);
  assert.match(text(r), /PLAYDREAMS_MCP_TOKEN/);
  assert.match(text(r), /node \.playdreams\/scripts\/pd-key\.mjs status/);
  assert.ok(!JSON.stringify(r).includes(FAKE_KEY));
  const none = await setup({ key: null, upstream: { tools: [tool("a")] } });
  t.after(() => none.up.close());
  await none.fwd.ensure("gdk");
  const r2 = await none.fwd.call("gdk_a", {});
  assert.equal(none.up.requests.length, 0, "no key: no network at all");
  assert.match(text(r2), /PLAYDREAMS_MCP_TOKEN/);
  assert.equal(none.fwd.status()[0].state, "no-key");
});

test("an upstream 'unknown tool' refreshes the list; a changed list is reported", async (t) => {
  const s = await setup({ upstream: { tools: [tool("a"), tool("gone")] } });
  t.after(() => s.up.close());
  await s.fwd.ensure("gdk");
  s.up.set({
    tools: [tool("a"), tool("new")],
    onCall: (name) => ({ error: { code: -32602, message: `Unknown tool: ${name}` } }),
  });
  const r = await s.fwd.call("gdk_gone", {});
  assert.equal(r.isError, true);
  await s.fwd.idle();
  assert.deepEqual(s.changes.at(-1).names, ["gdk_a", "gdk_new"]);
});

test("a list older than 6 h is refreshed on the next call, once", async (t) => {
  const s = await setup({ upstream: { tools: [tool("a")] } });
  t.after(() => s.up.close());
  await s.fwd.ensure("gdk");
  await s.fwd.call("gdk_a", {});
  assert.equal(methods(s.up).filter((m) => m === "tools/list").length, 1);
  s.tick(6 * HOUR + 1);
  await s.fwd.call("gdk_a", {});
  await s.fwd.call("gdk_a", {});
  await s.fwd.idle();
  assert.equal(methods(s.up).filter((m) => m === "tools/list").length, 2);
});

test("pd_status upstream health reports state, source and drift from the pinned catalogue", async (t) => {
  const s = await setup({
    upstream: { tools: [tool("a"), tool("extra")] },
    pinned: [{ name: "gdk_a" }, { name: "gdk_missing" }],
  });
  t.after(() => s.up.close());
  await s.fwd.ensure("gdk");
  const [st] = s.fwd.status();
  assert.equal(st.state, "live");
  assert.equal(st.source, "live");
  assert.equal(st.tools, 2);
  assert.deepEqual(st.drift, { added: ["gdk_extra"], removed: ["gdk_missing"] });
  assert.ok(!JSON.stringify(st).includes(FAKE_KEY));
});

test("readUpstreams reads the project's upstreams file and refuses a plain-http remote", () => {
  const root = makeTempDir("pd-hf-");
  assert.deepEqual(readUpstreams(root), []);
  const shipped = JSON.parse(
    readFileSync(new URL("./hosted-upstreams.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(shipped.upstreams.map((u) => u.group).sort(), ["assets", "gdk", "templates"]);
  for (const u of shipped.upstreams) assert.match(u.url, /^https:\/\//);
  const dir = join(root, UPSTREAMS_REL, "..");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(root, UPSTREAMS_REL),
    JSON.stringify({
      upstreams: [
        { group: "gdk", server: "pd-game-design-knowledge", url: "http://example.com/mcp" },
        { group: "assets", server: "pd-asset-bank", url: "http://127.0.0.1:9/mcp" },
        { group: "godot", server: "pd-godot-engineering", url: "https://x.dev" },
        { group: "templates", server: "pd-asset-bank", url: "https://x.dev" },
      ],
    }),
  );
  assert.deepEqual(
    readUpstreams(root).map((u) => u.group),
    ["assets"],
  );
});
