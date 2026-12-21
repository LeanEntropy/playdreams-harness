---
description: Resolve the engine gate (godot | unity | web; default Godot). Recomposes .mcp.json for the engine. Required before technical design.
argument-hint: [godot|unity|web]
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name select-engine`

You are the orchestrator resolving the engine gate. The engine is `$ARGUMENTS` (default **godot**).
Supported engines: **godot** (4.6+; the version comes from your installed binary) · **unity** (6+;
from your installed editor) · **web** (Phaser 4+ / three.js; from the installed package). Each engine's MCP is
a hard requirement for godot/unity — Godot ships `pd-godot-engineering` (bundled, local); **Unity
requires the user-installed Ivan Murzak MCP** (`com.ivanmurzak.unity.mcp`). `.mcp.json` is
engine-conditional, so only the selected engine's server loads.

**Switching engines is ONE step:** `node .playdreams/scripts/engine-switch.mjs <engine>` records the
engine, installs that engine's harness files, removes the old engine's stock-only ones (a file you
changed is kept and named), restores or composes settings/CLAUDE.md/commands for the engine,
recomposes `.mcp.json`, reprojects `.claude/` and installs the engine's tools. Same engine as now:
it only refreshes config, `.mcp.json` and the projection. It refuses a dirty tree (commit first, or
`--force` if the user says so). Show the user its report.

**First, for EVERY engine (web too), in order:**

1. **Prerequisite (godot/unity only — web skips it; code-decided, not eyeballed).** Run
   `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>process.exit(m.canSelectEngine(m.loadState())?0:1))"`.
   Exit 0 = proceed; exit 1 = **STOP**, the GDD (Gate B) must be approved first. `canSelectEngine`
   requires Gate B for greenfield but passes brownfield (import posture / engine already resolved
   during `/setup-game`) and the prototype lane — so a detected-engine onboarding is not falsely
   blocked by a not-yet-stamped B_gdd.

2. **Confirm the engine and its version** with the user. There is NO default version. First run
   `node .playdreams/scripts/engine-version.mjs --engine <engine>`. If it prints a version, that is the
   version: confirm it with the user, never replace it (a version newer than the tested set is
   accepted and labelled untested). If it prints the neutral `[engine-version] no … version detected`
   line, ask: "Which <Engine> version will you use? If you don't have one installed yet, I suggest the
   latest release: <pointer>." Pointers: Godot `https://godotengine.org/download`, then set
   `GODOT_BIN` in `.env`; Unity: the latest Unity release through Unity Hub; web:
   `npm install phaser@latest` in the game folder. Never propose a version number of your own.

**If `web`: none of the steps below apply** — web is its own track with no gates. Run
`node .playdreams/scripts/engine-switch.mjs web` (adding `--engine-version <version>` ONLY when the
user named one), tell the user to restart Claude Code and then simply describe the game, and stop.

For **godot** or **unity**, continue:

3. **If `unity`, ask the UI system** (`ugui` = UGUI + TextMeshPro, default · `uitoolkit` = UI
   Toolkit UXML/USS). It's a PER-PROJECT choice — each Unity project uses whichever fits it; it picks
   the `engine-maps/unity.json` `uiSystems` branch ui-resolve compiles to and which emitter
   `unity-ui-generation` runs. Then **run the three-layer required-MCP preflight:** read and follow
   `.playdreams/engines/unity/agent-extensions/_unity-preflight.md` (Unity project check → editor
   plugin check → MCP-reachable check). Refuse to proceed until all green; on failure print the exact
   remediation, then STOP per that file.

4. **Switch the engine:** `node .playdreams/scripts/engine-switch.mjs <engine>`, adding
   `--engine-version <version>` ONLY when the user named one; with none it records the stored or
   detected version, or leaves it unset and prints the neutral line — the one step above: config,
   engine files, `.mcp.json`, projection (`--prune` drops the previous engine's generated skills) and
   `tool-currency.mjs install` (the new engine may need its editor bridge or unity-mcp-cli; the old engine's
   tool is pruned). **MCP changes load at Claude Code startup — tell the user to restart Claude
   Code** (for Unity, the restart is also what makes the Unity MCP connect).
   - **If `unity`, record the UI system** (`config.unityUiSystem` = `ugui` | `uitoolkit`, default `ugui`)
     — ui-resolve and the emitter read it (`--ui-system` overrides):
     `node -e "const f='.playdreams/config.json',fs=require('fs');const c=JSON.parse(fs.readFileSync(f));c.unityUiSystem='<ugui|uitoolkit>';fs.writeFileSync(f,JSON.stringify(c,null,2)+'\n')"`
   - If the report names kept files or `.harness-new` sidecars, tell the user which, so they can
     delete or merge them.

5. **Resolve the gate + advance** (only once the engine's MCP is confirmed available — for Unity, that
   means after the restart in step 4):
   - `node .playdreams/scripts/scope-state-cli.mjs resolve-engine --engine <engine> [--version <v>]`
     (`--version` only when the user named one). It uses the switch's precedence (explicit, stored,
     detected, unset), so the ledger and config record the same version. The switch and the gate
     print the same neutral line when no version is found: relay it once, not twice.
   - `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>m.saveState(m.setStage(m.loadState(),'tech-design')))"` — now the engine-gate hook permits `docs/technical-design.md` writes.

Never resolve the gate while the selected engine's MCP is missing — that MCP is a requirement, just
like the engine binary/editor itself.
