// POST /ingest: the explicit reporting-status result, the atomic project_status mint, failing closed
// on a store error, and the per-IP admission limit that runs before pd-auth.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { gzipSync } from "node:zlib";
import { ADMISSION_LIMIT_PER_MIN } from "./ingest-limit.js";
import { clearVerifyCache, senderIdOf } from "./sender.js";
import { PD_TEST_KEY, fakePdAuth, limiters, makeDb, readSql, sqliteAvailable } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const env = (DB, extra = {}) => ({ DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth(), ...limiters(DB), ...extra });
const post = (e, payload, { key = PD_TEST_KEY, ip = "198.51.100.1" } = {}) =>
  worker.fetch(new Request("https://t/ingest", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-encoding": "gzip", "CF-Connecting-IP": ip }, body: gzipSync(Buffer.from(JSON.stringify(payload))) }), e);
const ev = (i) => ({ ts: "2026-12-06T00:00:00.000Z", kind: "mcp", ctx: {}, eventId: `e${i}` });
const batch = (telemetry, extra = {}) => ({ project: "game", projectId: "p-1", version: "1.193.0", sentAt: "2026-12-06T01:00:00Z", telemetry, ...extra });
const count = (DB, table) => DB.raw.prepare(`SELECT count(*) n FROM ${table}`).get().n;
const fresh = () => makeDb(readSql("schema.sql"));
const day = () => new Date().toISOString().slice(0, 10);

test("the response names the status write: saved on create and refresh, skipped with a reason otherwise", { skip }, async () => {
  clearVerifyCache();
  const DB = fresh();
  const e = env(DB);
  assert.deepEqual((await (await post(e, batch([ev(1)]))).json()).reportingStatus, { status: "saved" });
  assert.deepEqual((await (await post(e, batch([], { reporting: "off" }))).json()).reportingStatus, { status: "saved" });
  assert.equal(DB.raw.prepare("SELECT reporting FROM project_status").get().reporting, "off");
  const noId = await (await post(e, batch([ev(2)], { projectId: "" }))).json();
  assert.deepEqual(noId.reportingStatus, { status: "skipped", reason: "no-project-id" });
  const legacy = await (await post(e, batch([], { projectId: "never-seen" }), { key: "ik" })).json();
  assert.deepEqual(legacy.reportingStatus, { status: "skipped", reason: "unknown-project" }, "the legacy key cannot create a row");
  const legacyKnown = await (await post(e, batch([], { reporting: "on" }), { key: "ik", ip: "198.51.100.9" })).json();
  assert.deepEqual(legacyKnown.reportingStatus, { status: "saved" });
});

test("a new status row is created only with a mint reserved in the same batch; existing rows still refresh", { skip }, async () => {
  clearVerifyCache();
  const DB = fresh();
  const e = env(DB, { DAILY_MINTS: "2" });
  const sender = await senderIdOf("salt", "user:u1");
  // Another request already spent today's mints (e.g. one racing this one).
  DB.raw.prepare("INSERT INTO ingest_daily (day, bucket, rows, requests) VALUES (?, ?, 2, 2)").run(day(), `mint:${sender}`);
  const out = await (await post(e, batch([ev(1)], { projectId: "p-new" }))).json();
  assert.deepEqual(out.reportingStatus, { status: "skipped", reason: "mint-limit" });
  assert.equal(out.inserted, 1, "the rows still land");
  assert.equal(count(DB, "project_status"), 0);
  DB.raw.prepare("INSERT INTO project_status (project_id, project, reporting) VALUES ('p-old', 'game', 'on')").run();
  const refresh = await (await post(e, batch([], { projectId: "p-old", reporting: "off" }))).json();
  assert.deepEqual(refresh.reportingStatus, { status: "saved" }, "a known id needs no mint");
  assert.equal(DB.raw.prepare("SELECT rows FROM ingest_daily WHERE bucket = ?").get(`mint:${sender}`).rows, 2, "and is charged none");
  DB.raw.prepare("UPDATE ingest_daily SET rows = 1 WHERE bucket = ?").run(`mint:${sender}`);
  assert.deepEqual((await (await post(e, batch([], { projectId: "p-new" }))).json()).reportingStatus, { status: "saved" });
  assert.equal(DB.raw.prepare("SELECT rows FROM ingest_daily WHERE bucket = ?").get(`mint:${sender}`).rows, 2, "the create charged one mint");
});

test("a project_status store error fails closed: 503, nothing stored, nothing minted", { skip }, async () => {
  clearVerifyCache();
  const DB = fresh();
  DB.raw.exec("DROP TABLE project_status");
  const res = await post(env(DB), batch([ev(1)]));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: "store-unavailable" });
  assert.equal(count(DB, "events"), 0);
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM ingest_daily WHERE bucket LIKE 'mint:%'").get().n, 0);
});

test("the IP admission limit runs before pd-auth and counts failed credentials", { skip }, async (t) => {
  clearVerifyCache();
  const DB = fresh();
  const e = env(DB, { PD_AUTH: fakePdAuth({ ok: false, reason: "unknown" }) });
  t.after(() => mock.restoreAll());
  mock.method(Date, "now", () => Date.UTC(2026, 11, 6, 12, 0, 30));
  const key = (i) => `pdk_${String(i).padStart(43, "x")}`;
  for (let i = 0; i < ADMISSION_LIMIT_PER_MIN; i++) assert.equal((await post(e, batch([]), { key: key(i), ip: "203.0.113.7" })).status, 401);
  const over = await post(e, batch([]), { key: key(999), ip: "203.0.113.7" });
  assert.equal(over.status, 429);
  assert.deepEqual(await over.json(), { error: "rate-limited" });
  assert.equal(e.PD_AUTH.calls.length, ADMISSION_LIMIT_PER_MIN, "the refused request never reached pd-auth");
  assert.equal((await post(e, batch([]), { key: key(1000), ip: "203.0.113.8" })).status, 401, "another IP has its own allowance");
  const legacy = await post(env(DB), batch([]), { key: "ik", ip: "203.0.113.7" });
  assert.equal(legacy.status, 429, "the legacy key is admitted by the same limit");
});

test("a refused key is cached: repeating it does not reach pd-auth again within a minute", { skip }, async () => {
  clearVerifyCache();
  const e = env(fresh(), { PD_AUTH: fakePdAuth({ ok: false, reason: "unknown" }) });
  for (let i = 0; i < 3; i++) assert.equal((await post(e, batch([]))).status, 401);
  assert.equal(e.PD_AUTH.calls.length, 1);
});
