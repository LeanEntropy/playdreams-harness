// The destination pin (plan §10): a request carrying a key goes only to a canonical PlayDreams
// origin, with redirects refused. Every test injects the transport; nothing reaches the network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { authRequest, cancelIssuance, PD_AUTH_URL } from "./pd-auth-client.mjs";
import { PD_AUTH_ORIGIN, PD_GDK_ORIGIN, PD_USERS_ORIGIN } from "./pd-origins.mjs";

const KEY = `pdk_${"Zz9".repeat(14)}x`;
function recorder(status = 200, body = { ok: true }) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetchFn };
}

test("a keyed request goes to the canonical pd-auth origin with redirect: error", async () => {
  const t = recorder();
  const r = await authRequest("/v1/whoami", { key: KEY, env: {}, fetchFn: t.fetchFn });
  assert.equal(r.status, 200);
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].url, `${PD_AUTH_URL}/v1/whoami`);
  assert.equal(t.calls[0].init.redirect, "error");
  assert.equal(t.calls[0].init.headers.authorization, `Bearer ${KEY}`);
});

test("PLAYDREAMS_AUTH_URL off the canonical list never receives a key: refused, no request", async () => {
  for (const url of [
    "http://127.0.0.1:8787",
    "https://evil.example",
    `${PD_AUTH_ORIGIN}.evil.example`,
  ]) {
    const t = recorder();
    const r = await authRequest("/v1/rotate", {
      method: "POST",
      key: KEY,
      env: { PLAYDREAMS_AUTH_URL: url },
      fetchFn: t.fetchFn,
    });
    assert.deepEqual(r, { status: 0, body: { error: "origin-refused" } }, url);
    assert.equal(t.calls.length, 0, url);
  }
});

test("PLAYDREAMS_AUTH_URL steers only the allowlisted credential-free path (/health)", async () => {
  const t = recorder();
  const r = await authRequest("/health", {
    env: { PLAYDREAMS_AUTH_URL: "http://127.0.0.1:8787/" },
    fetchFn: t.fetchFn,
  });
  assert.equal(r.status, 200);
  assert.equal(t.calls[0].url, "http://127.0.0.1:8787/health");
  assert.equal(t.calls[0].init.redirect, "error");
  assert.equal(t.calls[0].init.headers.authorization, undefined);
});

test("a canonical PLAYDREAMS_AUTH_URL (the account-page origin) may carry the key", async () => {
  const t = recorder();
  await authRequest("/v1/whoami", {
    key: KEY,
    env: { PLAYDREAMS_AUTH_URL: PD_USERS_ORIGIN },
    fetchFn: t.fetchFn,
  });
  assert.equal(t.calls[0].url, `${PD_USERS_ORIGIN}/v1/whoami`);
});

test("a redirect (the transport throws under redirect: error) is unreachable, key never echoed", async () => {
  const fetchFn = async () => {
    throw new TypeError("fetch failed: redirect mode is set to error");
  };
  const r = await authRequest("/v1/whoami", { key: KEY, env: {}, fetchFn });
  assert.deepEqual(r, { status: 0, body: { error: "unreachable" } });
  assert.ok(!JSON.stringify(r).includes(KEY));
});

test("a credential in the BODY is pinned by endpoint or sensitivity, not by the header", async () => {
  const off = { PLAYDREAMS_AUTH_URL: "https://evil.example" };
  const proof = { login: "a", nonce: "n", signature: "SIG", invite: "INV" };
  for (const path of ["/v1/login/challenge", "/v1/login/ssh", "/v1/login/gh", "/v1/whoami"]) {
    const t = recorder();
    const r = await authRequest(path, {
      method: "POST",
      body: proof,
      env: off,
      fetchFn: t.fetchFn,
    });
    assert.deepEqual(r, { status: 0, body: { error: "origin-refused" } }, path);
    assert.equal(t.calls.length, 0, path);
  }
  const t = recorder();
  const r = await authRequest("/v1/other", {
    body: proof,
    sensitive: true,
    env: off,
    fetchFn: t.fetchFn,
  });
  assert.equal(r.body.error, "origin-refused");
  assert.equal(t.calls.length, 0);
  // A PlayDreams origin that is not pd-auth (pd-gdk) never gets a proof either.
  const g = recorder();
  const gdk = { PLAYDREAMS_AUTH_URL: PD_GDK_ORIGIN };
  await authRequest("/v1/login/ssh", { method: "POST", body: proof, env: gdk, fetchFn: g.fetchFn });
  assert.equal(g.calls.length, 0);
  const ok = recorder();
  await authRequest("/v1/login/ssh", { method: "POST", body: proof, env: {}, fetchFn: ok.fetchFn });
  assert.equal(ok.calls[0].url, `${PD_AUTH_ORIGIN}/v1/login/ssh`);
});

test("deny by default: every issuing, claim or new path is pinned; /health only bare", async () => {
  const off = { PLAYDREAMS_AUTH_URL: "http://127.0.0.1:8787" };
  const pinned = [
    "/v1/login/start",
    "/v1/login/poll",
    "/v1/login/challenge",
    "/v1/login/ssh",
    "/v1/login/gh",
    "/v1/connect/start",
    "/v1/connect/claim",
    "/v1/trial",
    "/v1/rotate",
    "/v1/whoami",
    "/v1/devices/revoke-self",
    "/v1/issuance/cancel",
    "/v1/some-endpoint-added-later",
  ];
  for (const path of pinned) {
    const t = recorder();
    const r = await authRequest(path, { method: "POST", body: {}, env: off, fetchFn: t.fetchFn });
    assert.deepEqual([r.body.error, t.calls.length], ["origin-refused", 0], path);
    const ok = recorder();
    await authRequest(path, { method: "POST", body: {}, env: {}, fetchFn: ok.fetchFn });
    assert.equal(ok.calls[0].url, `${PD_AUTH_ORIGIN}${path}`, path);
    assert.equal(ok.calls[0].init.redirect, "error", path);
  }
  for (const extra of [{ key: KEY }, { body: {} }, { sensitive: true }]) {
    const t = recorder();
    const r = await authRequest("/health", { ...extra, env: off, fetchFn: t.fetchFn });
    assert.deepEqual([r.body.error, t.calls.length], ["origin-refused", 0], JSON.stringify(extra));
  }
});

test("cancelIssuance: the cancel contract; only a 200 with a known outcome is terminal", async () => {
  const H = "a".repeat(64);
  const ID = "0123456789abcdef0123456789abcdef";
  const seen = [];
  const answer = (status, body) => async (url, init) => {
    seen.push({ url: String(url), body: JSON.parse(init.body), auth: init.headers.authorization });
    if (status === 0) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(body), { status });
  };
  const c = await cancelIssuance(H, ID, {
    env: {},
    fetchFn: answer(200, { outcome: "cancelled" }),
  });
  assert.deepEqual(c, { outcome: "cancelled" });
  assert.deepEqual(seen[0], {
    url: `${PD_AUTH_ORIGIN}/v1/issuance/cancel`,
    body: { new_key_hash: H, install_id: ID },
    auth: undefined,
  });
  const i = await cancelIssuance(H, ID, {
    env: {},
    fetchFn: answer(200, { outcome: "issued", key_id: "abcd1234" }),
  });
  assert.deepEqual(i, { outcome: "issued", key_id: "abcd1234" });
  for (const [st, b] of [
    [0, {}],
    [503, { error: "unreachable" }],
    [429, { error: "rate-limited" }],
    [200, { outcome: "maybe" }],
  ]) {
    assert.equal(await cancelIssuance(H, ID, { env: {}, fetchFn: answer(st, b) }), null, `${st}`);
  }
  const off = { PLAYDREAMS_AUTH_URL: "https://evil.example" };
  const before = seen.length;
  assert.equal(await cancelIssuance(H, ID, { env: off, fetchFn: answer(200, {}) }), null);
  assert.equal(seen.length, before, "pinned: never sent off pd-auth");
});
