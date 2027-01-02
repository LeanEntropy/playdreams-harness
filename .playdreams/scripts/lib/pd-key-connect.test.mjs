// The browser connect client: pending key before the network, approve and loopback modes, the claim
// answers, lost-response recovery and switch. A fake pd-auth transport is injected; the only socket
// is the 127.0.0.1 loopback listener itself.
import assert from "node:assert/strict";
import http from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import {
  connectPoll,
  connectStart,
  deviceLabel,
  pickMode,
  readConnect,
} from "./pd-key-connect.mjs";
import { generatePdKey, keyHash, readKeyFile, writeKeyFile } from "./pd-key-file.mjs";
import { heldListener } from "./pd-key-loopback.mjs";
import { PD_USERS_ORIGIN } from "./pd-origins.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const fresh = () => join(makeTempDir("pdkey-connect-"), "auth", "pd-key.json");
const ENV = {};
const START = {
  device_code: "D".repeat(43),
  user_code: "BCDF-GHJK",
  verification_uri: `${PD_USERS_ORIGIN}/connect`,
  verification_uri_complete: `${PD_USERS_ORIGIN}/connect?code=BCDF-GHJK`,
  interval: 5,
  expires_in: 600,
};
const OK = { key_id: "k1", account: "Ada Lovelace", provider: "google" };
const sleepRec = () => {
  const s = async (ms) => {
    s.calls.push(ms);
  };
  s.calls = [];
  return s;
};

// A fake pd-auth: `claims` is the answer list for /v1/connect/claim, in order.
function fakeAuth({ claims = [], whoami = { status: 401, body: {} }, onStart, cancel } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, body, auth: init.headers.authorization });
    let a = { status: 404, body: {} };
    if (path === "/v1/connect/start") {
      onStart?.(body);
      a = { status: 200, body: START };
    }
    if (path === "/v1/connect/claim") a = claims.shift() ?? { status: 202, body: {} };
    if (path === "/v1/whoami") a = whoami;
    if (path === "/v1/issuance/cancel")
      a = cancel ?? { status: 200, body: { outcome: "cancelled" } };
    if (path === "/v1/devices/revoke-self") a = { status: 200, body: { ok: true } };
    if (a === "network") throw new Error("ECONNRESET");
    return new Response(JSON.stringify(a.body), { status: a.status });
  };
  fn.calls = calls;
  fn.of = (p) => calls.filter((c) => c.path === p);
  return fn;
}

function get(port, path, host = `127.0.0.1:${port}`) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      let text = "";
      res.on("data", (c) => {
        text += c;
      });
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("mode and label", () => {
  assert.equal(pickMode({ env: {}, platform: "win32" }), "loopback");
  assert.equal(pickMode({ noBrowser: true, env: {}, platform: "win32" }), "approve");
  assert.equal(pickMode({ env: { SSH_CONNECTION: "1 2 3 4" }, platform: "darwin" }), "approve");
  assert.equal(pickMode({ env: {}, platform: "linux" }), "approve");
  assert.equal(pickMode({ env: { DISPLAY: ":0" }, platform: "linux" }), "loopback");
  assert.equal(
    deviceLabel("studio", { platform: "win32", host: "BOX" }),
    "PlayDreams Art Studio on Windows · BOX",
  );
  assert.ok(deviceLabel("cli", { platform: "linux", host: "h".repeat(90) }).length <= 64);
});

test("approve mode: the key is pending before the network; only its hash is claimed", async () => {
  const f = fresh();
  let pendingAtStart = null;
  const fetchFn = fakeAuth({
    onStart: () => {
      pendingAtStart = readConnect(f)?.new_key;
    },
    claims: [
      { status: 202, body: {} },
      { status: 200, body: OK },
    ],
  });
  const s = await connectStart({ keyFile: f, env: ENV, fetchFn, noBrowser: true, client: "agent" });
  assert.deepEqual(
    [s.reason, s.mode, s.code, s.url],
    ["pending", "approve", "BCDF-GHJK", START.verification_uri],
  );
  assert.ok(pendingAtStart, "the new key was on disk before /v1/connect/start");
  const [start] = fetchFn.of("/v1/connect/start");
  assert.equal(start.body.mode, "approve");
  assert.equal(start.body.loopback_port, undefined);
  assert.equal(start.body.install_id, readKeyFile(f).install_id);
  assert.equal(start.auth, undefined, "start carries no key");
  const sleep = sleepRec();
  const r = await connectPoll({ keyFile: f, env: ENV, fetchFn, sleep });
  assert.deepEqual(
    [r.ok, r.account, r.provider, r.kind, r.key_id],
    [true, "Ada Lovelace", "google", "device", "k1"],
  );
  const file = readKeyFile(f);
  assert.equal(file.key, pendingAtStart);
  assert.deepEqual([file.kind, file.account, file.provider], ["device", "Ada Lovelace", "google"]);
  const claims = fetchFn.of("/v1/connect/claim");
  assert.equal(claims.length, 2);
  assert.deepEqual(claims[0].body, {
    device_code: START.device_code,
    install_id: file.install_id,
    new_key_hash: keyHash(file.key),
  });
  assert.deepEqual(sleep.calls, [5000, 5000], "polled at the grant's interval");
  assert.equal(readConnect(f), null, "the pending file is gone");
  assert.equal(JSON.stringify([s, r]).includes("pdk_"), false, "no result carries a key");
});

test("a lost claim answer is retried with the same claim; slow_down adds 5 s", async () => {
  const f = fresh();
  const fetchFn = fakeAuth({
    claims: [{ status: 429, body: {} }, "network", { status: 200, body: OK }],
  });
  await connectStart({ keyFile: f, env: ENV, fetchFn, noBrowser: true });
  const sleep = sleepRec();
  const r = await connectPoll({ keyFile: f, env: ENV, fetchFn, sleep });
  assert.equal(r.ok, true);
  const claims = fetchFn.of("/v1/connect/claim");
  assert.equal(claims.length, 3);
  assert.deepEqual(claims[1].body, claims[2].body);
  assert.deepEqual(sleep.calls, [5000, 10000, 10000]);
});

test("a trial key is the claim's bearer; denied drops the pending key and keeps the trial", async () => {
  const f = fresh();
  const trial = generatePdKey();
  writeKeyFile(f, { key: trial, kind: "trial" });
  const fetchFn = fakeAuth({ claims: [{ status: 403, body: { error: "denied" } }] });
  await connectStart({ keyFile: f, env: ENV, fetchFn, noBrowser: true });
  const r = await connectPoll({ keyFile: f, env: ENV, fetchFn, sleep: sleepRec() });
  assert.deepEqual([r.ok, r.reason], [false, "denied"]);
  assert.equal(fetchFn.of("/v1/connect/claim")[0].auth, `Bearer ${trial}`);
  assert.equal(readConnect(f), null);
  assert.equal(readKeyFile(f).key, trial);
});

test("after expiry the pending key is checked with whoami: installed when it works, else cancelled", async () => {
  const f = fresh();
  const works = fakeAuth({
    claims: [{ status: 410, body: {} }],
    whoami: { status: 200, body: { key_id: "k9", display_name: "Ada", provider: "github" } },
  });
  await connectStart({ keyFile: f, env: ENV, fetchFn: works, noBrowser: true });
  const pending = readConnect(f).new_key;
  const r = await connectPoll({ keyFile: f, env: ENV, fetchFn: works, sleep: sleepRec() });
  assert.deepEqual([r.ok, r.account, r.provider], [true, "Ada", "github"]);
  assert.equal(works.of("/v1/whoami")[0].auth, `Bearer ${pending}`);
  assert.equal(readKeyFile(f).key, pending);

  const g = fresh();
  const unknown = { status: 401, body: { reason: "unknown" } };
  const dead = fakeAuth({ claims: [{ status: 410, body: {} }], whoami: unknown });
  await connectStart({ keyFile: g, env: ENV, fetchFn: dead, noBrowser: true });
  const r2 = await connectPoll({ keyFile: g, env: ENV, fetchFn: dead, sleep: sleepRec() });
  assert.deepEqual([r2.ok, r2.reason], [false, "expired"]);
  assert.equal(readConnect(g), null);
  assert.equal(readKeyFile(g).key, undefined, "nothing is restored or invented");
  assert.equal(dead.of("/v1/issuance/cancel")[0].body.new_key_hash.length, 64, "cancelled first");
});

test("a spent budget answers pending and keeps the grant", async () => {
  const f = fresh();
  const fetchFn = fakeAuth();
  await connectStart({ keyFile: f, env: ENV, fetchFn, noBrowser: true });
  const r = await connectPoll({
    keyFile: f,
    env: ENV,
    fetchFn,
    sleep: sleepRec(),
    budgetMs: 12000,
  });
  assert.deepEqual([r.reason, r.code], ["pending", "BCDF-GHJK"]);
  assert.ok(readConnect(f));
});

test("loopback: 127.0.0.1 listener on the started port takes one matching /done, then claims with the proof", async () => {
  const f = fresh();
  const fetchFn = fakeAuth({ claims: [{ status: 200, body: OK }] });
  const s = await connectStart({ keyFile: f, env: {}, platform: "win32", fetchFn });
  assert.deepEqual([s.mode, s.url], ["loopback", START.verification_uri_complete]);
  const port = fetchFn.of("/v1/connect/start")[0].body.loopback_port;
  assert.ok(port > 0);
  assert.equal(heldListener(f).port, port);
  const proof = "p".repeat(43);
  assert.equal((await get(port, `/done?grant=WRONG&proof=${proof}`)).status, 404);
  assert.equal(
    (await get(port, `/done?grant=BCDFGHJK&proof=${proof}`, "evil.example")).status,
    404,
  );
  const done = await get(port, `/done?grant=BCDF-GHJK&proof=${proof}`);
  assert.equal(done.status, 200);
  assert.match(done.text, /Connected\.<\/h1><p>You can close this tab\./);
  await assert.rejects(get(port, `/done?grant=BCDF-GHJK&proof=${proof}`), "closed after one");
  const sleep = sleepRec();
  const r = await connectPoll({ keyFile: f, env: {}, fetchFn, sleep });
  assert.equal(r.ok, true);
  assert.equal(fetchFn.of("/v1/connect/claim")[0].body.proof, proof);
  assert.deepEqual(sleep.calls, [], "claimed at once");
});

test("a resumed loopback grant re-binds its recorded port", async () => {
  const f = fresh();
  const fetchFn = fakeAuth({ claims: [{ status: 200, body: OK }] });
  await connectStart({ keyFile: f, env: {}, platform: "win32", fetchFn });
  const port = readConnect(f).loopback_port;
  heldListener(f).close(); // as if the process ended
  const proof = "q".repeat(43);
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const sleep = async () => {
    await gate;
  };
  const polling = connectPoll({ keyFile: f, env: {}, fetchFn, sleep });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(heldListener(f)?.port, port);
  assert.equal((await get(port, `/done?grant=BCDFGHJK&proof=${proof}`)).status, 200);
  const r = await polling;
  release();
  assert.equal(r.ok, true);
  assert.equal(fetchFn.of("/v1/connect/claim")[0].body.proof, proof);
});

test("switch: start asks for the picker; the old device key is revoked only after the new one lands", async () => {
  const f = fresh();
  const old = generatePdKey();
  writeKeyFile(f, { key: old, kind: "device", install_id: "0123456789abcdef0123456789abcdef" });
  const denied = fakeAuth({ claims: [{ status: 403, body: {} }] });
  const s = await connectStart({
    keyFile: f,
    env: ENV,
    fetchFn: denied,
    noBrowser: true,
    switchAccount: true,
  });
  assert.equal(s.url, `${START.verification_uri_complete}&switch=1`, "the page shows the picker");
  assert.equal("switch" in denied.of("/v1/connect/start")[0].body, false, "strict start fields");
  await connectPoll({ keyFile: f, env: ENV, fetchFn: denied, sleep: sleepRec() });
  assert.equal(readKeyFile(f).key, old, "a failed switch keeps the old key");
  assert.equal(denied.of("/v1/devices/revoke-self").length, 0);
  assert.equal(
    denied.of("/v1/connect/claim")[0].auth,
    undefined,
    "a device key is never the claim bearer",
  );

  const ok = fakeAuth({ claims: [{ status: 200, body: OK }] });
  await connectStart({ keyFile: f, env: ENV, fetchFn: ok, noBrowser: true, switchAccount: true });
  const r = await connectPoll({ keyFile: f, env: ENV, fetchFn: ok, sleep: sleepRec() });
  assert.equal(r.ok, true);
  assert.notEqual(readKeyFile(f).key, old);
  assert.equal(readKeyFile(f).install_id, "0123456789abcdef0123456789abcdef");
  const [revoke] = ok.of("/v1/devices/revoke-self");
  assert.equal(revoke.auth, `Bearer ${old}`);
  const order = ok.calls.map((c) => c.path);
  assert.ok(order.indexOf("/v1/devices/revoke-self") > order.indexOf("/v1/connect/claim"));
});
