// Plan 1.7: report-time repair — legacy exact duplicates collapse, pre-0.2 RunComfy cost rows are
// tagged modelMangled, and a `--resend cost` copy (with ids) supersedes the mangled original.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { LEGACY_SCHEMA, MIGRATION_013, MIGRATION_016, makeDb, readSql, sqliteAvailable, PD_TEST_KEY, fakePdAuth, limiters } from "./worker-d1-shim.test-helper.mjs";
import { AUX_VIEW } from "./repair.js";
import worker from "./worker.js";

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

// example-game at v1.150 (pre-0.2, pre-0.6): no ids, and the model id cut to its last segment.
const legacy = {
  project: "example-game",
  version: "1.150.0",
  telemetry: [
    { ts: "2026-09-01T00:00:00.000Z", kind: "mcp", ctx: { engine: "godot" }, server: "asset-bank", ok: true },
    { ts: "2026-09-01T00:00:00.000Z", kind: "mcp", ctx: { engine: "godot" }, server: "asset-bank", match: "none" },
  ],
  costs: [{ ts: "2026-09-01T01:00:00.000Z", provider: "runcomfy", model: "image-edit", outcome: "pass" }],
};

test("legacy exact duplicates collapse in every slice; stored rows are untouched", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  await post(e, legacy);
  await post(e, legacy); // the pre-0.6 re-send that landed twice
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM events").get().n, 4, "nothing deleted");
  const r = await report(e);
  assert.equal(r.byKind.reduce((n, x) => n + x.n, 0), 2, "the call and its verdict (same ts) both count once");
  assert.equal(r.rawEvents.length, 2);
  assert.equal(r.rawAux.length, 1);
  const keys = r.rawEvents.map((x) => `${x.ts}|${x.ok}|${x.match}`);
  assert.equal(new Set(keys).size, keys.length, "report duplicate count = 0");
  assert.deepEqual(r.repair.collapsed, { events: 2, aux: 1 });
  assert.equal(r.byProject[0].n, 2);
});

test("a pre-fix RunComfy cost row is tagged modelMangled; a --resend copy supersedes it", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  await post(e, legacy);
  let r = await report(e);
  assert.equal(r.repair.modelMangled, 1);
  assert.equal(r.rawAux[0].modelMangled, 1);
  // example-game on the new release re-sends its ledger: same row, real model id, a stable eventId
  const resend = {
    project: "example-game",
    projectId: "p-example",
    version: "1.168.0",
    costs: [{ ts: "2026-09-01T01:00:00.000Z", provider: "runcomfy", model: "blackforestlabs/flux-3/image-edit", outcome: "pass", eventId: "legacy-sha-1" }],
  };
  await post(e, resend);
  await post(e, resend); // idempotent: a second re-send adds nothing
  assert.equal(DB.raw.prepare("SELECT count(*) n FROM aux").get().n, 2);
  r = await report(e);
  assert.deepEqual(r.rawAux.map((a) => [a.model, a.modelMangled]), [["blackforestlabs/flux-3/image-edit", 0]]);
  assert.equal(r.repair.modelMangled, 0, "the superseded original is hidden");
  // a non-RunComfy or slash-bearing legacy model is never tagged
  await post(e, { project: "other", version: "1.150.0", costs: [{ ts: "x", provider: "openai", model: "gpt-image-2", outcome: "pass" }] });
  assert.equal((await report(e)).repair.modelMangled, 0);
});

test("the repaired report runs on the migrated live shape (004 without 005, then 013)", { skip }, async () => {
  const DB = makeDb(LEGACY_SCHEMA, readSql("migrations/004-event-identity.sql"), readSql(MIGRATION_013), readSql(MIGRATION_016));
  const e = env(DB);
  await post(e, legacy);
  await post(e, legacy);
  const r = await report(e);
  assert.equal(r.rawEvents.length, 2);
  // 005 is idempotent: applying it twice is fine
  DB.raw.exec(readSql("migrations/005-repair-indexes.sql"));
  DB.raw.exec(readSql("migrations/005-repair-indexes.sql"));
  assert.equal((await report(e)).rawEvents.length, 2);
});

test("AUX_VIEW: an id-less row is hidden only by an id'd copy with the same project, source and ts; a NULL ts never matches", { skip }, () => {
  const DB = makeDb(readSql("schema.sql"));
  const ins = DB.raw.prepare("INSERT INTO aux (project, source, ts, data, event_id) VALUES (?,?,?,?,?)");
  ins.run("p", "cost", "t1", '{"a":1}', null); // superseded by the id'd copy below
  ins.run("p", "cost", "t1", '{"a":2}', "id-1");
  ins.run("p", "cost", "t2", '{"a":3}', null); // no copy: kept
  ins.run("p", "cost", null, '{"a":4}', null); // NULL ts: kept
  ins.run("p", "cost", null, '{"a":5}', "id-2"); // an id'd NULL-ts row matches nothing
  ins.run("q", "cost", "t1", '{"a":6}', null); // another project: kept
  const kept = DB.raw.prepare(`SELECT data FROM ${AUX_VIEW} a ORDER BY data`).all().map((r) => JSON.parse(r.data).a);
  assert.deepEqual(kept, [2, 3, 4, 5, 6]);
});
