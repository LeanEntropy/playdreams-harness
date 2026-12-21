-- Migration 013: cheaper writes (telemetry optimization, 2026-12-06).
--
-- D1 bills every index an insert touches as one more row written. events carried 10 indexes (11
-- writes per row) and aux 8 (9 per row); measured against every query the Worker runs (report,
-- usage, runs, repair views, retention, ingest), most served only rare owner reports, which scan
-- just as well, or nothing at all (idx_events_kind made no measurable difference to the report on a
-- 105k-event fixture). Kept: the dedup keys uq_events_event_id and uq_aux_event_id. events and aux
-- now cost 2 writes a row each.
--
--   events.n — how many identical events the client coalesced into this row (telemetry-sync folds
--       repeats in one upload chunk). Reports sum it instead of counting rows. DEFAULT 1, so every
--       existing row and every row from an older client counts once.
--
-- RUN ONCE, BEFORE deploying the Worker that writes and reads `n` (the new Worker fails without it;
-- the old Worker keeps working after it). The DROP INDEX statements are idempotent; the ALTER TABLE
-- fails with "duplicate column name: n" on a second run, which is harmless (it is last).
-- REMOTE: pass the statements via --command, NOT --file (D1's import API hangs here; see README).

DROP INDEX IF EXISTS idx_events_project_id;
DROP INDEX IF EXISTS idx_events_ts;
DROP INDEX IF EXISTS idx_events_kind;
DROP INDEX IF EXISTS idx_events_engine;
DROP INDEX IF EXISTS idx_events_genre;
DROP INDEX IF EXISTS idx_events_proj;
DROP INDEX IF EXISTS idx_events_version;
DROP INDEX IF EXISTS idx_events_legacy;
DROP INDEX IF EXISTS idx_events_role_rev;
DROP INDEX IF EXISTS idx_aux_source;
DROP INDEX IF EXISTS idx_aux_genre;
DROP INDEX IF EXISTS idx_aux_ts;
DROP INDEX IF EXISTS idx_aux_legacy;
DROP INDEX IF EXISTS idx_aux_resent;
DROP INDEX IF EXISTS idx_aux_role_rev;
DROP INDEX IF EXISTS idx_aux_attempt;
ALTER TABLE events ADD COLUMN n INTEGER NOT NULL DEFAULT 1;
