# Telemetry collector (Cloudflare Worker + D1)

`POST /ingest` takes a gzipped batch from `telemetry-sync.mjs`, authenticated with the user's PD key
(verified by pd-auth; the legacy shared `INGEST_KEY` while `LEGACY_INGEST = "on"`).
`GET /report` returns cross-project aggregates for `telemetry-report.mjs --central` and
`telemetry-dashboard.mjs` (owner-only `REPORT_KEY`); `GET /usage` returns the fleet usage
aggregate (same key, see below). Not shipped to game projects. The report is local only: no hosted
page reads `/report`. Each `/report` returns `d1RowsRead` (D1 `meta.rows_read` summed over its
events/aux queries) and logs it (`wrangler tail`), as a warning above 2M rows.
`POST /capability` takes anonymous capability reports with no credential (see below).

All commands run from the harness repo root. `--config` is always passed so the working directory
never has to change. `npx` does not work from this repo (the parent pnpm monorepo breaks it), so
use a globally installed `wrangler`.

## Files

| File | Role |
|---|---|
| `schema.sql` | The full current schema. Used only to create a NEW database. |
| `migrations/00N-*.sql` | Changes to apply, once each, to the EXISTING database. |
| `src/worker.js` | The Worker. `src/worker.test.mjs` runs it over node:sqlite (`node --test`). |

## Ingest auth and flood limits (migration 012)

**Auth** (`src/sender.js`). The client sends the user's PD key (`PLAYDREAMS_MCP_TOKEN`) as the
Bearer. The Worker hashes it (SHA-256 hex) and calls `env.PD_AUTH.verify(keyHash, "telemetry", null,
null)`; `tool = null` charges none of the user's daily tool-call quota. unknown / rotated / missing
→ 401, revoked / suspended / `trial-ended` → 403 `pd-key-refused`, `trial-daily-limit` → 429
`pd-key-limited` with `retryAfterSec` (resets 00:00 UTC), pd-auth unreachable → 503. pd-auth grants every user the
`telemetry` scope; a user without it gets 403 `pd-key-refused` / `scope-forbidden` and nothing is
stored, so removing the scope in pd-auth (`pd-admin users scopes <login> <csv>`, see pd-auth's
README) blocks that user's uploads. Only `TELEMETRY_SCOPE = "lenient"`, exactly, accepts a
`scope-forbidden` answer as authenticated; omitted, misspelled or `"required"` (the committed value)
enforces it. Verdicts, refusals included, are cached per isolate for 60 s. The
sender id is HMAC-SHA-256(`SENDER_SALT`, `user:<pd-auth userId>`), 32 hex, so all of one user's keys
share one budget and one block; pd-auth's `scope-forbidden` also carries the userId. When verify names
no user (an older pd-auth) it falls back to `key:<key hash>`; legacy traffic uses the client IP. It keys the limits, budgets and blocklist and is never stored on telemetry rows.

**Order of checks**, cheapest first: local credential checks → per-IP admission (60/min, BEFORE
any pd-auth call, so failed credentials count) → pd-auth → per-minute limit (120/min per sender;
legacy key 20/min per IP) → blocklist (403) → body limits → daily write budgets (429) → store. The
per-minute limits are Cloudflare's built-in **Workers Rate Limiting** bindings (`[[ratelimits]]`
in `wrangler.toml`, `src/ingest-limit.js`), so a refused flood writes nothing to D1; their key is a
keyed hash of the IP or sender. Counters are per Cloudflare location. A missing or failing binding
refuses (fail closed). Only the exact daily counts stay in D1 (`ingest_daily`). A request's daily
charges are ONE conditional statement: every applicable cap is checked and every bucket charged only
when all pass, so a refused request changes no row.

**Budgets are in estimated D1 rows written** (`src/write-cost.js`), not payload rows. D1 bills every
index a write touches. A row costs 1 + the indexes on its table in `schema.sql`: `events` 2, `aux` 2,
`insights` 3, `knowledge` 3, `project_status` 2, `capability_reports` 1 (`src/write-cost.test.mjs`
fails if an index is added or dropped without updating the table). Every request adds 4 (three
budget charges, one mint). A row the client folded (`coalesced`, stored as `events.n`) costs one row.

**Daily caps.** The defaults are sized for **Workers Paid** (50M D1 rows written a month included,
then $1 per million): ingest 1.5M + retention 150k a day is at most 49.5M a month, reached only under
a flood. On **Workers Free** (100k rows written a day for the whole account, shared with pd-auth and
asset-bank) set the fallback vars (`FREE_PLAN_CAPS` in `src/budget.js`) and deploy:
`DAILY_SENDER_WRITES = "10000"`, `DAILY_GLOBAL_WRITES = "40000"`, `DAILY_LEGACY_WRITES = "5000"`,
`DAILY_CAPABILITY_WRITES = "2000"`, `DAILY_RETENTION_WRITES = "10000"`. Calibrate against the
dashboard's D1 `rows_written` metric.

| Limit | Value | On breach |
|---|---|---|
| Body on the wire (Content-Length and stream) | 1 MB | 413, before reading |
| Decompressed body | 8 MB | 413 |
| Rows per request, all arrays | 2,500 | 413, nothing stored |
| Strings (observation/suggestion 4,096; project 256; kind/category/ctx 64; …) | `FIELD_MAX` | truncated |
| Serialized `data` per row | 8 KB | replaced by `{"_truncated":<bytes>}` |
| Estimated writes per sender per UTC day | `DAILY_SENDER_WRITES` 150,000 (Free 10,000) | 429 `daily-budget` |
| Estimated writes, all traffic, per day | `DAILY_GLOBAL_WRITES` 1,500,000 (Free 40,000) | 429 |
| Estimated writes on the legacy key, per day | `DAILY_LEGACY_WRITES` 50,000 (Free 5,000) | 429 |
| Estimated writes of `POST /capability`, per day (inside the global cap) | `DAILY_CAPABILITY_WRITES` 20,000 (Free 2,000) | 429 |
| One request alone over any of those caps | | 413 `request-over-budget` (the client splits it) |
| New `project_status` rows per sender per day | `DAILY_MINTS` 10 | status `skipped` / `mint-limit` |
| Retention deletes per daily run, estimated writes | `DAILY_RETENTION_WRITES` 150,000 (Free 10,000) | the rest waits a day |

Field policy is **truncate, never reject a row**. Every limiter and budget check **fails closed**: a D1
error refuses the upload (clients keep their rows and retry); a store error is 503 `store-unavailable`
with nothing stored. A new `project_status` row is created only when a mint is reserved in the same
batch (a conditional insert into the mint counter, then `INSERT … SELECT … WHERE changes() > 0`);
refreshing an existing row needs none. A legacy-key sender may refresh an existing row but never
create one. Every response carries `reportingStatus`: `{"status":"saved"}` or
`{"status":"skipped","reason":"no-project-id"|"unknown-project"|"mint-limit"}`; the client
acknowledges reporting on/off only on `saved`. The daily cron (`17 3 * * *`) deletes `events`/`aux`
ingested more than 180 days ago and `ingest_daily` rows older than 7 days, within
`DAILY_RETENTION_WRITES` (33,750 events, 33,750 aux and 15,000 counter rows per run at the default);
insights, capability reports and knowledge are kept.

**Capability reports** (`POST /capability`, `src/capability.js`) carry no credential, so the
collector cannot link one to a PD key, a pd-auth user or a sender id; nothing about the sender is
stored. Limits: 3 requests/min per IP (the `CAPABILITY_LIMITER` binding), 16 KB on the wire and 64 KB
decompressed, at most 20 rows, every row `category: "capability"` and the batch anonymous (no
project or project id; otherwise 400), charged to `DAILY_CAPABILITY_WRITES` and the global cap.

**Owner routes** (`REPORT_KEY`):
- `GET /senders?day=YYYY-MM-DD&limit=20`: top senders by estimated writes that day, plus the pool totals (global, legacy, capability), the blocklist and the caps.
- `POST /senders/block` `{"sender":"<32 hex>","reason":"…"}`: refuse that sender (403) without suspending the user in pd-auth.
- `POST /senders/unblock` `{"sender":"<32 hex>"}`.

### Deploying it (pd-auth first)

Today, with 012 applied: back up, migration 013, migration 015, deploy, migration 014 (sections
"Cheaper writes" and "Cheap report reads"). Steps already applied on the live store are skipped.

1. pd-auth deployed first, with migration `0006_telemetry_scope.sql` applied (from pd-auth's own deploy script; its source does not ship in this repo): it exports the PdAuth entrypoint (the binding fails to deploy without it) and grants every user the `telemetry` scope. `TELEMETRY_SCOPE = "required"` refuses every PD-key upload against an older pd-auth; to deploy the collector alone, set it to `"lenient"` first.
2. Back up: `wrangler d1 export playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --output telemetry-backup-<date>.sql`
3. Migrate: `wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --command "CREATE TABLE IF NOT EXISTS ingest_daily (day TEXT NOT NULL, bucket TEXT NOT NULL, rows INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, bucket)) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS sender_blocklist (sender TEXT NOT NULL PRIMARY KEY, reason TEXT NOT NULL DEFAULT '', blocked_at TEXT NOT NULL) WITHOUT ROWID"`
4. Secret: `wrangler secret put SENDER_SALT --config .playdreams/cloudflare/telemetry-worker/wrangler.toml` (32+ random bytes; never shipped. Changing it resets every sender id and so the blocklist).
5. Deploy: `wrangler deploy --config .playdreams/cloudflare/telemetry-worker/wrangler.toml`. No new migration for the write budgets, the atomic mint or `POST /capability`: they use the 008/012 tables. The `[vars]` caps are now `DAILY_*_WRITES` (the old `DAILY_*_ROWS` are no longer read). Deploy the collector BEFORE a client release that sends capability reports to `/capability`: an older collector answers 404 there, and the client keeps the report and retries.
6. Check: `GET /senders` with the report key answers (with `capability` among the pools and the `DAILY_*_WRITES` caps), a client sync prints `sent N record(s)`, `POST /capability` without a key answers 400 `bad-insights` to `{"insights":[]}`, and after a day the Cloudflare dashboard's D1 `rows_written` for `playdreams-telemetry` stays under the `*global` pool plus the retention run.

### Launch step: turning the legacy key off

When most installs send a PD key (`GET /senders` shows `legacy.rows` near zero), set
`LEGACY_INGEST = "off"` in `wrangler.toml` and deploy. Legacy-key uploads then get 410
`legacy-ingest-off`; those clients keep their rows locally and log it once. Rollback: set it back to
`"on"` and deploy. After it has been off for a release, the `INGEST_KEY` secret and the client's
`TELEMETRY_KEY` constant can be removed.

## First deploy (new database only)

```sh
wrangler d1 create playdreams-telemetry          # paste the id into wrangler.toml
wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --file .playdreams/cloudflare/telemetry-worker/schema.sql
wrangler secret put INGEST_KEY --config .playdreams/cloudflare/telemetry-worker/wrangler.toml   # legacy; = TELEMETRY_KEY in telemetry-sync.mjs
wrangler secret put SENDER_SALT --config .playdreams/cloudflare/telemetry-worker/wrangler.toml  # random; keys sender ids
wrangler secret put REPORT_KEY --config .playdreams/cloudflare/telemetry-worker/wrangler.toml   # owner-only; HARNESS_TELEMETRY_REPORT_KEY locally
wrangler deploy --config .playdreams/cloudflare/telemetry-worker/wrangler.toml
```

## Upgrading the live database: migration 004 (stable identity, reporting status)

Order matters: **migrate first, then deploy.** The new Worker writes `event_id` / `project_id` and
reads `project_status`, so it fails against an unmigrated database. The old Worker keeps working
against the migrated one (the new columns are nullable), so a migration with no deploy is safe.
Clients of any version work with either Worker: old clients send no ids (their rows land as
before), and new clients' extra fields are ignored by the old Worker.

Remote `--file` hangs in D1's import API here; use `--command`.

1. **Back up.**
   `wrangler d1 export playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --output telemetry-backup-2026-10-23.sql`
2. **Check whether 004 already ran** (it is not re-runnable: `ADD COLUMN` fails the second time).
   `wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --command "SELECT count(*) n FROM pragma_table_info('events') WHERE name='event_id'"`
   — `n = 1` means it ran; skip to step 4.
3. **Apply 004.** Rehearse locally first, then remote, with the statements of
   `migrations/004-event-identity.sql` (comments removed) as one `--command`:
   ```sh
   wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --local --file .playdreams/cloudflare/telemetry-worker/schema.sql   # local rehearsal DB, if none yet
   wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --command "ALTER TABLE events ADD COLUMN event_id TEXT; ALTER TABLE events ADD COLUMN project_id TEXT DEFAULT ''; ALTER TABLE insights ADD COLUMN event_id TEXT; ALTER TABLE insights ADD COLUMN project_id TEXT DEFAULT ''; ALTER TABLE aux ADD COLUMN event_id TEXT; ALTER TABLE aux ADD COLUMN project_id TEXT DEFAULT ''; CREATE UNIQUE INDEX IF NOT EXISTS uq_events_event_id ON events(event_id); CREATE UNIQUE INDEX IF NOT EXISTS uq_insights_event_id ON insights(event_id); CREATE UNIQUE INDEX IF NOT EXISTS uq_aux_event_id ON aux(event_id); CREATE INDEX IF NOT EXISTS idx_events_project_id ON events(project_id); CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts); CREATE INDEX IF NOT EXISTS idx_aux_ts ON aux(ts); CREATE TABLE IF NOT EXISTS project_status (project_id TEXT NOT NULL PRIMARY KEY, project TEXT NOT NULL DEFAULT '', version TEXT NOT NULL DEFAULT '', reporting TEXT NOT NULL DEFAULT 'on', last_seen TEXT NOT NULL DEFAULT '', off_since TEXT DEFAULT NULL)"
   ```
4. **Verify the schema.**
   `wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --command "SELECT name FROM sqlite_master WHERE name IN ('project_status','uq_events_event_id','uq_aux_event_id','uq_insights_event_id')"`
   — four rows.
5. **Deploy the Worker.** `wrangler deploy --config .playdreams/cloudflare/telemetry-worker/wrangler.toml`
6. **Verify the Worker.** `telemetry-report.mjs --central` prints as before; `/report` carries
   `projects` and `reportingOff`, and `project_status` fills as clients sync.

Rollback: `wrangler rollback --config .playdreams/cloudflare/telemetry-worker/wrangler.toml` restores the previous Worker, which runs fine on the migrated
schema. The migration itself is additive; nothing needs undoing.

## Name-free clients, the account and key link: migration 016

Current clients send no project name: only `projectId` (a random UUID, or the user's own
`PLAYDREAMS_PROJECT_ID`). A batch without `project` is labelled by its `projectId`, so every
per-project slice keys on it; older clients that still send a name keep it as the label. Migration 016
adds `account_id` (pd-auth's verify `userId` for the uploading PD key, `''` for legacy-key or
user-less uploads; never the key or a hash of it) and `key_id` (pd-auth's key id: the first 8 hex of
the PD key's SHA-256, as pd-auth's `keyIdOf` derives it, so rows join pd-auth's key table; `''` for
legacy-key uploads; never the raw key or the full hash) to `events`, `insights`, `aux`, and rebuilds
`project_status` keyed by `(project_id, account_id)`. `GET /report` takes `?projectId=`, `?account=`
and `?keyId=` (exact match; `keyId` must be 8 lowercase hex, else 400; combine with each other and
`from`/`to`) and returns `projectKeys` (events per project, account and key); raw rows carry
`project_id`, `account_id` and `key_id`.

**Migrate first, then deploy** (the new Worker writes `account_id` and `key_id`). Back up, check it has not run
(`SELECT count(*) n FROM pragma_table_info('events') WHERE name='account_id'` = 0), then pass the
statements of `migrations/016-account-id.sql` (comments removed) as one `--command`, then deploy.
Existing rows read `account_id = ''` and `key_id = ''`; the first upload from a PD account claims its project's
account-less status row. Nothing else needs backfilling.

## Release version (`LATEST_VERSION`)

`/report` flags projects at least 10 minor releases behind the current release, or of unknown
version (`outdated`, listed first by `--central` and the dashboard). The current release is:

1. the Worker var `LATEST_VERSION` (x.y.z), when set; otherwise
2. the highest version any project has reported.

No deploy step is required: with the var unset, the first install that updates moves the
release for everyone. Pin it when you want the value to be unforgeable (the ingest key is
public, so a forged batch could claim any version). At release time:

`wrangler deploy --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --var LATEST_VERSION:1.168.0`

`--var` lasts until the next deploy without it, so either pass it on every deploy or set it in
the `[vars]` block of `wrangler.toml`. To unpin, deploy without it.

## Report-time repair and migration 005 (optional)

`/report` reads `events` and `aux` through repair views (`src/repair.js`): id-less legacy exact
duplicates count once, an id-less cost row is hidden once its `telemetry-sync --resend cost` copy
arrives, and id-less RunComfy cost rows with a slash-less model are tagged `modelMangled`.
`repair` in the payload says how many rows were collapsed and tagged. Nothing is deleted.

Migration 005's three partial indexes were dropped by 013. 015 restores `idx_aux_resent`: the
view's "re-sent copy" test is a correlated `NOT EXISTS` that probes it (see "Cheap report reads").

## Fleet usage: `GET /usage` (no migration)

`GET /usage?from=YYYY-MM-DD&to=YYYY-MM-DD` (both optional, inclusive UTC days; owner-only
`REPORT_KEY`, malformed day = 400) returns server-side GROUP BYs, so the `/report` raw-row cap
never applies: `toolRuns` (via, name, outcome, n, avgMs over `tool-run` events), `failReasons`,
`unknownVia` (via values outside skill|command|script|pipeline, listed with counts), `costs`
(provider, model, operation, outcome over cost rows, one row per DISTINCT charge key —
`chargeId`, else `event_id`, else row id — with `usd` and `unpriced`), and `toolGaps` (open
`tool-gap` insights deduped by fingerprint; not date-filtered). No project dimension anywhere.
It reads tables that already exist, so it needs only `wrangler deploy`. Verify with
`node .playdreams/scripts/telemetry-report.mjs --central --usage`.

## Knowledge rows: migration 006, `GET /knowledge`

`/ingest` also takes a `knowledge` array (agents-KB plan §7, `src/knowledge.js`): every row is
revalidated, stored once per `eventId` in `knowledge`, and answered per row as
`knowledge: { accepted, duplicate, rejected }`. Over 50 rows or 64 KB of row JSON → 413, nothing
stored (the caps and enums come from `src/fingerprint-vectors.json`, which the
client is pinned to). `GET /knowledge?after=<id>[&includeProcessed=1]` (owner `REPORT_KEY`) returns
200 rows per page, oldest first, with a `next` cursor; fingerprints in `processed_knowledge` are hidden.

Order: **migrate first, then deploy** (the new Worker writes `knowledge`). 006 is idempotent.

```sh
wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --command "CREATE TABLE IF NOT EXISTS knowledge (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, project_token TEXT NOT NULL, agent TEXT NOT NULL DEFAULT '', received_day TEXT NOT NULL, envelope TEXT NOT NULL); CREATE INDEX IF NOT EXISTS idx_knowledge_fingerprint ON knowledge(fingerprint); CREATE TABLE IF NOT EXISTS processed_knowledge (fingerprint TEXT NOT NULL PRIMARY KEY, processed_at TEXT NOT NULL DEFAULT (datetime('now')), review TEXT NOT NULL DEFAULT '', verb TEXT NOT NULL DEFAULT '')"
wrangler deploy --config .playdreams/cloudflare/telemetry-worker/wrangler.toml
```

Clients may ship before the deploy: an older Worker returns no `knowledge` field, which acknowledges
nothing, so rows wait in the outbox.

## Signed tool-compat policy: migration 007, `GET`/`POST /compat`

`GET /compat` (public, no key) serves the highest-serial signed policy envelope exactly as published;
404 until the first publish. `POST /compat` (`COMPAT_PUBLISH_KEY`, its own secret, separate from
the ingest and report keys) stores an envelope only when its serial is above every stored one, in
one conditional INSERT (409 otherwise). Before storing, the Worker VERIFIES the Ed25519 signature
against `COMPAT_PUBLIC_KEYS` (a secret holding the same `{ "keys": [...] }` JSON as
`.playdreams/compat-keys.json`; unknown keyId = 400, unset = 503), so a leaked publish key alone
cannot store a junk document with a huge serial and block every later publish. `GET` serves the
highest stored row that still verifies. Clients verify again against their bundled keys
(`src/compat.js` and the publisher's compat tooling). The Worker never signs.
Order: **migrate first, then deploy**. 007 is idempotent.

```sh
wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --command "CREATE TABLE IF NOT EXISTS compat_policy (serial INTEGER NOT NULL PRIMARY KEY, envelope TEXT NOT NULL, published_at TEXT NOT NULL)"
wrangler secret put COMPAT_PUBLISH_KEY --config .playdreams/cloudflare/telemetry-worker/wrangler.toml   # same value as HARNESS_COMPAT_PUBLISH_KEY
wrangler secret put COMPAT_PUBLIC_KEYS --config .playdreams/cloudflare/telemetry-worker/wrangler.toml   # paste {"keys":[...]} from .playdreams/compat-keys.json
wrangler deploy --config .playdreams/cloudflare/telemetry-worker/wrangler.toml
```

Verify: `GET <collector origin>/compat` answers 404 before the
first publish and 200 after the first policy publish.

## Skill nominations: migration 009, `GET /attachment`

`POST /ingest` stores a skill-nomination `attachment` on an insight row in the new
`insights.attachment` column, after re-checking it (`src/attachment.js`: kind, name, UTF-8 byte
length ≤ 16,384, sha256 recomputed). A failing attachment is stored as `''`; the insight row always
lands, and the response carries `attachmentsRejected`. `GET /attachment?fingerprint=<fp>` (REPORT_KEY)
returns `{fingerprint, rows: [{event_id, project_id, project, ts, category, observation,
attachment}]}`, every matching row; `&event_id=<id>` selects one. `/report` never returns the column.

Order: **migrate first, then deploy** (the new insert names the column). 009 is NOT re-runnable.

1. **Check.**
   `wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --command "SELECT count(*) n FROM pragma_table_info('insights') WHERE name='attachment'"`
   — `n = 1` means it ran; skip to step 3.
2. **Apply** (via `--command`, never `--file`):
   `wrangler d1 execute playdreams-telemetry --config .playdreams/cloudflare/telemetry-worker/wrangler.toml --remote --command "ALTER TABLE insights ADD COLUMN attachment TEXT DEFAULT ''"`
3. **Deploy.** `wrangler deploy --config .playdreams/cloudflare/telemetry-worker/wrangler.toml`
4. **Verify.** Step 1's check returns `n = 1`, `node .playdreams/scripts/telemetry-report.mjs --central`
   prints as before, and `GET /attachment` without a fingerprint answers 400 with the REPORT_KEY (401
   without it).

## Cheaper writes: migrations 013 and 014, rate-limit bindings (2026-12-06)

- **013** drops 15 indexes that no query needs or that served only rare owner reports (which now
  scan): `events` keeps only `uq_events_event_id` (11 → 2 writes a row), `aux` only
  `uq_aux_event_id` (9 → 2). It also adds `events.n` (DEFAULT 1): identical telemetry events in
  one upload chunk arrive as one row with `coalesced: <count>` (`lib/telemetry-coalesce.mjs`), and
  every report sums `n`. `harnessVersion` is no longer stored twice (column and `data`).
  **Run BEFORE the deploy** (the new Worker reads and writes `n`; the old one works after it).
- **014** drops `ingest_limits` (the old D1 limiter; the `*/15` cron is gone). **Run AFTER the deploy.**

```sh
C=".playdreams/cloudflare/telemetry-worker/wrangler.toml"   # wrangler 4.36.0+ ([[ratelimits]])
wrangler d1 export playdreams-telemetry --config $C --remote --output telemetry-backup-<date>.sql
wrangler d1 execute playdreams-telemetry --config $C --remote --command "<the statements of migrations/013-lean-indexes.sql, comments removed>"
wrangler d1 execute playdreams-telemetry --config $C --remote --command "SELECT count(*) n FROM pragma_table_info('events') WHERE name='n'"   # 1
wrangler deploy --config $C
wrangler d1 execute playdreams-telemetry --config $C --remote --command "DROP TABLE IF EXISTS ingest_limits"
```

Verify: `telemetry-report.mjs --central` renders every section; `GET /senders` shows the new caps; a
day later D1 `rows_written` is roughly 2 per stored event plus 4 per upload. The rate-limit
bindings need no setup beyond the deploy (namespaces 1101-1104; pd-auth uses 1201-1202).

## Cheap report reads: migration 015 (2026-12-07)

013 turned the repair view's "re-sent copy exists" test into a row-value `NOT IN` and dropped
`idx_aux_resent`. SQLite ran that `NOT IN` with a NULL rescan of `aux` per row: about 6.7M D1 rows
read per query and 55M per `/report`, enough to exhaust the Free plan's daily reads. `AUX_VIEW`
is back to the correlated `NOT EXISTS`, and 015 restores the partial index it probes (one more
write per id'd `aux` row: `aux` costs 3, not 2). `src/query-scaling.test.mjs` times every
`/report` and `/usage` query at 2k and 8k rows and fails on super-linear growth (EXPLAIN QUERY PLAN
did not show this one).

Run 015 after 013 (013 drops the index) and before or with the deploy of the Worker that uses
`NOT EXISTS`. Idempotent.

```sh
C=".playdreams/cloudflare/telemetry-worker/wrangler.toml"
wrangler d1 execute playdreams-telemetry --config $C --remote --command "CREATE INDEX IF NOT EXISTS idx_aux_resent ON aux(project, source, ts) WHERE event_id IS NOT NULL"
wrangler deploy --config $C
```

Verify: `telemetry-report.mjs --central` renders; `wrangler tail` shows a `d1-rows-read` line a
few times the store's row count, not tens of millions.

## Run rows read centrally: migration 011 (optional indexes)

`/report` now returns `attemptRows` (model-runs attempt rows, folded client-side like
`lib/attempts.mjs`), `agentCost` (per-agent tokens and USD), `skills` (`tool-run` skill runs,
including `loadedBy: "file"`), `routes` (domain-route misses) and `fixtureProjects` (upgrade-matrix
scratch installs, counted and never listed). Each ingested row's `version` is its own
`harnessVersion` stamp, else the batch version. All in `src/runs.js`.

The Worker reads `json_extract`, no new column. 011's `version` backfill is applied; its three
partial indexes are dropped by 013 (no query used them).

## Date range and per-project slices on `/report` (deploy only)

`GET /report?from=YYYY-MM-DD&to=YYYY-MM-DD` (inclusive UTC days, either optional; a malformed day
is a 400) scopes every events/aux/insights slice to the range (`src/range.js`) and echoes
`range`. Store state stays all-time: `projects` (project_status), versions behind, repair
accounting, knowledge backlog. It also returns `projectEvents`, `projectDims`, `projectAux` and
`projectInsights` (`src/projects.js`) for the client's Projects view. No new table or index, so
it needs only `wrangler deploy --config .playdreams/cloudflare/telemetry-worker/wrangler.toml`.
Until then the client applies the range to the raw rows itself. Verify:
`telemetry-report.mjs --central --projects --from <day>` prints no "deploy pending" note and the
sessions column fills.

## Older migrations

`002-add-version.sql` (version columns) and `003-processed-insights.sql` (insight archive) are
applied to the live database; each is documented in its own header.
