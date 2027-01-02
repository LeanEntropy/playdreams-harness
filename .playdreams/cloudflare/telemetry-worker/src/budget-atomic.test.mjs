// A refused request writes NO row: every applicable cap is checked and charged in one conditional
// statement (src/budget.js). Asserted on physical changes — each run()'s meta.changes and SQLite's
// total_changes() — at every budget stage of /ingest (sender, legacy, global) and /capability
// (capability, global).
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { chargeCapability, chargeWrites, dayOf } from "./budget.js";
import { clearVerifyCache } from "./sender.js";
import { PD_TEST_KEY, fakePdAuth, limiters, makeDb, readSql, sqliteAvailable } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";
import { capabilityCostOf, writeCostOf } from "./write-cost.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const NOW = Date.UTC(2026, 11, 6, 12);
const DAY = dayOf(NOW);
const S = "0123456789abcdef0123456789abcdef";

// Records meta.changes of every run() and batch() statement that reaches the database.
function spied(DB) {
  const changes = [];
  const wrap = (st) => ({ ...st, bind: (...a) => wrap(st.bind(...a)), run: async () => { const r = await st.run(); changes.push(r.meta.changes); return r; } });
  const db = { ...DB, prepare: (sql) => wrap(DB.prepare(sql)), batch: async (s) => { const out = await DB.batch(s); for (const r of out) changes.push(r.meta.changes); return out; } };
  return { db, changes };
}
const total = (DB) => DB.raw.prepare("SELECT total_changes() n").get().n;
const rowsOf = (DB) => DB.raw.prepare("SELECT bucket, rows, requests FROM ingest_daily ORDER BY bucket").all().map((r) => ({ ...r }));
const seed = (DB, bucket, rows) => DB.raw.prepare("INSERT INTO ingest_daily (day, bucket, rows, requests) VALUES (?, ?, ?, 1)").run(DAY, bucket, rows);

async function assertNoWrites(DB, fn) {
  const { db, changes } = spied(DB);
  const before = { total: total(DB), rows: rowsOf(DB) };
  const out = await fn(db);
  assert.deepEqual(changes.filter((n) => n !== 0), [], "every statement changed 0 rows");
  assert.equal(total(DB) - before.total, 0, "total_changes() did not move");
  assert.deepEqual(rowsOf(DB), before.rows);
  return out;
}

test("chargeWrites: a refusal at the sender, legacy or global stage changes no row", { skip }, async () => {
  const caps = { DAILY_SENDER_WRITES: "100", DAILY_LEGACY_WRITES: "100", DAILY_GLOBAL_WRITES: "100" };
  for (const [scope, full, legacy] of [["sender", S, false], ["legacy", "*legacy", true], ["global", "*global", false], ["global", "*global", true]]) {
    const DB = makeDb(readSql("schema.sql"));
    seed(DB, full, 95); // every earlier stage has room; this one does not
    const r = await assertNoWrites(DB, (db) => chargeWrites({ DB: db, ...caps }, { sender: S, legacy }, 10, NOW));
    assert.deepEqual(r, { scope, tooBig: false }, `${scope} (legacy ${legacy})`);
  }
});

test("chargeCapability: a refusal at the capability or global stage changes no row", { skip }, async () => {
  for (const [scope, full] of [["capability", "*capability"], ["global", "*global"]]) {
    const DB = makeDb(readSql("schema.sql"));
    seed(DB, full, 95);
    const r = await assertNoWrites(DB, (db) => chargeCapability({ DB: db, DAILY_CAPABILITY_WRITES: "100", DAILY_GLOBAL_WRITES: "100" }, 10, NOW));
    assert.deepEqual(r, { scope, tooBig: false });
  }
});

test("a request alone over any cap is tooBig before the database is touched", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const r = await assertNoWrites(DB, (db) => chargeWrites({ DB: db, DAILY_GLOBAL_WRITES: "5" }, { sender: S, legacy: false }, 10, NOW));
  assert.deepEqual(r, { scope: "global", tooBig: true });
});

test("an admitted charge fills every bucket to exactly its cap, all in one statement", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const { db, changes } = spied(DB);
  const env = { DB: db, DAILY_SENDER_WRITES: "10", DAILY_LEGACY_WRITES: "10", DAILY_GLOBAL_WRITES: "10" };
  assert.equal(await chargeWrites(env, { sender: S, legacy: true }, 10, NOW), null);
  assert.deepEqual(changes, [3], "one statement, three rows");
  assert.deepEqual(rowsOf(DB).map((r) => [r.bucket, r.rows, r.requests]), [["*global", 10, 1], ["*legacy", 10, 1], [S, 10, 1]]);
  assert.deepEqual(await assertNoWrites(DB, (d) => chargeWrites({ ...env, DB: d }, { sender: S, legacy: true }, 1, NOW)), { scope: "sender", tooBig: false });
});

test("a D1 error refuses (fail closed) and writes nothing", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const broken = { ...DB, prepare: () => ({ bind: () => ({ run: async () => { throw new Error("d1 down"); } }) }) };
  assert.deepEqual(await chargeWrites({ DB: broken }, { sender: S, legacy: false }, 10, NOW), { scope: "sender", tooBig: false });
  assert.deepEqual(rowsOf(DB), []);
});

// ── through the Worker: the whole refused request writes nothing ──
const env = (DB, extra = {}) => ({ DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth(), ...limiters(DB), ...extra });
const gz = (p) => gzipSync(Buffer.from(JSON.stringify(p)));
const ingest = (e, p, key = PD_TEST_KEY, ip = "198.51.100.1") =>
  worker.fetch(new Request("https://t/ingest", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-encoding": "gzip", "CF-Connecting-IP": ip }, body: gz(p) }), e);
const capability = (e, p, ip) => worker.fetch(new Request("https://t/capability", { method: "POST", headers: { "content-encoding": "gzip", "CF-Connecting-IP": ip }, body: gz(p) }), e);
const ev = (i) => ({ ts: "2026-12-06T00:00:00.000Z", kind: "mcp", ctx: { engine: "godot" }, eventId: `e${i}` });
const body = (i) => ({ project: "game", projectId: "p-1", version: "1.193.0", telemetry: [ev(i)] });
const capRow = (n) => ({ ts: "2026-11-21T15:42:07.123Z", category: "capability", severity: "info", observation: `[sprites] cap ${n}`, suggestion: `x [cap r=0123456789abcdef v=1 i=${n} files=2 added=1 size=S engine=godot]`, fingerprint: `fp-cap-${n}`, eventId: `ev-cap-${n}` });
const anon = (n) => ({ project: "", projectId: "", version: "1.200.0", insights: [capRow(n)], telemetry: [], costs: [], runs: [], decisions: [], replies: [] });

test("POST /ingest refused at each stage (sender, legacy, global) changes no row", { skip }, async () => {
  const c = writeCostOf(body(1));
  const cases = [
    ["sender", { DAILY_SENDER_WRITES: String(c) }, PD_TEST_KEY],
    ["legacy", { DAILY_LEGACY_WRITES: String(c) }, "ik"],
    ["global", { DAILY_GLOBAL_WRITES: String(c) }, PD_TEST_KEY],
  ];
  for (const [scope, caps, key] of cases) {
    clearVerifyCache();
    const DB = makeDb(readSql("schema.sql"));
    const e = env(DB, caps);
    assert.equal((await ingest(e, body(1), key, "198.51.100.1")).status, 200);
    // a different IP, so the legacy key maps to another sender: only the shared pool is full
    const ip = scope === "sender" ? "198.51.100.1" : "198.51.100.2";
    const res = await assertNoWrites(DB, (db) => ingest({ ...e, DB: db }, body(2), key, ip));
    assert.equal(res.status, 429, scope);
    assert.deepEqual(await res.json(), { error: "daily-budget", scope });
  }
});

test("POST /capability refused at the capability or global stage changes no row", { skip }, async () => {
  const c = capabilityCostOf(1);
  for (const [scope, caps] of [["capability", { DAILY_CAPABILITY_WRITES: String(c) }], ["global", { DAILY_GLOBAL_WRITES: String(c) }]]) {
    const DB = makeDb(readSql("schema.sql"));
    const e = env(DB, caps);
    assert.equal((await capability(e, anon(1), "10.0.2.1")).status, 200);
    const res = await assertNoWrites(DB, (db) => capability({ ...e, DB: db }, anon(2), "10.0.2.2"));
    assert.equal(res.status, 429, scope);
    assert.deepEqual(await res.json(), { error: "daily-budget", scope });
  }
});
