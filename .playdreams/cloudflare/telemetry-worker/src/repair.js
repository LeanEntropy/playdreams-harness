// Report-time repair of historical rows (plan 1.7). Nothing is deleted and there is no admin
// route: the /report queries read `events` and `aux` through these views instead.
//
//  - Legacy exact duplicates. Rows sent before 0.6 carry no event_id, so a re-sent batch landed
//    twice. Among id-less rows, exact copies (same project, ts, kind/source and data) collapse to
//    the first. A row with an event_id always counts: the UNIQUE index already deduplicates those.
//  - Superseded legacy aux rows. `telemetry-sync --resend cost` re-sends a ledger with ids; once a
//    project's id'd copy of a row (same project, source, ts) has arrived, its id-less original
//    (with the mangled model id) is hidden.
//  - modelMangled. The pre-0.2 anonymizer cut path-shaped model ids to their last segment
//    (`blackforestlabs/flux-3/image-edit` -> `image-edit`), so an id-less RunComfy cost row whose
//    model has no `/` is tagged, never guessed back.

export const EVENTS_VIEW =
  "(SELECT * FROM events e WHERE e.event_id IS NOT NULL OR e.id IN (SELECT min(id) FROM events WHERE event_id IS NULL GROUP BY project, ts, kind, data))";

// The "re-sent copy exists" test is a correlated NOT EXISTS served by the partial index
// idx_aux_resent (migration 015): one index probe per id-less row. Do NOT turn it into a row-value
// NOT IN: SQLite ran that with a NULL rescan of aux per row (quadratic; ~55M D1 rows read per
// report). query-scaling.test.mjs fails on any super-linear report query. A NULL ts never matches a
// copy (`b.ts = a.ts` is never true), so such a row is kept.
export const AUX_VIEW =
  "(SELECT * FROM aux a WHERE a.event_id IS NOT NULL OR (a.id IN (SELECT min(id) FROM aux WHERE event_id IS NULL GROUP BY project, source, ts, data) AND NOT EXISTS (SELECT 1 FROM aux b WHERE b.event_id IS NOT NULL AND b.project = a.project AND b.source = a.source AND b.ts = a.ts)))";

const model = "COALESCE(json_extract(data,'$.model'),'')";
export const MANGLED_COND = `source='cost' AND event_id IS NULL AND lower(COALESCE(json_extract(data,'$.provider'),'')) LIKE '%runcomfy%' AND ${model}!='' AND instr(${model},'/')=0`;
export const MANGLED_COL = `CASE WHEN ${MANGLED_COND} THEN 1 ELSE 0 END`;

/** Rewrite a report query so `FROM events` / `FROM aux` read the repaired views. */
export const repaired = (sql) =>
  sql.replace(/\bFROM (events|aux)\b/g, (_, t) => `FROM ${t === "events" ? EVENTS_VIEW : AUX_VIEW} ${t}`);

export const COUNTS_SQL = "SELECT (SELECT count(*) FROM events) ev, (SELECT count(*) FROM aux) ax";
