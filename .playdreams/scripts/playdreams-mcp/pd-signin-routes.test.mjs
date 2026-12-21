// The Keys page sign-in route: owner-only (token + page key), one action per request, driven
// through the real lib/pd-key-signin.mjs on an injected pd-auth transport. No answer ever carries a
// key; a restart resumes the grant; a switch skips gh and keeps the old key until the new one lands.
import assert from "node:assert/strict";
import http from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { generatePdKey, pendingPath, readKeyFile, writeKeyFile } from "../lib/pd-key-file.mjs";
import { resolvePdKey } from "../lib/pd-key-resolve.mjs";
import { PD_USERS_ORIGIN } from "../lib/pd-origins.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import {
  afterStep,
  MANAGE_DEVICES_URL as PAGE_DEVICES_URL,
  renderPdSignin,
} from "../sprite-studio-assets/settings-pd-signin.js";
import {
  createPdSigninRoutes,
  MANAGE_DEVICES_URL as SERVER_DEVICES_URL,
} from "./pd-signin-routes.mjs";
import { httpRequest } from "./studio-testkit.mjs";

const run = () => ({ status: 0, stdout: "", stderr: "" }); // no icacls / gh spawns
const START = {
  device_code: "d".repeat(43),
  user_code: "BCDF-GHJK",
  verification_uri: `${PD_USERS_ORIGIN}/connect`,
  verification_uri_complete: `${PD_USERS_ORIGIN}/connect?code=BCDF-GHJK`,
  interval: 5,
  expires_in: 600,
};
const TRIAL = { daysLeft: 5, callsLeft: 1140, callsCap: 1500, dailyCap: 300, usedToday: 10 };

/** A fake pd-auth: connect start/claim, whoami per bearer, revoke-self. */
function fakeAuth(keys) {
  const a = { claim: [200, {}], deny: new Set(), revoked: [] };
  a.fetchFn = async (url, init) => {
    const path = new URL(url).pathname;
    const bearer = (init.headers?.authorization ?? "").replace("Bearer ", "");
    const out = (status, body) => new Response(JSON.stringify(body), { status });
    if (path === "/v1/connect/start") return out(200, START);
    if (path === "/v1/connect/claim") {
      const [st, b] = a.claim;
      return out(
        st,
        st === 200 ? { key_id: "new12345", account: "Ada Lovelace", provider: "google", ...b } : b,
      );
    }
    if (path === "/v1/devices/revoke-self") {
      a.revoked.push(bearer);
      return out(200, {});
    }
    if (path === "/v1/issuance/cancel") return out(200, { outcome: "cancelled" });
    if (path === "/v1/whoami") {
      if (a.deny.has(bearer) || (a.denyNew && bearer !== keys.old && bearer !== keys.trial))
        return out(401, { reason: "unknown" });
      if (bearer === keys.trial)
        return out(200, {
          kind: "trial",
          key_id: "trial123",
          status: "active",
          trial: {
            ...TRIAL,
            expiresAt: new Date(Date.now() + 5 * 864e5).toISOString(),
            ended: false,
          },
        });
      return out(200, {
        kind: "device",
        provider: "google",
        display_name: "Ada Lovelace",
        key_id: "dev12345",
        usedToday: 12,
        dailyLimit: 3000,
      });
    }
    return out(404, {});
  };
  return a;
}

async function serve({ keyFile, fetchFn, probe = async () => null, gh, step } = {}) {
  const ctx = { port: 0, token: "t".repeat(64), pageKey: "k".repeat(64) };
  const calls = { gh: 0 };
  const stepOpts = {
    noBrowser: true, // approve mode: no loopback listener in tests
    sleep: async () => {},
    detect: async () => null,
    gh: async (o) => {
      calls.gh++;
      return gh ? gh(o) : { ok: false, reason: "gh-unavailable" };
    },
  };
  const resolve = (o) => resolvePdKey({ ...o, resolver: () => ({ valuesOf: () => [] }) });
  const deps = { probe, resolve, stepOpts, ...(step ? { step } : {}) };
  const routes = createPdSigninRoutes({ ctx, env: {}, keyFile, fetchFn, run, deps });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const texts = [];
  const post = async (
    body,
    headers = { "x-sprite-studio-token": ctx.token, "x-pd-page-key": ctx.pageKey },
  ) => {
    const r = await httpRequest(ctx.port, {
      method: "POST",
      path: "/api/settings/pd-signin",
      headers: {
        origin: `http://127.0.0.1:${ctx.port}`,
        "content-type": "application/json",
        ...headers,
      },
      body,
    });
    texts.push(r.text);
    return r;
  };
  return { ctx, post, texts, calls, close: () => new Promise((r) => server.close(r)) };
}

const setup = (kind) => {
  const keyFile = join(makeTempDir("pd-signin-"), "pd-key.json");
  const keys = { trial: generatePdKey(), old: generatePdKey() };
  if (kind)
    writeKeyFile(
      keyFile,
      { key: kind === "trial" ? keys.trial : keys.old, kind, key_id: "x" },
      { run },
    );
  return { keyFile, keys, auth: fakeAuth(keys) };
};

test("every action needs the token and the page key; unknown actions and GET are refused", async () => {
  let steps = 0;
  const s = await serve({
    keyFile: setup().keyFile,
    step: async () => {
      steps++;
      return { ok: true };
    },
  });
  try {
    for (const action of ["probe", "start", "poll", "switch", "signout"]) {
      assert.equal((await s.post({ action }, {})).status, 403);
      const r = await s.post({ action }, { "x-sprite-studio-token": s.ctx.token });
      assert.equal(r.json.code, "BAD_PAGE_KEY", action);
    }
    assert.equal((await s.post({ action: "login" })).json.code, "BAD_ACTION");
    assert.equal(steps, 0, "no step without the page key");
    const poll = await s.post({ action: "poll" });
    assert.deepEqual(
      [poll.json.state, poll.json.reason, steps],
      ["error", "missing", 0],
      "a stale poll never starts a sign-in",
    );
  } finally {
    await s.close();
  }
});

test("trial -> start -> poll -> connected -> sign out: no answer carries a key", async () => {
  const { keyFile, keys, auth } = setup("trial");
  const s = await serve({ keyFile, fetchFn: auth.fetchFn, probe: async () => "gh" });
  try {
    const p = (await s.post({ action: "probe" })).json;
    assert.equal(p.state, "trial");
    assert.equal(p.silent, "gh");
    assert.match(p.consent, /GitHub CLI token to .* \(retried once if the connection drops\)/);
    assert.deepEqual(
      [p.trial.daysLeft, p.trial.callsLeft, p.trial.dailyCap, p.trial.ended],
      [5, 1140, 300, false],
    );
    const st = (await s.post({ action: "start" })).json;
    assert.deepEqual([st.state, st.code], ["pending", "BCDF-GHJK"]);
    const done = (await s.post({ action: "poll" })).json;
    assert.equal(done.state, "connected");
    const newKey = readKeyFile(keyFile).key;
    assert.notEqual(newKey, keys.trial);
    const c = (await s.post({ action: "probe" })).json;
    assert.deepEqual(
      [c.state, c.account, c.provider, c.usage.usedToday],
      ["connected", "Ada Lovelace", "google", 12],
    );
    const out = (await s.post({ action: "signout" })).json;
    assert.equal(out.state, "signed-out");
    assert.deepEqual(auth.revoked, [newKey]);
    assert.equal(readKeyFile(keyFile).key, undefined);
    for (const t of s.texts) {
      assert.ok(!t.includes("pdk_"), "no PD key in any answer");
      for (const k of [keys.trial, newKey]) assert.ok(!t.includes(k));
    }
  } finally {
    await s.close();
  }
});

test("a Studio restart resumes the grant: probe answers pending, poll finishes it", async () => {
  const { keyFile, auth } = setup();
  const a = await serve({ keyFile, fetchFn: auth.fetchFn });
  assert.equal((await a.post({ action: "start" })).json.state, "pending");
  await a.close();
  const b = await serve({ keyFile, fetchFn: auth.fetchFn }); // a new process: same files
  try {
    const p = (await b.post({ action: "probe" })).json;
    assert.deepEqual([p.state, p.code, p.url], ["pending", "BCDF-GHJK", START.verification_uri]);
    assert.equal((await b.post({ action: "poll" })).json.state, "connected");
    assert.equal(readKeyFile(keyFile).kind, "device");
  } finally {
    await b.close();
  }
});

test("switch skips gh even when it is logged in, asks for the picker, and keeps the old key on failure", async () => {
  const { keyFile, keys, auth } = setup("device");
  const s = await serve({
    keyFile,
    fetchFn: auth.fetchFn,
    probe: async () => "gh",
    gh: async () => ({ ok: true, key: generatePdKey() }),
  });
  try {
    const sw = (await s.post({ action: "switch" })).json;
    assert.equal(sw.state, "pending");
    assert.match(sw.url, /&switch=1$/, "the provider picker is asked for");
    assert.equal(s.calls.gh, 0, "gh is never tried on a switch");
    auth.claim = [403, { error: "access-denied" }];
    const denied = (await s.post({ action: "poll" })).json;
    assert.deepEqual([denied.state, denied.reason], ["error", "denied"]);
    assert.equal(readKeyFile(keyFile).key, keys.old, "a failed switch keeps the old key");
    assert.match(afterStep(denied, { kind: "switch" }).text, /current key still works/);
    // Cancelled: the tab is closed and the grant runs out; the pending key never worked.
    await s.post({ action: "switch" });
    const p = readKeyFile(pendingPath(keyFile));
    writeKeyFile(
      pendingPath(keyFile),
      { ...p, expires_at: new Date(Date.now() - 1000).toISOString() },
      { run },
    );
    auth.denyNew = true;
    const gone = (await s.post({ action: "poll" })).json;
    assert.deepEqual([gone.state, gone.reason], ["error", "expired"]);
    assert.equal(readKeyFile(keyFile).key, keys.old, "a cancelled switch keeps the old key");
    assert.deepEqual(auth.revoked, [], "the old key was never revoked");
  } finally {
    await s.close();
  }
});

test("probe says gh, silent sign-in fails: the start answer is pending and the screen shows the link", async () => {
  const { keyFile, auth } = setup();
  const s = await serve({
    keyFile,
    fetchFn: auth.fetchFn,
    probe: async () => "gh",
    gh: async () => ({ ok: false, reason: "gh-refused" }),
  });
  try {
    const p = (await s.post({ action: "probe" })).json;
    assert.equal(p.silent, "gh");
    const r = (await s.post({ action: "start", consentGh: true })).json;
    assert.equal(s.calls.gh, 1, "gh was tried first");
    const next = afterStep(r, { kind: "start", tab: false }); // no tab: the probe promised silent
    const html = renderPdSignin({ view: next.view, tab: next.tab }, true);
    assert.match(
      html,
      /<a class="btn primary" id="st-pd-open" href="https:\/\/users\.playdreams\.dev\/connect"[^>]*>Open sign-in page<\/a>/,
    );
    assert.ok(
      !renderPdSignin({ view: next.view, tab: true }, true).includes("Open sign-in page"),
      "a tab already open: no link",
    );
  } finally {
    await s.close();
  }
});

test("the page's Manage devices link is the server's, built from the one shipped origin", () => {
  assert.equal(SERVER_DEVICES_URL, `${PD_USERS_ORIGIN}/account#devices`);
  assert.equal(PAGE_DEVICES_URL, SERVER_DEVICES_URL);
});
