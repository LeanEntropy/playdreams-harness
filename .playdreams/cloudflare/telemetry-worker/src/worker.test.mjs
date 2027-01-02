import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { LEGACY_SCHEMA, MIGRATION_009, MIGRATION_013, MIGRATION_016, makeDb, readSql, sqliteAvailable, PD_TEST_KEY, fakePdAuth, limiters, fakeLimiter, LIMITS } from "./worker-d1-shim.test-helper.mjs";
import { CAPABILITY_LIMIT_PER_MIN } from "./capability.js";
import { ADMISSION_LIMIT_PER_MIN, INGEST_LIMIT_PER_MIN, LEGACY_LIMIT_PER_MIN, hashIp, rateAllowed } from "./ingest-limit.js";
import worker, { RAW_ROWS_CAP, RETENTION_CRON } from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const env = (DB) => ({ DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth(), ...limiters(DB) });
const post = (e, payload) =>
  worker.fetch(
    new Request("https://t/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${PD_TEST_KEY}`, "content-encoding": "gzip" },
      body: gzipSync(Buffer.from(JSON.stringify(payload))),
    }),
    e,
  );
const report = async (e) =>
  (await worker.fetch(new Request("https://t/report", { headers: { authorization: "Bearer rk" } }), e)).json();
const count = (DB, table) => DB.raw.prepare(`SELECT count(*) n FROM ${table}`).get().n;

const row = (eventId, extra = {}) => ({ ts: "2026-10-23T00:00:00.000Z", kind: "mcp", ctx: { engine: "godot" }, server: "s", eventId, ...extra });
const batch = (projectId, telemetry, extra = {}) => ({
  project: "game",
  projectId,
  version: "1.167.0",
  sentAt: "2026-10-23T01:00:00.000Z",
  telemetry,
  insights: [],
  costs: [{ ts: "c", provider: "runcomfy", model: "blackforestlabs/flux-3/image-edit", eventId: `${projectId}-c` }],
  runs: [],
  decisions: [],
  replies: [],
  ...extra,
});

test("identical rows from two projects both land; a re-send adds 0", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  // identical content, different ids (legacy ids include the projectId)
  assert.equal((await post(e, batch("p-1", [row("id-a")]))).status, 200);
  assert.equal((await post(e, batch("p-2", [row("id-b")]))).status, 200);
  assert.equal(count(DB, "events"), 2);
  // the same batch re-sent after a lost response
  const again = await (await post(e, batch("p-1", [row("id-a")]))).json();
  assert.equal(again.inserted, 0);
  assert.equal(count(DB, "events"), 2);
  assert.equal(count(DB, "aux"), 2);
  const stored = DB.raw.prepare("SELECT project_id, event_id, data FROM events ORDER BY id").all();
  assert.deepEqual(stored.map((r) => r.project_id), ["p-1", "p-2"]);
  assert.ok(!JSON.parse(stored[0].data).eventId, "the id lives in its column, not the data blob");
});

test("migrations 004 + 009 + 013 apply to the live shape and a v1.114-shaped payload (no ids) is still accepted", { skip }, async () => {
  const DB = makeDb(LEGACY_SCHEMA, readSql("migrations/004-event-identity.sql"), readSql(MIGRATION_009), readSql(MIGRATION_013), readSql(MIGRATION_016));
  const e = env(DB);
  const old = { project: "roguelike-game", version: "1.114.3", telemetry: [{ ts: "t", kind: "mcp", ctx: {}, server: "s" }, { ts: "t", kind: "mcp", ctx: {}, server: "s" }], insights: [{ ts: "t", category: "gotcha", observation: "o", fingerprint: "f" }], costs: [{ ts: "c", provider: "x" }] };
  const res = await post(e, old);
  assert.equal(res.status, 200);
  assert.equal(count(DB, "events"), 2, "id-less duplicates both land, as before");
  assert.equal(count(DB, "insights"), 1);
  assert.equal(count(DB, "aux"), 1);
  assert.equal(count(DB, "project_status"), 0, "no projectId, no status row");
});

test("a switched-off project's status ping lands with no rows and the report lists it", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  await post(e, batch("p-on", [row("x1")]));
  const ping = { project: "quiet-game", projectId: "p-off", version: "1.167.0", sentAt: "2026-10-23T02:00:00.000Z", reporting: "off", telemetry: [], insights: [], costs: [], runs: [], decisions: [], replies: [] };
  assert.equal((await post(e, ping)).status, 200);
  assert.equal(count(DB, "events"), 1);
  const r = await report(e);
  assert.deepEqual(r.reportingOff.map((p) => [p.project, p.off_since]), [["quiet-game", "2026-10-23T02:00:00.000Z"]]);
  assert.equal(r.projects.length, 2);
  // switched back on: the status flips and off_since clears
  await post(e, { ...ping, reporting: "on", sentAt: "2026-10-24T00:00:00.000Z" });
  const r2 = await report(e);
  assert.equal(r2.reportingOff.length, 0);
});

test("report: at 50,001 raw rows the NEWEST is present and rawCapped is true", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const ins = DB.raw.prepare("INSERT INTO events (project, ts, kind, data) VALUES ('p', ?, 'mcp', '{}')");
  DB.raw.exec("BEGIN");
  for (let i = 0; i <= RAW_ROWS_CAP; i++) ins.run(new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString());
  DB.raw.exec("COMMIT");
  const r = await report(env(DB));
  const newest = new Date(Date.UTC(2026, 0, 1) + RAW_ROWS_CAP * 1000).toISOString();
  assert.equal(r.rawEvents.length, RAW_ROWS_CAP);
  assert.equal(r.rawEvents[0].ts, newest, "newest first, and present");
  assert.ok(!r.rawEvents.some((e) => e.ts === "2026-01-01T00:00:00.000Z"), "the oldest fell off");
  assert.equal(r.rawCapped, true);
  assert.equal(r.rawEventsCapped, true);
  assert.equal(r.rawAuxCapped, false);
});

test("report flags a v1.114.3 legacy project (no projectId) when the release is 1.170", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = { ...env(DB), LATEST_VERSION: "1.170.0" };
  await post(e, { project: "roguelike-game", version: "1.100.0", telemetry: [{ ts: "2026-01-01T00:00:00Z", kind: "mcp", ctx: {} }] });
  await post(e, { project: "roguelike-game", version: "1.114.3", telemetry: [{ ts: "2026-02-01T00:00:00Z", kind: "mcp", ctx: {} }] });
  await post(e, { ...batch("p-new", [row("n1")]), version: "1.169.0" });
  const r = await report(e);
  assert.equal(r.latestVersion, "1.170.0");
  assert.deepEqual(r.outdated.map((p) => [p.project, p.version, p.behind, p.reason]), [["roguelike-game", "1.114.3", 56, "behind"]]);
  // without the var, the max version seen is the release (1.169 -> roguelike-game still 55 behind)
  const r2 = await report(env(DB));
  assert.equal(r2.latestVersion, "1.169.0");
  assert.equal(r2.outdated[0].behind, 55);
});

test("the ingest response carries latestVersion: the pinned var, else the max seen (plan 1.4)", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const first = await (await post(env(DB), { ...batch("p-a", [row("v1")]), version: "1.169.0" })).json();
  assert.equal(first.latestVersion, "1.169.0");
  const older = await (await post(env(DB), { ...batch("p-b", [row("v2")]), version: "1.114.3" })).json();
  assert.equal(older.latestVersion, "1.169.0", "an old install learns the newer release");
  const pinned = await (await post({ ...env(DB), LATEST_VERSION: "1.170.0" }, batch("p-c", [row("v3")]))).json();
  assert.equal(pinned.latestVersion, "1.170.0");
  // a pre-004 database (no project_status) still ingests; the field is just omitted
  const legacy = makeDb(LEGACY_SCHEMA);
  const res = await post(env(legacy), { project: "x", version: "", telemetry: [] });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).latestVersion, undefined);
});

test("report: under the cap, rawCapped is false", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  await post(env(DB), batch("p-1", [row("only")]));
  const r = await report(env(DB));
  assert.equal(r.rawCapped, false);
  assert.equal(r.rawRowsCap, RAW_ROWS_CAP);
});

// ── skill-nomination attachments (migration 009): untrusted content, re-checked on ingest ──
const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const BODY = "---\nname: grid\ndescription: Use when x.\n---\nBody é.\n";
const goodAttachment = () => ({ kind: "skill-nomination", name: "grid", sha256: sha256(BODY), bytes: Buffer.byteLength(BODY), body: BODY });
const nomination = (eventId, attachment = goodAttachment(), fingerprint = "fp-1") => ({ ts: "2026-11-11T00:00:00.000Z", category: "tool-gap", observation: "skill nomination grid sha256:x", severity: "minor", fingerprint, eventId, attachment });
const getAtt = (e, qs, key = "rk") => worker.fetch(new Request(`https://t/attachment?${qs}`, { headers: { authorization: `Bearer ${key}` } }), e);

test("an attachment read back through /attachment equals what was sent; /report never carries it", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  await post(e, batch("p-1", [], { insights: [nomination("ev-1")] }));
  const res = await getAtt(e, "fingerprint=fp-1");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.fingerprint, "fp-1");
  assert.equal(body.rows.length, 1);
  assert.deepEqual(body.rows[0].attachment, goodAttachment());
  assert.deepEqual([body.rows[0].event_id, body.rows[0].project_id, body.rows[0].observation], ["ev-1", "p-1", "skill nomination grid sha256:x"]);
  assert.equal((await getAtt(e, "fingerprint=fp-1", "ik")).status, 401, "the shipped ingest key never reads");
  assert.equal((await getAtt(e, "")).status, 400);
  const r = await report(e);
  assert.equal(r.insightRows.length, 1);
  assert.equal("attachment" in r.insightRows[0], false);
});

test("a tampered attachment is dropped and its insight row still lands", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  const tampered = [
    { ...goodAttachment(), sha256: "0".repeat(64) },
    { ...goodAttachment(), bytes: BODY.length },
    { ...goodAttachment(), name: "Bad_Name" },
    { ...goodAttachment(), name: "a".repeat(65) },
    { ...goodAttachment(), kind: "other" },
    { ...goodAttachment(), body: "x".repeat(16385), bytes: 16385, sha256: sha256("x".repeat(16385)) },
    "not-an-object",
  ];
  const res = await (await post(e, batch("p-1", [], { insights: tampered.map((a, n) => nomination(`t-${n}`, a, `fp-${n}`)) }))).json();
  assert.equal(res.attachmentsRejected, tampered.length);
  assert.equal(count(DB, "insights"), tampered.length, "every insight row is stored");
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM insights WHERE attachment != ''").get().n, 0);
  assert.deepEqual((await (await getAtt(e, "fingerprint=fp-0")).json()).rows, []);
  const plain = await (await post(e, batch("p-2", [], { insights: [{ ts: "t", category: "gotcha", observation: "o", fingerprint: "f", eventId: "pl" }] }))).json();
  assert.equal(plain.attachmentsRejected, undefined, "no attachment is not a rejection");
});

test("/attachment returns every matching row with its project_id and event_id; event_id selects one", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  await post(e, batch("p-1", [], { insights: [nomination("ev-a")] }));
  await post(e, batch("p-2", [], { insights: [nomination("ev-b")] }));
  await post(e, batch("p-3", [], { insights: [{ ...nomination("ev-c"), attachment: undefined }] }));
  const all = await (await getAtt(e, "fingerprint=fp-1")).json();
  assert.deepEqual(all.rows.map((r) => [r.event_id, r.project_id]).sort(), [["ev-a", "p-1"], ["ev-b", "p-2"]]);
  const one = await (await getAtt(e, "fingerprint=fp-1&event_id=ev-b")).json();
  assert.deepEqual(one.rows.map((r) => r.project_id), ["p-2"]);
});

test("legacy-key ingest over the per-IP legacy limit is refused", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  const from = (ip, en = e) =>
    worker.fetch(
      new Request("https://t/ingest", {
        method: "POST",
        headers: { authorization: "Bearer ik", "content-type": "application/json", "CF-Connecting-IP": ip },
        body: JSON.stringify({ project: "flood", version: "", telemetry: [] }),
      }),
      en,
    );
  for (let i = 0; i < LEGACY_LIMIT_PER_MIN; i++) assert.equal((await from("203.0.113.9")).status, 200, `request ${i + 1}`);
  const over = await from("203.0.113.9");
  assert.equal(over.status, 429);
  assert.deepEqual(await over.json(), { error: "rate-limited" });
  assert.notEqual((await from("203.0.113.10")).status, 429, "another IP has its own budget");
  // fail closed: a missing binding or a throwing limit() refuses
  const fresh = makeDb(readSql("schema.sql"));
  assert.equal((await from("203.0.113.11", { ...env(fresh), LEGACY_LIMITER: undefined })).status, 429);
  const throwing = { limit: async () => { throw new Error("down"); } };
  assert.equal((await from("203.0.113.11", { ...env(fresh), LEGACY_LIMITER: throwing })).status, 429);
  assert.equal(await rateAllowed(undefined, "k"), false);
});

test("the limiter key handed to Cloudflare is a keyed hash of the IP, never the raw address", { skip }, async () => {
  const lim = fakeLimiter(5);
  assert.equal(await rateAllowed(lim, "admit:203.0.113.9", "rk"), true);
  assert.match(lim.calls[0], /^[0-9a-f]{32}$/);
  assert.equal(lim.calls[0], await hashIp("rk", "admit:203.0.113.9"));
  assert.notEqual(await hashIp("other", "admit:203.0.113.9"), lim.calls[0], "the hash is keyed");
});

test("a request the per-IP admission limit refuses writes nothing to D1", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = { ...env(DB), ADMIT_LIMITER: fakeLimiter(0) };
  const before = DB.raw.prepare("SELECT total_changes() n").get().n;
  const res = await post(e, batch("p-1", [row("ev-flood")]));
  assert.equal(res.status, 429);
  assert.equal(e.PD_AUTH.calls.length, 0, "refused before pd-auth");
  assert.equal(DB.raw.prepare("SELECT total_changes() n").get().n, before, "no D1 row written");
});

test("wrangler.toml: the rate-limit bindings match the constants, and only the retention cron remains", () => {
  const toml = readSql("wrangler.toml");
  const limitOf = (name) => Number(new RegExp(`name = "${name}"\\s+namespace_id = "\\d+"\\s+simple = \\{ limit = (\\d+), period = 60 \\}`).exec(toml)?.[1]);
  assert.equal(limitOf("ADMIT_LIMITER"), ADMISSION_LIMIT_PER_MIN);
  assert.equal(limitOf("SENDER_LIMITER"), INGEST_LIMIT_PER_MIN);
  assert.equal(limitOf("LEGACY_LIMITER"), LEGACY_LIMIT_PER_MIN);
  assert.equal(limitOf("CAPABILITY_LIMITER"), CAPABILITY_LIMIT_PER_MIN);
  for (const [k, n] of Object.entries(LIMITS)) assert.equal(limitOf(k), n, `test stub ${k}`);
  const ids = [...toml.matchAll(/namespace_id = "(\d+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, 4, "each binding has its own namespace");
  assert.deepEqual(JSON.parse(/crons = (\[.*\])/.exec(toml)[1]), [RETENTION_CRON]);
});

// Agent base/role-layer plan Task 6.4 (U9): `agent` rows gain optional attribution fields with NO
// Worker change — generic events are stored as their JSON — and a 1.114.3-shaped row still lands.
test("an agent row with the revision fields and one in the 1.114.3 shape both land and query", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  const agent = (eventId, extra = {}) => ({ ts: "2026-11-23T00:00:00.000Z", kind: "agent", ctx: { engine: "godot" }, agent: "civi", mode: "dispatch", deliverable: "gdd", outcome: "rejected", attempt: 2, reasonCode: "scope-creep", eventId, ...extra });
  const rev = { roleRev: "aaaaaaaaaaa1", baseRev: "bbbbbbbbbbb1", depsRev: "ccccccccccc1", localRev: "ddddddddddd1", revSource: "deliverable", ref: "gdd@0123456789ab" };
  assert.equal((await post(e, batch("p-new", [agent("ag-new", rev)]))).status, 200);
  const old = { project: "roguelike-game", version: "1.114.3", telemetry: [{ ts: "t", kind: "agent", ctx: {}, agent: "civi", mode: "dispatch", deliverable: "gdd", outcome: "revised", attempt: 1, reasonCode: "other" }], insights: [], costs: [] };
  assert.equal((await post(e, old)).status, 200);
  const rows = DB.raw
    .prepare("SELECT version, json_extract(data,'$.outcome') outcome, json_extract(data,'$.roleRev') roleRev, json_extract(data,'$.baseRev') baseRev, json_extract(data,'$.depsRev') depsRev, json_extract(data,'$.localRev') localRev, json_extract(data,'$.revSource') revSource, json_extract(data,'$.ref') ref FROM events WHERE kind='agent' ORDER BY version")
    .all()
    .map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { version: "1.114.3", outcome: "revised", roleRev: null, baseRev: null, depsRev: null, localRev: null, revSource: null, ref: null },
    { version: "1.167.0", outcome: "rejected", ...rev },
  ]);
  const r = await report(e);
  assert.deepEqual(r.agents.map((a) => [a.agent, a.reason, a.n]).sort(), [["civi", "other", 1], ["civi", "scope-creep", 1]]);
  assert.equal(r.rawEvents.filter((x) => x.kind === "agent").length, 2, "both rows in the raw slice");
});
