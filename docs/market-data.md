# Market data: CivCharts and similar services

**Dani and Civi can pull live store-chart data through one tool, `civcharts_get`, in the `playdreams` MCP server. It needs its own CivCharts key, not your PD key. Without it, nothing breaks: the call says it is unavailable and the agent falls back to the web.**

Other market-intelligence services, such as AppMagic or SteamDB, are not built in. You add them yourself. How is below.

## What CivCharts gives you

CivCharts (civcharts.com) tracks the daily Google Play and App Store top charts. Through `civcharts_get`, an agent can read:

- **Games:** metadata for an Android package or an iOS id.
- **Rank history:** how a game moved on a chart, per country, with a date range.
- **Charts:** a store's top free or top grossing list, by country, category and date.
- **Trends:** genre trends with breakouts and followers, and the games behind each.
- **Publishers:** a publisher's games, and a watch list of publisher activity.
- **Search:** find a game by name.

The tool is read-only. Start with `endpoint: "status"` when unsure: it lists endpoints, your quota and the label definitions.

## Setup

1. Get a key from civcharts.com/developers (it looks like `cc_...`).
2. Put it on the Keys page (`/playdreams-keys`, group **CivCharts**), or in your project `.env` as `CIVCHARTS_API_KEY=cc_...`, or in the publisher file named by `PUBLISHER_ENV_FILE`. The project `.env` wins.
3. Never put it in a public page, a shipped game, a URL or a commit.

You can also run it yourself:

```
node .playdreams/scripts/civcharts.mjs status
node .playdreams/scripts/civcharts.mjs search "match 3" --store ios
node .playdreams/scripts/civcharts.mjs charts --store ios --country us --chart top_grossing
```

**Limits.** Quota comes from the API (`status` shows it). A history range over 31 days costs 2 units, over 92 days 3. Answers are cached under `.playdreams/var/cache/civcharts/` until the next daily chart update (roughly 05:45 to 09:00 UTC). Use `--fresh` to skip the cache. If you see a rate-limit answer, calls fail fast during the cooldown. A rejected key is not retried until you change the env file or 24 hours pass.

**Attribution.** Anything you publish that shows this data carries `Data: CivCharts (civcharts.com)`.

**Licence.** CivCharts is a separate service with its own terms. Its data is not part of this repository or its open-source licence.

## How agents use it

**Current numbers beat the knowledge base.** The market figures shipped with the harness are a dated baseline (May 2026). When a figure matters, Dani or Civi calls `civcharts_get` first. If it is unavailable or lacks the figure, they search the web. They cite what they fetched, with source and date, and when it disagrees with the baseline, the fetched figure wins. Growth models record each benchmark with its source and date, and mark it as an assumption, research or measured.

## Connect another service

**Use an MCP server if the vendor offers one, or an API if it does not. Which vendors offer an MCP server was not checked (2026-12-08); check their docs first.**

### If the vendor has an MCP server

1. **Add it to `.playdreams/mcp-user.json`.** Never edit `.mcp.json`: the harness composes it, and your edit is lost. The file is `{ "mcpServers": { ... } }`. It is composed last, so a same-name entry wins, and `"name": null` removes a server.
2. **Put the key in `.env` or the publisher file.** Never inline in the entry.
3. **Restart Claude Code.** Any MCP change needs one. Check with `/mcp`.

Your `.env` is not visible to the MCP client. It expands `${VAR}` only from real OS environment variables. For a local (stdio) server, launch it through the harness shim, which reads `.env` and the publisher file and passes the variable in. `--map DEST=SRC` means: the server reads `DEST`, you set `SRC` in `.env`.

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

Then `.env` holds `MARKET_DATA_KEY=...`. For a remote HTTP server whose header uses `${VAR}`, the variable has to be a real OS environment variable. A `.env` entry alone will not reach it.

**Which agent can use it.** Dispatched Civi, Jen and Dani get a fixed tool list, and a server you add is not on it. To use your own server, adopt the persona in your main session (`/dani` or `/civi`), where all tools are available. Do not edit the generated agent files.

### If there is no MCP server

- **Web fetch.** Dani and Civi can read a public page or a documented API with `WebFetch` and `WebSearch`. Good for one-off figures. They cite the URL and date.
- **A small script.** Write a short Node script that calls the API and prints JSON, and run it with your key from `.env`:

```
node .playdreams/scripts/env-run.mjs --only MARKET_DATA_KEY -- node scripts/pull-market.mjs
```

`env-run.mjs` runs any command with the harness's resolved config. `--only` passes just the keys you list. The agent runs the script and reads the output.

## Takeaways

- **CivCharts is optional.** Its own key, never the PD key.
- **Fetch current figures** before trusting the knowledge base.
- **Your servers go in `mcp-user.json`.** Keys go in `.env`, never inline.
