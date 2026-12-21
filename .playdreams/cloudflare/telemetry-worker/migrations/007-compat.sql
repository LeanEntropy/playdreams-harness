-- Migration 007: the signed tool-compat policy (external tool currency plan §2.2).
--
--   compat_policy — one row per published serial. GET /compat serves the highest; POST /compat
--                   inserts only when its serial is above every stored one (one conditional INSERT:
--                   atomic, so two racing publishes cannot both land, and a lower serial is refused).
--                   `envelope` is the signed JSON exactly as posted; the Worker never re-signs it and
--                   clients verify it against their bundled keys.
--
-- IDEMPOTENT (IF NOT EXISTS). Migrate before deploying the Worker that reads it.

CREATE TABLE IF NOT EXISTS compat_policy (
  serial       INTEGER NOT NULL PRIMARY KEY,
  envelope     TEXT NOT NULL,
  published_at TEXT NOT NULL
);
