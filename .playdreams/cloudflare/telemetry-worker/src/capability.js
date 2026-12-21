// Capability rows (capability-reporting plan, section 9.3): anonymous harness-capability reports,
// each arriving in a request of its own. They live in `capability_reports` (migration 010), a
// WITHOUT ROWID table keyed by the client's event_id (a sha256), so no sequential row id records
// their arrival order next to the project's identified rows. The table has no project columns at
// all; `ts` and `ingested` hold the UTC day only. A capability row in a batch whose meta names a
// project or project id is rejected (never stored), so the server never keeps one joined to a
// project even if a client sends it that way.
//
// POST /capability (capabilityIngest) is their own door: NO credential at all, so a report cannot be
// linked to the PD key, the pd-auth user or the sender id that identified uploads carry. Instead it
// has its own strict limits: CAPABILITY_LIMIT_PER_MIN requests per IP (the CAPABILITY_LIMITER binding),
// a 16 KB wire / 64 KB decompressed body, at most CAPABILITY_MAX_ROWS rows, every row a capability
// row and the batch anonymous, and its estimated writes charged to the '*capability' pool inside the
// global daily ceiling (src/budget.js). Nothing about the sender is stored.
import { LimitError, ROW_ARRAYS, objectsOf, readLimitedBody } from "./body-limit.js";
import { chargeCapability } from "./budget.js";
import { rateAllowed } from "./ingest-limit.js";
import { capabilityCostOf } from "./write-cost.js";

export const CAPABILITY_LIMIT_PER_MIN = 3;
export const CAPABILITY_MAX_ROWS = 20;
export const CAPABILITY_MAX_WIRE = 16 * 1024;
export const CAPABILITY_MAX_JSON = 64 * 1024;

export const CAPABILITY = "capability";
export const isCapability = (r) => r?.category === CAPABILITY;
const DAY = /^(\d{4}-\d{2}-\d{2})/;
const s = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
const dayOf = (ts) => {
  const m = DAY.exec(s(ts, 40));
  return m ? `${m[1]}T00:00:00.000Z` : "";
};

const INSERT =
  "INSERT OR IGNORE INTO capability_reports (event_id, version, ts, category, observation, suggestion, severity, fingerprint, ingested) VALUES (?,?,?,?,?,?,?,?, date('now') || ' 00:00:00')";

/** The insert statements of a batch's capability rows, and how many were rejected. */
export function capabilityStatements(env, body, rows) {
  const anonymous = !s(body?.project, 256) && !s(body?.projectId, 64);
  const stmt = rows.length ? env.DB.prepare(INSERT) : null;
  const stmts = [];
  let rejected = 0;
  for (const r of rows) {
    const id = s(r?.eventId, 128);
    if (!anonymous || !id) {
      rejected++;
      continue;
    }
    stmts.push(stmt.bind(id, s(body.version, 40), dayOf(r.ts), CAPABILITY, s(r.observation, 4096), s(r.suggestion, 4096), s(r.severity, 16) || "info", s(r.fingerprint, 128)));
  }
  return { stmts, rejected };
}

const no = (status, error, extra = {}) => ({ status, body: { error, ...extra } });

/** POST /capability: {status, body}. Cheapest refusal first: IP limit, body, shape, budget, store. */
export async function capabilityIngest(req, env, now = Date.now()) {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  if (!(await rateAllowed(env.CAPABILITY_LIMITER, `cap:${ip}`, env.REPORT_KEY ?? ""))) return no(429, "rate-limited");
  let body;
  try {
    body = await readLimitedBody(req, { wire: CAPABILITY_MAX_WIRE, json: CAPABILITY_MAX_JSON });
  } catch (e) {
    if (e instanceof LimitError) return no(e.status, e.code);
    throw e;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return no(400, "bad-body");
  for (const k of ROW_ARRAYS) {
    if (body[k] !== undefined && !Array.isArray(body[k])) return no(400, `bad-${k}`);
    if (k !== "insights" && body[k]?.length) return no(400, "capability-only");
  }
  const rows = objectsOf(body.insights);
  if (!rows.length || rows.length !== body.insights.length) return no(400, "bad-insights");
  if (rows.length > CAPABILITY_MAX_ROWS) return no(413, "too-many-rows");
  if (!rows.every(isCapability)) return no(400, "capability-only");
  if (s(body.project, 256) || s(body.projectId, 64)) return no(400, "not-anonymous");
  const refused = await chargeCapability(env, capabilityCostOf(rows.length), now);
  if (refused) return no(refused.tooBig ? 413 : 429, refused.tooBig ? "request-over-budget" : "daily-budget", { scope: refused.scope });
  const cap = capabilityStatements(env, body, rows);
  let results;
  try {
    results = cap.stmts.length ? await env.DB.batch(cap.stmts) : [];
  } catch {
    return no(503, "store-unavailable");
  }
  const inserted = results.reduce((n, r) => n + Number(r?.meta?.changes ?? 0), 0);
  return { status: 200, body: { ok: true, insights: rows.length, inserted, ...(cap.rejected ? { capabilityRejected: cap.rejected } : {}) } };
}

const NOT_ARCHIVED = " WHERE NOT EXISTS (SELECT 1 FROM processed_insights p WHERE p.fingerprint = c.fingerprint)";

/**
 * Capability rows in the /report insightRows shape (`project` is always ''), newest day first,
 * then by event_id — never by arrival. [] when the table does not exist yet (pre-migration).
 */
export async function capabilityReportRows(env, includeProcessed, cap) {
  try {
    const where = includeProcessed ? "" : NOT_ARCHIVED;
    const sql = `SELECT '' project, version, ts, category, observation, suggestion, severity, fingerprint FROM capability_reports c${where} ORDER BY ts DESC, event_id LIMIT ${cap}`;
    return (await env.DB.prepare(sql).all()).results;
  } catch {
    return [];
  }
}

/** How many capability rows the tally counts (the row list is capped); 0 before migration 010. */
export async function capabilityReportCount(env, includeProcessed) {
  try {
    const where = includeProcessed ? "" : NOT_ARCHIVED;
    return Number((await env.DB.prepare(`SELECT count(*) n FROM capability_reports c${where}`).first())?.n ?? 0);
  } catch {
    return 0;
  }
}
