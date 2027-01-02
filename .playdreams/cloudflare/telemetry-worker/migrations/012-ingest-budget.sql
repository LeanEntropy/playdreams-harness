-- Migration 012: daily row budgets and the sender blocklist (flood hardening, src/budget.js).
--
--   ingest_daily     — one row per (UTC day, bucket): rows and requests admitted. A bucket is a
--                      sender id (HMAC of the PD key hash, or of the IP for legacy-key traffic,
--                      32 hex), '*global', '*legacy', or 'mint:<sender>' (new project_status rows).
--                      The Worker charges it with a conditional upsert (`WHERE rows + n <= cap`) and
--                      refuses with 429 once a cap is hit. The daily cron deletes rows older than 7 days.
--   sender_blocklist — sender ids the owner refused (POST /senders/block, REPORT_KEY): 403 on ingest,
--                      without suspending the user in pd-auth.
--
-- IDEMPOTENT (IF NOT EXISTS). Migrate BEFORE deploying the Worker that reads them: the new Worker
-- fails closed, so an unmigrated database refuses every upload (clients keep their rows and retry).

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
