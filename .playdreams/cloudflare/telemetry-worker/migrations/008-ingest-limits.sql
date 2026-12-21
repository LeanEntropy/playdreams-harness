-- Migration 008: a per-IP limit on POST /ingest (pd-gdk Plan 2, Task 16).
--
--   ingest_limits — one row per (minute window, client IP): `hits` counts that IP's ingests in that
--                   minute. The Worker upserts it with `WHERE hits < 120 RETURNING hits`, so a 121st
--                   request in one minute returns no row and is refused with 429. The ingest key is
--                   public (baked into every client), so without this an anonymous writer could
--                   starve D1. WITHOUT ROWID, keyed by its natural primary key, no secondary index.
--
-- IDEMPOTENT (IF NOT EXISTS). Migrate before deploying the Worker that writes it (an unmigrated
-- database still ingests: the limit fails open on a D1 error).

CREATE TABLE IF NOT EXISTS ingest_limits (
  window INTEGER NOT NULL,
  ip     TEXT NOT NULL,
  hits   INTEGER NOT NULL,
  PRIMARY KEY (window, ip)
) WITHOUT ROWID;
