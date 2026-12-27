<!-- on-demand: GoPeak optional editor-bridge preflight + routing. Read before using gopeak tools. -->
# Godot editor-bridge (GoPeak) preflight — OPTIONAL, never a gate

The `gopeak` MCP (GoPeak, MIT) bridges a **running Godot editor**: runtime
inspection (`inspect_runtime_tree`, `set_runtime_property`, `call_runtime_method`,
`get_runtime_metrics`), input injection, LSP/DAP, file-backed screenshots. The server name is kept as
the **upstream default `gopeak`** so a standalone GoPeak install is recognized as the *same* server (no
`gopeak`-vs-`godot-bridge` duplicate fighting for the bridge port). Nothing is bundled — `tool-currency.mjs install`
puts it in `.playdreams/mcp-external` from the **GitHub Release tarball** (GoPeak left npm at 2.4.1;
every npm version and the 2.3.9/2.4.0 tarballs carry the CWE-78 advisory GHSA-v24g-v3px-jxv7, so
nothing below 2.4.1 is installed or restored, and an installed one shows as unsupported in the tool
check); the addon installs from the GoPeak repo (same model as the user-installed Unity MCP).
**No gate ever depends on it:** validate / boot-smoke / GUT remain the verification truth; if any layer
below is red, fall back to file truth and continue — never block.

**Replaceable — a setting, not a dependency.** GoPeak is the Godot default *adapter*
(`engines/godot/editor-bridges/gopeak.json`: its server entry, tool-currency entry and port data).
`.playdreams/config.json` `editorBridge`: `"none"` = no bridge (nothing composed, installed or
port-checked) — what a new project ships with; absent = the default (projects from before that);
`"<id>"` = that adapter. **To add GoPeak**, set it to `"gopeak"`; for another bridge, add
`.playdreams/editor-bridges/<id>.json` with the same keys and set its id. Then run
`node .playdreams/scripts/mcp-build.mjs` and restart Claude Code. To drop any
other composed server, set it to `null` in `.playdreams/mcp-user.json` (`{"mcpServers": {"<name>": null}}`).
The rest of this page is GoPeak-specific.

Launch: `node .playdreams/scripts/tool-currency.mjs install` once, then the entry runs through
`mcp-env-launch.mjs --pkg` — never `npx` (why: `_tool-currency.md` § How MCP servers launch).

Four layers (check in order when bridge tools are wanted):

1. **Project + editor** — a Godot 4.x project with the **editor open** on it.
2. **Godot path resolves (GOTCHA — the #1 failure)** — set `GODOT_BIN=` in the project `.env` or
   `.env.local` (a project key, not the publisher file). The `gopeak` entry launches through
   `mcp-env-launch.mjs --map GODOT_PATH=GODOT_BIN`, which reads `.env`, injects `GODOT_PATH` and warns
   on stderr if `GODOT_BIN` is absent. A real OS env var of the same name is the global fallback; a
   project value overrides it. Why the shim: an MCP client expands `${VAR}` only from real OS env vars,
   never from `.env` or `.claude/settings.local.json` `env`, so a `${GODOT_BIN}` entry booted with an
   EMPTY path and every Godot tool then failed ("system cannot find the path specified"). After
   setting it, **restart Claude Code**. For the OS-var fallback:
   - Windows: `setx GODOT_BIN "C:/path/to/Godot_v4.x-stable_win64.exe"` (user scope; new terminal/app after;
     `4.x` = whichever Godot **4.6+** version this project targets).
   - macOS/Linux: `export GODOT_BIN=/path/to/godot` in your shell profile.
   - **Match the binary to the project:** a project needs the editor binary of its own minor (a 4.7
     project the **4.7** one, a 4.6 project the **4.6** one), each with its OWN version-matched export templates
     (the dir named after your exact build, e.g. `4.8.stable` — Godot loads only the dir matching the
     running build). gopeak itself is version-agnostic across Godot 4.x.
   - Verify an OS-var fallback actually resolves (not just that the Bash tool sees it):
     PowerShell `[Environment]::GetEnvironmentVariable('GODOT_BIN','User')` — must be non-empty and point
     at an existing file. (`echo $GODOT_BIN` in the Bash tool is NOT sufficient — that reads
     settings.local.json, which MCP can't.)
3. **Addon installed + enabled** — one-time per project, **never vendored, never from a branch**.
   The addon ships inside the gopeak release tarball (`build/addon/`), which `tool-currency.mjs
   install` already checked against the release's sha256 digest — copy it from there, so the addon
   always matches the installed server (from the project root; `Game` = your `config.gameDir`):
   - `node -e "import('./.playdreams/scripts/lib/local-pkg.mjs').then(({resolveExternal})=>{const h=resolveExternal('gopeak','gopeak',{root:'.'});const p=require('path');for(const a of ['godot_mcp_editor','godot_mcp_runtime'])require('fs').cpSync(p.join(h.dir,'build','addon',a),p.join('Game','addons',a),{recursive:true});console.log('gopeak addon',h.version)})"`
   - Only if that copy is impossible: use the install script **at the tag of the installed gopeak
     version** (`v<version>` from `tool-currency.mjs status`), and **read it before running it**:
     `https://raw.githubusercontent.com/HaD0Yun/Doyunha-Gopeak/v<version>/install-addon.ps1` (or
     `.sh`). Download it, read it, then run the saved file — never pipe it into a shell. Note: the
     2.4.1 script itself still fetches the addon files from the `main` branch, which is why the
     package copy above is the default.
   Then Project Settings → Plugins → enable **`godot_mcp_editor`** and **`godot_mcp_runtime`**.
   (Checked on 2.4.1: the editor addon reads `GODOT_BRIDGE_PORT`, then `MCP_BRIDGE_PORT`,
   `GOPEAK_BRIDGE_PORT` from its OS env via `OS.get_environment`, default 6505.)
4. **Single live bridge (the bridge port is a singleton)** — GoPeak binds ONE bridge port (default
   **6505**) with no multi-instance coordination, so **only one** Claude Code session owns the bridge;
   later sessions/restarts get `EADDRINUSE` and report `bridgeAvailable:false`. Two parts to this:

   - **Move/assign the port (the fix — supported override).** gopeak honours `GODOT_BRIDGE_PORT`
     (then `MCP_BRIDGE_PORT`, `GOPEAK_BRIDGE_PORT`) on **both** ends — the server reads `process.env`,
     the editor addon reads `OS.get_environment`. The `gopeak` entry launches through
     `mcp-env-launch.mjs`, which forwards the OS environment to the server, so a real OS
     `GODOT_BRIDGE_PORT` reaches gopeak with **no `mcp.json` change**. **Unlike `GODOT_BIN`, it must be
     a real OS var, not `.env`** — the addon reads it from the **Godot editor's** OS environment, a
     different process from the MCP server. So both ends agree only when `GODOT_BRIDGE_PORT` is a real OS
     var that **both Godot and Claude Code inherit at launch** (`setx` / shell export, then relaunch
     both). Set it to give a box/session a deterministic non-6505 port, or distinct ports per session.
     Unset → 6505 as before. A literal number in `mcp.json` env would move only the server and desync the
     addon — don't do that.
   - **Per-project port without OS vars (opt-in).** Set `.playdreams/config.json` `editorBridgePort` to
     `"derived"` (a stable port in 17000–17999 from the project path) or to a number. Then open the
     editor with `node .playdreams/scripts/godot-editor.mjs open`: it starts `GODOT_BIN -e --path
     <gameDir>` with `GODOT_BRIDGE_PORT` set, and `mcp-env-launch.mjs` gives the bridge server the same
     key and port. A real OS `GODOT_BRIDGE_PORT` still wins; unset config keeps 6505. An editor you open
     by hand does not get the port — open it through the script. Two projects can derive the same
     port: nothing picks another one silently. `open` and `preflight.mjs` check the port first — free,
     or held by this project's bridge or editor, proceeds; anything else refuses with the fix: **set
     `editorBridgePort` to a number**. On Windows the listener's command line must name this project
     (`--path <gameDir>`, or the bridge server run from this project's tree); an unreadable owner is
     `unverifiable` and never reported ready. Off Windows the check is `unknown`.
   - **Automated verdict (replaces the manual check).** `node .playdreams/scripts/preflight.mjs` resolves
     the active adapter's port (its `port` data) and probes it (Windows: `Get-NetTCPConnection`; other OS → `unknown`), printing one of:
     **free** (binds cleanly) · **reuse** (a live gopeak owns it — another session has the bridge, reuse,
     do NOT kill) · **stale** (a listener whose owner is dead — safe to clean, then restart) · **foreign**
     (a non-gopeak process owns it — leave it, reassign `GODOT_BRIDGE_PORT`). Treat `editor-status`
     `bridgeAvailable:false` + `EADDRINUSE` as "another instance owns it," not a project error.
   - **Manual fallback** (only if the probe is `unknown`, e.g. non-Windows): `Get-NetTCPConnection
     -LocalPort <port> -ErrorAction SilentlyContinue` → if a **stale** PID from a dead session,
     `Stop-Process -Id <pid>` (stray `gopeak/build/cli.js` node), then restart.

After 1–4 are green: `ToolSearch "gopeak"` returns tools (a new `.mcp.json` entry needs a **Claude Code
restart** first). Ports (all local): bridge + visualizer **`GODOT_BRIDGE_PORT`** (default **6505**) ·
**6005** Godot LSP · **6006** Godot DAP · **7777** runtime addon socket.

## Routing — bridge vs the bundled engineering MCP

- **Editor open + bridge green → editor/runtime truth:** live scene-tree inspection; play-mode tuning
  sweeps (`set_runtime_property` → capture → next, then inline the locked values — the anti-config
  rule still applies); input-injection feel probes (**exploration only — GUT stays the gate**);
  bridge screenshots as an alternative capture when convenient.
- **Editor closed, or any layer red → file truth (the default):** the bundled
  `playdreams` server `godot_*` action tools + headless CLI (`run-smoke.mjs`, `run-capture.mjs`).
- Bridge observations are session-local, never proof: anything claimed done still passes the
  headless gates.

**Caveat (research-verified):** GoPeak bridges the *editor* (play-mode), not an exported build — the
staging-URL deploy stays the real-build feedback channel.
