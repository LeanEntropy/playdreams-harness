// connectPoll bound to its own grant: a late claim answer after a sign-out or a restart elsewhere
// never restores, re-times or installs the old grant, and the deadline is rechecked right before a
// claim. A fake pd-auth transport; approve mode, so no loopback listener.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { connectPoll, connectStart, dropConnect, readConnect } from "./pd-key-connect.mjs";
import { readKeyFile, withKeyFileLock, writeKeyFile } from "./pd-key-file.mjs";
import { PD_USERS_ORIGIN } from "./pd-origins.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const fresh = () => join(makeTempDir("pdkey-race-"), "auth", "pd-key.json");
const run = () => ({ status: 0, stdout: "", stderr: "" });
const START = {
  device_code: "D".repeat(43),
  user_code: "BCDF-GHJK",
  verification_uri: `${PD_USERS_ORIGIN}/connect`,
  interval: 5,
  expires_in: 600,
};
// pd-auth whose claim runs `during()` (another process acting) before it answers `answer`.
function fakeAuth(answer, during = async () => {}) {
  const calls = [];
  const fn = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, auth: init.headers.authorization });
    const out = (st, b) => new Response(JSON.stringify(b), { status: st });
    if (path === "/v1/connect/start") return out(200, START);
    if (path === "/v1/connect/claim") {
      await during();
      return out(answer.status, answer.body ?? {});
    }
    if (path === "/v1/devices/revoke-self") return out(200, {});
    return out(404, {});
  };
  fn.calls = calls;
  fn.of = (p) => calls.filter((c) => c.path === p);
  return fn;
}
const start = (f, fetchFn) => connectStart({ keyFile: f, env: {}, fetchFn, run, noBrowser: true });
const poll = (f, fetchFn, sleep = async () => {}) =>
  connectPoll({ keyFile: f, env: {}, fetchFn, run, sleep, budgetMs: 60000 });
const signOutElsewhere = (f) => withKeyFileLock(f, () => dropConnect(f));

for (const answer of [{ status: 202 }, { status: 429, body: { interval: 30 } }]) {
  test(`a late ${answer.status} after a sign-out never restores the grant`, async () => {
    const f = fresh();
    const fetchFn = fakeAuth(answer, () => signOutElsewhere(f));
    await start(f, fetchFn);
    const r = await poll(f, fetchFn);
    assert.deepEqual([r.ok, r.reason], [false, "cancelled"]);
    assert.equal(readConnect(f), null, "the cancelled grant stays gone");
    assert.equal(fetchFn.of("/v1/connect/claim").length, 1);
  });
}

test("a late 429 after a restart leaves the replacement's schedule alone", async () => {
  const f = fresh();
  let replacement = null;
  const fetchFn = fakeAuth({ status: 429, body: { interval: 30 } }, async () => {
    if (replacement) return;
    await start(f, fakeAuth({ status: 202 })); // Studio's Start over: a new grant and key
    replacement = readConnect(f);
  });
  await start(f, fetchFn);
  const first = readConnect(f).new_key;
  const r = await poll(f, fetchFn);
  assert.equal(r.reason, "cancelled");
  const now = readConnect(f);
  assert.notEqual(now.new_key, first);
  assert.deepEqual(now, replacement, "no interval or next_poll_at from the old grant");
  assert.equal(now.interval, 5);
});

test("a late 200 after a sign-out installs nothing and revokes the orphaned key", async () => {
  const f = fresh();
  const fetchFn = fakeAuth({ status: 200, body: { key_id: "k1" } }, () => signOutElsewhere(f));
  await start(f, fetchFn);
  const key = readConnect(f).new_key;
  const r = await poll(f, fetchFn);
  assert.deepEqual([r.ok, r.reason], [false, "cancelled"]);
  assert.equal(readKeyFile(f)?.key, undefined, "still signed out");
  assert.deepEqual(
    fetchFn.of("/v1/devices/revoke-self").map((c) => c.auth),
    [`Bearer ${key}`],
  );
});

test("a late 200 after a restart installs nothing; the new grant is kept", async () => {
  const f = fresh();
  let replaced = false;
  const fetchFn = fakeAuth({ status: 200, body: { key_id: "k1" } }, async () => {
    if (!replaced) await start(f, fakeAuth({ status: 202 }));
    replaced = true;
  });
  await start(f, fetchFn);
  const r = await poll(f, fetchFn);
  assert.equal(r.reason, "cancelled");
  assert.equal(readKeyFile(f)?.key, undefined);
  assert.ok(readConnect(f)?.device_code, "the replacement grant is still pending");
});

test("the deadline is rechecked right before a claim: a later one set elsewhere is waited for", async () => {
  const f = fresh();
  const fetchFn = fakeAuth({ status: 200, body: { key_id: "k1" } });
  await start(f, fetchFn);
  const slept = [];
  const sleep = async (ms) => {
    slept.push(ms);
    if (slept.length > 1) return;
    // While this poll sleeps, another process claims and moves next_poll_at 10 s further.
    const cur = readConnect(f);
    const later = new Date(Date.parse(cur.next_poll_at) + 10000).toISOString();
    writeKeyFile(`${f}.pending`, { ...cur, next_poll_at: later }, { run });
  };
  const r = await poll(f, fetchFn, sleep);
  assert.equal(r.ok, true);
  assert.deepEqual(slept, [5000, 10000], "the first interval, then the moved deadline");
  assert.equal(fetchFn.of("/v1/connect/claim").length, 1, "one claim, after both waits");
});
