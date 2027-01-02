-- Migration 006: knowledge rows (agents-KB plan §7, step 2.5).
--
--   knowledge           — one row per distinct eventId (sha256(fingerprint ‖ projectToken), plus the
--                         proof for a text-free upgrade row). INSERT OR IGNORE on the UNIQUE event_id:
--                         a resent row is answered `duplicate` and never overwrites. `envelope` is the
--                         revalidated row JSON; the batch's readable `project` label is NOT stored.
--   processed_knowledge — fingerprints the owner already decided; GET /knowledge hides them unless
--                         ?includeProcessed=1 (mirrors processed_insights).
--
-- IDEMPOTENT (every statement is IF NOT EXISTS). Migrate before deploying the Worker that writes it.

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
