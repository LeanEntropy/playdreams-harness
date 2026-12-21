// /report?from=&to= (inclusive UTC days): every events/aux/insights slice is scoped to the range.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { rangeCond, rangedRepaired } from "./range.js";
import { repaired } from "./repair.js";
import { PD_TEST_KEY, fakePdAuth, limiters, makeDb, readSql, sqliteAvailable } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const env = (DB) => ({ DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth(), ...limiters(DB) });
const post = (e, payload) =>
  worker.fetch(new Request("https://t/ingest", { method: "POST", headers: { authorization: `Bearer ${PD_TEST_KEY}`, "content-encoding": "gzip" }, body: gzipSync(Buffer.from(JSON.stringify(payload))) }), e);
const get = (e, qs = "") => worker.fetch(new Request(`https://t/report${qs}`, { headers: { authorization: "Bearer rk" } }), e);
const ev = (id, ts, extra = {}) => ({ ts, kind: "mcp", ctx: { engine: "godot" }, server: "s", eventId: id, ...extra });
const batch = (project, projectId, telemetry, extra = {}) => ({ project, projectId, version: "1.199.0", sentAt: "2026-12-01T00:00:00.000Z", telemetry, insights: [], costs: [], runs: [], decisions: [], replies: [], ...extra });

test("rangeCond: empty range is no condition; days are validated before they reach SQL", () => {
  assert.equal(rangeCond({}), "");
  assert.equal(rangeCond({ from: "2026-11-01" }), "ts >= '2026-11-01'");
  assert.equal(rangeCond({ to: "2026-11-30" }), "ts < date('2026-11-30', '+1 day')");
  assert.throws(() => rangeCond({ from: "2026-11-01' OR 1=1 --" }), /YYYY-MM-DD/);
});

test("rangedRepaired: no range is exactly the repaired view; a range wraps it", () => {
  const sql = "SELECT count(*) FROM events";
  assert.equal(rangedRepaired({})(sql), repaired(sql));
  assert.match(rangedRepaired({ from: "2026-11-01" })(sql), /WHERE ts >= '2026-11-01'\) events$/);
});

test("GET /report?from=&to= scopes every slice and echoes the range; a bad day is a 400", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  await post(e, batch("alpha", "pa", [ev("a1", "2026-10-31T23:59:59.000Z"), ev("a2", "2026-11-01T00:00:00.000Z", { session: "s1" }), ev("a3", "2026-11-30T23:59:59.000Z", { session: "s2" })]));
  await post(e, batch("beta", "pb", [ev("b1", "2026-12-01T00:00:00.000Z")], { version: "1.200.0" }));
  const all = await (await get(e)).json();
  assert.deepEqual(all.range, { from: "", to: "" });
  assert.equal(all.byDay.reduce((n, x) => n + x.n, 0), 4);
  const r = await (await get(e, "?from=2026-11-01&to=2026-11-30")).json();
  assert.deepEqual(r.range, { from: "2026-11-01", to: "2026-11-30" });
  assert.equal(r.byDay.reduce((n, x) => n + x.n, 0), 2, "both ends inclusive, neighbours out");
  assert.equal(r.rawEvents.length, 2);
  assert.deepEqual(r.byProject.map((x) => x.project), ["alpha"]);
  assert.deepEqual(r.projectEvents.map((x) => [x.project, x.n, x.days, x.sessions]), [["alpha", 2, 2, 2]]);
  assert.equal(r.projectEvents[0].first, "2026-11-01T00:00:00.000Z");
  assert.deepEqual(r.projectDims.map((x) => [x.project, x.engine, x.version]), [["alpha", "godot", "1.199.0"]]);
  const bad = await get(e, "?from=2026-13");
  assert.equal(bad.status, 400);
});

test("insights are range-scoped; per-project insight counts include archived ones", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  const ins = (ts, observation) => ({ ts, category: "friction", observation, severity: "minor" });
  await post(e, batch("alpha", "pa", [], { insights: [ins("2026-10-01T00:00:00.000Z", "old"), ins("2026-11-05T00:00:00.000Z", "new")] }));
  const r = await (await get(e, "?from=2026-11-01")).json();
  assert.deepEqual(r.insightRows.map((x) => x.observation), ["new"]);
  assert.equal(r.insights[0].n, 1);
  assert.deepEqual(r.projectInsights.map((x) => [x.project, x.n]), [["alpha", 1]]);
});
