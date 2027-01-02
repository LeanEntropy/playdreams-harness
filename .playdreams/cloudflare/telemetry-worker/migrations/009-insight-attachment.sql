-- Migration 009: a skill-nomination attachment on an insight row (agents-write-skills plan, Task 10).
--
--   insights.attachment — the JSON `{kind, name, sha256, bytes, body}` of an owner-run skill
--                         nomination, or '' for every other insight. The Worker re-checks each
--                         attachment on ingest (src/attachment.js) and stores '' for one that fails;
--                         the insight row itself is always stored. Read only through the owner-key
--                         GET /attachment; /report never selects the column.
--
-- NOT re-runnable: ADD COLUMN fails the second time. Check first:
--   --command "SELECT count(*) n FROM pragma_table_info('insights') WHERE name='attachment'"
-- REMOTE: pass the statement via --command, NOT --file (the --file import path hangs; see 003).
-- Migrate before deploying the Worker that writes the column.

ALTER TABLE insights ADD COLUMN attachment TEXT DEFAULT '';
