# Market data: CivCharts and similar services

**Dani and Civi can pull live store-chart data through one tool, `civcharts_get`, in the `playdreams` MCP server. It needs its own CivCharts key, not your PlayDreams key. Without it nothing breaks: the call says it is unavailable and the agent falls back to the web.**

Other services (AppMagic, SteamDB and the like) are not built in; [connect one yourself](#connect-another-service).

## What CivCharts gives you

CivCharts (civcharts.com) tracks the daily Google Play and App Store top charts. `civcharts_get` is read-only and covers:

- **Games:** metadata for an Android package or iOS id.
- **Rank history:** a game's chart moves per country over a date range.
- **Charts:** top free or top grossing, by country, category and date.
- **Trends:** genre trends with breakouts and followers.
- **Publishers:** a publisher's games and a watch list.
- **Search:** find a game by name.

When unsure, start with `endpoint: "status"`: it lists endpoints, your quota and label definitions.

## Setup

1. Get a key (`cc_...`) from civcharts.com/developers.
2. Add it on the Keys page (`/playdreams-keys`, group **CivCharts**), or as `CIVCHARTS_API_KEY=cc_...` in the project `.env` or the publisher file. The project `.env` wins.
3. Never put it in a public page, a shipped game, a URL or a commit.

From a terminal:

```
node .playdreams/scripts/civcharts.mjs status
node .playdreams/scripts/civcharts.mjs search "match 3" --store ios
node .playdreams/scripts/civcharts.mjs charts --store ios --country us --chart top_grossing
```

- **Quota** comes from the API (`status` shows it). A history range over 31 days costs 2 units, over 92 days 3.
- **Cache:** answers are kept under `.playdreams/var/cache/civcharts/` until the next daily chart update (roughly 05:45 to 09:00 UTC); `--fresh` skips it. After a rate-limit answer, calls fail fast during the cooldown. A rejected key is not retried until you change the env file or 24 hours pass.
- **Attribution:** anything you publish with this data carries `Data: CivCharts (civcharts.com)`.
- **Licence:** CivCharts has its own terms; its data is not part of this repository or its licence.

## How agents use it

The market figures shipped with the harness are a dated baseline (May 2026). When a figure matters, Dani or Civi calls `civcharts_get` first, then the web. They cite source and date, and a fetched figure beats the baseline. Growth models mark each benchmark as assumption, research or measured.

## Connect another service

Use the vendor's MCP server if it has one, otherwise its API. Check the vendor's docs; which vendors offer MCP servers was not checked.

### With an MCP server

1. **Add it to `.playdreams/mcp-user.json`** (`{ "mcpServers": { ... } }`), never to `.mcp.json`, which the harness rebuilds. It is composed last, so a same-name entry wins; `"name": null` removes a server.
2. **Put the key in `.env` or the publisher file,** never inline in the entry.
3. **Restart Claude Code** and check with `/mcp`.

The MCP client does not read `.env`: it expands `${VAR}` only from real OS environment variables. For a local (stdio) server, launch it through the harness shim, which reads `.env` and the publisher file. `--map DEST=SRC` means the server reads `DEST` and you set `SRC` in `.env`:

```json
{
  "mcpServers": {
    "market-data": {
      "type": "stdio",
      "command": "node",
      "args": [
        ".playdreams/scripts/mcp-env-launch.mjs",
        "--map",
        "VENDOR_API_KEY=MARKET_DATA_KEY",
        "--",
        "node",
        "path/to/the-vendor-server.js"
      ]
    }
  }
}
```

Then `.env` holds `MARKET_DATA_KEY=...`. A remote HTTP server whose header uses `${VAR}` needs a real OS environment variable.

**Which agent can use it:** dispatched Civi, Jen and Dani have a fixed tool list that does not include your server. Adopt the persona in your main session (`/dani`, `/civi`), where all tools are available. Do not edit the generated agent files.

### Without an MCP server

- **Web fetch:** Dani and Civi can read a public page or documented API with `WebFetch` and `WebSearch`, citing URL and date.
- **A small script** that calls the API and prints JSON, run with your key from `.env`:

```
node .playdreams/scripts/env-run.mjs --only MARKET_DATA_KEY -- node scripts/pull-market.mjs
```

`env-run.mjs` runs a command with the harness's resolved config; `--only` passes just the keys you list.
