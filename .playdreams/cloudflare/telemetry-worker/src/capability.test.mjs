import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { LEGACY_SCHEMA, MIGRATION_009, MIGRATION_013, MIGRATION_016, makeDb, readSql, sqliteAvailable, PD_TEST_KEY, fakePdAuth, limiters } from "./worker-d1-shim.test-helper.mjs";
import { CAPABILITY_LIMIT_PER_MIN, CAPABILITY_MAX_ROWS, CAPABILITY_MAX_WIRE } from "./capability.js";
import worker from "./worker.js";
import { capabilityCostOf } from "./write-cost.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const env = (DB) => ({ DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth(), ...limiters(DB) });
const post = async (e, payload) =>
  (await worker.fetch(new Request("https://t/ingest", { method: "POST", headers: { authorization: `Bearer ${PD_TEST_KEY}`, "content-encoding": "gzip" }, body: gzipSync(Buffer.from(JSON.stringify(payload))) }), e)).json();
const report = async (e) => (await worker.fetch(new Request("https://t/report", { headers: { authorization: "Bearer rk" } }), e)).json();
const empty = { telemetry: [], costs: [], runs: [], decisions: [], replies: [] };
const capRow = (n, extra = {}) => ({ ts: "2026-11-21T15:42:07.123Z", category: "capability", severity: "info", observation: `[sprites] Rig-based skeletal animation ${n}`, suggestion: `Bakes sheets. [cap r=0123456789abcdef v=1 i=${n} files=2 added=1 size=S engine=godot]`, fingerprint: `fp-cap-${n}`, eventId: `ev-cap-${n}`, ...extra });
const anon = (insights) => ({ project: "", projectId: "", version: "1.200.0", sentAt: "2026-11-21T00:00:00.000Z", insights, ...empty });
const identified = (insights) => ({ project: "game", projectId: "p-1", version: "1.200.0", sentAt: "2026-11-21T15:00:00.000Z", insights, ...empty });
const gotcha = (n) => ({ ts: "2026-11-21T15:00:00.000Z", category: "gotcha", observation: `o${n}`, fingerprint: `fp-g-${n}`, eventId: `ev-g-${n}` });
const fresh = () => makeDb(readSql("schema.sql"));

test("capability rows live in their own WITHOUT ROWID table, never in insights", { skip }, async () => {
  const DB = fresh();
  const e = env(DB);
  await post(e, identified([gotcha(1)]));
  await post(e, anon([capRow(1)]));
  await post(e, identified([gotcha(2)]));
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM insights WHERE category='capability'").get().n, 0);
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM capability_reports").get().n, 1);
  const ddl = DB.raw.prepare("SELECT sql FROM sqlite_master WHERE name='capability_reports'").get().sql;
  assert.match(ddl, /WITHOUT ROWID/);
  assert.throws(() => DB.raw.prepare("SELECT rowid FROM capability_reports").all(), /rowid/);
  const cols = DB.raw.prepare("SELECT name FROM pragma_table_info('capability_reports')").all().map((c) => c.name);
  assert.ok(!cols.includes("project") && !cols.includes("project_id"), cols.join(","));
  // the gotcha ids stay adjacent: nothing was inserted between them in `insights`
  const ids = DB.raw.prepare("SELECT id FROM insights ORDER BY id").all().map((r) => r.id);
  assert.equal(ids[1] - ids[0], 1);
});

test("a capability row stores the UTC day as ts and ingested; a gotcha keeps the request time", { skip }, async () => {
  const DB = fresh();
  const e = env(DB);
  const day = new Date().toISOString().slice(0, 10);
  await post(e, anon([capRow(1)]));
  await post(e, identified([gotcha(1)]));
  const c = { ...DB.raw.prepare("SELECT ts, ingested FROM capability_reports").get() };
  assert.deepEqual(c, { ts: "2026-11-21T00:00:00.000Z", ingested: `${day} 00:00:00` });
  const g = DB.raw.prepare("SELECT ingested FROM insights").get().ingested;
  assert.ok(Math.abs(Date.parse(`${g.replace(" ", "T")}Z`) - Date.now()) < 120_000, g);
});

test("a capability row in a batch naming a project or project id is rejected, never stored", { skip }, async () => {
  const DB = fresh();
  const e = env(DB);
  const r1 = await post(e, identified([capRow(1), gotcha(1)]));
  const r2 = await post(e, { ...anon([capRow(2)]), project: "game" });
  const r3 = await post(e, { ...anon([capRow(3)]), projectId: "p-9" });
  const r4 = await post(e, anon([capRow(4, { eventId: undefined })]));
  assert.deepEqual([r1, r2, r3, r4].map((r) => r.capabilityRejected), [1, 1, 1, 1]);
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM capability_reports").get().n, 0);
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM insights").get().n, 1, "the identified gotcha still lands");
});

test("no project_status row for an anonymous request; a re-sent capability row is stored once", { skip }, async () => {
  const DB = fresh();
  const e = env(DB);
  assert.equal((await post(e, anon([capRow(1)]))).inserted, 1);
  assert.equal((await post(e, anon([capRow(1)]))).inserted, 0);
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM capability_reports").get().n, 1);
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM project_status").get().n, 0);
});

test("/report lists capability rows with project '' in insightRows and the tally; archiving hides them", { skip }, async () => {
  const DB = fresh();
  const e = env(DB);
  await post(e, identified([gotcha(1)]));
  await post(e, anon([capRow(1), capRow(2)]));
  const r = await report(e);
  const caps = r.insightRows.filter((x) => x.category === "capability");
  assert.equal(caps.length, 2);
  for (const x of caps) {
    assert.equal(x.project, "");
    assert.ok(!("id" in x) && !("event_id" in x) && !("ingested" in x));
  }
  assert.equal(r.insights.find((t) => t.category === "capability").n, 2);
  DB.raw.prepare("INSERT INTO processed_insights (fingerprint, harvest) VALUES ('fp-cap-1', 'h')").run();
  const after = await report(e);
  assert.deepEqual(after.insightRows.filter((x) => x.category === "capability").map((x) => x.fingerprint), ["fp-cap-2"]);
});

test("before migration 010 the report still works and only the capability request fails", { skip }, async () => {
  const DB = makeDb(LEGACY_SCHEMA, readSql("migrations/004-event-identity.sql"), readSql(MIGRATION_009), readSql(MIGRATION_013), readSql(MIGRATION_016));
  const e = env(DB);
  assert.equal((await post(e, identified([gotcha(1)]))).ok, true);
  assert.ok((await report(e)).insightRows.length >= 1);
  const DB2 = makeDb(LEGACY_SCHEMA, readSql("migrations/004-event-identity.sql"), readSql(MIGRATION_009), readSql("migrations/010-capability-reports.sql"));
  assert.equal((await post(env(DB2), anon([capRow(1)]))).inserted, 1, "010 applies to the live shape");
});

// POST /capability: no credential at all, so a report never meets the PD key, the pd-auth user or a sender id.
const capPost = (e, payload, { ip = "198.51.100.1", raw, headers = {} } = {}) =>
  worker.fetch(new Request("https://t/capability", { method: "POST", headers: { "content-encoding": "gzip", "CF-Connecting-IP": ip, ...headers }, body: raw ?? gzipSync(Buffer.from(JSON.stringify(payload))) }), e);
const buckets = (DB) => DB.raw.prepare("SELECT bucket, rows FROM ingest_daily ORDER BY bucket").all().map((r) => ({ ...r }));

test("POST /capability stores anonymous rows with no credential, no pd-auth call and no sender bucket", { skip }, async () => {
  const DB = fresh();
  const e = env(DB);
  const res = await capPost(e, anon([capRow(1), capRow(2)]));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).inserted, 2);
  assert.equal(e.PD_AUTH.calls.length, 0);
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM capability_reports").get().n, 2);
  assert.deepEqual(buckets(DB), [{ bucket: "*capability", rows: capabilityCostOf(2) }, { bucket: "*global", rows: capabilityCostOf(2) }]);
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM project_status").get().n, 0);
});

test("POST /capability refuses identified, mixed, oversized and too-frequent requests", { skip }, async () => {
  const DB = fresh();
  const e = env(DB);
  const status = async (payload, o) => (await capPost(e, payload, o)).status;
  assert.equal(await status(identified([capRow(1)]), { ip: "10.0.0.1" }), 400, "names a project");
  assert.equal(await status(anon([capRow(1), gotcha(1)]), { ip: "10.0.0.2" }), 400, "a non-capability row");
  assert.equal(await status({ ...anon([capRow(1)]), telemetry: [{ ts: "t", kind: "mcp" }] }, { ip: "10.0.0.3" }), 400, "another stream");
  const many = Array.from({ length: CAPABILITY_MAX_ROWS + 1 }, (_, i) => capRow(i));
  assert.equal(await status(anon(many), { ip: "10.0.0.4" }), 413);
  assert.equal(await status(null, { ip: "10.0.0.5", raw: Buffer.alloc(CAPABILITY_MAX_WIRE + 1), headers: { "content-encoding": "identity" } }), 413);
  assert.equal(await status(anon([]), { ip: "10.0.0.6" }), 400, "no rows");
  for (let i = 0; i < CAPABILITY_LIMIT_PER_MIN; i++) await capPost(e, anon([capRow(i)]), { ip: "10.0.0.7" });
  assert.equal(await status(anon([capRow(9)]), { ip: "10.0.0.7" }), 429, "per-IP limit");
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM capability_reports").get().n, CAPABILITY_LIMIT_PER_MIN);
});

test("POST /capability draws on its own pool inside the global ceiling", { skip }, async () => {
  const DB = fresh();
  const e = { ...env(DB), DAILY_CAPABILITY_WRITES: String(capabilityCostOf(1)) };
  assert.equal((await capPost(e, anon([capRow(1)]), { ip: "10.0.1.1" })).status, 200);
  const over = await capPost(e, anon([capRow(2)]), { ip: "10.0.1.2" });
  assert.equal(over.status, 429);
  assert.deepEqual(await over.json(), { error: "daily-budget", scope: "capability" });
  const g = { ...env(fresh()), DAILY_GLOBAL_WRITES: String(capabilityCostOf(1) - 1) };
  assert.equal((await capPost(g, anon([capRow(1)]))).status, 413, "over the global cap alone");
});
