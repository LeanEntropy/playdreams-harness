// The D1 write-cost table is derived from schema.sql: 1 + the secondary indexes on each table.
// Adding or dropping an index without updating WRITE_COST fails here.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { DEFAULTS, FREE_PLAN_CAPS, retentionBatches } from "./budget.js";
import { makeDb, readSql, sqliteAvailable } from "./worker-d1-shim.test-helper.mjs";
import worker, { RETENTION_CRON } from "./worker.js";
import { CAPABILITY_OVERHEAD, REQUEST_OVERHEAD, WRITE_COST, capabilityCostOf, writeCostOf } from "./write-cost.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";

// Indexes a write to `table` touches beyond the table itself: every index pragma_index_list reports
// (explicit, partial, UNIQUE/PRIMARY KEY autoindexes), minus a WITHOUT ROWID table's primary key.
function indexWrites(DB, table) {
  const ddl = DB.raw.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table)?.sql ?? "";
  const withoutRowid = /WITHOUT\s+ROWID/i.test(ddl);
  return DB.raw.prepare("SELECT origin FROM pragma_index_list(?)").all(table).filter((i) => !(withoutRowid && i.origin === "pk")).length;
}

test("WRITE_COST is 1 + the index count of each table in schema.sql", { skip }, () => {
  const DB = makeDb(readSql("schema.sql"));
  for (const [table, cost] of Object.entries(WRITE_COST)) {
    assert.ok(DB.raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table), `${table} is in schema.sql`);
    assert.equal(cost, 1 + indexWrites(DB, table), `${table}: schema.sql's indexes changed — update WRITE_COST`);
  }
});

test("a request's cost is the overhead plus each row's table cost; capability rows cost their own table", () => {
  assert.equal(REQUEST_OVERHEAD, 4, "three budget charges and one mint; the rate limits write nothing");
  assert.equal(CAPABILITY_OVERHEAD, 2);
  const body = {
    projectId: "p",
    telemetry: [{}, {}],
    insights: [{ category: "gotcha" }, { category: "capability" }],
    costs: [{}],
    runs: [{}],
    decisions: [],
    replies: [{}],
    knowledge: [{}], // never stored, so it costs nothing
  };
  const w = WRITE_COST;
  assert.equal(writeCostOf(body), REQUEST_OVERHEAD + 2 * w.events + w.insights + w.capability_reports + 3 * w.aux + w.project_status);
  assert.equal(writeCostOf({}), REQUEST_OVERHEAD, "a status-less, row-less request still costs its overhead");
  assert.equal(capabilityCostOf(5), CAPABILITY_OVERHEAD + 5);
  assert.ok(WRITE_COST.events <= 4 && WRITE_COST.aux <= 4, "an event or aux row stays at 2-4 writes");
});

test("the Paid defaults stay inside 50M D1 writes a month; the Free set inside half of 100k a day", () => {
  assert.equal(DEFAULTS.DAILY_GLOBAL_WRITES, 1_500_000);
  assert.ok((DEFAULTS.DAILY_GLOBAL_WRITES + DEFAULTS.DAILY_RETENTION_WRITES) * 30 <= 50_000_000, "Workers Paid monthly inclusion");
  assert.ok(FREE_PLAN_CAPS.DAILY_GLOBAL_WRITES + FREE_PLAN_CAPS.DAILY_RETENTION_WRITES <= 50_000, "Free: half the allowance stays for pd-auth and asset-bank");
  for (const caps of [DEFAULTS, FREE_PLAN_CAPS]) {
    assert.ok(caps.DAILY_CAPABILITY_WRITES < caps.DAILY_GLOBAL_WRITES);
    assert.ok(caps.DAILY_SENDER_WRITES < caps.DAILY_GLOBAL_WRITES);
    const b = retentionBatches(caps);
    assert.ok(b.daily * WRITE_COST.ingest_daily + b.events * WRITE_COST.events + b.aux * WRITE_COST.aux <= caps.DAILY_RETENTION_WRITES);
  }
  const toml = readSql("wrangler.toml");
  for (const [k, v] of Object.entries(DEFAULTS)) assert.match(toml, new RegExp(`^${k} = "${v}"$`, "m"), `wrangler.toml ${k} equals the default`);
});

test("one retention run deletes no more than DAILY_RETENTION_WRITES allows", { skip }, async (t) => {
  const DB = makeDb(readSql("schema.sql"));
  const now = Date.UTC(2026, 11, 6, 3, 17);
  const old = new Date(now - 400 * 86_400_000).toISOString().replace("T", " ").slice(0, 19);
  for (let i = 0; i < 10; i++) {
    DB.raw.prepare("INSERT INTO events (project, ts, kind, data, ingested) VALUES ('p','t','mcp','{}',?)").run(old);
    DB.raw.prepare("INSERT INTO aux (project, source, ts, data, ingested) VALUES ('p','cost','t','{}',?)").run(old);
  }
  const env = { DB, DAILY_RETENTION_WRITES: "40" };
  assert.deepEqual(retentionBatches(env), { daily: 4, events: 9, aux: 6 });
  t.after(() => mock.restoreAll());
  mock.method(Date, "now", () => now);
  await worker.scheduled({ cron: RETENTION_CRON }, env);
  const n = (table) => DB.raw.prepare(`SELECT count(*) n FROM ${table}`).get().n;
  assert.deepEqual([n("events"), n("aux")], [1, 4], "the rest waits for the next run");
});
