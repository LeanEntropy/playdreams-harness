// The destination pin for the hosted groups (plan §10): the PD key goes only to a canonical
// PlayDreams origin with redirects refused; a custom upstream gets only its own `auth.env`
// credential, never the PD key. Every test injects the transport; nothing reaches the network.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { PD_GDK_ORIGIN } from "../lib/pd-origins.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { createHostedForwarder } from "./hosted-forward.mjs";
import { createUpstreamClient, HostedError } from "./hosted-http.mjs";
import {
  hostedServerEntry,
  readUpstreams,
  UPSTREAMS_REL,
  upstreamKeyGetter,
} from "./hosted-support.mjs";
import { FAKE_KEY, tool } from "./hosted-testkit.mjs";

const GDK = `${PD_GDK_ORIGIN}/mcp`;
const CUSTOM = "https://my-gdk.example/mcp";
const PD_HELPER = "node .playdreams/scripts/mcp-headers.mjs --token PLAYDREAMS_MCP_TOKEN";

// An MCP-shaped fake transport: records every request, answers initialize / tools/list / call.
function transport(tools = [tool("get_taxonomy")]) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const msg = JSON.parse(init.body);
    calls.push({ url, init, method: msg.method, auth: init.headers.authorization ?? null });
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const result =
      msg.method === "initialize"
        ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "f" } }
        : msg.method === "tools/list"
          ? { tools }
          : { content: [{ type: "text", text: "ok" }] };
    return Response.json({ jsonrpc: "2.0", id: msg.id, result });
  };
  return { calls, fetchImpl };
}

function project(upstreams, dotEnv = "") {
  const root = makeTempDir("pd-pin-");
  mkdirSync(join(root, dirname(UPSTREAMS_REL)), { recursive: true });
  writeFileSync(join(root, UPSTREAMS_REL), JSON.stringify({ upstreams }));
  if (dotEnv) writeFileSync(join(root, [".", "env"].join("")), dotEnv);
  return root;
}

test("the client sends the PD key to a canonical origin with redirect: error", async () => {
  const t = transport();
  const c = createUpstreamClient({ url: GDK, getKey: () => FAKE_KEY, fetchImpl: t.fetchImpl });
  await c.request("initialize", {});
  assert.equal(t.calls[0].url, GDK);
  assert.equal(t.calls[0].init.redirect, "error");
  assert.equal(t.calls[0].auth, `Bearer ${FAKE_KEY}`);
});

test("a PD key is never sent to a non-canonical URL: auth error, no request", async () => {
  for (const url of [CUSTOM, "http://127.0.0.1:9/mcp", `${PD_GDK_ORIGIN}.x/`]) {
    const t = transport();
    const c = createUpstreamClient({ url, getKey: () => FAKE_KEY, fetchImpl: t.fetchImpl });
    const err = await c.request("initialize", {}).catch((e) => e);
    assert.ok(err instanceof HostedError, url);
    assert.equal(err.kind, "auth");
    assert.equal(err.reason, "origin");
    assert.ok(!err.message.includes(FAKE_KEY));
    assert.equal(t.calls.length, 0, url);
  }
});

test("a non-PD credential may go to a custom URL", async () => {
  const t = transport();
  const c = createUpstreamClient({
    url: CUSTOM,
    getKey: () => "own-token",
    fetchImpl: t.fetchImpl,
  });
  await c.request("initialize", {});
  assert.equal(t.calls[0].auth, "Bearer own-token");
  assert.equal(t.calls[0].init.redirect, "error");
});

test("readUpstreams keeps a valid auth.env and drops an invalid one or the PD key var", () => {
  const root = project([
    {
      group: "gdk",
      server: "pd-game-design-knowledge",
      url: CUSTOM,
      auth: { env: "MY_GDK_TOKEN" },
    },
    {
      group: "assets",
      server: "pd-asset-bank",
      url: "https://a.example",
      auth: { env: "PLAYDREAMS_MCP_TOKEN" },
    },
    {
      group: "templates",
      server: "pd-code-templates",
      url: "https://t.example",
      auth: { env: "x y" },
    },
  ]);
  const [gdk, assets, templates] = readUpstreams(root);
  assert.deepEqual(gdk.auth, { env: "MY_GDK_TOKEN" });
  assert.equal(assets.auth, undefined);
  assert.equal(templates.auth, undefined);
});

test("hostedServerEntry: the PD helper only on canonical URLs; a custom upstream gets its own", () => {
  const canon = project([{ group: "gdk", server: "pd-game-design-knowledge", url: GDK }]);
  assert.equal(hostedServerEntry(canon, "pd-game-design-knowledge").headersHelper, PD_HELPER);
  const own = project([
    {
      group: "gdk",
      server: "pd-game-design-knowledge",
      url: CUSTOM,
      auth: { env: "MY_GDK_TOKEN" },
    },
  ]);
  assert.equal(
    hostedServerEntry(own, "pd-game-design-knowledge").headersHelper,
    "node .playdreams/scripts/mcp-headers.mjs --token MY_GDK_TOKEN",
  );
  const bare = project([{ group: "gdk", server: "pd-game-design-knowledge", url: CUSTOM }]);
  assert.deepEqual(hostedServerEntry(bare, "pd-game-design-knowledge"), {
    type: "http",
    url: CUSTOM,
  });
});

test("upstreamKeyGetter: canonical -> PD key; custom -> its auth.env (never a PD-shaped value)", () => {
  const pd = () => FAKE_KEY;
  const root = project([], "MY_GDK_TOKEN=own-token\nSTOLEN=pdk_" + "A".repeat(43) + "\n");
  const get = (u) => upstreamKeyGetter(root, u, pd, { osEnv: {} })();
  assert.equal(get({ url: GDK }), FAKE_KEY);
  assert.equal(get({ url: CUSTOM, auth: { env: "MY_GDK_TOKEN" } }), "own-token");
  assert.equal(get({ url: CUSTOM, auth: { env: "STOLEN" } }), null);
  assert.equal(get({ url: CUSTOM }), null);
  assert.equal(get({ url: CUSTOM, auth: { env: "UNSET_VAR" } }), null);
});

test("forwarder: a custom upstream is called with its own token, never the PD key", async () => {
  for (const pdKey of [FAKE_KEY, null]) await forwardCustom(pdKey);
});

async function forwardCustom(pdKey) {
  const t = transport();
  const upstreams = [
    {
      group: "gdk",
      server: "pd-game-design-knowledge",
      url: CUSTOM,
      auth: { env: "MY_GDK_TOKEN" },
    },
  ];
  const root = project(upstreams, "MY_GDK_TOKEN=own-token\n");
  const fwd = createHostedForwarder({
    root,
    upstreams: readUpstreams(root),
    getKey: () => pdKey,
    fetchImpl: t.fetchImpl,
  });
  await fwd.ensure("gdk");
  const r = await fwd.call("gdk_get_taxonomy", {});
  fwd.stop();
  assert.ok(!r.isError, JSON.stringify(r));
  assert.ok(t.calls.length >= 3);
  for (const c of t.calls) assert.equal(c.auth, "Bearer own-token");
}
