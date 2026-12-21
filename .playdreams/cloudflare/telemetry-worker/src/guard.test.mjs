// Flood hardening on POST /ingest: size and row limits, field clipping, PD-key auth over pd-auth,
// the legacy switch, daily budgets, the blocklist, project_status minting and retention.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mock, test } from "node:test";
import { gzipSync } from "node:zlib";
import { DATA_MAX_BYTES, FIELD_MAX, MAX_ROWS, MAX_WIRE_BYTES } from "./body-limit.js";
import { RETENTION_DAYS } from "./budget.js";
import { clearVerifyCache } from "./sender.js";
import { REQUEST_OVERHEAD, WRITE_COST, writeCostOf } from "./write-cost.js";
import { LEGACY_SCHEMA, PD_TEST_KEY, fakePdAuth, limiters, makeBareDb, makeDb, readSql, sqliteAvailable } from "./worker-d1-shim.test-helper.mjs";
import worker, { RETENTION_CRON } from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const env = (DB, extra = {}) => ({ DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth(), ...limiters(DB), ...extra });
const req = (payload, { key = PD_TEST_KEY, ip = "198.51.100.1", raw, headers = {} } = {}) =>
  new Request("https://t/ingest", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-encoding": "gzip", "CF-Connecting-IP": ip, ...headers },
    body: raw ?? gzipSync(Buffer.from(JSON.stringify(payload))),
  });
const post = (e, payload, o) => worker.fetch(req(payload, o), e);
const owner = (e, path, body) =>
  worker.fetch(new Request(`https://t${path}`, { method: body ? "POST" : "GET", headers: { authorization: "Bearer rk" }, body: body && JSON.stringify(body) }), e);
const count = (DB, table) => DB.raw.prepare(`SELECT count(*) n FROM ${table}`).get().n;
const ev = (i, extra = {}) => ({ ts: "2026-12-06T00:00:00.000Z", kind: "mcp", ctx: { engine: "godot" }, eventId: `e${i}`, ...extra });
const batch = (telemetry, extra = {}) => ({ project: "game", projectId: "p-1", version: "1.193.0", telemetry, ...extra });
const buckets = (DB) => DB.raw.prepare("SELECT bucket, rows FROM ingest_daily ORDER BY bucket").all().map((r) => ({ ...r }));

test("a declared Content-Length over the wire cap is refused before the body is read", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const res = await post(env(DB), null, { raw: "{}", headers: { "content-length": String(MAX_WIRE_BYTES + 1) } });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "body-too-large" });
});

test("a gzip bomb stops at the decompressed cap with 413; bad gzip and bad JSON are 400", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const bomb = gzipSync(Buffer.alloc(9 * 1024 * 1024, 0x20)); // ~9 KB on the wire, 9 MB inflated
  assert.ok(bomb.length < MAX_WIRE_BYTES);
  assert.equal((await post(env(DB), null, { raw: bomb })).status, 413);
  assert.equal((await post(env(DB), null, { raw: "not gzip" })).status, 400);
  assert.equal((await post(env(DB), null, { raw: gzipSync(Buffer.from("{nope")) })).status, 400);
  assert.equal(count(DB, "events"), 0);
});

test("more than MAX_ROWS rows across all arrays is 413 and stores nothing; a non-array is 400", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const half = Math.ceil((MAX_ROWS + 1) / 2);
  const big = batch(Array.from({ length: half }, (_, i) => ev(i)), { costs: Array.from({ length: MAX_ROWS + 1 - half }, (_, i) => ({ ts: "t", eventId: `c${i}` })) });
  const res = await post(env(DB), big);
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "too-many-rows" });
  assert.equal(count(DB, "events") + count(DB, "aux"), 0);
  assert.deepEqual(buckets(DB), [], "a refused request charges no budget");
  assert.equal((await post(env(DB), batch("x"))).status, 400);
});

test("long strings are cut to their cap and an oversized data blob becomes a stub (truncate, never reject)", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const long = "x".repeat(FIELD_MAX.observation + 50);
  const out = await (await post(env(DB), batch([ev(1, { kind: "k".repeat(500), blob: "y".repeat(DATA_MAX_BYTES) })], { project: "g".repeat(1000), insights: [{ ts: "t", category: "gotcha", observation: long, suggestion: long, fingerprint: "f", eventId: "i1" }] }))).json();
  assert.equal(out.inserted, 2);
  assert.equal(out.clipped, 5);
  const e = DB.raw.prepare("SELECT project, kind, data FROM events").get();
  assert.equal(e.project.length, FIELD_MAX.project);
  assert.equal(e.kind.length, FIELD_MAX.kind);
  assert.ok(JSON.parse(e.data)._truncated > DATA_MAX_BYTES);
  const i = DB.raw.prepare("SELECT observation, suggestion FROM insights").get();
  assert.equal(i.observation.length, FIELD_MAX.observation);
  assert.equal(i.suggestion.length, FIELD_MAX.suggestion);
});

test("a PD key is verified as SHA-256(key) for service telemetry with tool null (no quota charge)", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  assert.equal((await post(e, batch([ev(1)]))).status, 200);
  assert.deepEqual(e.PD_AUTH.calls, [[createHash("sha256").update(PD_TEST_KEY).digest("hex"), "telemetry", null, null]]);
  const [sender] = buckets(DB).filter((b) => !b.bucket.startsWith("*") && !b.bucket.startsWith("mint:"));
  assert.match(sender.bucket, /^[0-9a-f]{32}$/, "the sender id is an HMAC, never the key or the login");
  assert.ok(!DB.raw.prepare("SELECT data FROM events").get().data.includes(sender.bucket), "rows carry no sender id");
});

test("pd-auth refusals map to 401/403/503; scope-forbidden passes only while TELEMETRY_SCOPE is exactly lenient", { skip }, async () => {
  const forbidden = { ok: false, reason: "scope-forbidden" };
  const cases = [
    [{ ok: false, reason: "unknown" }, {}, 401],
    [{ ok: false, reason: "rotated" }, {}, 401],
    [{ ok: false, reason: "revoked" }, {}, 403],
    [{ ok: false, reason: "suspended" }, {}, 403],
    [forbidden, {}, 403], // omitted: enforced
    [forbidden, { TELEMETRY_SCOPE: "" }, 403],
    [forbidden, { TELEMETRY_SCOPE: "Lenient" }, 403], // malformed: enforced
    [forbidden, { TELEMETRY_SCOPE: "lenient " }, 403],
    [forbidden, { TELEMETRY_SCOPE: "off" }, 403],
    [forbidden, { TELEMETRY_SCOPE: "required" }, 403],
    [forbidden, { TELEMETRY_SCOPE: "lenient" }, 200],
    [{ ok: false, reason: "unavailable" }, {}, 503],
    [() => Promise.reject(new Error("binding down")), {}, 503],
  ];
  for (const [answer, extra, status] of cases) {
    clearVerifyCache();
    const DB = makeDb(readSql("schema.sql"));
    assert.equal((await post(env(DB, { PD_AUTH: fakePdAuth(answer), ...extra }), batch([ev(1)]))).status, status, JSON.stringify([answer, extra]));
  }
  const DB = makeDb(readSql("schema.sql"));
  assert.equal((await post(env(DB, { PD_AUTH: undefined }), batch([]))).status, 503);
  assert.equal((await post(env(DB), batch([]), { key: "not-a-key" })).status, 401);
  assert.equal((await post(env(DB, { SENDER_SALT: undefined }), batch([]))).status, 503);
});

test("the legacy key works only while LEGACY_INGEST is on; off answers 410 legacy-ingest-off", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  assert.equal((await post(env(DB), batch([ev(1)]), { key: "ik" })).status, 200);
  const off = await post(env(DB, { LEGACY_INGEST: "off" }), batch([ev(2)]), { key: "ik" });
  assert.equal(off.status, 410);
  assert.deepEqual(await off.json(), { error: "legacy-ingest-off" });
  clearVerifyCache();
  assert.equal((await post(env(DB, { LEGACY_INGEST: "off" }), batch([ev(3)]))).status, 200, "PD keys are unaffected");
});

test("daily write budgets: the sender cap, the legacy pool and the global ceiling refuse with 429 and charge nothing", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  const c = writeCostOf(batch([ev(1), ev(2)])); // two events + a status row + the request overhead
  assert.equal(c, REQUEST_OVERHEAD + 2 * WRITE_COST.events + WRITE_COST.project_status);
  const e = env(DB, { DAILY_SENDER_WRITES: String(c + 5), DAILY_GLOBAL_WRITES: String(2 * c + 5), DAILY_LEGACY_WRITES: String(c + 5) });
  assert.equal((await post(e, batch([ev(1), ev(2)]))).status, 200);
  const over = await post(e, batch([ev(3), ev(4)]));
  assert.equal(over.status, 429);
  assert.deepEqual(await over.json(), { error: "daily-budget", scope: "sender" });
  assert.equal((await post(e, batch([ev(5), ev(6)]), { key: "ik", ip: "198.51.100.2" })).status, 200);
  const legacy = await post(e, batch([ev(8), ev(9)]), { key: "ik", ip: "198.51.100.3" });
  assert.deepEqual(await legacy.json(), { error: "daily-budget", scope: "legacy" });
  const pools = Object.fromEntries(buckets(DB).filter((b) => b.bucket.startsWith("*")).map((b) => [b.bucket, b.rows]));
  assert.deepEqual(pools, { "*global": 2 * c, "*legacy": c }, "refused requests charged no pool");
  const e2 = env(DB, { DAILY_SENDER_WRITES: String(100 * c), DAILY_GLOBAL_WRITES: String(2 * c + 5) });
  assert.deepEqual(await (await post(e2, batch([ev(10), ev(11)]))).json(), { error: "daily-budget", scope: "global" });
});

test("status-only requests are charged too; a request alone over a cap is 413 request-over-budget", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  const ping = writeCostOf(batch([]));
  assert.equal(ping, REQUEST_OVERHEAD + WRITE_COST.project_status);
  const e = env(DB, { DAILY_SENDER_WRITES: String(2 * ping) });
  assert.equal((await post(e, batch([]))).status, 200);
  assert.equal((await post(e, batch([]))).status, 200);
  assert.deepEqual(await (await post(e, batch([]))).json(), { error: "daily-budget", scope: "sender" });
  const small = env(makeDb(readSql("schema.sql")), { DAILY_SENDER_WRITES: String(writeCostOf(batch([ev(1)])) - 1) });
  const big = await post(small, batch([ev(1)]));
  assert.equal(big.status, 413, "it can never fit, so the client must split it");
  assert.deepEqual(await big.json(), { error: "request-over-budget", scope: "sender" });
});

test("an unmigrated budget table fails closed", { skip }, async () => {
  clearVerifyCache();
  const DB = makeBareDb(LEGACY_SCHEMA, readSql("migrations/004-event-identity.sql"), readSql("migrations/008-ingest-limits.sql"));
  assert.equal((await post(env(DB), batch([ev(1)]))).status, 503);
  assert.equal(count(DB, "events"), 0);
});

test("the owner blocks a sender (403 on ingest), lists top senders, and unblocks; the ingest key never manages", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  await post(e, batch([ev(1), ev(2)]));
  const top = await (await owner(e, "/senders")).json();
  assert.equal(top.top.length, 1);
  const { sender } = top.top[0];
  const c = writeCostOf(batch([ev(1), ev(2)]));
  assert.deepEqual([top.top[0].rows, top.top[0].blocked, top.global.rows, top.legacyIngest], [c, false, c, true], "rows hold estimated writes");
  assert.equal((await owner(e, "/senders/block", { sender, reason: "flood" })).status, 200);
  const blocked = await post(e, batch([ev(3)]));
  assert.equal(blocked.status, 403);
  assert.deepEqual(await blocked.json(), { error: "sender-blocked" });
  assert.equal((await (await owner(e, "/senders")).json()).blocked[0].reason, "flood");
  assert.equal((await owner(e, "/senders/unblock", { sender })).status, 200);
  assert.equal((await post(e, batch([ev(3)]))).status, 200);
  assert.equal((await owner(e, "/senders/block", { sender: "nope" })).status, 400);
  const asIngest = await worker.fetch(new Request("https://t/senders", { headers: { authorization: "Bearer ik" } }), e);
  assert.equal(asIngest.status, 401);
});

test("required scope: pd-auth's scope-forbidden with a userId is a 403, stores nothing, echoes no id", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  const answer = { ok: false, reason: "scope-forbidden", status: 403, fix: "x", userId: "u42" };
  const e = env(DB, { TELEMETRY_SCOPE: "required", PD_AUTH: fakePdAuth(answer) });
  const res = await post(e, batch([ev(1)]));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "pd-key-refused", reason: "scope-forbidden" });
  assert.equal(count(DB, "events"), 0);
  assert.deepEqual(buckets(DB), [], "a refused key draws on no budget");
  clearVerifyCache();
  const lenient = env(makeDb(readSql("schema.sql")), { TELEMETRY_SCOPE: "lenient", PD_AUTH: fakePdAuth(answer) });
  assert.equal((await post(lenient, batch([ev(1)]))).status, 200);
  clearVerifyCache();
  const okUser = env(makeDb(readSql("schema.sql")), { PD_AUTH: fakePdAuth({ ok: true, userId: "u42" }) });
  assert.equal((await post(okUser, batch([ev(1)]))).status, 200);
  const senderOf = (x) => buckets(x.DB).find((b) => /^[0-9a-f]{32}$/.test(b.bucket)).bucket;
  assert.equal(senderOf(lenient), senderOf(okUser), "lenient keys the sender on the refusal's userId");
});

test("two keys of one user share one sender: one daily budget and one block", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  const KEY2 = `pdk_${"C".repeat(43)}`;
  const e = env(DB, { DAILY_SENDER_WRITES: String(writeCostOf(batch([ev(1), ev(2)])) + 5), PD_AUTH: fakePdAuth({ ok: true, userId: "u42", login: "x", scopes: ["telemetry"] }) });
  assert.equal((await post(e, batch([ev(1), ev(2)]))).status, 200);
  const second = await post(e, batch([ev(3), ev(4)]), { key: KEY2 });
  assert.deepEqual(await second.json(), { error: "daily-budget", scope: "sender" }, "the second key draws on the same budget");
  const top = await (await owner(e, "/senders")).json();
  assert.equal(top.top.length, 1);
  await owner(e, "/senders/block", { sender: top.top[0].sender, reason: "flood" });
  assert.equal((await post(e, batch([]))).status, 403);
  assert.equal((await post(e, batch([]), { key: KEY2 })).status, 403, "blocking the user blocks every key");
});

test("project_status: legacy senders only refresh existing rows; a PD-key sender mints at most DAILY_MINTS a day", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB, { DAILY_MINTS: "2" });
  await post(e, batch([], { projectId: "forged" }), { key: "ik" });
  assert.equal(count(DB, "project_status"), 0, "the legacy key cannot mint");
  for (const id of ["p-a", "p-b", "p-c"]) await post(e, batch([], { projectId: id }));
  assert.deepEqual(DB.raw.prepare("SELECT project_id FROM project_status ORDER BY project_id").all().map((r) => r.project_id), ["p-a", "p-b"]);
  await post(e, batch([], { projectId: "p-a", reporting: "off", sentAt: "2026-12-06T05:00:00Z" }), { key: "ik" });
  assert.equal(DB.raw.prepare("SELECT reporting FROM project_status WHERE project_id='p-a'").get().reporting, "off", "an existing row still refreshes");
  await post(e, batch([], { projectId: "p-b" }));
  assert.equal(count(DB, "project_status"), 2, "a known id costs no mint");
});

test("the daily cron prunes events/aux past retention and old counters, keeping insights; any other cron does not", { skip }, async (t) => {
  const DB = makeDb(readSql("schema.sql"));
  const now = Date.UTC(2026, 11, 6, 3, 17);
  const at = (days) => new Date(now - days * 86_400_000).toISOString().replace("T", " ").slice(0, 19);
  for (const d of [RETENTION_DAYS + 1, 10]) {
    DB.raw.prepare("INSERT INTO events (project, ts, kind, data, ingested) VALUES ('p','t','mcp','{}',?)").run(at(d));
    DB.raw.prepare("INSERT INTO aux (project, source, ts, data, ingested) VALUES ('p','cost','t','{}',?)").run(at(d));
    DB.raw.prepare("INSERT INTO insights (project, ts, category, observation, ingested) VALUES ('p','t','c','o',?)").run(at(d));
  }
  DB.raw.prepare("INSERT INTO ingest_daily (day, bucket, rows, requests) VALUES ('2026-11-01','*global',1,1), ('2026-12-05','*global',1,1)").run();
  t.after(() => mock.restoreAll());
  mock.method(Date, "now", () => now);
  await worker.scheduled({ cron: "*/15 * * * *" }, env(DB));
  assert.equal(count(DB, "events"), 2);
  await worker.scheduled({ cron: RETENTION_CRON }, env(DB));
  assert.deepEqual([count(DB, "events"), count(DB, "aux"), count(DB, "insights"), count(DB, "ingest_daily")], [1, 1, 2, 1]);
});
