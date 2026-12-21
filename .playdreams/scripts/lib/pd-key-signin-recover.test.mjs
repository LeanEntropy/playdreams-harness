// Silent sign-in key safety: gh needs explicit consent; gh and SSH save their candidate key BEFORE
// the request, keep it across an unsettled answer, and a later step settles it with a pinned whoami.
// The gh and SSH methods and the pd-auth transport are injected fakes; no network, gh or SSH key.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { generatePdKey, keyHash, pendingPath, readKeyFile, writeKeyFile } from "./pd-key-file.mjs";
import { ghMethod } from "./pd-key-gh.mjs";
import { readSilent, signInStep } from "./pd-key-signin.mjs";
import { PD_AUTH_ORIGIN, PD_USERS_ORIGIN } from "./pd-origins.mjs";
import { makeTempDir } from "./test-tmp.mjs";

// Secret-shaped fixtures are assembled at runtime so the source never holds a full token match
// (GitHub push protection blocks the public export on one). The runtime value is unchanged.
const fake = (...parts) => parts.join("");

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
const method = (answer) => {
  const fn = async (o) => {
    fn.calls.push(o);
    return typeof answer === "function" ? answer(o) : answer;
  };
  fn.calls = [];
  return fn;
};
const SKIP = { ok: false, reason: "x-unavailable", note: "[pd-key] note: skipped" };
const LOST = { ok: false, reason: "unreachable", terminal: true, indeterminate: true };
const base = (keyFile, extra = {}) => ({
  keyFile,
  env: {},
  noBrowser: true,
  detect: async () => ({ login: "ada" }),
  fetchFn: fakeAuth(),
  ...extra,
});

test("gh runs only with explicit consent; without it SSH and the browser go on", async () => {
  const f = fresh();
  const gh = method(SKIP);
  const ssh = method(SKIP);
  const r = await signInStep(base(f, { gh, ssh }));
  assert.equal(gh.calls.length, 0, "no consent: gh never runs");
  assert.equal(ssh.calls.length, 1);
  assert.equal(r.reason, "pending");
  await signInStep(base(fresh(), { gh, ssh, consentGh: "yes" }));
  assert.equal(gh.calls.length, 0, "only the boolean true is consent");
  await signInStep(base(fresh(), { gh, ssh, consentGh: true }));
  assert.equal(gh.calls.length, 1);
});

test("the candidate is on disk before gh or SSH sends its hash; a settled refusal drops it", async () => {
  const f = fresh();
  const seen = [];
  const spy = (answer) => async (o) => {
    seen.push(readSilent(f)?.new_key === o.newKey);
    return answer;
  };
  const r = await signInStep(base(f, { consentGh: true, gh: spy(SKIP), ssh: spy(SKIP) }));
  assert.deepEqual(seen, [true, true], "saved before each dispatch");
  assert.equal(r.reason, "pending", "settled refusals fall through to the browser");
  assert.equal(readSilent(f), null);
});

test("an unsettled SSH answer keeps the key; a transient whoami keeps it; a 200 installs it", async () => {
  const f = fresh();
  writeKeyFile(f, { key: generatePdKey(), kind: "trial", install_id: ID });
  const ssh = method(LOST);
  const r = await signInStep(base(f, { ssh }));
  assert.deepEqual([r.ok, r.reason], [false, "unreachable"]);
  const cand = readSilent(f)?.new_key;
  assert.equal(cand, ssh.calls[0].newKey, "the candidate survives the lost answer");

  const flaky = fakeAuth([{ status: 0 }, { status: 503 }]);
  for (let i = 0; i < 2; i++) {
    const t = await signInStep(base(f, { ssh, fetchFn: flaky, restart: true }));
    assert.deepEqual([t.ok, t.reason], [false, "unreachable"]);
    assert.equal(readSilent(f)?.new_key, cand, "a transient whoami never deletes it");
  }
  assert.equal(ssh.calls.length, 1, "no second issuance while unsettled");

  const ok = fakeAuth([{ status: 200, body: { key_id: "k7", login: "ada", provider: "github" } }]);
  const w = await signInStep(base(f, { ssh, fetchFn: ok }));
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
  await signInStep(base(f, { ssh: method(LOST) }));
  const cand = readSilent(f).new_key;
  const ssh = method(SKIP);
  const unknown = { status: 401, body: { error: "unauthorized", reason: "unknown" } };
  const early = await signInStep(base(f, { ssh, fetchFn: fakeAuth([unknown]), restart: true }));
  assert.deepEqual([early.ok, early.reason, early.recovering], [false, "unsettled", true]);
  assert.equal(readSilent(f)?.new_key, cand, "pd-auth may still be committing it: kept");
  assert.equal(ssh.calls.length, 0, "no new candidate while the old one is unsettled");
  // The original request commits later: the next step finds the key valid and installs it.
  const ok = fakeAuth([{ status: 200, body: { key_id: "k9", login: "ada", provider: "github" } }]);
  const w = await signInStep(base(f, { ssh, fetchFn: ok }));
  assert.deepEqual([w.ok, w.method, w.key_id], [true, "ssh", "k9"]);
  assert.equal(readKeyFile(f).key, cand);
  assert.equal(readSilent(f), null);
});

test("recovery after a temporary suspension: suspended keeps the key; it installs once lifted", async () => {
  const f = fresh();
  await signInStep(base(f, { ssh: method(LOST) }));
  const cand = readSilent(f).new_key;
  const sus = { status: 401, body: { error: "unauthorized", reason: "suspended" } };
  const r = await signInStep(base(f, { ssh: method(SKIP), fetchFn: fakeAuth([sus]) }));
  assert.deepEqual([r.ok, r.reason], [false, "suspended"]);
  assert.equal(readSilent(f)?.new_key, cand, "a suspended account's key is kept");
  const ok = fakeAuth([{ status: 200, body: { key_id: "k3", login: "ada" } }]);
  const w = await signInStep(base(f, { ssh: method(SKIP), fetchFn: ok }));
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

test("ghMethod: a 5xx or a lost-then-refused answer is indeterminate; a lost-then-200 is ok", async () => {
  const token = fake("gho_", "abcdefghijklmnopqrstuvwxyz0123");
  const run = (_cmd, args) => (args[1] === "token" ? { status: 0, stdout: token } : { status: 0 });
  const seq = (answers) => async () => {
    const a = answers.shift();
    if (a === "lost") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  };
  const newKey = generatePdKey();
  const five = await ghMethod({ run, newKey, fetchFn: seq([{ status: 503 }]), env: {} });
  assert.deepEqual([five.ok, five.indeterminate], [false, true]);
  const lostRefused = await ghMethod({
    run,
    newKey,
    fetchFn: seq(["lost", { status: 409, body: { error: "busy" } }]),
    env: {},
  });
  assert.equal(lostRefused.indeterminate, true);
  const sent = [];
  const okFetch = async (_url, init) => {
    sent.push(JSON.parse(init.body).new_key_hash);
    if (sent.length === 1) throw new TypeError("fetch failed");
    return new Response(JSON.stringify({ key_id: "k1", login: "ada" }), { status: 200 });
  };
  const ok = await ghMethod({ run, newKey, fetchFn: okFetch, env: {} });
  assert.deepEqual([ok.ok, ok.key], [true, newKey], "the caller's candidate is the key");
  assert.deepEqual(sent, [keyHash(newKey), keyHash(newKey)]);
  const refused = await ghMethod({
    run,
    newKey,
    fetchFn: seq([{ status: 401, body: { error: "gh-token-invalid" } }]),
    env: {},
  });
  assert.equal(refused.indeterminate, undefined, "a settled refusal is not indeterminate");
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
