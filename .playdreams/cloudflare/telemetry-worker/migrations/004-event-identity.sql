-- Migration 004: stable identity (plan step 0.6).
--
--   event_id   — the client stamps a UUID on every row when it is first written (legacy rows get a
--                deterministic sha256 at send time). A UNIQUE index plus INSERT OR IGNORE makes a
--                re-sent row (lost response, crash between POST and cursor write) add nothing.
--                Old clients send no id: NULL is never equal to NULL in a UNIQUE index, so their
--                rows still all land, exactly as before.
--   project_id — a random per-project UUID, sent with every batch. `project` (the readable folder
--                label) stays beside it (owner decision 4).
--   project_status — one row per project_id: its label, last version, and whether it reports.
--                A project switched off sends one "reporting off" status ping (no rows), so the
--                report lists it instead of letting it silently disappear (owner decision 7).
--
-- NOT idempotent (SQLite has no ADD COLUMN IF NOT EXISTS): run it ONCE. The deploy steps, and how
-- to check whether it already ran, are in ../README.md.

ALTER TABLE events   ADD COLUMN event_id   TEXT;
ALTER TABLE events   ADD COLUMN project_id TEXT DEFAULT '';
ALTER TABLE insights ADD COLUMN event_id   TEXT;
ALTER TABLE insights ADD COLUMN project_id TEXT DEFAULT '';
ALTER TABLE aux      ADD COLUMN event_id   TEXT;
ALTER TABLE aux      ADD COLUMN project_id TEXT DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_events_event_id   ON events(event_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_insights_event_id ON insights(event_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_aux_event_id      ON aux(event_id);
CREATE INDEX IF NOT EXISTS idx_events_project_id ON events(project_id);
CREATE INDEX IF NOT EXISTS idx_events_ts         ON events(ts);
CREATE INDEX IF NOT EXISTS idx_aux_ts            ON aux(ts);

CREATE TABLE IF NOT EXISTS project_status (
  project_id TEXT NOT NULL PRIMARY KEY,
  project    TEXT NOT NULL DEFAULT '',   -- readable label (folder name), latest seen
  version    TEXT NOT NULL DEFAULT '',   -- harness version on the latest batch
  reporting  TEXT NOT NULL DEFAULT 'on', -- on | off
  last_seen  TEXT NOT NULL DEFAULT '',   -- client sentAt of the latest batch or ping
  off_since  TEXT DEFAULT NULL           -- when it last switched off (NULL while on)
);
