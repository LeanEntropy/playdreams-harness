// GET /usage — the fleet usage aggregate (plan 2026-10-23, step 4.3). Owner-only (REPORT_KEY).
// Every number is a server-side GROUP BY over a date range, so the raw-row cap of /report never
// applies. Deliberately has NO project dimension: it answers "how is the harness used and where
// does it fail", never "what did project X do".
//
//   GET /usage?from=YYYY-MM-DD&to=YYYY-MM-DD   (both optional, inclusive UTC days)
//
// Reads `events` / `aux` through the repaired views (src/repair.js), like /report.
import { repaired } from "./repair.js";

// The `via` vocabulary the client writes (lib/telemetry-enums.mjs). Anything else — an older or
// newer client, a coerced `other`, a missing field — is LISTED as unknown, never folded away.
export const KNOWN_VIA = ["skill", "command", "script", "pipeline"];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `{ from, to }` from the query string, or `{ error }` for a malformed day. */
export function rangeOf(url) {
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  for (const [k, v] of [["from", from], ["to", to]])
    if (v && !DAY.test(v)) return { error: `${k} must be YYYY-MM-DD` };
  return { from, to };
}

// ts is an ISO string; `to` is inclusive, so compare against the start of the next day.
const RANGE = "(?1 = '' OR ts >= ?1) AND (?2 = '' OR ts < date(?2, '+1 day'))";

const TOOL_RUNS = `SELECT COALESCE(json_extract(data,'$.via'),'') via, COALESCE(json_extract(data,'$.name'),'') name,
  COALESCE(json_extract(data,'$.outcome'),'') outcome, sum(n) n,
  sum(json_extract(data,'$.durationMs') * n) / sum(CASE WHEN json_extract(data,'$.durationMs') IS NOT NULL THEN n END) avgMs
  FROM events WHERE kind='tool-run' AND ${RANGE} GROUP BY via, name, outcome ORDER BY n DESC`;

const FAIL_REASONS = `SELECT COALESCE(json_extract(data,'$.via'),'') via, COALESCE(json_extract(data,'$.name'),'') name,
  COALESCE(json_extract(data,'$.failReason'),'') reason, sum(n) n
  FROM events WHERE kind='tool-run' AND json_extract(data,'$.outcome')='fail' AND ${RANGE}
  GROUP BY via, name, reason ORDER BY n DESC`;

// Cost: one row per DISTINCT charge key before anything is summed. A Sprite Studio charge carries
// `chargeId` (provider:operationId:item) and may arrive more than once (a re-read, a second
// worktree); a cost-ledger row has no chargeId and counts as itself (its event id, else row id).
const COSTS = `WITH c AS (
    SELECT id, data, COALESCE(json_extract(data,'$.chargeId'), event_id, 'row:' || id) ck
    FROM aux WHERE source='cost' AND ${RANGE}
  ), d AS (SELECT data FROM c WHERE id IN (SELECT min(id) FROM c GROUP BY ck))
  SELECT COALESCE(json_extract(data,'$.provider'),'') provider, COALESCE(json_extract(data,'$.model'),'') model,
    COALESCE(json_extract(data,'$.operation'),'') operation, COALESCE(json_extract(data,'$.outcome'),'') outcome,
    count(*) charges, COALESCE(sum(COALESCE(json_extract(data,'$.n'),1)),0) items,
    COALESCE(sum(COALESCE(json_extract(data,'$.actualCostUsd'), json_extract(data,'$.estCostUsd'), 0)),0) usd,
    sum(CASE WHEN json_extract(data,'$.actualCostUsd') IS NULL AND json_extract(data,'$.estCostUsd') IS NULL THEN 1 ELSE 0 END) unpriced
  FROM d GROUP BY provider, model, operation, outcome ORDER BY usd DESC, charges DESC`;

// Open tool-gap insights: not archived by a harvest (processed_insights), deduplicated across
// installs by fingerprint. No date filter — an old gap that is still open is still a gap.
const TOOL_GAPS = `SELECT fingerprint, max(observation) observation, max(suggestion) suggestion, max(severity) severity,
  count(*) n, min(ts) firstSeen, max(ts) lastSeen FROM insights
  WHERE category='tool-gap' AND NOT EXISTS (SELECT 1 FROM processed_insights p WHERE p.fingerprint = insights.fingerprint)
  GROUP BY CASE WHEN fingerprint='' THEN 'obs:' || observation ELSE fingerprint END ORDER BY n DESC, lastSeen DESC`;

export async function usage(env, { from = "", to = "" } = {}) {
  const run = (sql, bind = true) => {
    const st = env.DB.prepare(sql);
    return (bind ? st.bind(from, to) : st).all().then((r) => r.results);
  };
  const [toolRuns, failReasons, costs, toolGaps] = await Promise.all([
    run(repaired(TOOL_RUNS)),
    run(repaired(FAIL_REASONS)),
    run(repaired(COSTS)),
    run(TOOL_GAPS, false),
  ]);
  const unknown = new Map();
  for (const r of toolRuns)
    if (!KNOWN_VIA.includes(r.via)) unknown.set(r.via, (unknown.get(r.via) ?? 0) + r.n);
  const unknownVia = [...unknown].map(([via, n]) => ({ via, n })).sort((a, b) => b.n - a.n);
  return { range: { from, to }, knownVia: KNOWN_VIA, toolRuns, failReasons, unknownVia, costs, toolGaps };
}
