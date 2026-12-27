// The PD key link (migration 016): a PD-key sender's event, insight and aux rows carry key_id, the
// 8-hex prefix of the key's SHA-256 exactly as pd-auth derives its key id (harness-dev/mcp-servers/
// pd-auth/src/keys.mjs sha256Hex + keyIdOf), so a row joins pd-auth's key table. Never the raw key or
// the full hash; '' for a legacy-key sender. /report filters by ?keyId= (8 lowercase hex, else 400).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { clearVerifyCache } from "./sender.js";
import { LEGACY_SCHEMA, MIGRATION_016, PD_TEST_KEY, WORKER_DIR, fakePdAuth, limiters, makeDb, readSql, sqliteAvailable } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const KEY_B = `pdk_${"B".repeat(43)}`;
const fullHash = (k) => createHash("sha256").update(k).digest("hex");
// pd-auth's own derivation when its source is present (the dev repo); else the same rule, literally.
const PD_AUTH_KEYS = join(WORKER_DIR, "..", "..", "..", "harness-dev", "mcp-servers", "pd-auth", "src", "keys.mjs");
const pdAuth = existsSync(PD_AUTH_KEYS) ? await import(pathToFileURL(PD_AUTH_KEYS).href) : null;
const keyIdOf = async (k) => (pdAuth ? pdAuth.keyIdOf(await pdAuth.sha256Hex(k)) : fullHash(k).slice(0, 8));

const env = (DB, extra = {}) => ({ DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth({ ok: true, userId: "acc-1", scopes: ["telemetry"] }), ...limiters(DB), ...extra });
const post = (e, payload, key = PD_TEST_KEY) =>
  worker.fetch(new Request("https://t/ingest", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-encoding": "gzip", "CF-Connecting-IP": "198.51.100.9" }, body: gzipSync(Buffer.from(JSON.stringify(payload))) }), e);
const batch = (projectId, n) => ({
  projectId,
  version: "1.211.0",
  sentAt: "2026-12-22T01:00:00Z",
  telemetry: [{ ts: "2026-12-22T00:00:00.000Z", kind: "mcp", ctx: {}, eventId: `${projectId}-e${n}` }],
  insights: [{ ts: "2026-12-22T00:00:00.000Z", category: "friction", observation: `o${projectId}${n}`, fingerprint: `f${projectId}${n}`, eventId: `${projectId}-i${n}` }],
  costs: [{ ts: "2026-12-22T00:00:00.000Z", provider: "p", model: "m", eventId: `${projectId}-c${n}` }],
});
const rows = (DB, sql) => DB.raw.prepare(sql).all().map((r) => ({ ...r }));
const TABLES = ["events", "insights", "aux"];
const report = async (e, qs) => {
  const res = await worker.fetch(new Request(`https://t/report${qs}`, { headers: { authorization: "Bearer rk" } }), e);
  return { status: res.status, body: await res.json() };
};

test("the fixture key's id is pd-auth's: the first 8 hex of the key's SHA-256", async () => {
  assert.equal(await keyIdOf(PD_TEST_KEY), fullHash(PD_TEST_KEY).slice(0, 8));
  assert.match(await keyIdOf(PD_TEST_KEY), /^[0-9a-f]{8}$/);
});

test("PD-key rows carry pd-auth's key id; never the raw key or the full hash", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  assert.equal((await post(env(DB), batch("p-key", 1))).status, 200);
  const want = await keyIdOf(PD_TEST_KEY);
  for (const t of TABLES) assert.deepEqual(rows(DB, `SELECT DISTINCT key_id, account_id FROM ${t}`), [{ key_id: want, account_id: "acc-1" }], t);
  const dump = JSON.stringify([...TABLES, "project_status"].flatMap((t) => rows(DB, `SELECT * FROM ${t}`)));
  assert.equal(dump.includes(PD_TEST_KEY), false, "raw key stored");
  assert.equal(dump.includes(fullHash(PD_TEST_KEY).slice(0, 9)), false, "more than the 8-char prefix stored");
});

test("a legacy shared-key sender stores no key id", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  assert.equal((await post(env(DB), batch("p-legacy", 1), "ik")).status, 200);
  for (const t of TABLES) assert.deepEqual(rows(DB, `SELECT DISTINCT key_id FROM ${t}`), [{ key_id: "" }], t);
});

test("migration 016 adds key_id to a live-shape database; old rows read as ''", { skip }, async () => {
  clearVerifyCache();
  const m = (f) => readSql(`migrations/${f}`);
  const DB = makeDb(LEGACY_SCHEMA, m("004-event-identity.sql"), m("009-insight-attachment.sql"), m("013-lean-indexes.sql"), readSql(MIGRATION_016));
  DB.raw.exec("INSERT INTO events (project, ts, kind) VALUES ('old', 't', 'mcp')");
  await post(env(DB), batch("p-mig", 1));
  assert.deepEqual(rows(DB, "SELECT project, key_id FROM events ORDER BY id"), [
    { project: "old", key_id: "" },
    { project: "p-mig", key_id: await keyIdOf(PD_TEST_KEY) },
  ]);
});

test("/report filters by keyId, combines with projectId, and lists events per project, account and key", { skip }, async () => {
  clearVerifyCache();
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  await post(e, batch("p-aaa", 1));
  clearVerifyCache();
  await post(e, batch("p-aaa", 2), KEY_B);
  clearVerifyCache();
  await post(e, batch("p-bbb", 1), KEY_B);
  const [a, b] = [await keyIdOf(PD_TEST_KEY), await keyIdOf(KEY_B)];
  const all = (await report(e, "")).body;
  assert.deepEqual(all.projectKeys.map((r) => [r.project_id, r.account_id, r.key_id, r.n]).sort(), [["p-aaa", "acc-1", a, 1], ["p-aaa", "acc-1", b, 1], ["p-bbb", "acc-1", b, 1]].sort());
  const byKey = (await report(e, `?keyId=${b}`)).body;
  assert.deepEqual(byKey.insightRows.map((r) => [r.project_id, r.key_id]).sort(), [["p-aaa", b], ["p-bbb", b]]);
  assert.deepEqual([...new Set(byKey.rawEvents.map((r) => r.key_id))], [b]);
  assert.deepEqual([...new Set(byKey.rawAux.map((r) => r.key_id))], [b]);
  assert.deepEqual(byKey.range, { from: "", to: "", keyId: b });
  const both = (await report(e, `?keyId=${b}&projectId=p-aaa&account=acc-1&from=2026-12-01&to=2026-12-31`)).body;
  assert.deepEqual(both.insightRows.map((r) => [r.project_id, r.key_id]), [["p-aaa", b]]);
  assert.equal((await report(e, `?keyId=${a}&projectId=p-bbb`)).body.rawEvents.length, 0);
});

test("/report refuses a keyId that is not exactly 8 lowercase hex", { skip }, async () => {
  const e = env(makeDb(readSql("schema.sql")));
  for (const bad of ["ABCDEF12", "abcdef1", "abcdef123", "abcdefg1", "abcd ef1", "x'%20OR%201=1--"]) {
    const out = await report(e, `?keyId=${bad}`);
    assert.equal(out.status, 400, bad);
    assert.match(out.body.error, /keyId/);
  }
});
