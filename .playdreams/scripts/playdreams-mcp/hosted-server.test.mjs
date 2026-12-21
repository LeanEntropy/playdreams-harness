// The hosted groups inside the real server: the cached list is listed before any network reply,
// a changed live list sends list_changed, gating follows the config, and pd_status reports health.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PD_ASSETS_ORIGIN, PD_GDK_ORIGIN, PD_TEMPLATES_ORIGIN } from "../lib/pd-origins.mjs";
import { writeToolsCache } from "./hosted-cache.mjs";
import { FAKE_KEY, fakeUpstream, routeUpstreams, tool } from "./hosted-testkit.mjs";
import { startServer } from "./server.mjs";
import { makeProject, rpcPipes, waitFor } from "./studio-testkit.mjs";

const LIST_CHANGED = "notifications/tools/list_changed";

// `gate`: a promise every upstream fetch waits on, so a test decides when the network may answer.
async function boot({ config, cached, upstream = {}, gate } = {}) {
  const ups = {};
  const origins = {
    gdk: PD_GDK_ORIGIN,
    assets: PD_ASSETS_ORIGIN,
    templates: PD_TEMPLATES_ORIGIN,
  };
  for (const group of ["gdk", "assets", "templates"])
    ups[group] = await fakeUpstream({
      origin: origins[group],
      key: FAKE_KEY,
      tools: [tool("a"), tool("get_server_info")],
      ...upstream,
    });
  const root = makeProject();
  if (config) writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify(config));
  if (cached)
    writeToolsCache(root, "gdk", {
      fetchedAt: "2026-11-14T00:00:00Z",
      harnessVersion: "",
      tools: cached,
    });
  const servers = {
    gdk: "pd-game-design-knowledge",
    assets: "pd-asset-bank",
    templates: "pd-code-templates",
  };
  const upstreams = Object.entries(ups).map(([group, u]) => ({
    group,
    server: servers[group],
    url: u.pdUrl,
  }));
  const routed = routeUpstreams(Object.values(ups));
  const fetchImpl = gate
    ? async (...a) => {
        await gate;
        return routed(...a);
      }
    : routed;
  const pipes = rpcPipes();
  const srv = await startServer({
    root,
    ...pipes,
    watch: false,
    godot: false,
    // keyFile null: never read or edit the real user key file; no trial is minted.
    hosted: { upstreams, getKey: () => FAKE_KEY, fetchImpl, keyFile: null, mintTrial: null },
  });
  const close = async () => {
    pipes.input.end();
    await srv.done;
    await Promise.all(Object.values(ups).map((u) => u.close()));
  };
  return { ups, pipes, close };
}
const names = async (pipes) => (await pipes.call("tools/list", {})).result.tools.map((t) => t.name);

test("the cached list is listed at once; the live list replaces it and sends list_changed", async (t) => {
  let openNetwork;
  const b = await boot({ cached: [tool("old")], gate: new Promise((r) => (openNetwork = r)) });
  t.after(async () => {
    openNetwork();
    await b.close();
  });
  await b.pipes.init();
  const first = await names(b.pipes);
  assert.ok(first.includes("gdk_old"), first.join(","));
  assert.ok(!first.includes("gdk_a"));
  openNetwork();
  await waitFor(() => b.pipes.notes.some((n) => n.method === LIST_CHANGED), 5000, "list_changed");
  // Each group's live list lands on its own: wait for all three, not only the first one.
  const live = ["gdk_a", "gdk_get_server_info", "assets_a", "templates_a"];
  let now = [];
  await waitFor(
    async () => {
      now = await names(b.pipes);
      return live.every((n) => now.includes(n));
    },
    5000,
    "every live list",
  );
  assert.ok(!now.includes("gdk_old"));
  const r = await b.pipes.tool("gdk_get_server_info", {});
  assert.deepEqual(Object.keys(JSON.parse(r.content[0].text)), ["untrusted"]);
  const st = (await b.pipes.tool("pd_status", {})).structuredContent;
  const gdk = st.upstreams.find((u) => u.group === "gdk");
  assert.equal(gdk.state, "live");
  assert.ok(!JSON.stringify(st).includes(FAKE_KEY));
});

test("a disabled group is never session-started (profile art: assets only)", async (t) => {
  const b = await boot({ config: { engine: "godot", installProfile: "art" } });
  t.after(b.close);
  await b.pipes.init();
  await waitFor(async () => (await names(b.pipes)).includes("assets_a"), 5000, "assets list");
  const listed = await names(b.pipes);
  assert.ok(!listed.some((n) => n.startsWith("gdk_") || n.startsWith("templates_")));
  assert.equal(b.ups.gdk.requests.length, 0);
  assert.equal(b.ups.templates.requests.length, 0);
});

test("templates is neither listed nor started for web", async (t) => {
  const web = await boot({ config: { engine: "web" } });
  t.after(web.close);
  await web.pipes.init();
  await waitFor(async () => (await names(web.pipes)).includes("gdk_a"), 5000, "gdk list");
  assert.ok(!(await names(web.pipes)).some((n) => n.startsWith("templates_")));
  assert.equal(web.ups.templates.requests.length, 0);
});
