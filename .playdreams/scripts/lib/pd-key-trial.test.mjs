// ensureTrial and the key-file fields it relies on (install_id, trial_pending), against an injected
// fake transport: no network, no real key file.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import {
  ensureInstallId,
  generatePdKey,
  isPdKey,
  keyHash,
  keyIdOf,
  readKeyFile,
  writeKeyFile,
} from "./pd-key-file.mjs";
import { ensureTrial, trialDisabled } from "./pd-key-trial.mjs";
import { PD_AUTH_ORIGIN } from "./pd-origins.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const fresh = () => join(makeTempDir("pdkey-trial-"), "auth", "pd-key.json");
const ENV = { PLAYDREAMS_AUTH_URL: PD_AUTH_ORIGIN };
const NOW = Date.parse("2026-12-06T12:00:00Z");

function fakeFetch(answer) {
  const calls = [];
  const fn = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, auth: init.headers.authorization, body });
    const a = typeof answer === "function" ? answer(calls.length, body) : answer;
    if (a === "network") throw new Error("ECONNRESET");
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  };
  fn.calls = calls;
  return fn;
}

test("generatePdKey makes pd-auth-shaped keys; keyIdOf is the hash's first 8 hex", () => {
  const k = generatePdKey();
  assert.ok(isPdKey(k));
  assert.notEqual(generatePdKey(), k);
  assert.equal(generatePdKey(Buffer.alloc(32)), `pdk_${"0".repeat(43)}`);
  assert.ok(isPdKey(generatePdKey(Buffer.alloc(32, 0xff))));
  assert.match(keyHash(k), /^[0-9a-f]{64}$/);
  assert.equal(keyIdOf(k), keyHash(k).slice(0, 8));
});

test("ensureInstallId creates the id once and keeps it", () => {
  const f = fresh();
  const id = ensureInstallId(f);
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(ensureInstallId(f), id);
  writeKeyFile(f, { install_id: "nope", key: "x" });
  assert.deepEqual(readKeyFile(f), {}, "a malformed install_id and key are dropped on read");
});

test("a first call mints: pending before the network, key after 200", async () => {
  const f = fresh();
  let pendingAtCall = null;
  const fetchFn = fakeFetch(() => {
    pendingAtCall = readKeyFile(f).trial_pending;
    return { status: 200, body: { expires_at: "2026-12-13T12:00:00.000Z" } };
  });
  const r = await ensureTrial({ keyFile: f, env: ENV, fetchFn, now: () => NOW });
  assert.equal(r.ok, true);
  assert.equal(r.created, true);
  const file = readKeyFile(f);
  assert.ok(isPdKey(pendingAtCall), "the key is on disk before the request");
  assert.equal(file.key, pendingAtCall);
  assert.equal(file.trial_pending, undefined);
  assert.equal(file.kind, "trial");
  assert.equal(file.expires_at, "2026-12-13T12:00:00.000Z");
  assert.equal(file.key_id, keyIdOf(file.key));
  assert.equal(r.key_id, file.key_id);
  assert.equal(JSON.stringify(r).includes(file.key), false, "no result carries the key");
  const [call] = fetchFn.calls;
  assert.equal(call.url, `${PD_AUTH_ORIGIN}/v1/trial`);
  assert.equal(call.auth, `Bearer ${file.key}`);
  assert.deepEqual(call.body, { install_id: file.install_id });
});

test("a lost response retries with the same key and install id", async () => {
  const f = fresh();
  const net = fakeFetch("network");
  const r1 = await ensureTrial({ keyFile: f, env: ENV, fetchFn: net });
  assert.deepEqual([r1.ok, r1.reason], [false, "unreachable"]);
  const pending = readKeyFile(f).trial_pending;
  assert.ok(isPdKey(pending));
  const ok = fakeFetch({ status: 200, body: {} });
  const r2 = await ensureTrial({ keyFile: f, env: ENV, fetchFn: ok, now: () => NOW });
  assert.equal(r2.ok, true);
  assert.equal(ok.calls[0].auth, `Bearer ${pending}`);
  assert.equal(ok.calls[0].body.install_id, net.calls[0].body.install_id);
  assert.equal(readKeyFile(f).key, pending);
  assert.equal(readKeyFile(f).expires_at, new Date(NOW + 7 * 86400000).toISOString());
});

test("trial-exists drops the pending key; other refusals keep it", async () => {
  const f = fresh();
  const busy = fakeFetch({ status: 429, body: { error: "rate-limited" } });
  const r1 = await ensureTrial({ keyFile: f, env: ENV, fetchFn: busy });
  assert.deepEqual([r1.ok, r1.reason], [false, "rate-limited"]);
  assert.ok(readKeyFile(f).trial_pending);
  const exists = fakeFetch({ status: 409, body: { error: "trial-exists" } });
  const r2 = await ensureTrial({ keyFile: f, env: ENV, fetchFn: exists });
  assert.deepEqual([r2.ok, r2.reason], [false, "trial-exists"]);
  const file = readKeyFile(f);
  assert.equal(file.trial_pending, undefined);
  assert.equal(file.key, undefined);
  assert.ok(file.install_id, "the install id stays");
});

test("an existing key means no mint", async () => {
  const f = fresh();
  writeKeyFile(f, { key: generatePdKey(), kind: "device" });
  const fetchFn = fakeFetch({ status: 500 });
  const r = await ensureTrial({ keyFile: f, env: ENV, fetchFn });
  assert.deepEqual([r.ok, r.existing, r.kind], [true, true, "device"]);
  assert.equal(fetchFn.calls.length, 0);
  const g = fresh();
  const viaEnv = await ensureTrial({
    keyFile: g,
    env: { ...ENV, PLAYDREAMS_MCP_TOKEN: generatePdKey() },
    fetchFn,
    root: makeTempDir("pdkey-trial-root-"),
  });
  assert.deepEqual([viaEnv.ok, viaEnv.existing], [true, true]);
  assert.equal(fetchFn.calls.length, 0);
});

test("never minted under test children, CI, PLAYDREAMS_TRIAL=off or a no_trial install", async () => {
  for (const env of [{ PLAYDREAMS_TEST_CHILD: "1" }, { CI: "true" }, { PLAYDREAMS_TRIAL: "off" }]) {
    assert.equal(trialDisabled({ env }), true);
    const fetchFn = fakeFetch({ status: 200 });
    const r = await ensureTrial({ keyFile: fresh(), env: { ...ENV, ...env }, fetchFn });
    assert.deepEqual([r.ok, r.reason], [false, "trial-off"]);
    assert.equal(fetchFn.calls.length, 0);
  }
  const f = fresh();
  writeKeyFile(f, { no_trial: true });
  const fetchFn = fakeFetch({ status: 200 });
  const r = await ensureTrial({ keyFile: f, env: ENV, fetchFn });
  assert.deepEqual([r.ok, r.reason], [false, "trial-off"]);
  assert.equal(trialDisabled({ env: {} }), false);
});

test("a late trial answer never overwrites a device key another process installed meanwhile", async () => {
  const { spawnSync } = await import("node:child_process");
  const { pathToFileURL } = await import("node:url");
  const f = fresh();
  const device = generatePdKey();
  const login = pathToFileURL(join(import.meta.dirname, "pd-key-login.mjs")).href;
  // The other process (Studio or the CLI) finishes a sign-in while POST /v1/trial is in flight.
  const code = `const { saveKey } = await import(${JSON.stringify(login)});
saveKey(process.argv[1], { key: process.argv[2], key_id: "dev1", kind: "device", login: "ada", method: "connect" }, {});`;
  const fetchFn = fakeFetch(() => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code, f, device], {
      windowsHide: true,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    return { status: 200, body: { expires_at: NOW + 7 * 864e5 } };
  });
  const r = await ensureTrial({ keyFile: f, env: ENV, fetchFn, now: () => NOW });
  assert.deepEqual([r.ok, r.existing, r.superseded, r.kind], [true, true, true, "device"]);
  const file = readKeyFile(f);
  assert.deepEqual([file.key, file.kind], [device, "device"], "the device key survives");
  assert.equal(file.trial_pending, undefined);
  assert.equal(fetchFn.calls.length, 1);
});
