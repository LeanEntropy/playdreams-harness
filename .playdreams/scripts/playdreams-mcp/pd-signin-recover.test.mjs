// The Studio Keys page after a lost claim answer and an expired grant: probe keeps the grant
// visible as "recovering" and settles it with whoami; Start runs that recovery before replacing
// anything. The real lib/pd-key-signin.mjs on an injected pd-auth transport; approve mode.
import assert from "node:assert/strict";
import http from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { connectStart, readConnect } from "../lib/pd-key-connect.mjs";
import { readKeyFile } from "../lib/pd-key-file.mjs";
import { resolvePdKey } from "../lib/pd-key-resolve.mjs";
import { PD_USERS_ORIGIN } from "../lib/pd-origins.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { afterStep, renderPdSignin } from "../sprite-studio-assets/settings-pd-signin.js";
import { createPdSigninRoutes } from "./pd-signin-routes.mjs";
import { httpRequest } from "./studio-testkit.mjs";

const run = () => ({ status: 0, stdout: "", stderr: "" });
const START = {
  device_code: "d".repeat(43),
  user_code: "BCDF-GHJK",
  verification_uri: `${PD_USERS_ORIGIN}/connect`,
  interval: 5,
  expires_in: 600,
};

// pd-auth: whoami answers `a.who` for the lost grant's key; issuance cancel answers "cancelled";
// connect start opens a fresh grant.
function fakeAuth() {
  const a = { who: 0, starts: 0 };
  a.fetchFn = async (url) => {
    const path = new URL(url).pathname;
    const out = (st, b) => new Response(JSON.stringify(b), { status: st });
    if (path === "/v1/connect/start") {
      a.starts++;
      return out(200, START);
    }
    if (path === "/v1/whoami") {
      if (a.who === 0) throw new TypeError("fetch failed");
      if (a.who === 200)
        return out(200, { kind: "device", provider: "google", display_name: "Ada", key_id: "k1" });
      return out(a.who, { reason: "unknown" });
    }
    // pd-auth's terminal answer for a key whoami does not know: it was never issued.
    if (path === "/v1/issuance/cancel") return out(200, { outcome: "cancelled" });
    return out(202, {});
  };
  return a;
}

// The route on a loopback server; act(action) posts one action with the token and page key.
async function routes(keyFile, fetchFn) {
  const ctx = { port: 0, token: "t".repeat(64), pageKey: "k".repeat(64) };
  const resolve = (o) => resolvePdKey({ ...o, resolver: () => ({ valuesOf: () => [] }) });
  const stepOpts = { noBrowser: true, sleep: async () => {}, detect: async () => null };
  const deps = { probe: async () => null, resolve, stepOpts };
  const r = createPdSigninRoutes({ ctx, env: {}, keyFile, fetchFn, run, deps });
  const server = http.createServer(async (req, res) => {
    if (!(await r.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  ctx.port = server.address().port;
  servers.push(server);
  return async (action) => {
    const out = await httpRequest(ctx.port, {
      method: "POST",
      path: "/api/settings/pd-signin",
      headers: {
        origin: `http://127.0.0.1:${ctx.port}`,
        "content-type": "application/json",
        "x-sprite-studio-token": ctx.token,
        "x-pd-page-key": ctx.pageKey,
      },
      body: { action },
    });
    return JSON.parse(out.text);
  };
}
const servers = [];
after(() => Promise.all(servers.map((s) => new Promise((r) => s.close(r)))));

async function lostAndExpired() {
  const keyFile = join(makeTempDir("pd-signin-rec-"), "pd-key.json");
  const a = fakeAuth();
  const fetchFn = async (url, init) =>
    new URL(url).pathname === "/v1/connect/start"
      ? new Response(JSON.stringify({ ...START, expires_in: 0.001 }), { status: 200 })
      : a.fetchFn(url, init);
  await connectStart({ keyFile, env: {}, fetchFn, run, noBrowser: true });
  const key = readConnect(keyFile).new_key;
  await new Promise((r) => setTimeout(r, 10)); // the grant expires; its claim answer was lost
  return { keyFile, a, key, act: await routes(keyFile, a.fetchFn) };
}

test("reopening Studio after a lost success and expiry: probe recovers and installs the key", async () => {
  const { keyFile, a, key, act } = await lostAndExpired();
  a.who = 200; // the claim had committed
  const p = await act("probe");
  assert.equal(p.state, "connected");
  assert.equal(readKeyFile(keyFile).key, key, "the issued key is installed, not discarded");
  assert.equal(readConnect(keyFile), null);
  assert.ok(!JSON.stringify(p).includes(key), "the key never crosses the route");
});

test("an unsettled expired grant shows as recovering; Start keeps it; a later poll installs it", async () => {
  const { keyFile, a, key, act } = await lostAndExpired();
  const p = await act("probe");
  assert.deepEqual([p.state, p.reason], ["recovering", "unreachable"]);
  assert.equal(readConnect(keyFile)?.new_key, key, "kept while whoami has no answer");
  const view = renderPdSignin({ view: p }, true);
  assert.match(view, /Finishing your last sign-in/);
  assert.equal(afterStep(p).poll, true, "the page keeps checking");

  const s = await act("start");
  assert.equal(s.state, "recovering", "Start settles the old key before replacing it");
  assert.equal(readConnect(keyFile)?.new_key, key);
  assert.equal(a.starts, 0, "no new grant yet");

  a.who = 200;
  const w = await act("poll");
  assert.equal(w.state, "connected");
  assert.equal(readKeyFile(keyFile).key, key);
});

test("an expired grant pd-auth never issued is dropped, and Start then opens a new one", async () => {
  const { keyFile, a, key, act } = await lostAndExpired();
  a.who = 401;
  const s = await act("start");
  assert.equal(s.state, "pending");
  assert.equal(a.starts, 1);
  assert.notEqual(readConnect(keyFile).new_key, key);
});
