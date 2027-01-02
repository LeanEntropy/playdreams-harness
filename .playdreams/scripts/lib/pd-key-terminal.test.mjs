// Terminal recovery outcomes (sol round 4): an uncertain candidate is dropped only on pd-auth's
// cancel outcome, never on a local clock or a newer local key; a sign-out (signout_gen) beats a late
// completion, whose key is revoked; a completion already installed is idempotent; a used loopback
// proof never skips the persisted deadline. Injected fake transports only; no network.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  candidatePath,
  installGuard,
  readSilent,
  STUCK_MS,
  UNKNOWN_TTL_MS,
  UNSETTLED,
} from "./pd-key-candidates.mjs";
import { connectPoll, connectStart, readConnect } from "./pd-key-connect.mjs";
import { generatePdKey, keyHash, pendingPath, readKeyFile, writeKeyFile } from "./pd-key-file.mjs";
import { logout } from "./pd-key-login.mjs";
import { recoverStep, signInStep, signOut } from "./pd-key-signin.mjs";
import { PD_USERS_ORIGIN } from "./pd-origins.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const fresh = () => join(makeTempDir("pdkey-terminal-"), "auth", "pd-key.json");
const run = () => ({ status: 0, stdout: "", stderr: "" });
const ID = "0123456789abcdef0123456789abcdef";
const START = {
  device_code: "D".repeat(43),
  user_code: "BCDF-GHJK",
  verification_uri: `${PD_USERS_ORIGIN}/connect`,
  interval: 5,
  expires_in: 600,
};
const UNKNOWN = [401, { reason: "unknown" }];
const WHO = [200, { key_id: "k1", login: "ada", provider: "github" }];
// pd-auth: `routes[path]` is [status, body], a queue of them, "lost" or a function run first.
function fakeAuth(routes = {}) {
  const calls = [];
  const fn = async (url, init) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, body, auth: init.headers.authorization });
    let a = routes[path] ?? (path === "/v1/connect/start" ? [200, START] : [200, {}]);
    if (Array.isArray(a) && Array.isArray(a[0])) a = a.length > 1 ? a.shift() : a[0];
    if (typeof a === "function") a = await a(body);
    if (a === "lost") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(a[1]), { status: a[0] });
  };
  fn.of = (p) => calls.filter((c) => c.path === p);
  fn.paths = () => calls.map((c) => c.path);
  return fn;
}
// A left-over silent candidate, `ageMs` old, saved before the key file's current generation `gen`.
function leftover(f, { ageMs = UNKNOWN_TTL_MS + 60000, gen = 0, file = {} } = {}) {
  writeKeyFile(f, { install_id: ID, ...file }, { run });
  const newKey = generatePdKey();
  const created_at = new Date(Date.now() - ageMs).toISOString();
  const rec = { flow: "silent", method: "ssh", new_key: newKey, created_at, install_id: ID, gen };
  writeKeyFile(candidatePath(f, newKey), rec, { run });
  return newKey;
}
const step = (f, fetchFn, extra = {}) =>
  recoverStep({ keyFile: f, env: {}, fetchFn, run, ...extra });

test("an older request that commits after a newer key is installed: kept, then cancel decides", async () => {
  const f = fresh();
  const newer = { key: generatePdKey(), kind: "device", issued_at: new Date().toISOString() };
  const cand = leftover(f, { ageMs: 60000, file: newer });
  for (const who of [UNKNOWN, "lost", [503, {}]]) {
    const r = await step(f, fakeAuth({ "/v1/whoami": who }));
    assert.deepEqual([r?.ok, r?.recovering], [false, true], JSON.stringify(who));
    assert.equal(readSilent(f)?.new_key, cand, "a newer local key never drops it");
  }
  assert.equal(readKeyFile(f).key, newer.key);
  // Past the TTL: cancel. The issuance had committed, so it installs (this attempt owns it).
  const g = fresh();
  const late = leftover(g, { file: newer });
  const issued = fakeAuth({
    "/v1/whoami": [UNKNOWN, WHO],
    "/v1/issuance/cancel": [200, { outcome: "issued", key_id: "k1" }],
  });
  const r = await step(g, issued);
  assert.deepEqual([r.ok, readKeyFile(g).key, readSilent(g)], [true, late, null]);
  assert.deepEqual(issued.of("/v1/issuance/cancel")[0].body, {
    new_key_hash: keyHash(late),
    install_id: ID,
  });
});

test("the 15-minute timeout calls cancel: cancelled drops for good, no answer keeps", async () => {
  const f = fresh();
  const cand = leftover(f);
  for (const c of ["lost", [503, { error: "unreachable" }], [429, {}]]) {
    const r = await step(f, fakeAuth({ "/v1/whoami": UNKNOWN, "/v1/issuance/cancel": c }));
    assert.deepEqual([r?.ok, r?.reason], [false, "unreachable"], JSON.stringify(c));
    assert.equal(readSilent(f)?.new_key, cand, "no terminal outcome: kept");
  }
  const done = fakeAuth({
    "/v1/whoami": UNKNOWN,
    "/v1/issuance/cancel": [200, { outcome: "cancelled" }],
  });
  assert.equal(await step(f, done), null);
  assert.equal(readSilent(f), null, "cancelled: dropped");
  assert.equal(readKeyFile(f).key, undefined);
});

test("issued, but a sign-out came since: never installed, revoked with revoke-self", async () => {
  const f = fresh();
  const cand = leftover(f, { gen: 0, file: { signout_gen: 1 } });
  const t = fakeAuth({
    "/v1/whoami": [UNKNOWN, WHO],
    "/v1/issuance/cancel": [200, { outcome: "issued", key_id: "k1" }],
  });
  assert.equal(await step(f, t), null);
  assert.equal(readKeyFile(f).key, undefined, "a cancelled completion installs nothing");
  assert.equal(readSilent(f), null);
  assert.deepEqual(
    t.of("/v1/devices/revoke-self").map((c) => c.auth),
    [`Bearer ${cand}`],
  );
});

test("a recovery whoami in flight while signing out installs nothing and revokes the key", async () => {
  const f = fresh();
  const cand = leftover(f, { ageMs: 1000 });
  const other = fakeAuth();
  const t = fakeAuth({
    "/v1/whoami": async () => {
      await signOut({ keyFile: f, env: {}, fetchFn: other, run });
      return WHO;
    },
  });
  assert.equal(await step(f, t), null);
  assert.equal(readKeyFile(f).key, undefined);
  assert.equal(readKeyFile(f).signout_gen, 1);
  assert.deepEqual(
    t.of("/v1/devices/revoke-self").map((c) => c.auth),
    [`Bearer ${cand}`],
  );
});

// A new (website) sign-in: it starts a connect grant and answers pending.
const signIn = (f, fetchFn) => signInStep({ keyFile: f, env: {}, fetchFn, run, noBrowser: true });
const NO_REVOKE = [401, { reason: "unknown" }];

test("a candidate whose cancel keeps failing (404): sign-out tombstones it; a new sign-in works", async () => {
  const f = fresh();
  const old = leftover(f);
  const t = fakeAuth({
    "/v1/whoami": UNKNOWN,
    "/v1/issuance/cancel": [404, {}],
    "/v1/devices/revoke-self": NO_REVOKE,
  });
  assert.equal((await step(f, t))?.recovering, true, "before the sign-out it blocks");
  await signOut({ keyFile: f, env: {}, fetchFn: t, run });
  assert.equal(readKeyFile(candidatePath(f, old)).signed_out, true, "kept as a tombstone");
  const r = await signIn(f, t);
  assert.equal(r.reason, "pending", "a new sign-in starts");
  const installed = readKeyFile(f).key;
  assert.notEqual(installed, old);
  assert.ok(existsSync(candidatePath(f, old)), "kept for a later cancel");
  // pd-auth committed the old one late: revoked, never installed over the new key.
  const late = fakeAuth({
    "/v1/whoami": WHO,
    "/v1/issuance/cancel": [200, { outcome: "issued", key_id: "k1" }],
    "/v1/devices/revoke-self": [NO_REVOKE, [200, {}]],
  });
  assert.equal(await step(f, late), null);
  assert.equal(readKeyFile(f).key, installed);
  assert.equal(existsSync(candidatePath(f, old)), false, "settled: revoked");
  assert.deepEqual(late.of("/v1/devices/revoke-self").map((c) => c.auth)[1], `Bearer ${old}`);
});

test("logout tombstones silent records even when the key file goes with its signout_gen", async () => {
  const f = fresh();
  writeKeyFile(f, { key: generatePdKey() }, { run });
  const k = generatePdKey();
  const rec = { flow: "silent", method: "gh", new_key: k, created_at: new Date().toISOString() };
  writeKeyFile(candidatePath(f, k), { ...rec, gen: 0 }, { run });
  logout({ keyFile: f, run });
  assert.equal(readKeyFile(f), null, "no install id: the key file goes");
  assert.equal(readKeyFile(candidatePath(f, k)).signed_out, true);
  assert.equal(installGuard(f, k), null, "never installs");
  const t = fakeAuth({ "/v1/devices/revoke-self": NO_REVOKE });
  assert.equal(await step(f, t), null, "never blocks");
  assert.ok(existsSync(candidatePath(f, k)), "no install id to cancel with: kept");
});

test("a candidate stuck past the bound stops blocking; the next sign-in supersedes it", async () => {
  const t = fakeAuth({ "/v1/whoami": UNKNOWN, "/v1/issuance/cancel": [404, {}] });
  const f = fresh();
  leftover(f, { ageMs: UNKNOWN_TTL_MS + STUCK_MS - 60000 });
  assert.equal((await step(f, t))?.recovering, true, "inside the bound it blocks");
  const g = fresh();
  const old = leftover(g, { ageMs: UNKNOWN_TTL_MS + STUCK_MS + 60000 });
  assert.equal(await step(g, t), null, "past the bound it no longer blocks");
  assert.ok(existsSync(candidatePath(g, old)), "but it is kept");
  assert.equal((await signIn(g, t)).reason, "pending");
  const installed = readKeyFile(g).key;
  assert.equal(readKeyFile(candidatePath(g, old)).superseded, true);
  // whoami now confirms the old key: superseded, so revoked rather than installed over the new one.
  const late = fakeAuth({ "/v1/whoami": WHO });
  assert.deepEqual([await step(g, late), readKeyFile(g).key], [null, installed]);
  const revoked = late.of("/v1/devices/revoke-self").map((c) => c.auth);
  assert.deepEqual(revoked, [`Bearer ${old}`]);
});

test("the unsettled note names the real bound, not 24 h", () => {
  assert.doesNotMatch(UNSETTLED, /24 h/);
  assert.match(UNSETTLED, new RegExp(`${(UNKNOWN_TTL_MS + STUCK_MS) / 60000} min`));
});

test("cancel says issued but whoami does not confirm: kept, then installed with its identity", async () => {
  const f = fresh();
  const cand = leftover(f);
  const t = fakeAuth({
    "/v1/whoami": [UNKNOWN, [503, {}], WHO],
    "/v1/issuance/cancel": [200, { outcome: "issued", key_id: "k1" }],
  });
  const r = await step(f, t);
  assert.deepEqual([r?.ok, r?.recovering], [false, true]);
  assert.equal(readKeyFile(f).key, undefined, "never installed with a blank identity");
  assert.equal(readSilent(f)?.new_key, cand);
  const ok = await step(f, t);
  assert.deepEqual([ok.ok, readKeyFile(f).key, readKeyFile(f).identity.login], [true, cand, "ada"]);
});

test("connect recovery: unknown asks cancel; issued installs; suspended is kept, never deleted", async () => {
  const expire = (f) => {
    const p = readConnect(f);
    writeKeyFile(pendingPath(f), { ...p, expires_at: new Date(Date.now() - 1000).toISOString() });
    return p.new_key;
  };
  const f = fresh();
  const t = fakeAuth({
    "/v1/whoami": [[401, { reason: "suspended" }], UNKNOWN, WHO],
    "/v1/issuance/cancel": [200, { outcome: "issued", key_id: "k1" }],
  });
  await connectStart({ keyFile: f, env: {}, fetchFn: t, run, noBrowser: true });
  const key = expire(f);
  const sus = await step(f, t);
  assert.deepEqual([sus.ok, sus.reason, sus.recovering], [false, "suspended", true]);
  assert.equal(readConnect(f)?.new_key, key, "a suspended account's key is kept");
  const r = await step(f, t);
  assert.deepEqual([r.ok, r.method, readKeyFile(f).key], [true, "connect", key]);
  assert.equal(t.of("/v1/issuance/cancel").length, 1);
});

test("a used loopback proof keeps the persisted deadline on every later poll call", async () => {
  const f = fresh();
  const t = fakeAuth({ "/v1/connect/claim": [429, { interval: 30 }] });
  await connectStart({ keyFile: f, env: {}, fetchFn: t, run, noBrowser: true });
  writeKeyFile(pendingPath(f), { ...readConnect(f), proof: "P".repeat(43) });
  const slept = [];
  const sleep = async (ms) => {
    slept.push(ms);
  };
  const poll = (budgetMs) => connectPoll({ keyFile: f, env: {}, fetchFn: t, run, sleep, budgetMs });
  const a = await poll(1000);
  assert.equal(a.reason, "pending");
  assert.deepEqual([t.of("/v1/connect/claim").length, slept], [1, []], "the proof went at once");
  assert.equal(readConnect(f).proof_sent, true, "recorded under the grant lock");
  const b = await poll(1000); // a new call (or process): the same saved proof
  assert.equal(b.reason, "pending");
  assert.equal(t.of("/v1/connect/claim").length, 1, "no immediate second claim");
  await poll(120000);
  const claims = t.of("/v1/connect/claim");
  assert.ok(claims.length >= 2);
  assert.ok(slept[0] > 20000, "it waited for the persisted deadline first");
  assert.equal(claims[1].body.proof, "P".repeat(43), "the proof is kept for retries");
});

// Round 2's legacy record sits at `<keyFile>.pending`, the slot connectStart reserves (sol S3).
function legacyAtPending(f, extra = {}) {
  writeKeyFile(f, { install_id: ID }, { run });
  const k = generatePdKey();
  const created_at = new Date(Date.now() - (UNKNOWN_TTL_MS + STUCK_MS + 60000)).toISOString();
  const rec = { flow: "silent", method: "gh", new_key: k, created_at, install_id: ID, gen: 0 };
  writeKeyFile(pendingPath(f), { ...rec, ...extra }, { run });
  return k;
}

test("a stuck legacy candidate at .pending moves to its own path before connect reserves the slot", async () => {
  const f = fresh();
  const old = legacyAtPending(f);
  const t = fakeAuth({ "/v1/whoami": UNKNOWN, "/v1/issuance/cancel": [404, {}] });
  assert.equal((await signIn(f, t)).reason, "pending");
  assert.equal(readConnect(f)?.flow, "connect", "connect holds .pending now");
  const moved = readKeyFile(candidatePath(f, old));
  assert.equal(moved?.new_key, old, "the old record and its key survive");
  assert.equal(moved.superseded, true, "superseded: revoke or cancel only");
  assert.ok(Date.parse(moved.created_at) < Date.now() - UNKNOWN_TTL_MS, "its age is kept");
  // whoami now confirms the old key: it is revoked, never installed over the connect key.
  const late = fakeAuth({ "/v1/whoami": WHO });
  await step(f, late);
  assert.notEqual(readKeyFile(f).key, old);
  assert.deepEqual(
    late.of("/v1/devices/revoke-self").map((c) => c.auth),
    [`Bearer ${old}`],
  );
  assert.equal(existsSync(candidatePath(f, old)), false, "settled, then dropped");
});

test("a signed-out legacy tombstone at .pending survives a new connect and is still settled", async () => {
  const f = fresh();
  const old = legacyAtPending(f, { signed_out: true });
  const keep = fakeAuth({ "/v1/devices/revoke-self": [500, {}], "/v1/issuance/cancel": [503, {}] });
  assert.equal((await signIn(f, keep)).reason, "pending");
  const moved = readKeyFile(candidatePath(f, old));
  assert.deepEqual([moved?.new_key, moved?.signed_out], [old, true]);
  assert.equal(readConnect(f)?.flow, "connect");
  assert.equal(installGuard(f, old), null, "a tombstone never installs");
  const ok = fakeAuth();
  await step(f, ok);
  assert.deepEqual(ok.of("/v1/devices/revoke-self").map((c) => c.auth)[0], `Bearer ${old}`);
  assert.equal(existsSync(candidatePath(f, old)), false);
});

test("a retired device-code record at .pending is dropped; it never reaches pd-auth", async () => {
  const f = fresh();
  writeKeyFile(f, { install_id: ID }, { run });
  const dev = {
    login_id: "a".repeat(32),
    verifier: "V".repeat(43),
    login: "ada",
    expires_at: new Date(Date.now() + 600000).toISOString(),
    interval: 5,
    url: "https://github.com/login/device",
    code: "ABCD-EFGH",
  };
  writeKeyFile(pendingPath(f), dev, { run });
  const t = fakeAuth();
  assert.equal(await step(f, t), null, "nothing to recover");
  assert.equal(readKeyFile(pendingPath(f)), null, "the dead record is gone");
  writeKeyFile(pendingPath(f), dev, { run });
  assert.equal((await signIn(f, t)).reason, "pending");
  assert.equal(readConnect(f)?.flow, "connect");
  assert.equal(t.of("/v1/connect/start").length, 1);
  const retired = t.paths().filter((p) => p.startsWith("/v1/login"));
  assert.deepEqual(retired, [], "no retired endpoint was called");
});
