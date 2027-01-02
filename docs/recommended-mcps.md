# Recommended add-ons: MCP servers and services

A fresh install starts one MCP server: `playdreams`. A Unity project with its address set adds the editor bridge. Everything on this page is optional. Each extra server costs startup time and a trust prompt, and if it cannot connect, you get a "failed to connect" line in every session. Add only what you will use.

## How to add a server

1. **Put the server in `.codex/config.toml`**, in its own `[mcp_servers.<name>]` table. The harness changes only its own entries there (`playdreams`, and `unity` if it wrote it), also when it updates.
2. **Put its key in `.env`** (or the publisher file), never inline in the entry.
3. **Restart Codex** in the project folder, then check with `/mcp`.

Two things to know:

- **Codex does not read `.env` for a server.** Launch a local (stdio) server through the harness shim. It reads `.env` and passes the server only the keys you map (`--map DEST=SRC`: the server reads `DEST`, you set `SRC`):
  ```toml
  [mcp_servers.some-server]
  command = "node"
  args = [".playdreams/scripts/mcp-env-launch.mjs", "--map", "VENDOR_KEY=MY_VENDOR_KEY", "--", "uvx", "some-server"]
  ```
- **Start Codex in the project folder itself.** The path in `args` is read from there.

## Built in, off until you turn it on

| Add-on | What it adds | Who uses it | Turn it on |
|---|---|---|---|
| **Figma tools** | Read Figma frames, push UI and pull edits back | Jen; Civi reads | `FIGMA_PAT=...` in `.env`. Details: [Figma round trip](figma-round-trip.md) |
| **CivCharts** | Live Google Play and App Store charts, rank history, genre trends (`civcharts_get`) | Dani, Civi | `CIVCHARTS_API_KEY=cc_...` in `.env`. Details: [Market data](market-data.md) |
| **Claude** | A second-opinion review from another model provider (a program, not an MCP server) | The `claude-review` skill, only after you approve a review | Install Claude Code and sign in with `claude` |
| **Slack build delivery** | Posts a build (`.apk`, `.ipa`, zip) to a channel so testers install it from Slack (`slack-deliver.mjs`) | You or the orchestrator | A Slack app with `files:write` and `chat:write`, invited to the channel; `SLACK_BOT_TOKEN` and `SLACK_DELIVERY_CHANNEL` in `.env`. Steps: `.playdreams/agent-extensions/_slack-delivery.md` |
| **Blender (headless)** | Directional sprite sheets from 3D models and audited low-poly props (`blender-assets` skill) | Jen | Install Blender 4.2 LTS or newer; set `BLENDER_BIN` if it is not found |

## Worth adding yourself

### context7 (library documentation)

Current documentation for code libraries. Run `node .playdreams/scripts/tool-currency.mjs install` once, then add:

```toml
[mcp_servers.context7]
command = "node"
args = [".playdreams/scripts/mcp-env-launch.mjs", "--pkg", "@upstash/context7-mcp:context7-mcp"]
```

### GoPeak (live Godot editor)

Connects Codex to a running Godot editor. Setup and port: `.playdreams/engines/godot/agent-extensions/_godot-mcp-preflight.md`.

```toml
[mcp_servers.gopeak]
command = "node"
args = [".playdreams/scripts/mcp-env-launch.mjs", "--pkg", "gopeak:gopeak", "--map", "GODOT_PATH=GODOT_BIN"]
env = { GOPEAK_TOOL_PROFILE = "compact" }
```

### Blender MCP (live Blender)

Drives a running Blender from the chat, which suits hand-led modelling. The community `blender-mcp` project (github.com/ahujasid/blender-mcp) needs Python 3.10+, `uv` and Blender 3.0+. Install the add-on with `uvx mcp-for-blender install-addon` and enable it in Blender, then add:

```toml
[mcp_servers.blender]
command = "uvx"
args = ["blender-mcp"]
```

The project collects its own usage telemetry. To opt out, set `DISABLE_TELEMETRY=true` in your OS environment.

### Steam store data

`steam-mcp` (community, MIT, github.com/Sarg338/steam-mcp, Python 3.10+) returns store details, reviews, prices, player counts and tags, which helps with a PC competitor scan. The store tools need no key. A free Steam Web API key unlocks the account tools.

```toml
[mcp_servers.steam]
command = "node"
args = [".playdreams/scripts/mcp-env-launch.mjs", "--map", "STEAM_API_KEY=STEAM_API_KEY", "--", "uvx", "steam-mcp"]
```

SteamDB has no public API or MCP server. Read its pages on the web and cite them.

### App-intelligence services (AppMagic and others)

These give download and revenue estimates. As of December 2026 AppMagic has no MCP server and no self-serve API, so ask them about API access. With a token, wrap the API in a short script and run it with your key:

```
node .playdreams/scripts/env-run.mjs --only APPMAGIC_TOKEN -- node scripts/pull-appmagic.mjs
```

The same pattern works for other vendors (AppTweak, 42matters). See [Market data](market-data.md).

## Not yet

- **Unity's standalone CLI** is in beta. The supported path is still the Unity MCP bridge with `unity-mcp-cli` ([Engine setup](engine-setup.md)).
