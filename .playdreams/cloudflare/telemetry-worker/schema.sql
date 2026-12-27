-- Central telemetry store (Cloudflare D1 / SQLite). Flat dimension columns +
-- a JSON blob for the kind-specific fields, so cross-project rollups are plain
-- GROUP BYs (no joins). Mirrors the local telemetry.jsonl event shape.

CREATE TABLE IF NOT EXISTS events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  version TEXT DEFAULT '',            -- installed harness version that produced the row
  ts      TEXT NOT NULL,
  kind    TEXT NOT NULL,
  engine  TEXT DEFAULT '',
  genre   TEXT DEFAULT '',
  lane    TEXT DEFAULT '',
  stage   TEXT DEFAULT '',
  data    TEXT NOT NULL DEFAULT '{}',   -- JSON: the remaining kind-specific fields
  ingested TEXT NOT NULL DEFAULT (datetime('now')),
  event_id   TEXT,                      -- client-stamped row id (NULL from pre-0.6 clients)
  project_id TEXT DEFAULT '',           -- random per-project UUID; `project` is the label (the projectId itself for name-free clients)
  n          INTEGER NOT NULL DEFAULT 1, -- identical events the client coalesced into this row (migration 013)
  account_id TEXT DEFAULT '',           -- pd-auth userId of the uploading PD key, '' for none (migration 016)
  key_id     TEXT DEFAULT ''            -- pd-auth key id (8 hex of the key's SHA-256), '' for a legacy key (016)
);
-- Every index is a D1 row written per insert (src/write-cost.js), so events keeps only the dedup key;
-- the owner reports scan (migration 013 dropped the other 9 indexes).
CREATE UNIQUE INDEX IF NOT EXISTS uq_events_event_id ON events(event_id);

CREATE TABLE IF NOT EXISTS insights (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL,
  version     TEXT DEFAULT '',
  ts          TEXT NOT NULL,
  category    TEXT NOT NULL,
  observation TEXT NOT NULL,
  suggestion  TEXT DEFAULT '',
  severity    TEXT DEFAULT 'info',
  fingerprint TEXT DEFAULT '',          -- stable sha1 of normalized category+observation (dedup/join key)
  ingested    TEXT NOT NULL DEFAULT (datetime('now')),
  event_id    TEXT,
  project_id  TEXT DEFAULT '',
  attachment  TEXT DEFAULT '',          -- skill-nomination JSON, re-checked on ingest (migration 009)
  account_id  TEXT DEFAULT '',
  key_id      TEXT DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_insights_event_id ON insights(event_id);
CREATE INDEX IF NOT EXISTS idx_insights_cat ON insights(category);

-- Anonymous capability reports (migration 010): WITHOUT ROWID, keyed by the client's event_id, so
-- no sequential id records arrival order; no project columns; ts and ingested hold the UTC day.
CREATE TABLE IF NOT EXISTS capability_reports (event_id TEXT NOT NULL PRIMARY KEY, version TEXT DEFAULT '', ts TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'capability', observation TEXT NOT NULL DEFAULT '', suggestion TEXT DEFAULT '', severity TEXT DEFAULT 'info', fingerprint TEXT DEFAULT '', ingested TEXT NOT NULL DEFAULT (date('now') || ' 00:00:00')) WITHOUT ROWID;

-- Insights a harvest has already resolved. ARCHIVE, never delete: the `insights`
-- rows stay put; /report just hides them by default (?includeProcessed=1 shows
-- them again). Keyed by fingerprint rather than flagging the row, so a re-synced
-- or second-project copy of the same insight is archived too. See
-- migrations/003-processed-insights.sql; written by telemetry-archive-insights.mjs.
CREATE TABLE IF NOT EXISTS processed_insights (
  fingerprint  TEXT NOT NULL PRIMARY KEY,
  processed_at TEXT NOT NULL DEFAULT (datetime('now')),
  harvest      TEXT NOT NULL DEFAULT '',
  note         TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_processed_insights_harvest ON processed_insights(harvest);

-- Other synced sources (cost-ledger / model-runs / companion events) land here:
-- one row each, source-tagged, with the project's engine/genre stamped on for
-- cross-cutting GROUP BYs + a JSON blob for the source-specific fields.
CREATE TABLE IF NOT EXISTS aux (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  project  TEXT NOT NULL,
  version  TEXT DEFAULT '',
  source   TEXT NOT NULL,                 -- cost | run | decision | reply
  ts       TEXT,
  engine   TEXT DEFAULT '',
  genre    TEXT DEFAULT '',
  data     TEXT NOT NULL DEFAULT '{}',
  ingested TEXT NOT NULL DEFAULT (datetime('now')),
  event_id   TEXT,
  project_id TEXT DEFAULT '',
  account_id TEXT DEFAULT '',
  key_id     TEXT DEFAULT ''
);
-- The dedup key, and the re-send lookup of the /report repair view (src/repair.js AUX_VIEW; dropped
-- by 013, restored by 015: without it that view rescans aux per legacy row).
CREATE UNIQUE INDEX IF NOT EXISTS uq_aux_event_id ON aux(event_id);
CREATE INDEX IF NOT EXISTS idx_aux_resent    ON aux(project, source, ts)  WHERE event_id IS NOT NULL;

-- One row per project: readable label, latest version, and whether it reports. A project
-- switched off (HARNESS_TELEMETRY=off) sends one "reporting off" ping, so it is listed, not lost.
-- Keyed by (project_id, account_id) (migration 016): a user may name their project id, so a named id
-- is unique only within its PD account; '' is the account of a legacy-key or user-less upload.
CREATE TABLE IF NOT EXISTS project_status (
  project_id TEXT NOT NULL,
  account_id TEXT NOT NULL DEFAULT '',
  project    TEXT NOT NULL DEFAULT '',
  version    TEXT NOT NULL DEFAULT '',
  reporting  TEXT NOT NULL DEFAULT 'on',
  last_seen  TEXT NOT NULL DEFAULT '',
  off_since  TEXT DEFAULT NULL,
  PRIMARY KEY (project_id, account_id)
);

-- Ingest auth is the user's PD key, verified by pd-auth over a Service Binding (src/sender.js),
-- plus the legacy shared INGEST_KEY while LEGACY_INGEST="on". No api_keys table here.

-- Knowledge rows + decided fingerprints (migration 006, agents-KB plan §7).
CREATE TABLE IF NOT EXISTS knowledge (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id      TEXT NOT NULL UNIQUE,
  fingerprint   TEXT NOT NULL,
  project_token TEXT NOT NULL,
  agent         TEXT NOT NULL DEFAULT '',   -- '' for an upgrade row
  received_day  TEXT NOT NULL,
  envelope      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_knowledge_fingerprint ON knowledge(fingerprint);

CREATE TABLE IF NOT EXISTS processed_knowledge (
  fingerprint  TEXT NOT NULL PRIMARY KEY,
  processed_at TEXT NOT NULL DEFAULT (datetime('now')),
  review       TEXT NOT NULL DEFAULT '',
  verb         TEXT NOT NULL DEFAULT ''
);

-- Signed tool-compat policy, one row per published serial (migration 007).
CREATE TABLE IF NOT EXISTS compat_policy (
  serial       INTEGER NOT NULL PRIMARY KEY,
  envelope     TEXT NOT NULL,
  published_at TEXT NOT NULL
);

-- Per-minute limits are Workers Rate Limiting bindings (src/ingest-limit.js); the old D1 limiter
-- table ingest_limits (migration 008) is dropped by migration 014 after the deploy.

-- Daily row budgets per sender / pool, and the owner's sender blocklist (migration 012).
CREATE TABLE IF NOT EXISTS ingest_daily (
  day      TEXT NOT NULL,
  bucket   TEXT NOT NULL,
  rows     INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, bucket)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sender_blocklist (
  sender     TEXT NOT NULL PRIMARY KEY,
  reason     TEXT NOT NULL DEFAULT '',
  blocked_at TEXT NOT NULL
) WITHOUT ROWID;
