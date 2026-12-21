// 2.5 + 2.7 — knowledge rows at the collector, over node:sqlite: every row revalidated (keys, enums,
// claim, token, evidence allowlist, fingerprint and eventId recomputed), stored once per eventId,
// the request caps enforced with a 413, and GET /knowledge paged for the owner only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { buildEnvelope, buildRecord } from "../../../scripts/lib/field-knowledge-nomination.mjs";
import { fingerprintOf } from "./knowledge.js";
import { makeDb, readSql, sqliteAvailable, WORKER_DIR, PD_TEST_KEY, fakePdAuth, limiters } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const TOKEN = sha("kb:quokka");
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

const CLAIM = "Pool projectiles instead of instancing them each shot, because allocation spikes read as stutter.";
function envelope({ claim = CLAIM, agent = "engineering", engine = "godot", meta = {}, ref } = {}) {
  const record = buildRecord({
    agent,
    scope: "universal",
    engine,
    kind: "method",
    claim,
    evidence: [{ type: "lesson", outcome: "accepted", ref: ref ?? ".playdreams/var/lessons/L-20261026-abcdef.json", hash: "0123456789abcdef" }],
  });
  return buildEnvelope(record, {
    nominatedOn: "2026-10-26",
    harnessVersion: "1.174.0",
    source: "agent",
    projectToken: TOKEN,
    proof: "unproven",
    flags: [],
    observedIn: { engine: "godot", genre: null },
    ...meta,
  });
}
const row = (env_) => ({ eventId: sha(`${env_.record.fingerprint}${env_.meta.projectToken}`), ...env_ });
const upgrade = (over = {}) => {
  const u = { kind: "upgrade", fingerprint: envelope().record.fingerprint, proof: "feature-done", nominatedOn: "2026-10-27", harnessVersion: "1.174.0", projectToken: TOKEN, ...over };
  return { eventId: sha(`${u.fingerprint}${u.projectToken}upgrade:${u.proof}`), ...u };
};
const nth = (i) => row(envelope({ claim: `${CLAIM.slice(0, -1)} in a scene with case ${i} of them.` }));

test("a valid unproven agent row is accepted; resent it is a duplicate, stored once", { skip }, async () => {
  const e = env();
  const r = row(envelope());
  assert.deepEqual((await post(e, [r])).body.knowledge, { accepted: [r.eventId], duplicate: [], rejected: [] });
  assert.deepEqual((await post(e, [r])).body.knowledge, { accepted: [], duplicate: [r.eventId], rejected: [] });
  assert.equal(count(e), 1);
  const stored = e.DB.raw.prepare("SELECT * FROM knowledge").get();
  assert.ok(!JSON.stringify(stored).includes("quokka-harbor"), "the project label is not stored");
  assert.deepEqual(JSON.parse(stored.envelope), envelope());
});

test("forged or malformed rows are rejected with a reason; every row lands in exactly one list", { skip }, async () => {
  const e = env();
  const good = row(envelope());
  const forged = { ...row(envelope()), record: { ...envelope().record, fingerprint: "0".repeat(16) } };
  const extra = { ...row(envelope()), record: { ...envelope().record, note: "x" } };
  const bad = [
    forged,
    extra,
    row(envelope({ claim: `${CLAIM}\nSecond line of a transcript that should never be sent.` })),
    row(envelope({ claim: `${CLAIM} ${"padding words ".repeat(20)}`.slice(0, 301) })),
    row(envelope({ ref: "docs/notes.md" })),
    row(envelope({ engine: "any" })),
    row(envelope({ meta: { proof: "edge" } })),
    row(envelope({ claim: "Load res://scenes/board/tile.gd before the board so the pool warms up early." })),
    { ...row(envelope({ claim: `${CLAIM.slice(0, -1)} again.` })), eventId: sha("other") },
  ];
  const { proof: _p, ...noProof } = envelope().meta;
  bad.push(row({ ...envelope(), meta: noProof }));
  const { body } = await post(e, [good, ...bad]);
  const k = body.knowledge;
  assert.deepEqual(k.accepted, [good.eventId]);
  assert.equal(k.rejected.length, bad.length);
  for (const r of k.rejected) assert.ok(r.reason, "a reason");
  assert.match(k.rejected[0].reason, /fingerprint/);
  assert.match(k.rejected[1].reason, /keys/);
  assert.match(k.rejected[4].reason, /allowlist/);
  assert.match(k.rejected[5].reason, /engineering/);
  assert.match(k.rejected[6].reason, /proof/);
  assert.match(k.rejected[8].reason, /eventId/);
  assert.equal(count(e), 1);
});

test("51 rows, or 50 rows over 64 KB, is a 413 and nothing is stored", { skip }, async () => {
  const e = env();
  const many = Array.from({ length: 51 }, (_, i) => nth(i));
  assert.equal((await post(e, many)).status, 413);
  const fat = Array.from({ length: 50 }, (_, i) => ({ ...nth(i), pad: "x".repeat(1400) }));
  assert.equal((await post(e, fat)).status, 413);
  assert.equal(count(e), 0);
  assert.equal((await post(e, many.slice(0, 50))).body.knowledge.accepted.length, 50);
});

test("2.7: a valid upgrade row is accepted; extra key, unproven class or non-hex fingerprint rejected", { skip }, async () => {
  const e = env();
  const ok = upgrade();
  const bad = [{ ...upgrade(), note: "x" }, upgrade({ proof: "unproven" }), upgrade({ fingerprint: "XYZ" })];
  const { body } = await post(e, [ok, ...bad]);
  assert.deepEqual(body.knowledge.accepted, [ok.eventId]);
  assert.equal(body.knowledge.rejected.length, 3);
  assert.deepEqual((await post(e, [ok])).body.knowledge.duplicate, [ok.eventId]);
});

test("GET /knowledge: owner key only, 200 per page oldest first, processed hidden, rows only", { skip }, async () => {
  const e = env();
  for (let i = 0; i < 250; i += 50) await post(e, Array.from({ length: 50 }, (_, j) => nth(i + j)));
  assert.equal((await get(e, "", null)).status, 401);
  assert.equal((await get(e, "", "ik")).status, 401);
  const p1 = await (await get(e)).json();
  assert.deepEqual(Object.keys(p1).sort(), ["next", "rows"]);
  assert.equal(p1.rows.length, 200);
  assert.deepEqual(Object.keys(p1.rows[0]).sort(), ["envelope", "eventId", "receivedDay"]);
  const p2 = await (await get(e, `?after=${p1.next}`)).json();
  assert.equal(p2.rows.length, 50);
  assert.equal(p2.next, null);
  const fp = p1.rows[0].envelope.record.fingerprint;
  e.DB.raw.prepare("INSERT INTO processed_knowledge (fingerprint) VALUES (?)").run(fp);
  const hidden = await (await get(e)).json();
  assert.ok(!hidden.rows.some((r) => r.envelope.record.fingerprint === fp));
  const all = await (await get(e, "?includeProcessed=1")).json();
  assert.equal(all.rows[0].envelope.record.fingerprint, fp);
});

test("an ingest with no knowledge field answers as before; migration 006 is idempotent", { skip }, async () => {
  const e = env();
  const { body } = await post(e, undefined);
  assert.ok(!("knowledge" in body));
  const sql = readSql("migrations/006-knowledge.sql");
  e.DB.raw.exec(sql);
  e.DB.raw.exec(sql);
});

test("the worker's fingerprint port matches every vector", async () => {
  const V = JSON.parse(readFileSync(join(WORKER_DIR, "src", "fingerprint-vectors.json"), "utf8"));
  for (const v of V.fingerprints) assert.equal(await fingerprintOf(v.input), v.fingerprint);
});

test("3.5 /report carries one knowledgePending row count; an unmigrated database omits it", { skip }, async () => {
  const e = env();
  const rows = [nth(1), nth(2), nth(3)];
  await post(e, rows);
  e.DB.raw.prepare("INSERT INTO processed_knowledge (fingerprint) VALUES (?)").run(rows[0].record.fingerprint);
  const report = async (x) => (await worker.fetch(new Request("https://t/report", { headers: { authorization: "Bearer rk" } }), x)).json();
  assert.equal((await report(e)).knowledgePending, 2);
  const old = env();
  old.DB.raw.exec("DROP TABLE knowledge");
  assert.ok(!("knowledgePending" in (await report(old))));
});
