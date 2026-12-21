// Structural guard (doctrine Non-negotiable #8): every /report and /usage query, run through the
// repaired views on the real code path, must scale about linearly with the store. A row-value
// NOT IN in AUX_VIEW once rescanned aux for every row (~55M D1 rows read per report) and
// EXPLAIN QUERY PLAN did not show it, so this times each query at two store sizes instead.
// Linear work grows ~4x from SMALL to LARGE, n log n ~5x, quadratic ~16x. Queries too fast to time
// reliably at LARGE are skipped: a quadratic query at LARGE rows takes seconds, far above the floor.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakePdAuth, limiters, makeDb, readSql, sqliteAvailable } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const SMALL = 2000;
const LARGE = 8000;
const MAX_RATIO = 9;
const FLOOR_MS = 20;
const RUNS = 3;

const KINDS = ["mcp", "hookgate", "agent", "tool-run", "domain-route", "memory-replay"];
const SOURCES = ["cost", "run", "reply", "decision"];

// `rows` events and `rows` aux rows with every shape the repair views handle: id'd rows, id-less
// exact duplicates, id-less aux rows superseded by an id'd re-send, and NULL-ts aux rows.
function seed(DB, rows) {
  const db = DB.raw;
  const ev = db.prepare("INSERT INTO events (project, version, ts, kind, engine, genre, data, event_id, project_id, n) VALUES (?, ?, ?, ?, 'godot', 'puzzle', ?, ?, ?, 1)");
  const ax = db.prepare("INSERT INTO aux (project, version, source, ts, engine, genre, data, event_id, project_id) VALUES (?, ?, ?, ?, 'godot', 'puzzle', ?, ?, ?)");
  const ts = (i) => new Date(Date.UTC(2026, 9, 1) + i * 61_000).toISOString();
  db.exec("BEGIN");
  const evData = (i) => JSON.stringify({ server: `s${i % 7}`, tool: `t${i % 11}`, ok: i % 5 ? 1 : 0, match: i % 3 ? "direct" : "none", gate: "g", action: "block", agent: "jen", reasonCode: `r${i % 4}`, via: "skill", name: `k${i % 9}`, outcome: i % 6 ? "ok" : "fail", durationMs: i % 100, role: "dispatch:jen" });
  for (let i = 0; i < rows; i++) {
    const p = `game-${i % 20}`;
    const legacy = i % 10 < 3;
    // An id-less event with odd i is an exact copy of the one before it (a re-sent pre-0.6 batch).
    const j = legacy && i % 2 ? i - 1 : i;
    ev.run(`game-${j % 20}`, "1.193.0", ts(j), KINDS[j % KINDS.length], evData(j), legacy ? null : `e${i}`, `pid-${j % 20}`);
    const source = SOURCES[i % SOURCES.length];
    const auxData = JSON.stringify({ provider: "runcomfy", model: i % 4 ? "a/b" : "image-edit", outcome: "ok", failReason: i % 8 ? null : "nsfw", stage: "build", verdict: i % 2 ? "yes" : "" });
    const aTs = i % 20 === 0 ? null : ts(i);
    if (i % 10 < 4) ax.run(p, "1.150.0", source, aTs, auxData, null, "");
    else if (i % 10 < 6) ax.run(`game-${(i - 2) % 20}`, "1.193.0", SOURCES[(i - 2) % SOURCES.length], ts(i - 2), auxData, `a${i}`, "");
    else ax.run(p, "1.193.0", source, aTs, auxData, `a${i}`, "");
  }
  db.exec("COMMIT");
}
// Each SQL's fastest time over RUNS full /report + /usage passes, through the Worker.
async function timeQueries(DB) {
  const best = new Map();
  const wrap = (sql, st) => ({
    bind: (...a) => wrap(sql, st.bind(...a)),
    // The shim runs the statement synchronously inside all(), so the time to the returned promise
    // is this query alone (awaiting it would also count the queries Promise.all ran meanwhile).
    all: () => {
      const t = performance.now();
      const p = st.all();
      best.set(sql, Math.min(best.get(sql) ?? Infinity, performance.now() - t));
      return p;
    },
    first: (...a) => st.first(...a),
    run: (...a) => st.run(...a),
  });
  const spy = { ...DB, prepare: (sql) => wrap(sql, DB.prepare(sql)) };
  const env = { DB: spy, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", PD_AUTH: fakePdAuth(), ...limiters(DB) };
  for (let i = 0; i <= RUNS; i++) {
    if (i === 1) best.clear(); // the first pass warms up
    for (const path of ["/report", "/usage"]) {
      const res = await worker.fetch(new Request(`https://t${path}`, { headers: { authorization: "Bearer rk" } }), env);
      assert.equal(res.status, 200, path);
      await res.arrayBuffer();
    }
  }
  return best;
}

async function measure(rows) {
  const DB = makeDb(readSql("schema.sql"));
  seed(DB, rows);
  return timeQueries(DB);
}

test("every /report and /usage query scales about linearly with the store", { skip, timeout: 300_000 }, async () => {
  const small = await measure(SMALL);
  const large = await measure(LARGE);
  assert.ok(large.size >= 20, `the spy saw the report queries (${large.size})`);
  const slow = [];
  let totalSmall = 0;
  let totalLarge = 0;
  for (const [sql, ms] of large) {
    const s = small.get(sql) ?? 0;
    totalSmall += s;
    totalLarge += ms;
    if (ms >= FLOOR_MS && ms / Math.max(s, 0.5) > MAX_RATIO) slow.push(`${(ms / Math.max(s, 0.5)).toFixed(1)}x (${s.toFixed(1)} -> ${ms.toFixed(1)} ms): ${sql.slice(0, 200)}`);
  }
  assert.deepEqual(slow, [], `super-linear queries (${SMALL} -> ${LARGE} rows):\n${slow.join("\n")}`);
  if (totalLarge >= FLOOR_MS) assert.ok(totalLarge / totalSmall <= MAX_RATIO, `whole report ${totalSmall.toFixed(1)} -> ${totalLarge.toFixed(1)} ms`);
});

test("migration 015 restores idx_aux_resent after 013 dropped it, and AUX_VIEW's re-send lookup uses it", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"), readSql("migrations/013-lean-indexes.sql").replace(/^ALTER TABLE[^;]*;/m, ""), readSql("migrations/015-restore-aux-resent.sql"));
  const idx = DB.raw.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_aux_resent'").get();
  assert.match(idx?.sql ?? "", /ON aux\(project, source, ts\)\s+WHERE event_id IS NOT NULL/);
  const { AUX_VIEW } = await import("./repair.js");
  const plan = DB.raw.prepare(`EXPLAIN QUERY PLAN SELECT count(*) FROM ${AUX_VIEW} aux`).all().map((r) => r.detail).join("\n");
  assert.match(plan, /idx_aux_resent/);
  const fresh = makeDb(readSql("schema.sql"));
  assert.ok(fresh.raw.prepare("SELECT 1 FROM sqlite_master WHERE name='idx_aux_resent'").get(), "a fresh store has it too");
});
