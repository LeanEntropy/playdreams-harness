<!-- on-demand: Dani's measured-metrics pipeline — metrics-pull.mjs (GA4, Play and AdMob into daily-metrics.csv), the manual ua-spend.json, and growth-observe.mjs (the join into growth-observations.json, its rules and skip reasons). Read before pulling metrics or turning them into cohorts. What the cohorts then decide is _growth-measurement.md §1g (the conquest gate). -->
# Measured metrics — pull and join (Dani)

The measured side of the growth layer, as three script steps Dani runs in this order:

1. `metrics-pull.mjs` — pull GA4, Play and AdMob stats into `daily-metrics.csv` (§1).
2. `growth-observe.mjs` — join those rows with the manual spend file into
   `growth-observations.json` (§2).
3. `growth-review.mjs` — the join and the conquest gate over the observations
   (`_growth-measurement.md` §1c–§1g).

Every row and cohort here is **measured**. None of it is copied into `growth-model.json`, and none of
it is tagged `research` or `assumption`. Only Dani runs these steps; she single-writes
`.playdreams/var/dani/**`.

---

## 1. Pulling measured metrics

`node .playdreams/scripts/metrics-pull.mjs --source ga4|play|admob|all [--since D] [--until D] [--dry-run]`.
Defaults: the last 28 days to yesterday, UTC; GA4 retention cohorts cover the last 45 days to
`--until`, so D30 matures across successive pulls. Writes
`.playdreams/var/dani/metrics/daily-metrics.csv` (`date,source,metric,value,dimension_key,dimension_value`)
plus `<source>-raw.csv`; a re-pull replaces a date's rows. `--dry-run` writes only
`dry-run/*.sample.csv` and never touches the measured files.

Keys (names only; errors name the missing one): `GA4_PROPERTY_ID`, `GA4_SERVICE_ACCOUNT_JSON` (a path;
Viewer on the property); `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (a path; read on the stats bucket),
`GOOGLE_PLAY_PACKAGE_NAME`, and `PLAY_STATS_BUCKET` or `PLAY_DEVELOPER_ID`.

Exit 2 when a source or a mandatory report (GA4 users, events, retention; Play store_performance,
installs) fails — the reports that succeeded are still written. The Play stats bucket **lags by
days**: a missing newest month is a note, not a failure.

What the rows mean:

- `installs` comes from Play's installs overview (blended, empty dimensions). Per-channel counts are
  `store_listing_acquisitions` with `dimension_key=install_source`.
- GA4 blended rows have empty dimensions; per-channel retention rows (`cohort_users`,
  `retention_d1` … `retention_d30`) carry `dimension_key=channel_group`. An offset that has not
  matured yet is not written.
- GA4 retention is classic retention — compare it against GA4 `Standard` mode, never `Rolling`
  (`_growth-measurement.md` §2a).

### AdMob (`--source admob`)

Keys (publisher file): `ADMOB_PUBLISHER_ID`, `ADMOB_OAUTH_CLIENT_ID`, `ADMOB_OAUTH_CLIENT_SECRET`,
`ADMOB_REFRESH_TOKEN` — owner setup in `_env-config.md` §11. Two network reports per pull, in USD:
a total by `DATE` (empty dimensions) and a breakdown by `DATE, APP, FORMAT`
(`dimension_key=app_format`, value `<app id>|<format>`). Metrics: `ad_revenue` (USD),
`ad_impressions`, `ad_requests`, `ad_matched_requests`, `ad_fill_rate`, `ad_ecpm`. Each rate is the
API's own figure at its grain; never average rates across rows. A report in a currency other than
USD fails the source. An `invalid_grant` error means the refresh token expired (Testing-mode consent
screen: 7 days) — the owner re-consents.

**AdMob rows are measured monetisation, not cohort revenue.** The network report has no acquisition
channel, so they never feed a cohort's `revenueUsd` (§2).

---

## 2. From pulled metrics to cohorts

`node .playdreams/scripts/growth-observe.mjs [--metrics <csv>] [--spend <json>] [--dry-run] [--project <dir>]`.
It reads `metrics/daily-metrics.csv` and `.playdreams/var/dani/ua-spend.json`, builds one cohort per
spend entry, and merges them by `id` into `growth-observations.json`. Other cohorts are kept, and
`meta.updatedAt` is set to today. `--dry-run` prints the result and writes nothing. Exit 1, with
nothing written, on a schema-invalid spend file or result, or on a `--metrics` path inside a
`dry-run/` directory or ending in `.sample.csv` (sample rows are never joined). Not to be confused
with `growth-join.mjs`, which is the LTV→CPI→ROAS math inside the review.

**Spend is manual until an ads cost adapter exists.** Dani authors `ua-spend.json` against
`.playdreams/ui-schemas/ua-spend-schema.json`:

```json
{ "meta": { "schemaVersion": 1 },
  "entries": [{ "id": "gads-oct-step1", "channel": "google-ads", "platform": "android",
                "dateRange": ["2026-10-01", "2026-10-07"], "spendUsd": 100,
                "installsFrom": "play", "playTrafficSource": "google_ads",
                "ga4ChannelGroup": "Paid Search", "revenueUsd": 12, "revenueIsProxy": true }] }
```

`channel` must match an `acquisition.channels[].id` in the growth model, or the gate treats the
cohort as undeclared (`_growth-measurement.md` §1g). `installsFrom: "manual"` takes `installs`
instead of `playTrafficSource`. No other field is accepted.

**Join rules.**

- **Installs.** `play`: the sum of Play `store_listing_acquisitions` rows with
  `install_source = playTrafficSource` dated inside `dateRange` (inclusive). That is the only
  per-channel install count Play publishes, so the cohort's `note` says
  "installs = Play store-listing acquisitions". `manual`: `entry.installs`.
- **D1 / D7.** For each cohort date in `dateRange`, the GA4 rows with
  `channel_group = ga4ChannelGroup`. A date with no `cohort_users` row counts as zero users and
  adds nothing. A date with `cohort_users > 0` must have both `retention_d1` and `retention_d7`.
  The result is the `cohort_users`-weighted mean over those dates, rounded to 4 decimals.
- **The rest.** `cpiUsd = round2(spendUsd / installs)`, `collectedAt` = today, `source = "direct"`.
  `id`, `channel`, `platform`, `dateRange`, `spendUsd`, `revenueUsd`, `revenueIsProxy` and `note`
  are copied from the entry.
- **Revenue comes only from the spend entry.** AdMob revenue is never attributed to a cohort: the
  network report has no acquisition channel.

**Skip reasons**, checked in this order. A skipped cohort is not written; its reason is printed:

| Reason | When |
|---|---|
| `d7 not mature` | `dateRange[1]` + 7 days is later than the newest GA4 `active_users` date |
| `installs zero` | the install count is 0 |
| `no installs data` | no Play row for that traffic source in range (or a manual entry with no `installs`) |
| `no channel retention` | no date in range with channel `cohort_users > 0` |
| `incomplete retention` | such a date is missing its D1 or D7 row |
| `unknown installsFrom` | `installsFrom` is neither `play` nor `manual` |

**A skipped cohort is honest; never hand-fill one.** Writing numbers into `growth-observations.json`
by hand to get past a skip turns a gap in measurement into a fake measurement, which the conquest
gate would then trust. Wait for the data to mature, fix the spend entry, or leave the cohort out.
