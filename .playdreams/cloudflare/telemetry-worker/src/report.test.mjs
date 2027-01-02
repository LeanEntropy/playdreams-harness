// GET /report (the local `telemetry-report.mjs --central`): the queries it runs and what it returns.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { COALESCED_MAX } from "./ingest.js";
import { repaired } from "./repair.js";
import { ATTEMPT_ROWS_SQL } from "./runs.js";
import { PD_TEST_KEY, fakePdAuth, limiters, makeDb, readSql, sqliteAvailable } from "./worker-d1-shim.test-helper.mjs";
import worker, { REPORT_ROWS_READ_WARN } from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const env = (DB) => ({ DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth(), ...limiters(DB) });
const post = (e, payload) =>
  worker.fetch(new Request("https://t/ingest", { method: "POST", headers: { authorization: `Bearer ${PD_TEST_KEY}`, "content-encoding": "gzip" }, body: gzipSync(Buffer.from(JSON.stringify(payload))) }), e);
const report = async (e) => (await worker.fetch(new Request("https://t/report", { headers: { authorization: "Bearer rk" } }), e)).json();
const row = (eventId, extra = {}) => ({ ts: "2026-10-23T00:00:00.000Z", kind: "mcp", ctx: { engine: "godot" }, server: "s", eventId, ...extra });
const batch = (projectId, telemetry, extra = {}) => ({ project: "game", projectId, version: "1.167.0", sentAt: "2026-10-23T01:00:00.000Z", telemetry, insights: [], costs: [], runs: [], decisions: [], replies: [], ...extra });

test("there is no lean mode: ?lean=1 returns the full report with the raw and attempt rows", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  await post(env(DB), batch("p-1", [row("only")]));
  const seen = [];
  const spy = { ...DB, prepare: (sql) => (seen.push(sql), DB.prepare(sql)) };
  const r = await (await worker.fetch(new Request("https://t/report?lean=1", { headers: { authorization: "Bearer rk" } }), { ...env(DB), DB: spy })).json();
  assert.equal(r.lean, undefined);
  assert.ok(Array.isArray(r.rawEvents) && Array.isArray(r.rawAux) && Array.isArray(r.attemptRows));
  assert.ok(seen.includes(repaired(ATTEMPT_ROWS_SQL)));
  assert.ok(!seen.some((sql) => / LIMIT 500$/.test(sql)), "no aggregate is capped");
});

test("d1RowsRead sums meta.rows_read over the events/aux queries and is logged; a large read warns", { skip }, async (t) => {
  const DB = makeDb(readSql("schema.sql"));
  await post(env(DB), batch("p-1", [row("only")]));
  const withMeta = (per) => ({
    ...DB,
    prepare: (sql) => {
      const st = DB.prepare(sql);
      return { ...st, all: async () => ({ ...(await st.all()), meta: { rows_read: per } }) };
    },
  });
  const log = t.mock.method(console, "log", () => {});
  const warn = t.mock.method(console, "warn", () => {});
  const small = await (await worker.fetch(new Request("https://t/report", { headers: { authorization: "Bearer rk" } }), { ...env(DB), DB: withMeta(10) })).json();
  assert.ok(small.d1RowsRead >= 200 && small.d1RowsRead % 10 === 0, String(small.d1RowsRead));
  assert.match(log.mock.calls.at(-1).arguments[0], /"d1-rows-read"/);
  assert.equal(warn.mock.callCount(), 0);
  const big = await (await worker.fetch(new Request("https://t/report", { headers: { authorization: "Bearer rk" } }), { ...env(DB), DB: withMeta(REPORT_ROWS_READ_WARN) })).json();
  assert.ok(big.d1RowsRead > REPORT_ROWS_READ_WARN);
  assert.equal(warn.mock.callCount(), 1);
});

// Coalesced rows (telemetry-sync folds identical events in one chunk into one row with `coalesced`).
test("a coalesced row counts as its `coalesced` events in every report slice; a forged count is capped", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  const stamp = { harnessVersion: "1.199.0" };
  await post(e, batch("p-1", [
    row("c1", { coalesced: 5, ok: false, match: "none", tool: "t", ...stamp }),
    row("c2"),
    { ts: "2026-10-23T00:00:00.000Z", kind: "hookgate", ctx: {}, gate: "g", action: "block", eventId: "c3", coalesced: 3 },
    { ts: "2026-10-23T00:00:00.000Z", kind: "tool-run", ctx: {}, via: "skill", name: "s", outcome: "ok", durationMs: 100, eventId: "c4", coalesced: 3 },
    { ts: "2026-10-23T00:00:00.000Z", kind: "tool-run", ctx: {}, via: "skill", name: "s", outcome: "ok", durationMs: 500, eventId: "c5" },
    { ts: "2026-10-23T00:00:00.000Z", kind: "domain-route", ctx: {}, point: "p", domain: "art", owner: "jen", actor: "main", eventId: "c6", coalesced: 1e9 },
    { ts: "2026-10-23T00:00:00.000Z", kind: "agent", ctx: {}, agent: "jen", reasonCode: "r", eventId: "c7", coalesced: "7" },
  ]));
  const stored = DB.raw.prepare("SELECT event_id, n, version, data FROM events ORDER BY event_id").all();
  assert.deepEqual(stored.map((r) => r.n), [5, 1, 3, 3, 1, COALESCED_MAX, 1], "a non-integer count is 1, a huge one capped");
  assert.equal(stored[0].version, "1.199.0");
  assert.equal(JSON.parse(stored[0].data).harnessVersion, undefined, "the stamp lives in the version column only");
  const r = await report(e);
  const kind = (k) => r.byKind.filter((x) => x.kind === k).reduce((n, x) => n + x.n, 0);
  assert.equal(kind("mcp"), 6);
  assert.equal(r.mcp.find((x) => x.server === "s").calls, 6);
  assert.equal(r.mcp.find((x) => x.server === "s").err, 5);
  assert.equal(r.gaps[0].n, 5);
  assert.equal(r.hookgate[0].n, 3);
  assert.equal(r.skills[0].n, 4);
  assert.equal(r.routes[0].n, COALESCED_MAX);
  assert.equal(r.byDay[0].n, 6 + 3 + 4 + COALESCED_MAX + 1);
  assert.equal(r.rawEvents.find((x) => x.tool === "t").n, 5, "raw rows carry n for the dashboard");
  const u = await (await worker.fetch(new Request("https://t/usage", { headers: { authorization: "Bearer rk" } }), e)).json();
  const s = u.toolRuns.find((x) => x.name === "s");
  assert.equal(s.n, 4);
  assert.equal(s.avgMs, (100 * 3 + 500) / 4, "the average weighs each row by its count");
});
