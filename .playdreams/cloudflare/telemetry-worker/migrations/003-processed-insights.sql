-- Migration 003: archive (never delete) insights that a harvest has already
-- resolved, so `telemetry-report.mjs --central` stops re-surfacing them.
--
-- Keyed by FINGERPRINT in a side table, deliberately NOT a column on `insights`:
-- a project that re-syncs (or a second project hitting the same harness defect)
-- ingests the same insight as a NEW row with a new id. A flag on the row would
-- only silence the row that existed when the harvest ran, and the insight would
-- resurface on the next sync; a fingerprint-keyed side table archives it whether
-- it arrived before or after the archival.
--
-- Nothing is removed: the rows stay in `insights` and are still readable via
-- GET /report?includeProcessed=1.
--
-- Idempotent (IF NOT EXISTS) — safe to re-run:
--   wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --file <this file> --local -y
-- REMOTE: pass these two statements via --command, NOT --file. wrangler routes a
-- remote --file through D1's import API ("your D1 database will be unavailable to
-- serve queries") and that path was observed to hang indefinitely; --command uses
-- the plain query API and returns in under a second. Same reason
-- telemetry-archive-insights.mjs batches into --command statements.
CREATE TABLE IF NOT EXISTS processed_insights (
  fingerprint  TEXT NOT NULL PRIMARY KEY,       -- sha1 join key into insights.fingerprint
  processed_at TEXT NOT NULL DEFAULT (datetime('now')),
  harvest      TEXT NOT NULL DEFAULT '',        -- which harvest/release resolved it (e.g. "2026-08-13-insights-harvest")
  note         TEXT DEFAULT ''                  -- optional: disposition (shipped / fixed / not-generalizable / ...)
);
CREATE INDEX IF NOT EXISTS idx_processed_insights_harvest ON processed_insights(harvest);
