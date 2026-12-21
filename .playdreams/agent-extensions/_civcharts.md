# CivCharts market data (optional)

CivCharts (civcharts.com) tracks the daily Google Play and App Store top charts: game metadata,
rank history, genre trends (breakouts and followers) and publishers. Use it for market and growth
research: what is charting, who publishes it, how a game's rank moved. It is a resource, never a
dependency: without a key, network or a working API every call answers
`civcharts unavailable: <code>: <why>` and nothing else changes.

**Attribution:** anything that shows this data carries `Data: CivCharts (civcharts.com)`.

## Key

`CIVCHARTS_API_KEY=cc_...` (from civcharts.com/developers) in the project `.env`, or in the
publisher file named by `PUBLISHER_ENV_FILE` (`_env-config.md`). The project `.env` wins. Never put
the key in a public page, a Companion page, a shipped game or app, a URL or a commit.

## CLI

```
node .playdreams/scripts/civcharts.mjs status                     # endpoints, your quota, label definitions
node .playdreams/scripts/civcharts.mjs search <q> [--store --hq --limit]
node .playdreams/scripts/civcharts.mjs game <android:pkg | ios:123>
node .playdreams/scripts/civcharts.mjs history <id> [--from --to --country --chart]
node .playdreams/scripts/civcharts.mjs charts --store ios --country us [--chart top_free|top_grossing --category --date --limit]
node .playdreams/scripts/civcharts.mjs trends | trend <id> | trend-games <id> [--label --offset --limit]
node .playdreams/scripts/civcharts.mjs publisher <id> [--store --offset --limit]
node .playdreams/scripts/civcharts.mjs publishers-watch [--kind --days --offset --limit]
```

JSON by default; `--text` prints terse rows. `--all` follows continuation links, `--fresh` skips
the cache. Exit 0 ok, 3 unavailable, 1 API or usage error.

## MCP

`mcp__playdreams__civcharts_get` (read-only, every persona): `endpoint` is one of the CLI commands
above, the rest are that endpoint's params, `all` and `fresh` as in the CLI. Call
`endpoint: "status"` first when unsure of params or label names.

## Limits and behaviour

- Quotas come from the API (`status` → `you`; `meta.remaining`, `meta.dayRemaining` on every
  result). History over 31 days costs 2 units, over 92 days 3.
- `all` works for `search`, `charts`, `trend-games`, `publishers-watch` and `publisher` (without
  `--store` it follows each store's `moreGames` link). It stops at 10 pages (`meta.truncated`).
- A rejected key is sent once, then blocked until its env file changes (or 24 h). The API blocks
  an IP for 15 minutes after 10 bad keys a minute; projects sharing one key each probe once, and
  other clients behind the same IP are outside the harness's control.
- `busy` / rate-limit answers set a cooldown; calls inside it fail fast.
- Responses are cached per page under `.playdreams/var/cache/civcharts/` until the next daily
  chart update (about 05:45-09:00 UTC). An unwritable cache only turns caching off.
