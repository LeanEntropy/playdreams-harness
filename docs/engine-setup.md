# Engine setup

Each project uses one engine. Godot is the default. Unity needs the most setup, and Web needs almost none.

| Engine | Install | How the harness finds it |
|---|---|---|
| **Godot** 4.6+ (newer versions accepted, labelled untested until verified) | The Godot editor binary, plus export templates for web or mobile builds | `GODOT_BIN` in `.env`, or `godot` on `PATH` |
| **Unity** 6+ | The Unity 6 editor, a Unity 6 project, the `com.ivanmurzak.unity.mcp` plugin | The `unity` MCP server (`UNITY_MCP_URL`, `UNITY_MCP_TOKEN`) |
| **Web** (Phaser 4 for 2D, three.js for 3D) | Node.js 18+ and npm | Each prototype carries its own `node_modules` |

Every engine also needs Node.js 18+ and Git ([Setup](setup.md)).

## Choosing and switching

- **New project:** `/new-game` asks for the engine, the lane and the targets.
- **Change later:** `/select-engine godot|unity|web` (or `node .playdreams/scripts/engine-switch.mjs <engine>`). It installs the new engine's files, removes the old engine's unedited ones (it keeps and lists any file you changed), and recomposes `.mcp.json` and `.claude/`. It refuses a dirty git tree: commit first, or pass `--force`. **Restart Claude Code afterwards.**
- **Existing game:** `/install-to-existing-game <path>`, then `/setup-game` in the project. Setup detects the engine from `project.godot`, `ProjectSettings/ProjectVersion.txt`, or a `package.json` that lists `phaser` or `three`.
- **Web:** `/select-engine web` switches, tells you to restart, and stops. Then run `/new-game` or describe the game.

Per-machine settings go in the project `.env` ([Setup](setup.md)).

## Godot

1. Install Godot **4.6 or newer**. The harness reads the project's version from the binary (`godot --version`), so an existing 4.6 project is never migrated underneath you.
2. Set `GODOT_BIN=<path to the Godot executable>` in `.env`, or put `godot` on `PATH`. A `.env` value beats an OS variable of the same name.
3. Restart Claude Code, then check:
   ```bash
   node .playdreams/scripts/engine-version.mjs   # active version, templates folder, binary path
   node .playdreams/scripts/preflight.mjs        # binary, templates, key, MCP, what this machine can build
   ```

**Binary and project must match.** A 4.7 project needs a 4.7 binary. The floor is 4.6 and there is no ceiling. To switch on purpose, run `/upgrade-engine` (or `/upgrade-engine 4.7`). It updates the project's pins and prints the manual steps. It does not install binaries or templates.

**Export templates (web, Android and iOS builds only).** Godot loads only the folder named after the exact running build: a 4.8 build uses `export_templates/4.8.stable/`, and a 4.7.2 editor cannot use 4.7.1 templates. Install them in the editor under Manage Export Templates. The harness checks `GODOT_EXPORT_TEMPLATES` first, then the folder beside a portable Godot, then the OS default (`%APPDATA%\Godot\export_templates`, `~/Library/Application Support/Godot/export_templates`, `~/.local/share/godot/export_templates`).

**Several Godot versions on one machine.** For Android export, `GODOT_BIN_4_7` or `GODOT_BIN_4_6`, whichever matches the project, wins over `GODOT_BIN`.

**Optional:**
- **GoPeak live editor bridge:** connects Claude to a running editor. It is never a gate. Install it with `node .playdreams/scripts/tool-currency.mjs install`.
- **Project-index tools:** three extra code-search tools need `cd .playdreams/mcp-servers && npm install` once.
- **Mobile export:** Android needs the SDK and a JDK, and iOS needs macOS and Xcode ([Publishing](publishing.md)).

**Common failures:**
- *"no Godot binary resolved"* or "set GODOT_BIN": the variable is unset or points at a missing file. Fix `.env`, then restart.
- *An export fails, or the project upgrades silently:* the templates are for a different build. Install the matching folder.
- *The old binary is still active after you install a new one:* `engine-version.mjs` shows which binary is in use.

## Unity

1. **Unity 6** (6000.x) from Unity Hub, and a Unity 6 project. The harness cannot create the project because the editor generates it on first open. Create it yourself, then install the harness into its root.
2. **The editor plugin** `com.ivanmurzak.unity.mcp`, current release from OpenUPM. Add it to `Packages/manifest.json`, plus the OpenUPM scoped registry (`https://package.openupm.com`, scopes `com.ivanmurzak` and `org.nuget.com.ivanmurzak`). The plugin serves only while the editor is open.
3. **The CLI** `unity-mcp-cli`: `node .playdreams/scripts/tool-currency.mjs install` installs it. If one is already installed, the harness uses that one.

**Connect Claude Code.** `/select-engine unity` writes the `unity` entry into `.mcp.json`. Claude Code expands `UNITY_MCP_URL` and `UNITY_MCP_TOKEN` from **OS environment variables only, never from `.env`**. Keep the values in `.env` and start the session through the launcher:

```bash
node .playdreams/scripts/env-run.mjs --only UNITY_MCP_URL,UNITY_MCP_TOKEN -- claude
```

To run a local MCP server instead, override the `unity` entry in `.playdreams/mcp-user.json`, run `node .playdreams/scripts/mcp-build.mjs`, and restart.

**Preflight.** `/select-engine unity` resolves the engine only when all three of these pass:
1. A Unity 6 project: `ProjectSettings/ProjectVersion.txt` says `m_EditorVersion: 6000.*`, and `Assets/` and `Packages/manifest.json` both exist.
2. The plugin and the OpenUPM registry are in the manifest, and the editor is open.
3. The MCP is reachable. The first run usually stops here: configure the connection, restart Claude Code, and run `/select-engine unity` again.

It also asks for the UI system, `ugui` (the default) or `uitoolkit`, and stores the answer as `unityUiSystem` in `.playdreams/config.json`.

**Good to know:**
- Update the plugin with the editor closed. On Windows, the running server locks its own binary and the update rolls back. Afterwards, open the project and run `tool-currency.mjs recover`.
- Run batch builds through `node .playdreams/scripts/env-run.mjs -- Unity -batchmode ...`.
- A fresh worktree imports every asset again, which takes about 40 minutes on a large project. To skip that, copy a closed checkout's `Library/` with `node .playdreams/scripts/warm-worktree.mjs <worktree> --from <src>`. Both checkouts need the same editor version.
- The compile check is `unity-validate`, and it passes at zero console errors.

## Web (Phaser 4 for 2D, three.js for 3D)

Install Node.js 18+ and npm, and nothing else. Web projects use the prototype lane, which has no gates.

Each prototype is copied from a template and runs `npm install` itself:

| Template | Framework |
|---|---|
| `phaser-vite` | Phaser 4, 2D |
| `threejs-vite` | three.js, 3D |

Both templates bring Vite, TypeScript (strict), Biome and Playwright. Scripts: `npm run dev`, `build`, `preview`, `test`, `lint`, `typecheck`.

The runners take an explicit prototype folder, for example `node .playdreams/scripts/run-web-smoke.mjs --dir <absolute prototype dir>`, and load Playwright from that prototype's `node_modules`.

- **`UNAVAILABLE` from a smoke or capture run:** Playwright is not installed, or the dev server or build did not start. Run `npm install` in the prototype.
- **Secrets:** never put a secret in a `VITE_`-prefixed variable. The harness blocks a run where a client-prefixed variable holds a secret, and scans `dist/` after each build.

## Checklist

1. `node .playdreams/scripts/preflight.mjs`: engine, templates, key, MCP.
2. Restart Claude Code, run `/mcp`, then `/game-status`.

Something fails? See [Troubleshooting](troubleshooting.md).
