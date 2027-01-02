// Daily D1 write budgets, the sender blocklist and retention (migration 012). Counters live in
// `ingest_daily` (day, bucket): a sender's 32-hex id, or a reserved bucket — '*global' (all
// traffic), '*legacy' (traffic on the baked legacy key), '*capability' (POST /capability),
// 'mint:<sender>' (new project_status rows that sender created today). The `rows` column holds
// ESTIMATED D1 ROWS WRITTEN (src/write-cost.js: each row costs 1 + its table's indexes, plus a fixed
// per-request overhead), not payload rows, so a status-only request costs too. A request's charges
// are ONE conditional statement that checks every applicable cap and charges every bucket only when
// all pass, so a refused request writes no row at all. A D1 error refuses too (fail closed).
//
// The defaults are sized for Workers PAID (50M D1 rows written a month included): ingest within
// DAILY_GLOBAL_WRITES (1.5M) and retention within DAILY_RETENTION_WRITES (150k) is 49.5M a month at
// most, reached only under a flood. All are overridable with the DAILY_* vars in wrangler.toml; on
// Workers FREE (100k a day for the whole account) use FREE_PLAN_CAPS (README "Daily caps").
import { WRITE_COST } from "./write-cost.js";

export const DEFAULTS = Object.freeze({
  DAILY_SENDER_WRITES: 150_000,
  DAILY_GLOBAL_WRITES: 1_500_000,
  DAILY_LEGACY_WRITES: 50_000,
  DAILY_CAPABILITY_WRITES: 20_000, // inside the global ceiling
  DAILY_RETENTION_WRITES: 150_000, // the daily cron's deletes, outside the ingest ceiling
  DAILY_MINTS: 10,
});
// The Workers Free fallback: ingest 40k + retention 10k leaves half of the account's 100k a day to
// pd-auth and asset-bank. Set these as the DAILY_* vars to run on Free.
export const FREE_PLAN_CAPS = Object.freeze({
  DAILY_SENDER_WRITES: 10_000,
  DAILY_GLOBAL_WRITES: 40_000,
  DAILY_LEGACY_WRITES: 5_000,
  DAILY_CAPABILITY_WRITES: 2_000,
  DAILY_RETENTION_WRITES: 10_000,
  DAILY_MINTS: 10,
});
export const RETENTION_DAYS = 180; // events + aux; insights, capability reports and knowledge are kept
export const DAILY_KEEP_DAYS = 7; // ingest_daily rows (they hold sender ids)
export const SENDER_RE = /^[0-9a-f]{32}$/;

export const capOf = (env, name) => {
  const n = Number(env?.[name]);
  return Number.isInteger(n) && n > 0 ? n : DEFAULTS[name];
};
export const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

// ONE statement checks every cap and charges every bucket, or touches no row. Its SELECT reads
// ingest_daily, so SQLite materialises it before the first insert, and the NOT EXISTS over all the
// steps is uncorrelated with the row being inserted: every cap is judged against the counters as
// they stood before the statement. ?1 day, ?2 cost, then (bucket, cap) per step.
const chargeSql = (k) => `WITH s(bucket, cap) AS (VALUES ${Array.from({ length: k }, (_, i) => `(?${3 + 2 * i}, ?${4 + 2 * i})`).join(", ")})
  INSERT INTO ingest_daily (day, bucket, rows, requests)
  SELECT ?1, s.bucket, ?2, 1 FROM s WHERE NOT EXISTS (SELECT 1 FROM s o
    WHERE COALESCE((SELECT d.rows FROM ingest_daily d WHERE d.day = ?1 AND d.bucket = o.bucket), 0) + ?2 > o.cap)
  ON CONFLICT (day, bucket) DO UPDATE SET rows = rows + ?2, requests = requests + 1`;

// Which step refused, read after a refusal (a read writes nothing): the first over its cap, else
// the last (another request took the room between the two statements).
async function refusedScope(db, day, steps, n) {
  const marks = steps.map(() => "?").join(", ");
  const { results } = await db.prepare(`SELECT bucket, rows FROM ingest_daily WHERE day = ? AND bucket IN (${marks})`).bind(day, ...steps.map((s) => s[1])).all();
  const used = new Map(results.map((r) => [r.bucket, Number(r.rows)]));
  return (steps.find(([, bucket, cap]) => (used.get(bucket) ?? 0) + n > cap) ?? steps[steps.length - 1])[0];
}

// Charge `n` estimated writes to every [scope, bucket, cap] step, all or none: a refusal changes no
// row. null when admitted, else {scope, tooBig}: tooBig = the request alone exceeds that cap, so it
// can never fit (the worker answers 413 and the client splits it), else 429 until tomorrow. A D1
// error refuses (fail closed).
async function chargeSteps(db, steps, n, now) {
  const big = steps.find(([, , cap]) => n > cap);
  if (big) return { scope: big[0], tooBig: true };
  const day = dayOf(now);
  try {
    const res = await db.prepare(chargeSql(steps.length)).bind(day, n, ...steps.flatMap(([, bucket, cap]) => [bucket, cap])).run();
    if (Number(res.meta?.changes ?? 0) > 0) return null;
    return { scope: await refusedScope(db, day, steps, n), tooBig: false };
  } catch {
    return { scope: steps[0][0], tooBig: false };
  }
}

/** Charge an /ingest request's estimated writes to the sender, the legacy pool (legacy key) and the global pool. */
export const chargeWrites = (env, { sender, legacy }, n, now = Date.now()) =>
  chargeSteps(
    env.DB,
    [
      ["sender", sender, capOf(env, "DAILY_SENDER_WRITES")],
      ...(legacy ? [["legacy", "*legacy", capOf(env, "DAILY_LEGACY_WRITES")]] : []),
      ["global", "*global", capOf(env, "DAILY_GLOBAL_WRITES")],
    ],
    n,
    now,
  );

/** Charge a capability request's estimated writes to the capability pool and the global pool (no sender). */
export const chargeCapability = (env, n, now = Date.now()) =>
  chargeSteps(
    env.DB,
    [
      ["capability", "*capability", capOf(env, "DAILY_CAPABILITY_WRITES")],
      ["global", "*global", capOf(env, "DAILY_GLOBAL_WRITES")],
    ],
    n,
    now,
  );

// The in-batch mint reservation (src/ingest.js): reserves one of the sender's DAILY_MINTS for today
// only while no project_status row exists for the id; changes() is 1 exactly when it reserved.
export const MINT_RESERVE = `INSERT INTO ingest_daily (day, bucket, rows, requests)
  SELECT ?1, ?2, 1, 1 WHERE NOT EXISTS (SELECT 1 FROM project_status WHERE project_id = ?3 AND (?5 = '' OR account_id IN (?5, '')))
  ON CONFLICT (day, bucket) DO UPDATE SET rows = rows + 1, requests = requests + 1 WHERE rows + 1 <= ?4`;
// ?5 = the sender's account (migration 016): a row of its own, or the account-less row it will claim.
export const mintArgs = (env, sender, projectId, now = Date.now(), account = "") => [dayOf(now), `mint:${sender}`, projectId, capOf(env, "DAILY_MINTS"), account];

/** True when the sender is blocklisted; null on a D1 error (the caller refuses: fail closed). */
export async function isBlocked(db, sender) {
  try {
    return (await db.prepare("SELECT 1 x FROM sender_blocklist WHERE sender = ?").bind(sender).first()) !== null;
  } catch {
    return null;
  }
}

// ── owner routes (REPORT_KEY): GET /senders, POST /senders/block, POST /senders/unblock ──
export async function topSenders(env, url, now = Date.now()) {
  const day = url.searchParams.get("day") || dayOf(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: "bad-day" };
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 20));
  const db = env.DB;
  const { results: top } = await db
    .prepare(`SELECT d.bucket sender, d.rows, d.requests, (b.sender IS NOT NULL) blocked FROM ingest_daily d
      LEFT JOIN sender_blocklist b ON b.sender = d.bucket
      WHERE d.day = ? AND d.bucket NOT LIKE '*%' AND d.bucket NOT LIKE 'mint:%' ORDER BY d.rows DESC LIMIT ?`)
    .bind(day, limit)
    .all();
  const { results: pools } = await db.prepare("SELECT bucket, rows, requests FROM ingest_daily WHERE day = ? AND bucket LIKE '*%'").bind(day).all();
  const { results: blocked } = await db.prepare("SELECT sender, reason, blocked_at FROM sender_blocklist ORDER BY blocked_at DESC").all();
  const pool = (b) => pools.find((p) => p.bucket === b) ?? { rows: 0, requests: 0 };
  const caps = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, capOf(env, k)]));
  return { day, top: top.map((r) => ({ ...r, blocked: !!r.blocked })), global: pool("*global"), legacy: pool("*legacy"), capability: pool("*capability"), blocked, caps, legacyIngest: env.LEGACY_INGEST === "on" };
}

export async function setBlocked(env, req, block) {
  let body;
  try {
    body = await req.json();
  } catch {
    return { status: 400, body: { error: "bad-json" } };
  }
  const sender = typeof body?.sender === "string" ? body.sender.toLowerCase() : "";
  if (!SENDER_RE.test(sender)) return { status: 400, body: { error: "bad-sender" } };
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 200) : "";
  const stmt = block
    ? env.DB.prepare("INSERT INTO sender_blocklist (sender, reason, blocked_at) VALUES (?, ?, ?) ON CONFLICT(sender) DO UPDATE SET reason = excluded.reason").bind(sender, reason, new Date().toISOString())
    : env.DB.prepare("DELETE FROM sender_blocklist WHERE sender = ?").bind(sender);
  const res = await stmt.run();
  return { status: 200, body: { ok: true, sender, blocked: block, changed: Number(res.meta?.changes ?? 0) } };
}

// ── cron ──
/** Rows deleted per table per daily run, so one run's writes stay within DAILY_RETENTION_WRITES. */
export function retentionBatches(env) {
  const w = capOf(env, "DAILY_RETENTION_WRITES");
  return { daily: Math.floor(w / 10), events: Math.floor((w * 0.45) / WRITE_COST.events), aux: Math.floor((w * 0.45) / WRITE_COST.aux) };
}

/** Daily: drop events/aux ingested more than RETENTION_DAYS ago and old counters, each within its batch. */
export async function pruneRetention(db, now = Date.now(), env = {}) {
  const cap = retentionBatches(env);
  const cutoff = new Date(now - RETENTION_DAYS * 86_400_000).toISOString().replace("T", " ").slice(0, 19);
  const out = {};
  for (const t of ["events", "aux"]) {
    const res = await db.prepare(`DELETE FROM ${t} WHERE id IN (SELECT id FROM ${t} WHERE ingested < ? LIMIT ?)`).bind(cutoff, cap[t]).run();
    out[t] = Number(res.meta?.changes ?? 0);
  }
  const dayCut = dayOf(now - DAILY_KEEP_DAYS * 86_400_000);
  const del = "DELETE FROM ingest_daily WHERE (day, bucket) IN (SELECT day, bucket FROM ingest_daily WHERE day < ? LIMIT ?)";
  out.daily = Number((await db.prepare(del).bind(dayCut, cap.daily).run()).meta?.changes ?? 0);
  return out;
}
