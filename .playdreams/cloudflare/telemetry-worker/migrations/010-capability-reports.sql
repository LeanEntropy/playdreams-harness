-- Migration 010: anonymous capability reports (capability-reporting plan, section 9.3).
--
--   capability_reports — one row per capability report event. WITHOUT ROWID and keyed by the
--                        client's event_id (a sha256), so no sequential id records arrival order
--                        beside the project's identified rows. No project or project_id column;
--                        `ts` and `ingested` hold the UTC day only (the Worker writes them so).
--                        /report merges these rows into insightRows with project ''. Archiving is
--                        unchanged: processed_insights is keyed by fingerprint.
--
-- Re-runnable (IF NOT EXISTS). REMOTE: pass the statement via --command, NOT --file (see 003).
-- Migrate BEFORE deploying the Worker that writes the table: until then a capability request fails
-- (the client keeps its rows and retries), every other request is unaffected.

CREATE TABLE IF NOT EXISTS capability_reports (event_id TEXT NOT NULL PRIMARY KEY, version TEXT DEFAULT '', ts TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'capability', observation TEXT NOT NULL DEFAULT '', suggestion TEXT DEFAULT '', severity TEXT DEFAULT 'info', fingerprint TEXT DEFAULT '', ingested TEXT NOT NULL DEFAULT (date('now') || ' 00:00:00')) WITHOUT ROWID;
