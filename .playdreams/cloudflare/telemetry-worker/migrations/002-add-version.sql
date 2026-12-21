-- Migration 002: add a harness `version` column to every telemetry table so
-- cross-project usage can be sliced by the harness version that produced each row.
--
-- Forward-only: rows ingested before this migration keep an empty version (they
-- surface as "(unstamped)" in the dashboard's per-version view). SQLite has no
-- "ADD COLUMN IF NOT EXISTS" — run this EXACTLY ONCE against the live DB:
--   wrangler d1 execute playdreams-telemetry --file migrations/002-add-version.sql --remote
ALTER TABLE events   ADD COLUMN version TEXT DEFAULT '';
ALTER TABLE insights ADD COLUMN version TEXT DEFAULT '';
ALTER TABLE aux      ADD COLUMN version TEXT DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_events_version ON events(version);
