// pd-auth's trial refusals are typed, never a 503 auth outage: trial-ended → 403 pd-key-refused,
// trial-daily-limit → 429 pd-key-limited with retryAfterSec. Driven by the exact shapes verifyCall
// returns (harness-dev/mcp-servers/pd-auth/src/verify.mjs refuse()) and, when the pd-auth source is
// present (the dev repo), by the real verifier over a real trial row.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { authenticate, clearVerifyCache } from "./sender.js";
import { PD_TEST_KEY, WORKER_DIR, fakePdAuth, limiters, makeDb, readSql, sqliteAvailable } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const env = (DB, PD_AUTH) => ({ DB, REPORT_KEY: "rk", SENDER_SALT: "salt", PD_AUTH, ...limiters(DB) });
const post = (e, key = PD_TEST_KEY) =>
  worker.fetch(
    new Request("https://t/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-encoding": "gzip", "CF-Connecting-IP": "198.51.100.1" },
      body: gzipSync(Buffer.from(JSON.stringify({ project: "game", projectId: "p-1", version: "1.193.0", telemetry: [] }))),
    }),
    e,
  );
const count = (DB) => DB.raw.prepare("SELECT count(*) n FROM ingest_daily").get().n;

// verify.mjs refuse(): {ok, reason, status, fix} (+ retryAfterSec from admitTrial for the daily limit).
const ENDED = { ok: false, reason: "trial-ended", status: 403, fix: "Your PlayDreams trial has ended. Sign in free with Google or GitHub: pd-key.mjs connect" };
const DAILY = { ok: false, reason: "trial-daily-limit", status: 429, fix: "Trial daily limit reached (resets 00:00 UTC). Sign in free with Google or GitHub: pd-key.mjs connect", retryAfterSec: 43200 };

test("trial-ended is a 403 pd-key-refused credential refusal and charges nothing", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  const res = await post(env(DB, fakePdAuth(ENDED)));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "pd-key-refused", reason: "trial-ended" });
  assert.equal(count(DB), 0);
});

test("trial-daily-limit is a 429 pd-key-limited carrying pd-auth's retryAfterSec", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  const res = await post(env(DB, fakePdAuth(DAILY)));
  assert.equal(res.status, 429);
  // The hint, capped at the next UTC midnight (the worker reads the real clock).
  const toReset = Math.ceil((Math.floor(Date.now() / 86_400_000 + 1) * 86_400_000 - Date.now()) / 1000);
  const { retryAfterSec: got, ...rest } = await res.json();
  assert.deepEqual(rest, { error: "pd-key-limited", reason: "trial-daily-limit" });
  assert.ok(got > 0 && got <= 43200 && Math.abs(got - Math.min(43200, toReset)) <= 1, String(got));
  assert.equal(count(DB), 0);
  clearVerifyCache();
  const { retryAfterSec, ...noHint } = DAILY;
  const fallback = await (await post(env(makeDb(readSql("schema.sql")), fakePdAuth(noHint)))).json();
  assert.ok(Number.isInteger(fallback.retryAfterSec) && fallback.retryAfterSec > 0 && fallback.retryAfterSec <= 86_400, "seconds to 00:00 UTC when pd-auth gives none");
});

test("an unrecognised refusal is still auth-unavailable", { skip }, async () => {
  clearVerifyCache();
  const res = await post(env(makeDb(readSql("schema.sql")), fakePdAuth({ ok: false, reason: "unavailable", status: 503 })));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: "auth-unavailable" });
});

const authReq = () => new Request("https://t/ingest", { method: "POST", headers: { authorization: `Bearer ${PD_TEST_KEY}` } });

test("a cached daily-limit refusal counts down and expires at the UTC reset", async () => {
  clearVerifyCache();
  const midnight = Date.UTC(2026, 11, 7);
  const t0 = midnight - 15_000;
  let limited = true;
  const pd = fakePdAuth(() => (limited ? { ...DAILY, retryAfterSec: 15 } : { ok: true, userId: "t1", scopes: ["telemetry"] }));
  const e = { SENDER_SALT: "salt", PD_AUTH: pd };
  const first = await authenticate(authReq(), e, "198.51.100.1", t0);
  assert.deepEqual([first.status, first.body.retryAfterSec], [429, 15]);
  const cached = await authenticate(authReq(), e, "198.51.100.1", t0 + 10_000);
  assert.deepEqual([cached.status, cached.body.retryAfterSec, pd.calls.length], [429, 5, 1], "the cached refusal counts down");
  const edge = await authenticate(authReq(), e, "198.51.100.1", midnight - 1);
  assert.deepEqual([edge.status, edge.body.retryAfterSec, pd.calls.length], [429, 1, 1], "still before the reset");
  limited = false;
  const after = await authenticate(authReq(), e, "198.51.100.1", midnight + 1000);
  assert.equal(after.ok, true, "past the reset pd-auth is asked again");
  assert.equal(pd.calls.length, 2);
});

test("a daily-limit refusal without a hint expires at the next UTC midnight", async () => {
  clearVerifyCache();
  const midnight = Date.UTC(2026, 11, 7);
  const { retryAfterSec, ...noHint } = DAILY;
  const pd = fakePdAuth(noHint);
  const e = { SENDER_SALT: "salt", PD_AUTH: pd };
  assert.equal((await authenticate(authReq(), e, "ip", midnight - 20_000)).body.retryAfterSec, 20);
  assert.equal((await authenticate(authReq(), e, "ip", midnight - 5_000)).body.retryAfterSec, 5);
  assert.equal(pd.calls.length, 1);
  await authenticate(authReq(), e, "ip", midnight + 1);
  assert.equal(pd.calls.length, 2, "the next day consults pd-auth");
});

test("a rounded-up hint never keeps a cached refusal past the UTC reset", async () => {
  clearVerifyCache();
  const midnight = Date.UTC(2026, 11, 7);
  let limited = true;
  const pd = fakePdAuth(() => (limited ? { ...DAILY, retryAfterSec: 1 } : { ok: true, userId: "t1", scopes: ["telemetry"] }));
  const e = { SENDER_SALT: "salt", PD_AUTH: pd };
  const first = await authenticate(authReq(), e, "ip", midnight - 100);
  assert.deepEqual([first.status, first.body.retryAfterSec], [429, 1]);
  limited = false;
  const after = await authenticate(authReq(), e, "ip", midnight + 1);
  assert.equal(after.ok, true, "1 ms past the reset pd-auth is asked again");
  assert.equal(pd.calls.length, 2);
});

// ── the real pd-auth verifier (dev repo only) ──
const PD_AUTH = join(WORKER_DIR, "..", "..", "..", "harness-dev", "mcp-servers", "pd-auth");
const realSkip = skip || (!existsSync(join(PD_AUTH, "src", "rpc.mjs")) && "pd-auth source not in this tree");

test("the real pd-auth verifier's trial-ended and trial-daily-limit map to typed refusals", { skip: realSkip }, async () => {
  const imp = (rel) => import(pathToFileURL(join(PD_AUTH, rel)).href);
  const [{ makeRpc }, { connectCtx, call }, { generateKey, sha256Hex }, { TRIAL_DAILY_CALLS }] = await Promise.all([
    imp("src/rpc.mjs"),
    imp("test/connect-helpers.mjs"),
    imp("src/keys.mjs"),
    imp("src/constants.mjs"),
  ]);
  const ctx = connectCtx({ TRIAL_MODE: "on" });
  const key = generateKey();
  assert.equal((await call(ctx, "/v1/trial", { install_id: "install-telemetry-0001" }, { key, ip: "198.51.100.7" })).status, 200);
  const keyHash = await sha256Hex(key);
  const setRow = (sql, ...a) => ctx.env.DB.prepare(`UPDATE trial_keys SET ${sql} WHERE key_hash = ?`).bind(...a, keyHash).run();
  const rpc = makeRpc(ctx.env, { now: () => ctx.now });
  const DB = makeDb(readSql("schema.sql"));

  clearVerifyCache();
  assert.equal((await post(env(DB, rpc), key)).status, 200, "an active trial uploads");

  clearVerifyCache();
  await setRow("day = ?, calls_day = ?", new Date(ctx.now).toISOString().slice(0, 10), TRIAL_DAILY_CALLS);
  const daily = await post(env(DB, rpc), key);
  assert.equal(daily.status, 429);
  const d = await daily.json();
  assert.deepEqual([d.error, d.reason], ["pd-key-limited", "trial-daily-limit"]);
  assert.ok(Number.isInteger(d.retryAfterSec) && d.retryAfterSec > 0, JSON.stringify(d));

  clearVerifyCache();
  await setRow("expires_at = ?", ctx.now - 1);
  const ended = await post(env(DB, rpc), key);
  assert.equal(ended.status, 403);
  assert.deepEqual(await ended.json(), { error: "pd-key-refused", reason: "trial-ended" });
});
