-- Migration 014: drop the D1 per-minute limiter table (migration 008).
--
-- The per-minute limits moved to Workers Rate Limiting bindings (src/ingest-limit.js), so a refused
-- request writes nothing to D1 and no cron prunes limiter rows. RUN AFTER deploying that Worker: the
-- previous Worker still writes ingest_limits and fails closed without it. Idempotent.

DROP TABLE IF EXISTS ingest_limits;
