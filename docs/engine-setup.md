# Engine setup

Pick one engine per project. Godot is the default and the smoothest. Unity needs the most setup. Web needs almost none.

| Engine | Install | How the harness finds it |
|---|---|---|
| **Godot** 4.6+ (newer versions accepted, labelled untested until verified) | The Godot editor binary, plus export templates for web or mobile builds | `GODOT_BIN` in `.env`, or `godot` on `PATH` |
| **Unity** 6 | Unity 6 editor, a Unity 6 project, the `com.ivanmurzak.unity.mcp` plugin | The `unity` MCP server (`UNITY_MCP_URL`, `UNITY_MCP_TOKEN`) |
| **Web** (Phaser 4 / three.js) | Node.js 18+ and npm | Each prototype carries its own `node_modules` |

Every harness tool needs **Node.js 18+** (CI runs 22) and Git.

## Choosing and switching

- **New project.** `/new-game` asks for the engine, the lane and the targets.
- **Change later.** `/select-engine godot|unity|web`, or directly `node .playdreams/scripts/engine-switch.mjs <engine>`. It records the engine, installs that engine's files, removes the old engine's unedited ones (a file you changed is kept and named), recomposes `.mcp.json` and reprojects `.claude/`. It refuses a dirty git tree: commit first, or pass `--force`. **Restart Claude Code afterwards.**
- **Existing game.** Run `/install-to-existing-game <path>` from the harness, then `/setup-game` in the project. Setup detects the engine from the project files (`project.godot`, `ProjectSettings/ProjectVersion.txt`, or a `package.json` with `phaser` or `three`), so you do not run `/select-engine`.
- **Web has no gates.** `/select-engine web` switches the engine, tells you to restart, and stops. Then run `/new-game` or just describe the game.

Where settings live: the project `.env` (copy `.env.example`). Everything per-machine goes there. `.claude/settings.local.json` is optional and only for the Godot editor's code-intelligence connection (`GODOT_LSP_*`, `GODOT_EDITOR_PATH`). It is never a gate. Lookup order, publisher file and the diagnostic command: `.playdreams/agent-extensions/_env-config.md`.

## Godot

**Install.** Any Godot **4.6 or newer**. The project's version is **derived from the binary** (`godot --version`), not stored. A 4.6 project is never migrated underneath you.

**Tell the harness where it is.** Either:

1. Put `GODOT_BIN=<path to the Godot executable>` in the project `.env` (for example `C:/path/to/Godot_v4.8-stable_win64.exe`). A value here beats an OS variable of the same name.
2. Or put `godot` on `PATH`.

Then restart Claude Code. Check what it resolved:

```bash
node .playdreams/scripts/engine-version.mjs
node .playdreams/scripts/preflight.mjs
```

The first prints the active version, the export-templates folder name and the binary path. The second reports the binary, export templates, key source and MCP, and what this machine can build.

**Match binary and project.** A project needs the binary of its own minor: a 4.7 project the 4.7 binary, a 4.6 project the 4.6 binary. The floor is 4.6; there is no ceiling. Run `/upgrade-engine` (or `/upgrade-engine 4.7`) for a deliberate switch. It updates the project's pins and prints the manual steps. It does not install binaries or templates.

**Export templates (web, Android, iOS builds only).** Godot loads only the templates folder named after the running build. A 4.7.2 editor cannot use 4.7.1 templates.

The rule: the folder named after your exact build.

| Build | Folder |
|---|---|
| 4.8 (`Godot_v4.8-stable`) | `export_templates/4.8.stable/` |

Install them in the editor under Manage Export Templates. The harness looks in `GODOT_EXPORT_TEMPLATES` if set. Otherwise it looks beside a self-contained ("portable") Godot, then in the OS default: `%APPDATA%\Godot\export_templates` on Windows, `~/Library/Application Support/Godot/export_templates` on macOS, `~/.local/share/godot/export_templates` on Linux.

**Several Godot versions on one machine.** For Android export, `GODOT_BIN_4_7` or `GODOT_BIN_4_6` (matching the project's version) wins over plain `GODOT_BIN`.

**Optional.**
- **Live editor bridge (GoPeak).** Connects Claude to a running editor. Never a gate. It reads `GODOT_BIN` from `.env` too. Install it with `node .playdreams/scripts/tool-currency.mjs install`. Details and the bridge port: `.playdreams/engines/godot/agent-extensions/_godot-mcp-preflight.md`.
- **Project-index tools.** Three extra code-search tools need one `cd .playdreams/mcp-servers && npm install`. The `playdreams` server starts without it.
- **Android and iOS export.** Android needs the SDK and a JDK. iOS needs macOS and Xcode. `preflight.mjs` shows what this box can build. Keystores and signing secrets stay out of the repo.

**Common failures.**
- *"no Godot binary resolved"* or tools saying "set GODOT_BIN": the variable is unset or points at a missing file. Fix `.env`, restart.
- *Export fails or the project upgrades silently:* templates for a different build. Install the matching folder above.
- *The 4.6 binary is still set after you installed 4.7:* `engine-version.mjs` shows which one is active.

## Unity

**Install.**
1. **Unity 6** (6000.x) from Unity Hub, and a Unity 6 project. The harness cannot create one: the editor generates the project files on first open. You create it, then overlay the harness into its root.
2. **The editor plugin** `com.ivanmurzak.unity.mcp`, current release from OpenUPM. The harness pins no version. Add it to `Packages/manifest.json` as a dependency, **and** add the OpenUPM scoped registry (`https://package.openupm.com`, scopes `com.ivanmurzak` and `org.nuget.com.ivanmurzak`). Open the editor on the project: the plugin only serves while the editor runs.
3. **The CLI.** `unity-mcp-cli` matches your plugin. `node .playdreams/scripts/tool-currency.mjs install` installs it, unless you already have one (in the project or a global npm install), which is used as is.

**Connect Claude Code.** `/select-engine unity` writes a `unity` entry into `.mcp.json` from `.playdreams/engines/unity/mcp.json`. It reads `UNITY_MCP_URL` and `UNITY_MCP_TOKEN`, and Claude Code expands those from **real OS environment variables only, never `.env`**. Keep the values in `.env`, then start the session with them inherited, nothing persisted:

```bash
node .playdreams/scripts/env-run.mjs --only UNITY_MCP_URL,UNITY_MCP_TOKEN -- claude
```

Or run a local MCP server instead: replace the `unity` entry (or override it in `.playdreams/mcp-user.json`), run `node .playdreams/scripts/mcp-build.mjs`, and restart Claude Code.

**The preflight.** `/select-engine unity` refuses to resolve the engine until all three pass:

1. **Unity 6 project.** `ProjectSettings/ProjectVersion.txt` has `m_EditorVersion: 6000.*`, and `Assets/` and `Packages/manifest.json` exist.
2. **Plugin.** `com.ivanmurzak.unity.mcp` is in `dependencies`, the OpenUPM registry entry is there, and the editor is open.
3. **MCP reachable.** `ToolSearch "unity mcp"` returns tools. The first run usually ends here: configure the connection, restart Claude Code, and run `/select-engine unity` again.

It also asks which UI system the project uses: `ugui` (UGUI and TextMeshPro, the default) or `uitoolkit` (UI Toolkit). It is per project and stored in `.playdreams/config.json` as `unityUiSystem`.

**Good to know.**
- **Update the plugin with the editor closed.** On Windows the running MCP server locks its own binary and the update rolls back. After the update, open the project, then run `tool-currency.mjs recover`.
- **Batch builds** go through `node .playdreams/scripts/env-run.mjs -- Unity -batchmode ...` so the build sees your resolved config.
- **A fresh Unity worktree cold-imports every asset** (about 40 minutes on a large project). Warm it by copying a closed source checkout's `Library/`: `node .playdreams/scripts/warm-worktree.mjs <worktree> --from <src>`. Editor versions must match.
- Compile truth is `unity-validate`: zero console errors.

## Web (Phaser 4 / three.js)

**Install.** Node.js 18+ and npm. Nothing else up front. Web is the prototype track: no gates, and the harness stays dependency-free.

**What a prototype carries.** Each one is copied from a template and runs `npm install` itself:

| Template | Framework |
|---|---|
| `phaser-vite` | Phaser 4 (`^4.2.1`), 2D |
| `threejs-vite` | three.js (`^0.187.0`), 3D |

Both bring Vite, TypeScript (strict), Biome and Playwright. Scripts: `npm run dev`, `build`, `preview`, `test`, `lint`, `typecheck`. The `phaser-vite` dev server runs at `http://127.0.0.1:5180`.

**How the harness finds it.** There is no global engine path. Runners take an explicit prototype directory, for example `node .playdreams/scripts/run-web-smoke.mjs --dir <absolute prototype dir>`. They load Playwright from the prototype's own `node_modules`. The engine itself is detected from a `package.json` that lists `phaser` or `three`.

**Failures.** A smoke or capture run that reports `UNAVAILABLE` means Playwright is not installed in the prototype, or the dev server or build did not start. Run `npm install` in the prototype (or its workspace root). That is a dependency gap, not a harness problem. Whether a browser download is also needed on a fresh machine is not covered by the harness docs.

**Secrets.** Never put a secret in a `VITE_`-prefixed variable: the harness blocks a run when a client-prefixed key reaches a secret, and scans `dist/` after a build.

## Check list

1. `node .playdreams/scripts/preflight.mjs`: engine, templates, key, MCP.
2. `node .playdreams/scripts/pd-key.mjs status`: PlayDreams key.
3. Restart Claude Code, run `/mcp`, then `/game-status`.

Something fails? See [Troubleshooting](troubleshooting.md).
