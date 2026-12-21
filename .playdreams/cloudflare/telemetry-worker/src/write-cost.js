// Estimated D1 rows written per request (src/budget.js budgets these, not payload rows). D1 bills
// every index a write touches as a row written (Workers Paid: 50M a month included; Free: 100k a day,
// shared by every database on the account). A row's cost is 1 (the table) plus each secondary
// index on its table in schema.sql, autoindexes of a TEXT PRIMARY KEY or UNIQUE included; a
// WITHOUT ROWID table's primary key IS the table and costs nothing extra. write-cost.test.mjs
// recounts schema.sql and fails when an index is added or dropped without updating this table.
export const WRITE_COST = Object.freeze({
  events: 2, // uq_event_id (migration 013 dropped the other 9)
  insights: 3, // uq_event_id, cat
  aux: 3, // uq_event_id, idx_aux_resent (partial, id'd rows; 015 restored it after 013 dropped it)
  capability_reports: 1, // WITHOUT ROWID, no secondary index
  knowledge: 3, // UNIQUE event_id autoindex, fingerprint
  project_status: 2, // TEXT PRIMARY KEY autoindex (an update or an insert, never both)
  ingest_daily: 1, // WITHOUT ROWID
});

// Fixed writes of every admitted request, whatever it carries: the sender, legacy and global budget
// charges, and one mint reservation. The per-minute limits are Rate Limiting bindings and write nothing.
export const REQUEST_OVERHEAD = 3 * WRITE_COST.ingest_daily + WRITE_COST.ingest_daily;
// A capability request (POST /capability): the capability and global pool charges.
export const CAPABILITY_OVERHEAD = 2 * WRITE_COST.ingest_daily;

const TABLE_OF = Object.freeze({ telemetry: "events", costs: "aux", runs: "aux", decisions: "aux", replies: "aux", knowledge: "knowledge" });
const len = (a) => (Array.isArray(a) ? a.length : 0);

/** The estimated D1 writes one parsed /ingest body costs, overhead included (never 0). */
export function writeCostOf(body) {
  let n = REQUEST_OVERHEAD;
  for (const [k, table] of Object.entries(TABLE_OF)) n += len(body?.[k]) * WRITE_COST[table];
  for (const i of Array.isArray(body?.insights) ? body.insights : []) n += WRITE_COST[i?.category === "capability" ? "capability_reports" : "insights"];
  if (typeof body?.projectId === "string" && body.projectId) n += WRITE_COST.project_status;
  return n;
}

/** The estimated D1 writes of a capability request with `rows` rows. */
export const capabilityCostOf = (rows) => CAPABILITY_OVERHEAD + rows * WRITE_COST.capability_reports;
