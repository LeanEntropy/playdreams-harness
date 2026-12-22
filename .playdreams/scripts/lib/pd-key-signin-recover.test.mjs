// Key safety for a silent sign-in candidate an older client left (its retired gh / SSH sign-in saved
// the key BEFORE the request): it is kept across an unsettled answer and a later step settles it with
// a pinned whoami before any new sign-in. The pd-auth transport is an injected fake; no network.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { candidatePath } from "./pd-key-candidates.mjs";
import { generatePdKey, pendingPath, readKeyFile, writeKeyFile } from "./pd-key-file.mjs";
import { readSilent, signInStep } from "./pd-key-signin.mjs";
import { PD_AUTH_ORIGIN, PD_USERS_ORIGIN } from "./pd-origins.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const fresh = () => join(makeTempDir("pdkey-recover-"), "auth", "pd-key.json");
const ID = "0123456789abcdef0123456789abcdef";
const START = {
  device_code: "D".repeat(43),
  user_code: "BCDF-GHJK",
  verification_uri: `${PD_USERS_ORIGIN}/connect`,
  interval: 5,
  expires_in: 600,
};
// pd-auth: whoami answers from `who` (a queue of {status, body}); connect/start always opens a grant.
function fakeAuth(who = []) {
  const calls = [];
  const fn = async (url, init) => {
    const u = new URL(url);
    calls.push({ url: String(url), path: u.pathname, auth: init.headers.authorization });
    if (u.pathname === "/v1/whoami") {
      const a = who.shift() ?? { status: 0 };
      if (a.status === 0) throw new TypeError("fetch failed");
      return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
    }
    const body = u.pathname === "/v1/connect/start" ? START : { ok: true };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  fn.calls = calls;
  return fn;
}
// A candidate record as an older client's silent sign-in saved it, `ageMs` old.
function leftover(f, { ageMs = 1000, file = {} } = {}) {
  writeKeyFile(f, { install_id: ID, ...file });
  const newKey = generatePdKey();
  const created_at = new Date(Date.now() - ageMs).toISOString();
  const rec = {
    flow: "silent",
    method: "ssh",
    new_key: newKey,
    created_at,
    install_id: ID,
    gen: 0,
  };
  writeKeyFile(candidatePath(f, newKey), rec);
  return newKey;
}
const base = (keyFile, extra = {}) => ({
  keyFile,
  env: {},
  noBrowser: true,
  fetchFn: fakeAuth(),
  ...extra,
});

test("an unsettled left-over key is kept; a transient whoami keeps it; a 200 installs it", async () => {
  const f = fresh();
  const cand = leftover(f, { file: { key: generatePdKey(), kind: "trial" } });
  const flaky = fakeAuth([{ status: 0 }, { status: 503 }]);
  for (let n = 0; n < 2; n++) {
    const t = await signInStep(base(f, { fetchFn: flaky, restart: true }));
    assert.deepEqual([t.ok, t.reason], [false, "unreachable"]);
    assert.equal(readSilent(f)?.new_key, cand, "a transient whoami never deletes it");
  }
  assert.ok(!flaky.calls.some((c) => c.path === "/v1/connect/start"), "no new sign-in meanwhile");

  const ok = fakeAuth([{ status: 200, body: { key_id: "k7", login: "ada", provider: "github" } }]);
  const w = await signInStep(base(f, { fetchFn: ok }));
  assert.deepEqual([w.ok, w.method, w.key_id], [true, "ssh", "k7"]);
  assert.equal(readKeyFile(f).key, cand);
  assert.equal(readKeyFile(f).kind, "device");
  assert.equal(existsSync(pendingPath(f)), false);
  assert.deepEqual(
    ok.calls.map((c) => [c.url, c.auth]),
    [[`${PD_AUTH_ORIGIN}/v1/whoami`, `Bearer ${cand}`]],
    "whoami is pinned to pd-auth and carries the candidate",
  );
});

test("recovery before a delayed commit: unknown keeps the key and blocks a new one; 200 installs", async () => {
  const f = fresh();
  const cand = leftover(f);
  const unknown = { status: 401, body: { error: "unauthorized", reason: "unknown" } };
  const t = fakeAuth([unknown]);
  const early = await signInStep(base(f, { fetchFn: t, restart: true }));
  assert.deepEqual([early.ok, early.reason, early.recovering], [false, "unsettled", true]);
  assert.equal(readSilent(f)?.new_key, cand, "pd-auth may still be committing it: kept");
  assert.ok(!t.calls.some((c) => c.path === "/v1/connect/start"), "no new sign-in while unsettled");
  // The original request commits later: the next step finds the key valid and installs it.
  const ok = fakeAuth([{ status: 200, body: { key_id: "k9", login: "ada", provider: "github" } }]);
  const w = await signInStep(base(f, { fetchFn: ok }));
  assert.deepEqual([w.ok, w.method, w.key_id], [true, "ssh", "k9"]);
  assert.equal(readKeyFile(f).key, cand);
  assert.equal(readSilent(f), null);
});

test("recovery after a temporary suspension: suspended keeps the key; it installs once lifted", async () => {
  const f = fresh();
  const cand = leftover(f);
  const sus = { status: 401, body: { error: "unauthorized", reason: "suspended" } };
  const r = await signInStep(base(f, { fetchFn: fakeAuth([sus]) }));
  assert.deepEqual([r.ok, r.reason], [false, "suspended"]);
  assert.equal(readSilent(f)?.new_key, cand, "a suspended account's key is kept");
  const ok = fakeAuth([{ status: 200, body: { key_id: "k3", login: "ada" } }]);
  const w = await signInStep(base(f, { fetchFn: ok }));
  assert.deepEqual([w.ok, readKeyFile(f).key], [true, cand]);
});

test("judge: a candidate drops only when retired; unknown past the TTL asks for cancel; no local shortcut", async () => {
  const { judge, UNKNOWN_TTL_MS } = await import("./pd-key-candidates.mjs");
  const t0 = Date.parse("2026-12-06T12:00:00Z");
  const c = { new_key: generatePdKey(), created: t0 };
  const no = (reason) => ({ status: 401, body: { reason } });
  assert.equal(judge(c, { status: 200, body: {} }), "install");
  assert.equal(judge(c, no("rotated")), "drop");
  assert.equal(judge(c, no("revoked")), "drop");
  for (const w of [no("suspended"), no("unknown"), { status: 403, body: {} }, { status: 0 }])
    assert.equal(judge(c, w, {}, t0 + 60000), "keep", JSON.stringify(w));
  assert.equal(judge(c, no("unknown"), {}, t0 + UNKNOWN_TTL_MS + 1), "cancel", "timed out");
  assert.equal(judge(c, no("suspended"), {}, t0 + UNKNOWN_TTL_MS + 1), "keep");
  const newer = { key: generatePdKey(), kind: "device", issued_at: new Date(t0 + 1).toISOString() };
  for (const w of [{ status: 0 }, no("unknown")])
    assert.equal(judge(c, w, newer, t0 + 2), "keep", "a newer local key never drops it");
  assert.equal(judge(c, { status: 0 }, { key: c.new_key }, t0 + 2), "drop", "installed already");
});

test("connect: after expiry an inconclusive whoami keeps the pending key; unknown + cancelled drops it", async () => {
  const { connectPoll, connectStart, readConnect } = await import("./pd-key-connect.mjs");
  const f = fresh();
  let who = { status: 0 };
  const fetchFn = async (url) => {
    const path = new URL(url).pathname;
    const out = (st, b) => new Response(JSON.stringify(b), { status: st });
    if (path === "/v1/connect/start") return out(200, { ...START, expires_in: 0.001 });
    if (path === "/v1/whoami") {
      if (who.status === 0) throw new TypeError("fetch failed");
      return out(who.status, who.body ?? {});
    }
    if (path === "/v1/issuance/cancel") return out(200, { outcome: "cancelled" });
    return out(410, {});
  };
  await connectStart({ keyFile: f, env: {}, fetchFn, noBrowser: true });
  const cand = readConnect(f).new_key;
  await new Promise((r) => setTimeout(r, 5));
  const sus = { status: 401, body: { reason: "suspended" } };
  for (const [w, why] of [
    [{ status: 0 }, "unreachable"],
    [{ status: 503 }, "unreachable"],
    [{ status: 403 }, "unreachable"],
    [sus, "suspended"],
  ]) {
    who = w;
    const r = await connectPoll({ keyFile: f, env: {}, fetchFn, sleep: async () => {} });
    assert.deepEqual([r.ok, r.reason, r.recovering], [false, why, true], JSON.stringify(w));
    assert.equal(readConnect(f)?.new_key, cand, "kept for the next check");
  }
  who = { status: 401, body: { reason: "unknown" } };
  const r = await connectPoll({ keyFile: f, env: {}, fetchFn, sleep: async () => {} });
  assert.deepEqual([r.ok, r.reason], [false, "expired"]);
  assert.equal(readConnect(f), null);
});
