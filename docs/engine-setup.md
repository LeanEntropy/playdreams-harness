# Engine setup

Each project uses one engine. Godot is the default. Unity needs the most setup, and Web needs almost none.

| Engine | Install | How the harness finds it |
|---|---|---|
| **Godot** 4.6+ (newer versions accepted, labelled untested until verified) | The Godot editor binary, plus export templates for web or mobile builds | `GODOT_BIN` in `.env`, or `godot` on `PATH` |
| **Unity** 6+ | The Unity 6 editor, a Unity 6 project, the `com.ivanmurzak.unity.mcp` plugin | The `unity` MCP server (`UNITY_MCP_URL`, `UNITY_MCP_TOKEN`) |
| **Web** (Phaser 4 for 2D, three.js for 3D) | Node.js 18+ and npm | Each prototype carries its own `node_modules` |

Every engine also needs Node.js 18+ and Git ([Setup](setup.md)).

## Choosing and switching

- **New project:** `$new-game` asks for the engine, the lane and the targets.
- **Change later:** `$select-engine godot|unity|web` (or `node .playdreams/scripts/engine-switch.mjs <engine>`). It installs the new engine's files, removes the old engine's unedited ones (it keeps and lists any file you changed), and makes `.codex/config.toml` and `.agents/skills/` again. It refuses a dirty git tree: commit first, or pass `--force`. **Restart Codex afterwards.**
- **Existing game:** install into its folder ([Setup](setup.md#2-existing-game-godot-or-unity)), then `$setup-game`. Setup detects the engine from `project.godot`, `ProjectSettings/ProjectVersion.txt`, or a `package.json` that lists `phaser` or `three`.
- **Web:** `$select-engine web` switches, tells you to restart, and stops. Then run `$new-game` or describe the game.

Per-machine settings go in the project `.env` ([Setup](setup.md)).

## Godot

1. Install Godot **4.6 or newer**. A new project takes the version of the installed Godot. An existing game keeps its own version until you move it.
2. Run `node .playdreams/scripts/set-godot-bin.mjs "<path to the Godot executable>"`, which sets `GODOT_BIN` in `.env`, or put `godot` on `PATH`. A `.env` value beats an OS variable of the same name. Pictures in the 3D Character Studio need the full path on a local drive (`C:/...`).
3. Restart Codex, then check:
   ```bash
   node .playdreams/scripts/engine-version.mjs   # active version, templates folder, binary path
   node .playdreams/scripts/preflight.mjs        # binary, templates, key, MCP, what this machine can build
   ```

**Use the Godot version of your game.** If your computer has another version, the session tells you once and changes nothing. You choose:

- **Stay:** point `GODOT_BIN` at the game's version. An export with another version only warns, but Godot itself may fail.
- **Move:** run `$upgrade-engine` (or `$upgrade-engine 4.7`). It tests the game on the new version, updates the project's version only when that passes, and prints the manual steps. It first names the project folder it works on. Then play the game yourself. It does not install binaries or templates.

The floor is 4.6 and there is no ceiling.

**Export templates (web, Android, iOS and Windows builds only).** Godot loads only the folder named after the exact running build: a 4.8 build uses `export_templates/4.8.stable/`, and a 4.7.2 editor cannot use 4.7.1 templates. Install them in the editor under Manage Export Templates. The harness checks `GODOT_EXPORT_TEMPLATES` first, then the folder beside a portable Godot, then the OS default (`%APPDATA%\Godot\export_templates`, `~/Library/Application Support/Godot/export_templates`, `~/.local/share/godot/export_templates`).

**Several Godot versions on one machine.** For Android export, `GODOT_BIN_4_7` or `GODOT_BIN_4_6`, whichever matches the project, wins over `GODOT_BIN`.

**Before you move to a new Godot version:** `$upgrade-engine 4.8 --report` shows which plugins and files to look at. It changes nothing and needs no new Godot yet.

**Optional:**
- **GoPeak live editor bridge:** connects Codex to a running editor. It is never a gate, and it is off in new projects. To add it, set `"editorBridge": "gopeak"` in `.playdreams/config.json`, run `node .playdreams/scripts/tool-currency.mjs install`, add the server to `.codex/config.toml` ([how](recommended-mcps.md#gopeak-live-godot-editor)), then restart Codex.
- **Project-index tools:** three extra code-search tools need `cd .playdreams/mcp-servers && npm install` once.
- **Mobile export:** Android needs the SDK and a JDK, and iOS needs macOS and Xcode ([Publishing](publishing.md)).

**Common failures:**
- *"no Godot program is set"* or *"GODOT_BIN points at a program that does not exist"*: run `node .playdreams/scripts/set-godot-bin.mjs "<path>"` with the right path, then restart.
- *An export fails:* the templates are for a different build. Install the matching folder.
- *The Android export says the build template is from another Godot version:* run `node .playdreams/scripts/android-template-replace.mjs`. It lists what you changed in the old template. With `--apply` it installs the new one and keeps the old folder as `android/build-<old version>`. Copy your changes over by hand, then delete the old folder.
- *The export warns that the project and the binary differ:* use the matching Godot, or move the game with `$upgrade-engine`.
- *The old binary is still active after you install a new one:* `engine-version.mjs` shows which binary is in use.

## Unity

1. **Unity 6** (6000.x) from Unity Hub, and a Unity 6 project. The harness cannot create the project because the editor generates it on first open. Create it yourself, then install the harness into its root.
2. **The editor plugin** `com.ivanmurzak.unity.mcp`, current release from OpenUPM. Add it to `Packages/manifest.json`, plus the OpenUPM scoped registry (`https://package.openupm.com`, scopes `com.ivanmurzak` and `org.nuget.com.ivanmurzak`). The plugin serves only while the editor is open.
3. **The CLI** `unity-mcp-cli`: `node .playdreams/scripts/tool-currency.mjs install` installs it. If one is already installed, the harness uses that one.

**Connect Codex.** Set `UNITY_MCP_URL` and `UNITY_MCP_TOKEN` in `.env` and run `node .playdreams/scripts/mcp-build.mjs`. It writes the editor's server into `.codex/config.toml`, with the name of the key and never the key. An address that may hold a key is not written, and a `unity` server you made yourself stays as it is. Codex takes the key only from its own environment, so start it like this:

```bash
node .playdreams/scripts/env-run.mjs --only UNITY_MCP_TOKEN -- codex
```

To run a local MCP server instead, write your own `[mcp_servers.unity]` table and restart. With the editor closed, compile, tests and builds work without any of this.

**Preflight.** `$select-engine unity` resolves the engine only when all three of these pass:
1. A Unity 6 project: `ProjectSettings/ProjectVersion.txt` says `m_EditorVersion: 6000.*`, and `Assets/` and `Packages/manifest.json` both exist.
2. The plugin and the OpenUPM registry are in the manifest, and the editor is open.
3. The MCP is reachable. The first run usually stops here: configure the connection, restart Codex, and run `$select-engine unity` again.

It also asks for the UI system, `ugui` (the default) or `uitoolkit`, and stores the answer as `unityUiSystem` in `.playdreams/config.json`.

**Good to know:**
- Update the plugin with the editor closed. On Windows, the running server locks its own binary and the update rolls back. Afterwards, open the project and run `tool-currency.mjs recover`.
- **Tests and builds from the command line:** set `UNITY_EDITOR` in `.env` to the Unity program. `unity-test.mjs --project <dir> --mode EditMode|PlayMode --results <file>` runs the tests with the editor closed. `unity-build.mjs` builds for Android and Windows ([Publishing](publishing.md#unity-builds)). Run other batch commands through `node .playdreams/scripts/env-run.mjs -- Unity -batchmode ...`.
- A fresh worktree imports every asset again, which takes about 40 minutes on a large project. To skip that, copy a closed checkout's `Library/` with `node .playdreams/scripts/warm-worktree.mjs <worktree> --from <src>`. Both checkouts need the same editor version.
- The compile check is `unity-validate`, and it passes at zero console errors.

## Web (Phaser 4 for 2D, three.js for 3D)

Install Node.js 18+ and npm, and nothing else. An Android app of your game needs more: Node 24, Java 21 and the Android SDK ([Publishing](publishing.md#what-you-need-for-android)). Web projects use the prototype lane, which has no gates.

Each prototype is copied from a template and runs `npm install` itself:

| Template | Framework |
|---|---|
| `phaser-vite` | Phaser 4, 2D |
| `threejs-vite` | three.js, 3D |

Both templates bring Vite, TypeScript (strict), Biome and Playwright. Scripts: `npm run dev`, `build`, `preview`, `test`, `lint`, `typecheck`.

The runners take an explicit prototype folder, for example `node .playdreams/scripts/run-web-smoke.mjs --dir <absolute prototype dir>`, and load Playwright from that prototype's `node_modules`.

**To publish,** use `web-release.mjs`, not the prototype's own `dist/`: [Publishing](publishing.md#web-release-phaser-and-threejs).

- **`UNAVAILABLE` from a smoke or capture run:** Playwright is not installed, or the dev server or build did not start. Run `npm install` in the prototype.
- **Secrets:** never put a secret in a `VITE_`-prefixed variable: the harness then starts no dev server or preview. A build with a password or key in it stops until you decide ([What can stop a build](publishing.md#what-can-stop-a-build)). A build you run by hand is scanned only through `node .playdreams/scripts/env-run.mjs --web --root <prototype dir> -- npm run build`.
- **"secret scan could not run":** a warning. The build goes on, but nobody checked it for your keys. What to do depends on the script:
  - **It builds the web page with Vite or a similar tool:** set `build.outDir` in the Vite config to a plain folder name in the project.
  - **It makes the page in its own way:** have it write the page into `dist/`.
  - **It only checks types:** name it `typecheck`, not `build`.
  - **It builds several packages (turbo, nx):** run the build in the web app's own folder, without the cache (`turbo run build --force`).
  - **It makes something else, such as icons:** give it a name that does not start with `build`, such as `make:icons`.
  - **The message names a folder that isn't build output:** the scan takes any `dir:` in the Vite config for one, except Vitest's own `test.dir`. Rename or move that setting, or remove the key from that folder.
- **"nothing new in it: it may be left over from an earlier build":** if a key is in an older output folder, every build stops until you delete that folder. Replace the key if the folder was ever uploaded.

## Checklist

1. `node .playdreams/scripts/preflight.mjs`: engine, templates, key, MCP.
2. Restart Codex, run `/mcp`, then `$game-status`.

Something fails? See [Troubleshooting](troubleshooting.md).
