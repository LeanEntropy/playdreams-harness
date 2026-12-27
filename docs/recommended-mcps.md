# Recommended add-ons: MCP servers and services

A fresh install starts two MCP servers: `playdreams` and `context7`. Unity adds its own editor bridge, and a Figma token adds the Figma bridge (Godot, Unity). Everything on this page is optional. Each extra server costs startup time and a trust prompt, and if it cannot connect, you get a "failed to connect" line in every session. Add only what you will use.

## How to add a server

1. **Put the server in `.playdreams/mcp-user.json`** (`{ "mcpServers": { ... } }`). Never edit `.mcp.json`: the harness composes it and rewrites it on every update. Your file is composed last, so a same-name entry wins, and `"name": null` removes a server.
2. **Put its key in `.env`** (or the publisher file), never inline in the entry.
3. **Recompose and restart:** run `node .playdreams/scripts/mcp-build.mjs`, restart Claude Code, then check with `/mcp`.

Three things to know:

- **Claude Code does not read `.env` for MCP entries.** It expands `${VAR}` only from OS environment variables. For a local (stdio) server, launch it through the harness shim, which reads `.env` and passes the server only the keys you map (`--map DEST=SRC`: the server reads `DEST`, you set `SRC`):
  ```json
  "args": [".playdreams/scripts/mcp-env-launch.mjs", "--map", "VENDOR_KEY=MY_VENDOR_KEY", "--", "uvx", "some-server"]
  ```
- **Gate a server on its key:** with `"requiresEnv": ["MY_VENDOR_KEY"]` in the entry, `mcp-build.mjs` leaves the server out until the key has a value.
- **Dispatched agents do not see your servers.** A dispatched Civi, Jen or Dani gets a fixed tool list. Use your server from the main session, or adopt the persona there (`/civi`, `/jen`, `/dani`).

## Built in, off until you turn it on

| Add-on | What it adds | Who uses it | Turn it on |
|---|---|---|---|
| **Figma bridge** (Framelink) | Reads Figma frames, pushes UI and pulls edits back; works for a dispatched Jen | Jen; Civi reads | `FIGMA_PAT=...` in `.env`, then `mcp-build.mjs`, `tool-currency.mjs install` once, restart. Details: [Figma round trip](figma-round-trip.md) |
| **Figma official plugin** | Figma's own MCP: create, edit and generate in a file | Jen, main session only (interactive sign-in) | Enabled for Godot and Unity projects. Sign in once via `/mcp`. Not using Figma? Set `"enabledPlugins": { "figma@claude-plugins-official": false }` in `.claude/settings.local.json` |
| **CivCharts** | Live Google Play and App Store charts, rank history, genre trends (`civcharts_get`) | Dani, Civi | `CIVCHARTS_API_KEY=cc_...` in `.env`. Details: [Market data](market-data.md) |
| **Codex** | A second-opinion review from another model provider (a CLI, not an MCP) | The orchestrator, only after you approve a review | Install the Codex CLI and `codex login`. `node .playdreams/scripts/codex-review.mjs models show` lists the model per role. On Windows a run needs `--allow-bypass` |
| **Slack build delivery** | Posts a build (`.apk`, `.ipa`, zip) to a channel so testers install it from Slack (`slack-deliver.mjs`) | You or the orchestrator | A Slack app with `files:write` and `chat:write`, invited to the channel; `SLACK_BOT_TOKEN` and `SLACK_DELIVERY_CHANNEL` in `.env`. Steps: `.playdreams/agent-extensions/_slack-delivery.md` |
| **Blender (headless)** | Directional sprite sheets from 3D models and audited low-poly props (`blender-assets` skill) | Jen | Install Blender 4.2 LTS or newer; set `BLENDER_BIN` if it is not found |

## Worth adding yourself

### Blender MCP (live Blender)

Drives a running Blender from the chat, which suits hand-led modelling. The community `blender-mcp` project (github.com/ahujasid/blender-mcp) needs Python 3.10+, `uv` and Blender 3.0+. Install the add-on with `uvx mcp-for-blender install-addon` and enable it in Blender, then add:

```json
{ "mcpServers": { "blender": { "type": "stdio", "command": "uvx", "args": ["blender-mcp"] } } }
```

The project collects its own usage telemetry. To opt out, set `DISABLE_TELEMETRY=true` in your OS environment.

### Steam store data

`steam-mcp` (community, MIT, github.com/Sarg338/steam-mcp, Python 3.10+) returns store details, reviews, prices, player counts and tags, which helps with a PC competitor scan. The store tools need no key. A free Steam Web API key unlocks the account tools.

```json
{
  "mcpServers": {
    "steam": {
      "type": "stdio",
      "command": "node",
      "args": [".playdreams/scripts/mcp-env-launch.mjs", "--map", "STEAM_API_KEY=STEAM_API_KEY", "--", "uvx", "steam-mcp"]
    }
  }
}
```

SteamDB has no public API or MCP server. Read its pages with `WebFetch` and cite them.

### App-intelligence services (AppMagic and others)

These give download and revenue estimates. As of December 2026 AppMagic has no MCP server and no self-serve API, so ask them about API access. With a token, wrap the API in a short script and run it with your key:

```
node .playdreams/scripts/env-run.mjs --only APPMAGIC_TOKEN -- node scripts/pull-appmagic.mjs
```

The same pattern works for other vendors (AppTweak, 42matters). See [Market data](market-data.md).

### Slack MCP (read and post)

Searches channels, reads threads and posts from the chat in the main session. Install it with `/plugin install slack@claude-plugins-official`, then sign in with `/mcp`. Your workspace admin must approve the integration.

## Not yet

- **Unity's standalone CLI** is in beta. The supported path is still the Unity MCP bridge with `unity-mcp-cli` ([Engine setup](engine-setup.md)).
