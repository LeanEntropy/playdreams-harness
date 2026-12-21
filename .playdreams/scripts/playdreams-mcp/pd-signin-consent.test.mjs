// The Keys page: gh needs the disclosure on screen and an explicit consentGh; a slow_down survives
// between two separate Studio poll requests. Real route + real lib/pd-key-signin.mjs on an injected
// pd-auth transport; no network, no gh.
import assert from "node:assert/strict";
import http from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { readConnect } from "../lib/pd-key-connect.mjs";
import { GH_CONSENT } from "../lib/pd-key-gh.mjs";
import { resolvePdKey } from "../lib/pd-key-resolve.mjs";
import { PD_USERS_ORIGIN } from "../lib/pd-origins.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { consentShown, renderPdSignin } from "../sprite-studio-assets/settings-pd-signin.js";
import { createPdSigninRoutes } from "./pd-signin-routes.mjs";
import { httpRequest } from "./studio-testkit.mjs";

const run = () => ({ status: 0, stdout: "", stderr: "" }); // no icacls / gh spawns
const START = {
  device_code: "d".repeat(43),
  user_code: "BCDF-GHJK",
  verification_uri: `${PD_USERS_ORIGIN}/connect`,
  interval: 5,
  expires_in: 600,
};

async function serve({ env = {}, claim = [202, {}], probe = async () => null } = {}) {
  const keyFile = join(makeTempDir("pd-consent-"), "pd-key.json");
  const ctx = { port: 0, token: "t".repeat(64), pageKey: "k".repeat(64) };
  const seen = { gh: 0, claims: 0 };
  const fetchFn = async (url) => {
    const path = new URL(url).pathname;
    const out = (st, b) => new Response(JSON.stringify(b), { status: st });
    if (path === "/v1/connect/start") return out(200, START);
    if (path === "/v1/connect/claim") {
      seen.claims++;
      return out(...claim);
    }
    if (path === "/v1/whoami") return out(401, { reason: "unknown" });
    // A restart settles the live grant's key first: pd-auth's terminal answer, then gh is reached.
    if (path === "/v1/issuance/cancel") return out(200, { outcome: "cancelled" });
    return out(404, {});
  };
  const stepOpts = {
    noBrowser: true,
    sleep: async () => {},
    detect: async () => null,
    gh: async () => {
      seen.gh++;
      return { ok: false, reason: "gh-refused" };
    },
  };
  const resolve = (o) => resolvePdKey({ ...o, resolver: () => ({ valuesOf: () => [] }) });
  const deps = { probe, resolve, stepOpts };
  const routes = createPdSigninRoutes({ ctx, env, keyFile, fetchFn, run, deps });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const post = async (body) =>
    (
      await httpRequest(ctx.port, {
        method: "POST",
        path: "/api/settings/pd-signin",
        headers: {
          origin: `http://127.0.0.1:${ctx.port}`,
          "content-type": "application/json",
          "x-sprite-studio-token": ctx.token,
          "x-pd-page-key": ctx.pageKey,
        },
        body,
      })
    ).json;
  return { keyFile, post, seen, close: () => new Promise((r) => server.close(r)) };
}

test("the disclosure is always under the button, even when the probe did not see gh", async () => {
  const s = await serve({ probe: async () => null });
  try {
    const p = await s.post({ action: "probe" });
    assert.equal(p.silent, null);
    assert.equal(p.consent, GH_CONSENT);
    assert.ok(consentShown(p));
    assert.ok(renderPdSignin({ view: p }, true).includes("st-consent"));
    assert.equal(consentShown({ ...p, state: "pending" }), false, "no button, no consent");
  } finally {
    await s.close();
  }
  const off = await serve({ env: { PLAYDREAMS_SIGNIN_GH: "off" } });
  try {
    assert.equal((await off.post({ action: "probe" })).consent, undefined);
  } finally {
    await off.close();
  }
});

test("start tries gh only with consentGh: true", async () => {
  const s = await serve();
  try {
    assert.equal((await s.post({ action: "start" })).state, "pending");
    assert.equal(s.seen.gh, 0, "no consent bit: gh skipped");
    await s.post({ action: "start", consentGh: "true" });
    assert.equal(s.seen.gh, 0, "only the boolean counts");
    await s.post({ action: "start", consentGh: true });
    assert.equal(s.seen.gh, 1);
  } finally {
    await s.close();
  }
});

test("after a 429 two separate Studio polls keep the backoff: the second sends no early claim", async () => {
  const s = await serve({ claim: [429, { error: "slow_down", interval: 10 }] });
  try {
    assert.equal((await s.post({ action: "start" })).state, "pending");
    const one = await s.post({ action: "poll" });
    assert.equal(one.state, "pending");
    assert.equal(s.seen.claims, 1);
    const p = readConnect(s.keyFile);
    assert.equal(p.interval, 10, "the raised interval is persisted");
    const due = Date.parse(p.next_poll_at) - Date.now();
    assert.ok(due > 8000 && due <= 10000, `next_poll_at about 10 s ahead (${due})`);
    const two = await s.post({ action: "poll" });
    assert.equal(two.state, "pending");
    assert.equal(
      s.seen.claims,
      1,
      "the second request waited for next_poll_at instead of claiming",
    );
    assert.equal(readConnect(s.keyFile).interval, 10, "and did not raise it again");
  } finally {
    await s.close();
  }
});
