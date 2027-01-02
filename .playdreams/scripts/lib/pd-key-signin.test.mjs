// signInStep (website-only: the connect page; switch asks for the account picker) and signOut. The
// pd-auth transport is an injected fake; no network, no gh, no SSH key.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { readConnect } from "./pd-key-connect.mjs";
import { generatePdKey, readKeyFile, writeKeyFile } from "./pd-key-file.mjs";
import { signInStep, signOut } from "./pd-key-signin.mjs";
import { PD_USERS_ORIGIN } from "./pd-origins.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const fresh = () => join(makeTempDir("pdkey-signin-"), "auth", "pd-key.json");
const ID = "0123456789abcdef0123456789abcdef";
const START = {
  device_code: "D".repeat(43),
  user_code: "BCDF-GHJK",
  verification_uri: `${PD_USERS_ORIGIN}/connect`,
  verification_uri_complete: `${PD_USERS_ORIGIN}/connect?code=BCDF-GHJK`,
  interval: 5,
  expires_in: 600,
};
function fakeAuth() {
  const calls = [];
  const fn = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({
      path,
      body: init.body ? JSON.parse(init.body) : undefined,
      auth: init.headers.authorization,
    });
    const body = path === "/v1/connect/start" ? START : { ok: true };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  fn.calls = calls;
  return fn;
}
const base = (keyFile, extra = {}) => ({
  keyFile,
  env: {},
  noBrowser: true,
  fetchFn: fakeAuth(),
  ...extra,
});

test("sign-in is website-only: it goes straight to the connect page, sending only a key hash", async () => {
  const f = fresh();
  const trial = generatePdKey();
  writeKeyFile(f, { key: trial, kind: "trial", install_id: ID });
  // Hooks an older caller might still pass for the retired methods are never called.
  const never = () => assert.fail("a retired sign-in hook ran");
  const o = base(f, { consentGh: true, gh: never, ssh: never, detect: never, login: "ada" });
  const r = await signInStep(o);
  assert.deepEqual([r.reason, r.code, r.mode], ["pending", "BCDF-GHJK", "approve"]);
  assert.deepEqual(r.notes, []);
  assert.deepEqual(
    o.fetchFn.calls.map((c) => c.path),
    ["/v1/connect/start"],
  );
  const body = JSON.stringify(o.fetchFn.calls[0].body);
  assert.ok(!body.includes("pdk_"), "the new key itself never leaves");
  assert.ok(readConnect(f));
  assert.equal(readKeyFile(f).key, trial, "the trial key keeps working until the claim");
});

test("switch asks for the provider's account picker; the current key keeps working", async () => {
  const f = fresh();
  const old = generatePdKey();
  writeKeyFile(f, { key: old, kind: "device", install_id: ID });
  const r = await signInStep(base(f, { switchAccount: true }));
  assert.equal(r.reason, "pending");
  assert.match(r.url, /&switch=1$/, "the provider's account picker is asked for");
  assert.equal(readKeyFile(f).key, old, "the current key keeps working meanwhile");
});

test("a later step polls the grant in progress; restart starts over", async () => {
  const f = fresh();
  const o = base(f);
  await signInStep(o);
  const first = readConnect(f).new_key;
  const again = await signInStep({ ...o, pollMs: 1, sleep: async () => {} });
  assert.equal(again.reason, "pending");
  assert.equal(readConnect(f).new_key, first, "polled, not restarted");
  // A restart settles the grant's key first: pd-auth does not know it (401) and cancels its
  // issuance for good, so it starts over.
  const answers = {
    "/v1/whoami": [401, { reason: "unknown" }],
    "/v1/issuance/cancel": [200, { outcome: "cancelled" }],
  };
  const unknown = async (url, init) => {
    const a = answers[new URL(url).pathname];
    return a ? new Response(JSON.stringify(a[1]), { status: a[0] }) : o.fetchFn(url, init);
  };
  await signInStep({ ...o, fetchFn: unknown, restart: true });
  assert.notEqual(readConnect(f).new_key, first);
  // Its key works (a lost claim answer): a restart installs it instead of throwing it away.
  const second = readConnect(f).new_key;
  const r = await signInStep({ ...o, restart: true });
  assert.deepEqual([r.ok, r.method], [true, "connect"]);
  assert.equal(readKeyFile(f).key, second);
});

test("signOut revokes a device or trial key and keeps install_id; a shared key is only removed locally", async () => {
  const f = fresh();
  const dev = generatePdKey();
  writeKeyFile(f, { key: dev, kind: "device", install_id: ID });
  const fetchFn = fakeAuth();
  const r = await signOut({ keyFile: f, env: {}, fetchFn });
  assert.deepEqual([r.ok, r.revoked, r.shared], [true, true, false]);
  assert.deepEqual(
    fetchFn.calls.map((c) => [c.path, c.auth]),
    [["/v1/devices/revoke-self", `Bearer ${dev}`]],
  );
  assert.deepEqual(readKeyFile(f), { install_id: ID, signout_gen: 1 });

  writeKeyFile(f, { key: generatePdKey(), install_id: ID });
  const shared = fakeAuth();
  const s = await signOut({ keyFile: f, env: {}, fetchFn: shared });
  assert.deepEqual([s.revoked, s.shared], [false, true]);
  assert.equal(shared.calls.length, 0);
  assert.deepEqual(readKeyFile(f), { install_id: ID, signout_gen: 1 });
});
