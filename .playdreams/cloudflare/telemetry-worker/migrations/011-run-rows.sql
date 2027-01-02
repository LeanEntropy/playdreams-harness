-- Migration 011: model-runs rows read centrally (Phase 2.5).
--
--   idx_events_role_rev / idx_aux_role_rev — the role revision (lib/row-stamp.mjs `roleRev`) of a
--       versioned persona, so reports can split rows by persona revision. Partial: only rows a
--       versioned persona produced ('none' / blank / absent rows write no index entry), which keeps
--       the extra D1 row writes per ingest near zero for main-session telemetry.
--   idx_aux_attempt — attempt rows (aux source='run' with an attemptId) by attemptId + phase, so
--       /report's attemptRows (src/runs.js) folds start/end/stop/verdict like foldAttempts. Partial:
--       only attempt rows pay the index write.
--   The version backfill fills events/aux.version from the row's own harnessVersion stamp, which the
--       Worker now writes on ingest (src/runs.js rowVersion). It touches only rows whose column
--       differs from their stamp, so a re-run writes nothing.
--
-- IDEMPOTENT: every statement is IF NOT EXISTS or guarded, safe to run any number of times. No new
-- column: the Worker reads json_extract(data, ...), so it runs the same before or after this
-- migration; the indexes only keep the run-row lookups cheap. Order with the deploy does not matter.
-- REMOTE: pass the statements via --command, NOT --file (D1's import API hangs here; see README).

CREATE INDEX IF NOT EXISTS idx_events_role_rev ON events(json_extract(data,'$.roleRev')) WHERE json_extract(data,'$.roleRev') NOT IN ('none','');
CREATE INDEX IF NOT EXISTS idx_aux_role_rev ON aux(json_extract(data,'$.roleRev')) WHERE source='run' AND json_extract(data,'$.roleRev') NOT IN ('none','');
CREATE INDEX IF NOT EXISTS idx_aux_attempt ON aux(json_extract(data,'$.attemptId'), json_extract(data,'$.phase')) WHERE source='run' AND json_extract(data,'$.attemptId') IS NOT NULL;
UPDATE events SET version = json_extract(data,'$.harnessVersion') WHERE json_extract(data,'$.harnessVersion') GLOB '[0-9]*.[0-9]*.[0-9]*' AND version IS NOT json_extract(data,'$.harnessVersion');
UPDATE aux SET version = json_extract(data,'$.harnessVersion') WHERE json_extract(data,'$.harnessVersion') GLOB '[0-9]*.[0-9]*.[0-9]*' AND version IS NOT json_extract(data,'$.harnessVersion');
