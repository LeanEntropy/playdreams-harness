-- Migration 016: link rows to the uploader's PlayDreams account and PD key (2026-12-22).
--
--   account_id — pd-auth's stable userId for the PD key that sent the batch (src/sender.js: the
--       `userId` of pd-auth's verify answer). Never the key and never a hash of it. '' when the
--       sender has none: a legacy-key upload, or a verify answer that names no user. With
--       `project_id` (the random per-project UUID clients now send instead of a project name) it
--       lets the owner see issues per user and per project.
--
--   key_id — pd-auth's key id for the PD key that sent the batch: the first 8 hex chars of the key's
--       SHA-256 (pd-auth src/keys.mjs keyIdOf; src/sender.js derives it the same way), so a row joins
--       pd-auth's key table and the owner can see issues per key. Never the raw key or the full hash.
--       '' for a legacy-key upload. Only events, insights and aux carry it (not project_status).
--
--   project_status — rebuilt with the key (project_id, account_id): a user may set their own project
--       id (PLAYDREAMS_PROJECT_ID, e.g. the game's name), unique only within their account. Existing
--       rows keep account_id ''; the first upload from a PD account claims its project's '' row.
--
-- No index: a column alone adds no D1 row write; the status key is still one autoindex (src/write-cost.js
-- is unchanged).
-- RUN ONCE, BEFORE deploying the Worker that writes `account_id` and `key_id` (it fails without the column; the
-- old Worker keeps working after it: its project_id lookups still match, and ON CONFLICT(project_id)
-- would fail only on a NEW project, so deploy right after). NOT idempotent: a second run fails at
-- the first ALTER ("duplicate column name: account_id") before changing anything. Check first:
--   SELECT count(*) n FROM pragma_table_info('events') WHERE name='account_id'
-- REMOTE: pass the statements via --command, NOT --file (D1's import API hangs here; see README).

ALTER TABLE events         ADD COLUMN account_id TEXT DEFAULT '';
ALTER TABLE insights       ADD COLUMN account_id TEXT DEFAULT '';
ALTER TABLE aux            ADD COLUMN account_id TEXT DEFAULT '';
ALTER TABLE events         ADD COLUMN key_id TEXT DEFAULT '';
ALTER TABLE insights       ADD COLUMN key_id TEXT DEFAULT '';
ALTER TABLE aux            ADD COLUMN key_id TEXT DEFAULT '';
CREATE TABLE project_status_016 (project_id TEXT NOT NULL, account_id TEXT NOT NULL DEFAULT '', project TEXT NOT NULL DEFAULT '', version TEXT NOT NULL DEFAULT '', reporting TEXT NOT NULL DEFAULT 'on', last_seen TEXT NOT NULL DEFAULT '', off_since TEXT DEFAULT NULL, PRIMARY KEY (project_id, account_id));
INSERT INTO project_status_016 (project_id, account_id, project, version, reporting, last_seen, off_since) SELECT project_id, '', project, version, reporting, last_seen, off_since FROM project_status;
DROP TABLE project_status;
ALTER TABLE project_status_016 RENAME TO project_status;
