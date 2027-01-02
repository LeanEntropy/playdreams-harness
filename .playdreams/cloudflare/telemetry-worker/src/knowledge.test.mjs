// Lessons and findings are not taken in any more: an older client's rows are answered as rejected, one
// answer per eventId, and nothing is stored. What was taken in before stays readable for the owner.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { NOT_TAKEN } from "./knowledge.js";
import { makeDb, readSql, sqliteAvailable, PD_TEST_KEY, fakePdAuth, limiters } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const env = () => {
  const DB = makeDb(readSql("schema.sql"));
  return { DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth(), ...limiters(DB) };
};
const post = async (e, knowledge, extra = {}) => {
  const res = await worker.fetch(
    new Request("https://t/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${PD_TEST_KEY}`, "content-encoding": "gzip" },
      body: gzipSync(Buffer.from(JSON.stringify({ project: "quokka-harbor", projectId: "p1", version: "1.174.0", telemetry: [], knowledge, ...extra }))),
    }),
    e,
  );
  return { status: res.status, body: await res.json() };
};
const get = (e, q = "", key = "rk") =>
  worker.fetch(new Request(`https://t/knowledge${q}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }), e);
const count = (e) => e.DB.raw.prepare("SELECT count(*) n FROM knowledge").get().n;

/** Rows the collector stored while it still took them in. */
const stored = (e, n) => {
  const ins = e.DB.raw.prepare("INSERT INTO knowledge (event_id, fingerprint, project_token, agent, received_day, envelope) VALUES (?,?,?,?,?,?)");
  for (let i = 0; i < n; i++) ins.run(`e${i}`, `f${i}`, "t", "jen", "2026-11-01", JSON.stringify({ record: { fingerprint: `f${i}` } }));
};

test("an older client's rows are rejected, one answer per eventId, nothing stored; the rest is taken in", { skip }, async () => {
  const e = env();
  const claim = { kind: "field-knowledge-nomination", record: { claim: "Pool projectiles." }, meta: {} };
  const rows = [{ eventId: "a", ...claim }, { eventId: "b", ...claim }, { eventId: "a", ...claim }, null];
  const { status, body } = await post(e, rows, { telemetry: [{ ts: "t", kind: "mcp" }] });
  assert.equal(status, 200);
  assert.deepEqual(body.knowledge, { accepted: [], duplicate: [], rejected: ["a", "b", ""].map((eventId) => ({ eventId, reason: NOT_TAKEN })) });
  assert.equal(body.inserted, 1, "the usage row beside them is stored");
  assert.equal(count(e), 0);
  assert.ok(!JSON.stringify(e.DB.raw.prepare("SELECT * FROM events").all()).includes("Pool projectiles"));
  assert.equal((await post(e, "junk")).status, 400);
  assert.ok(!("knowledge" in (await post(e, undefined)).body), "no knowledge field, no answer");
});

test("GET /knowledge: owner key only, 200 per page oldest first, processed hidden, rows only", { skip }, async () => {
  const e = env();
  stored(e, 250);
  assert.equal((await get(e, "", null)).status, 401);
  assert.equal((await get(e, "", "ik")).status, 401);
  const p1 = await (await get(e)).json();
  assert.deepEqual(Object.keys(p1).sort(), ["next", "rows"]);
  assert.equal(p1.rows.length, 200);
  assert.deepEqual(Object.keys(p1.rows[0]).sort(), ["envelope", "eventId", "receivedDay"]);
  const p2 = await (await get(e, `?after=${p1.next}`)).json();
  assert.equal(p2.rows.length, 50);
  assert.equal(p2.next, null);
  e.DB.raw.prepare("INSERT INTO processed_knowledge (fingerprint) VALUES ('f0')").run();
  const hidden = await (await get(e)).json();
  assert.ok(!hidden.rows.some((r) => r.envelope.record.fingerprint === "f0"));
  const all = await (await get(e, "?includeProcessed=1")).json();
  assert.equal(all.rows[0].envelope.record.fingerprint, "f0");
});

test("migration 006 is idempotent", { skip }, () => {
  const e = env();
  const sql = readSql("migrations/006-knowledge.sql");
  e.DB.raw.exec(sql);
  e.DB.raw.exec(sql);
});

test("3.5 /report carries one knowledgePending row count; an unmigrated database omits it", { skip }, async () => {
  const e = env();
  stored(e, 3);
  e.DB.raw.prepare("INSERT INTO processed_knowledge (fingerprint) VALUES ('f0')").run();
  const report = async (x) => (await worker.fetch(new Request("https://t/report", { headers: { authorization: "Bearer rk" } }), x)).json();
  assert.equal((await report(e)).knowledgePending, 2);
  const old = env();
  old.DB.raw.exec("DROP TABLE knowledge");
  assert.ok(!("knowledgePending" in (await report(old))));
});
