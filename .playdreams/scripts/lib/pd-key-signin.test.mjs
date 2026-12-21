// signInStep's method order (gh → SSH → browser; switch skips both) and signOut. The gh and SSH
// methods and the pd-auth transport are injected fakes; no network, no gh, no SSH key.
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
const method = (answer) => {
  const fn = async (o) => {
    fn.calls.push(o);
    return typeof answer === "function" ? answer(o) : answer;
  };
  fn.calls = [];
  return fn;
};
const SKIP = { ok: false, reason: "x-unavailable", note: "[pd-key] note: skipped" };
const base = (keyFile, extra = {}) => ({
  keyFile,
  env: {},
  noBrowser: true,
  consentGh: true,
  detect: async () => ({ login: "ada" }),
  fetchFn: fakeAuth(),
  ...extra,
});

test("gh first: a gh sign-in saves a device key and never reaches SSH or the browser", async () => {
  const f = fresh();
  const trial = generatePdKey();
  writeKeyFile(f, { key: trial, kind: "trial", install_id: ID });
  const key = generatePdKey();
  const gh = method({
    ok: true,
    key,
    key_id: "k1",
    account: "ada",
    provider: "github",
    login: "ada",
  });
  const ssh = method(SKIP);
  const o = base(f, { gh, ssh });
  const r = await signInStep(o);
  assert.deepEqual(
    [r.ok, r.method, r.account, r.provider, r.kind],
    [true, "gh", "ada", "github", "device"],
  );
  assert.equal(ssh.calls.length, 0);
  assert.equal(o.fetchFn.calls.length, 0);
  assert.deepEqual([gh.calls[0].trialKey, gh.calls[0].install_id], [trial, ID]);
  const file = readKeyFile(f);
  assert.deepEqual([file.key, file.kind, file.install_id], [key, "device", ID]);
  assert.equal(JSON.stringify(r).includes("pdk_"), false);
});

test("then SSH, with a new key and the detected login; then the browser, with the notes", async () => {
  const f = fresh();
  const ssh = method((o) => ({
    ok: true,
    key: o.newKey,
    key_id: "k2",
    login: o.login,
    kind: "device",
    provider: "github",
  }));
  const r = await signInStep(base(f, { gh: method(SKIP), ssh }));
  assert.deepEqual([r.ok, r.method, r.login], [true, "ssh", "ada"]);
  assert.equal(readKeyFile(f).key, ssh.calls[0].newKey);

  const g = fresh();
  const o = base(g, { gh: method(SKIP), ssh: method(SKIP) });
  const p = await signInStep(o);
  assert.deepEqual([p.reason, p.code, p.mode], ["pending", "BCDF-GHJK", "approve"]);
  assert.equal(p.notes.length, 2, "why each silent method was skipped");
  assert.ok(readConnect(g));
});

test("no GitHub login found: SSH is skipped, never asked for", async () => {
  const f = fresh();
  const ssh = method(SKIP);
  const r = await signInStep(base(f, { gh: method(SKIP), ssh, detect: async () => null }));
  assert.equal(r.reason, "pending");
  assert.equal(ssh.calls.length, 0);
});

test("a refusal that names the person stops; switch skips gh and SSH and asks for the picker", async () => {
  const f = fresh();
  const stop = await signInStep(
    base(f, { gh: method({ ok: false, reason: "suspended", terminal: true }) }),
  );
  assert.deepEqual([stop.ok, stop.reason], [false, "suspended"]);

  const old = generatePdKey();
  writeKeyFile(f, { key: old, kind: "device", install_id: ID });
  const gh = method(SKIP);
  const ssh = method(SKIP);
  const o = base(f, { gh, ssh, switchAccount: true });
  const r = await signInStep(o);
  assert.equal(r.reason, "pending");
  assert.deepEqual([gh.calls.length, ssh.calls.length], [0, 0]);
  assert.match(r.url, /&switch=1$/, "the provider's account picker is asked for");
  assert.equal(readKeyFile(f).key, old, "the current key keeps working meanwhile");
});

test("a later step polls the grant in progress; restart starts over", async () => {
  const f = fresh();
  const o = base(f, { gh: method(SKIP), ssh: method(SKIP) });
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
