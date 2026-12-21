# Recommended add-ons: MCP servers and services

**A fresh install launches three MCP servers or fewer: `playdreams`, `context7` and, on Godot, the GoPeak editor bridge (Unity adds its own editor bridge). Everything on this page is optional. Add what you will actually use: each server costs startup time, a trust prompt and, if it cannot connect, a "failed to connect" line in every session.**

The rule for all of them is the same:

1. **The server goes in `.playdreams/mcp-user.json`.** Never edit `.mcp.json`: the harness composes it from its own files plus yours, and rewrites it on every update. `mcp-user.json` is `{ "mcpServers": { ... } }`, composed last, so a same-name entry wins and `"name": null` removes a server.
2. **The key goes in `.env`** (or the publisher file named by `PUBLISHER_ENV_FILE`). Never inline in the entry.
3. **Recompose and restart.** Run `node .playdreams/scripts/mcp-build.mjs`, then restart Claude Code. Check with `/mcp`.

## Two things to know first

**Your `.env` is invisible to the MCP client.** Claude Code expands `${VAR}` in a server entry only from real OS environment variables. For a local (stdio) server, launch it through the harness shim, which reads `.env` and the publisher file and passes the key in. `--map DEST=SRC` means the server reads `DEST` and you set `SRC`:

```json
"args": [".playdreams/scripts/mcp-env-launch.mjs", "--map", "VENDOR_KEY=MY_VENDOR_KEY", "--", "uvx", "some-server"]
```

The shim gives the server only the keys you map. Every other secret is scrubbed from its environment.

**Gate a server on its key.** Add `"requiresEnv": ["MY_VENDOR_KEY"]` to an entry and `mcp-build.mjs` leaves it out until that key has a value. No key, no launch, no failed connection. That is how the harness's own Figma bridge works.

**Dispatched agents do not see your servers.** A dispatched Civi, Jen or Dani gets a fixed tool list, and a server you add is not on it. Use your server from the main session, or adopt the persona there (`/civi`, `/jen`, `/dani`), where every tool is available. Do not edit the generated agent files.

## Already built in, off until you turn it on

### Figma bridge (Framelink)

- **What it adds:** reads Figma frames, pushes UI specs and pulls your edits back. Works when Jen is dispatched.
- **Who uses it:** Jen (read and write), Civi (read only, to line a feature spec up with the screens).
- **Setup:** it ships in the harness's own MCP list, gated on `FIGMA_PAT` (a Figma personal access token).
  1. Put `FIGMA_PAT=...` in `.env`.
  2. Run `node .playdreams/scripts/mcp-build.mjs`. It now composes `framelink-figma`.
  3. Run `node .playdreams/scripts/tool-currency.mjs install` once. It fetches `figma-developer-mcp` (about 66 MB) only when `.mcp.json` launches it.
  4. Restart Claude Code.

The full round trip, and the paid seat it needs: [Figma round trip](figma-round-trip.md).

### Figma official plugin

- **What it adds:** Figma's own MCP server: rich create, edit and generate in a file.
- **Who uses it:** Jen, in the main session only (`/jen`). It signs in interactively, so a dispatched Jen cannot use it.
- **Setup:** Godot and Unity projects enable it in `.claude/settings.json` already. Sign in once: `/mcp`, pick the Figma server, Authenticate. If you do not use Figma at all, set `"enabledPlugins": { "figma@claude-plugins-official": false }` in `.claude/settings.local.json` (it overrides the project file and survives updates): the plugin loads its skills into every session.

### CivCharts (market data)

- **What it adds:** live Google Play and App Store charts, rank history, genre trends, through `civcharts_get` in the `playdreams` server.
- **Who uses it:** Dani and Civi.
- **Setup:** put `CIVCHARTS_API_KEY=cc_...` in `.env`. Nothing else: the tool is already there and says "unavailable" without a key. Details: [Market data](market-data.md).

### Codex (cross-provider review)

- **What it adds:** a second opinion from another model provider on a plan or a diff. Not an MCP server: a CLI the harness drives through `codex-review.mjs`.
- **Who uses it:** the orchestrator, and only after you say yes to a review.
- **Setup:** install the Codex CLI and sign in (`codex login`). Then `node .playdreams/scripts/codex-review.mjs models show` lists the model per role; you pick with `models accept`. On Windows a run needs `--allow-bypass`, because Codex has no confirmed sandbox there.

### Slack build delivery

- **What it adds:** posts a build (`.apk`, `.ipa`, a zip) to a Slack channel, so a tester installs it from the Slack app. A browser download of a big APK on Android often never finishes; Slack's does. Not an MCP server: `slack-deliver.mjs`.
- **Who uses it:** you or the orchestrator, after a build.
- **Setup:** create a Slack app with the `files:write` and `chat:write` bot scopes, invite it to the channel, then set `SLACK_BOT_TOKEN=xoxb-...` and `SLACK_DELIVERY_CHANNEL=C...` in `.env`. Step by step: `.playdreams/agent-extensions/_slack-delivery.md`.

### Blender (headless)

- **What it adds:** directional sprite sheets from a 3D model and audited low-poly props, through the `blender-assets` skill. Not an MCP server: the skill runs Blender headless.
- **Who uses it:** Jen.
- **Setup:** install Blender 4.2 LTS or newer. The skill finds it on `PATH` and in the default install folders; set `BLENDER_BIN` in `.env` if it does not.

## Worth adding yourself

### Blender MCP (live Blender)

- **What it adds:** drives a running Blender from the chat: build and edit a scene, then export. Useful for hand-led modelling, where the headless skill is batch work.
- **Who uses it:** you, or Jen adopted in the main session.
- **Setup:** the community `blender-mcp` project (github.com/ahujasid/blender-mcp, now published as `mcp-for-blender`). Needs Python 3.10+, `uv` and Blender 3.0+. Install the Blender add-on with `uvx mcp-for-blender install-addon` and enable it in Blender's preferences, then add:

```json
{ "mcpServers": { "blender": { "type": "stdio", "command": "uvx", "args": ["blender-mcp"] } } }
```

Set `DISABLE_TELEMETRY=true` in your OS environment if you do not want its usage telemetry.

### Steam store data

- **What it adds:** Steam store details, reviews, prices, sales, player counts, tags. Good for a PC competitor scan.
- **Who uses it:** Dani and Civi, in the main session.
- **Setup:** `steam-mcp` (community, MIT, github.com/Sarg338/steam-mcp, Python 3.10+). Store tools need no key; a free Steam Web API key unlocks the account tools.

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

**SteamDB** has no public API and no MCP server I could find, and it does not want to be scraped. For its charts, read the page with `WebFetch` and cite it.

### AppMagic and other app-intelligence services

- **What it adds:** downloads and revenue estimates for mobile and PC titles.
- **Who uses it:** Dani and Civi.
- **Setup:** I found no MCP server for AppMagic (checked December 2026), and no self-serve API: ask AppMagic about API access on your plan. With a token, wrap the API in a short script and run it with your key from `.env`:

```
node .playdreams/scripts/env-run.mjs --only APPMAGIC_TOKEN -- node scripts/pull-appmagic.mjs
```

Other vendors publish API docs (AppTweak, 42matters, among others), and the same script pattern works. If a vendor ships an MCP server later, add it to `mcp-user.json` as above. More on this: [Market data](market-data.md).

### Slack MCP (read and post)

- **What it adds:** search channels, read threads, post messages from the chat. Different from build delivery above.
- **Who uses it:** you, in the main session.
- **Setup:** Slack's official plugin: `/plugin install slack@claude-plugins-official`, then `/mcp` to sign in. Your workspace admin must approve the integration.

## Not yet

- **Unity's standalone CLI** is beta. The harness drives Unity through the Unity MCP bridge and `unity-mcp-cli` ([Engine setup](engine-setup.md)), and that stays the supported path for now.

## Takeaways

- **Fewer servers, faster sessions.** Add one when you will use it this week.
- **`mcp-user.json` for servers, `.env` for keys,** `requiresEnv` to keep a keyless server quiet.
- **Main session for your own servers.** Dispatched agents keep their fixed tool list.
