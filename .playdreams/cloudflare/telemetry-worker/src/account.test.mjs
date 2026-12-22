// Name-free clients (no `project` in the batch) and the PD account link (migration 016).
// A batch without `project` is accepted and labelled by its projectId, so every per-project GROUP BY
// keys on the random id. A PD-key sender's rows carry pd-auth's stable userId as account_id (never
// the key, never a key hash); a legacy-key sender's rows carry none.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { PROJECT_EVENTS_SQL, projectInsightsSql } from "./projects.js";
import { clearVerifyCache } from "./sender.js";
import { LEGACY_SCHEMA, MIGRATION_016, PD_TEST_KEY, fakePdAuth, limiters, makeDb, readSql, sqliteAvailable } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const env = (DB, extra = {}) => ({ DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth({ ok: true, userId: "a7f3c2", login: "someone", scopes: ["telemetry"] }), ...limiters(DB), ...extra });
const post = (e, payload, { key = PD_TEST_KEY } = {}) =>
  worker.fetch(new Request("https://t/ingest", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-encoding": "gzip", "CF-Connecting-IP": "198.51.100.7" }, body: gzipSync(Buffer.from(JSON.stringify(payload))) }), e);
const ins = (i) => ({ ts: "2026-12-22T00:00:00.000Z", category: "friction", observation: `o${i}`, fingerprint: `f${i}`, eventId: `i${i}` });
const nameless = (projectId, n) => ({
  projectId,
  version: "1.200.0",
  sentAt: "2026-12-22T01:00:00Z",
  telemetry: [{ ts: "2026-12-22T00:00:00.000Z", kind: "mcp", ctx: {}, eventId: `${projectId}-e${n}` }],
  insights: [ins(`${projectId}-${n}`)],
  costs: [{ ts: "c", provider: "p", model: "m", eventId: `${projectId}-c${n}` }],
});
const rows = (DB, sql) => DB.raw.prepare(sql).all().map((r) => ({ ...r }));
const fresh = () => makeDb(readSql("schema.sql"));

test("a batch with no project name is stored, labelled and grouped by its projectId", { skip }, async () => {
  clearVerifyCache();
  const DB = fresh();
  const e = env(DB);
  for (const [pid, n] of [["p-aaa", 1], ["p-aaa", 2], ["p-bbb", 1]]) {
    const out = await (await post(e, nameless(pid, n))).json();
    assert.equal(out.ok, true);
    assert.deepEqual(out.reportingStatus, { status: "saved" });
  }
  const byProject = rows(DB, PROJECT_EVENTS_SQL).map((r) => [r.project, r.n]);
  assert.deepEqual(byProject.sort(), [["p-aaa", 2], ["p-bbb", 1]]);
  assert.deepEqual(rows(DB, projectInsightsSql("")).map((r) => [r.project, r.n]).sort(), [["p-aaa", 2], ["p-bbb", 1]]);
  assert.deepEqual(rows(DB, "SELECT project_id, project FROM project_status ORDER BY project_id"), [
    { project_id: "p-aaa", project: "p-aaa" },
    { project_id: "p-bbb", project: "p-bbb" },
  ]);
});

test("an old client that still sends the name keeps its label", { skip }, async () => {
  clearVerifyCache();
  const DB = fresh();
  await post(env(DB), { ...nameless("p-old", 1), project: "legacy-game" });
  assert.deepEqual(rows(DB, "SELECT DISTINCT project, project_id FROM events"), [{ project: "legacy-game", project_id: "p-old" }]);
});

test("PD-key rows carry pd-auth's userId as account_id; never the key or its hash", { skip }, async () => {
  clearVerifyCache();
  const DB = fresh();
  await post(env(DB), nameless("p-acc", 1));
  for (const t of ["events", "insights", "aux", "project_status"])
    assert.deepEqual(rows(DB, `SELECT DISTINCT account_id FROM ${t}`), [{ account_id: "a7f3c2" }], t);
  const dump = JSON.stringify(["events", "insights", "aux", "project_status"].flatMap((t) => rows(DB, `SELECT * FROM ${t}`)));
  assert.equal(dump.includes(PD_TEST_KEY), false);
  assert.equal(dump.includes(createHash("sha256").update(PD_TEST_KEY).digest("hex")), false);
});

test("a verify answer without a userId, and a legacy-key sender, store no account", { skip }, async () => {
  clearVerifyCache();
  const DB = fresh();
  const lenient = env(DB, { TELEMETRY_SCOPE: "lenient", PD_AUTH: fakePdAuth({ ok: false, reason: "scope-forbidden" }) });
  assert.equal((await post(lenient, nameless("p-nouser", 1))).status, 200);
  clearVerifyCache();
  await post(env(DB), nameless("p-legacy", 1), { key: "ik" });
  assert.deepEqual(rows(DB, "SELECT DISTINCT project_id, account_id FROM events ORDER BY project_id"), [
    { project_id: "p-legacy", account_id: "" },
    { project_id: "p-nouser", account_id: "" },
  ]);
});

test("migration 016 adds account_id to a live-shape database; old rows read as ''", { skip }, async () => {
  clearVerifyCache();
  const m = (f) => readSql(`migrations/${f}`);
  const DB = makeDb(LEGACY_SCHEMA, m("004-event-identity.sql"), m("009-insight-attachment.sql"), m("013-lean-indexes.sql"), readSql(MIGRATION_016));
  DB.raw.exec("INSERT INTO events (project, ts, kind) VALUES ('old-name', 't', 'mcp')");
  await post(env(DB), nameless("p-mig", 1));
  assert.deepEqual(rows(DB, "SELECT project, account_id FROM events ORDER BY id"), [
    { project: "old-name", account_id: "" },
    { project: "p-mig", account_id: "a7f3c2" },
  ]);
});

const report = async (e, qs) => {
  const res = await worker.fetch(new Request(`https://t/report${qs}`, { headers: { authorization: "Bearer rk" } }), e);
  return { status: res.status, body: await res.json() };
};

test("/report filters by projectId and by account, and lists events per project and account", { skip }, async () => {
  clearVerifyCache();
  const DB = fresh();
  const userOf = (id) => fakePdAuth({ ok: true, userId: id, scopes: ["telemetry"] });
  await post(env(DB, { PD_AUTH: userOf("acc-1") }), nameless("p-aaa", 1));
  clearVerifyCache();
  await post(env(DB, { PD_AUTH: userOf("acc-2") }), nameless("p-aaa", 2));
  clearVerifyCache();
  await post(env(DB, { PD_AUTH: userOf("acc-2") }), nameless("p-bbb", 1));
  const e = env(DB);
  const all = (await report(e, "")).body;
  assert.deepEqual(all.projectAccounts.map((r) => [r.project_id, r.account_id, r.n]).sort(), [["p-aaa", "acc-1", 1], ["p-aaa", "acc-2", 1], ["p-bbb", "acc-2", 1]]);
  const byProject = (await report(e, "?projectId=p-aaa")).body;
  assert.deepEqual([...new Set(byProject.insightRows.map((r) => r.project_id))], ["p-aaa"]);
  assert.equal(byProject.insightRows.length, 2);
  assert.deepEqual([...new Set(byProject.rawEvents.map((r) => r.project_id))], ["p-aaa"]);
  assert.deepEqual(byProject.range, { from: "", to: "", projectId: "p-aaa" });
  const byAccount = (await report(e, "?account=acc-2")).body;
  assert.deepEqual(byAccount.insightRows.map((r) => r.project_id).sort(), ["p-aaa", "p-bbb"]);
  assert.deepEqual([...new Set(byAccount.rawAux.map((r) => r.account_id))], ["acc-2"]);
  const both = (await report(e, "?projectId=p-aaa&account=acc-1")).body;
  assert.deepEqual(both.insightRows.map((r) => [r.project_id, r.account_id]), [["p-aaa", "acc-1"]]);
  assert.equal((await report(e, "?account=x'%20OR%201=1--")).status, 400, "a filter value never reaches SQL unchecked");
});

test("a named projectId is a project per account: (account, projectId) keys the status row", { skip }, async () => {
  clearVerifyCache();
  const DB = fresh();
  const userOf = (id) => fakePdAuth({ ok: true, userId: id, scopes: ["telemetry"] });
  // Before 016 / a legacy upload: an account-less row; the first PD-account upload claims it.
  DB.raw.exec("INSERT INTO project_status (project_id, project, version, reporting, last_seen) VALUES ('My Game', 'My Game', '1.0.0', 'on', 't0')");
  for (const [n, acc] of ["acc-1", "acc-2", "acc-1"].entries()) {
    clearVerifyCache();
    const out = await (await post(env(DB, { PD_AUTH: userOf(acc) }), nameless("My Game", n))).json();
    assert.deepEqual(out.reportingStatus, { status: "saved" }, acc);
  }
  assert.deepEqual(rows(DB, "SELECT project_id, account_id FROM project_status ORDER BY account_id"), [
    { project_id: "My Game", account_id: "acc-1" },
    { project_id: "My Game", account_id: "acc-2" },
  ]);
  const named = await (await worker.fetch(new Request("https://t/report?projectId=My%20Game&account=acc-2", { headers: { authorization: "Bearer rk" } }), env(DB))).json();
  assert.deepEqual(named.insightRows.map((r) => [r.project_id, r.account_id]), [["My Game", "acc-2"]]);
});
