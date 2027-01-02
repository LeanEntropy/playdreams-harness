-- Migration 005: indexes for the report-time repair views (plan 1.7, src/repair.js).
--
-- OPTIONAL and IDEMPOTENT (every statement is IF NOT EXISTS; safe to run any number of times).
-- The repaired /report is correct without it; these partial indexes only keep the legacy-duplicate
-- GROUP BY and the "re-sent copy exists" lookup cheap as the tables grow.

CREATE INDEX IF NOT EXISTS idx_events_legacy ON events(project, ts, kind) WHERE event_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_aux_legacy    ON aux(project, source, ts)  WHERE event_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_aux_resent    ON aux(project, source, ts)  WHERE event_id IS NOT NULL;
