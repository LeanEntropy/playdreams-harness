// A D1 stand-in over node:sqlite, for the worker tests only (D1 IS SQLite; the subset the worker
// uses is prepare/bind/all/run/batch). Returns null when node:sqlite is unavailable (Node < 22.5),
// so the tests skip rather than fail on an older runtime.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  /* older Node: the worker tests skip */
}
export const sqliteAvailable = !!DatabaseSync;

const HERE = dirname(fileURLToPath(import.meta.url));
export const WORKER_DIR = join(HERE, "..");
export const readSql = (rel) => readFileSync(join(WORKER_DIR, rel), "utf8");

// The pre-0.6 production shape (schema.sql at v1.166.0 + migrations 002/003), to prove
// migration 004 applies to the live database and keeps old clients working. Kept at that shape on
// purpose: a test that ingests insights over it applies the later column migrations too
// (MIGRATION_009 adds insights.attachment, which every insight insert names).
export const MIGRATION_009 = "migrations/009-insight-attachment.sql";
// events.n (coalesced count) + the index drops: every Worker that ingests or reports needs it.
export const MIGRATION_013 = "migrations/013-lean-indexes.sql";
// events/insights/aux/project_status.account_id (the PD account link): every Worker that ingests needs it.
export const MIGRATION_016 = "migrations/016-account-id.sql";
export const LEGACY_SCHEMA = `
CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, version TEXT DEFAULT '', ts TEXT NOT NULL, kind TEXT NOT NULL, engine TEXT DEFAULT '', genre TEXT DEFAULT '', lane TEXT DEFAULT '', stage TEXT DEFAULT '', data TEXT NOT NULL DEFAULT '{}', ingested TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE insights (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, version TEXT DEFAULT '', ts TEXT NOT NULL, category TEXT NOT NULL, observation TEXT NOT NULL, suggestion TEXT DEFAULT '', severity TEXT DEFAULT 'info', fingerprint TEXT DEFAULT '', ingested TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE processed_insights (fingerprint TEXT NOT NULL PRIMARY KEY, processed_at TEXT NOT NULL DEFAULT (datetime('now')), harvest TEXT NOT NULL DEFAULT '', note TEXT DEFAULT '');
CREATE TABLE aux (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, version TEXT DEFAULT '', source TEXT NOT NULL, ts TEXT, engine TEXT DEFAULT '', genre TEXT DEFAULT '', data TEXT NOT NULL DEFAULT '{}', ingested TEXT NOT NULL DEFAULT (datetime('now')));
`;

// The ingest guard tables (migration 012) are applied to every test database: the Worker fails
// closed without them, and the deploy order (migrate first) guarantees them in production.
// makeBareDb skips them, for the fail-closed tests.
const GUARD_SQL = () => readSql("migrations/012-ingest-budget.sql");

// Stand-ins for the Workers Rate Limiting bindings (src/ingest-limit.js): `limit` admits `limit`
// calls per key, ever (a test never spans a minute). State hangs off the DB, so every env built over
// one test database shares it, as the D1 limiter rows did. Spread into a test env: {DB, ...limiters(DB)}.
export const LIMITS = Object.freeze({ ADMIT_LIMITER: 60, SENDER_LIMITER: 120, LEGACY_LIMITER: 20, CAPABILITY_LIMITER: 3 });
const limiterState = new WeakMap();
export function fakeLimiter(limit, counts = new Map()) {
  const calls = [];
  return { calls, limit: async ({ key }) => (calls.push(key), counts.set(key, (counts.get(key) ?? 0) + 1), { success: counts.get(key) <= limit }) };
}
export function limiters(DB) {
  if (!limiterState.has(DB)) limiterState.set(DB, Object.fromEntries(Object.entries(LIMITS).map(([k, n]) => [k, fakeLimiter(n)])));
  return limiterState.get(DB);
}
export const makeDb = (...sqlTexts) => makeBareDb(...sqlTexts, GUARD_SQL());

// A PD-key-shaped test key and a pd-auth stand-in (src/sender.js calls env.PD_AUTH.verify).
export const PD_TEST_KEY = `pdk_${"A".repeat(43)}`;
export function fakePdAuth(answer = { ok: true, userId: "u1", login: "someone", scopes: ["pd-gdk"] }) {
  const calls = [];
  return { calls, verify: async (...args) => (calls.push(args), typeof answer === "function" ? answer(...args) : answer) };
}

export function makeBareDb(...sqlTexts) {
  const db = new DatabaseSync(":memory:");
  for (const s of sqlTexts) db.exec(s);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => runNow(sql, args),
    first: async () => db.prepare(sql).get(...args) ?? null,
    _run: () => runNow(sql, args),
  });
  const runNow = (sql, args) => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => {
      db.exec("BEGIN");
      try {
        const out = stmts.map((s) => s._run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
