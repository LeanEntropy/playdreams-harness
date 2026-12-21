-- Migration 015: restore idx_aux_resent (dropped by 013), for the /report repair view.
--
-- AUX_VIEW (src/repair.js) hides an id-less aux row once its id'd re-send (same project, source, ts)
-- exists. 013 turned that test into a row-value NOT IN to drop this index; SQLite evaluated it with
-- a NULL rescan of aux per row (~6.7M rows read per query, ~55M per /report on the live store). The
-- view is back to the correlated NOT EXISTS, which this partial index serves: one index probe per
-- id-less row. Costs one more write per id'd aux row (src/write-cost.js: aux 2 -> 3).
--
-- RUN AFTER 013 (013 drops this index) and BEFORE or WITH the deploy of the Worker whose AUX_VIEW
-- uses NOT EXISTS (without the index that view scans aux per legacy row). Idempotent.
-- REMOTE: pass the statement via --command, NOT --file (D1's import API hangs here; see README).

CREATE INDEX IF NOT EXISTS idx_aux_resent    ON aux(project, source, ts)  WHERE event_id IS NOT NULL;
