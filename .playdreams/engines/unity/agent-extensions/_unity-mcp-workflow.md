# Unity MCP workflow

Drive the **running** Unity 6 editor through the `unity` MCP (Ivan Murzak,
`com.ivanmurzak.unity.mcp`; `unity-mcp-cli` is the bridge — project-local in
`.playdreams/mcp-external/`, always run through `mcp-wrap/cli.mjs`, which resolves it; a global one on
PATH is only the labelled fallback). Not headless — the editor must be
open on the project. Used by `unity-validate`, `unity-capture`, and the implementation dispatch's C# work.

## Connect
- Tools are **deferred** → load via `ToolSearch "unity mcp"`. Absent = bridge down (editor
  closed, package inactive, or no `unity` server in `.codex/config.toml` — see `../VERSION.md`).
  Report it and stop; don't retry in a loop.
- Exact tool names vary by package version — **discover via `ToolSearch`, don't assume.** Plugin 1.0+
  replaced the per-action tools with RQL (`rql-query` / `rql-mutate` / `rql-schema`) and renamed the C#
  exec tool to `csharp-exec`. **The wrapper picks the tool the installed plugin lists** — use
  `cli.mjs refresh`, `cli.mjs play-state get|enter|exit` and `cli.mjs console-errors` rather than
  naming a refresh, play-state or console tool yourself.

## Accelerated path (mcp-wrap) — OPT-IN via `PLAYDREAMS_UNITY_MCP_WRAP=1`

`.playdreams/engines/unity/mcp-wrap/cli.mjs` is a non-breaking, drop-in accelerator for the
Unity-MCP dev loop (a persistent direct-HTTP connection + an owned editor-side batch method,
zero Roslyn). **The raw CLI transport is the DEFAULT and the documented fallback.** Only take this
path when the gate env var is set; otherwise use the raw CLI transport (below).

**Gate:** only use the wrapper when `PLAYDREAMS_UNITY_MCP_WRAP=1`. Otherwise use raw CLI.

```bash
# P = the Unity project dir (the folder with Assets/ + ProjectSettings/)
P="<unityProjectDir>"

# readiness — ALWAYS first, and after every refresh / play-mode toggle (delegates to the CLI)
node .playdreams/engines/unity/mcp-wrap/cli.mjs wait-for-ready --path "$P"   # --timeout 60000 default
node .playdreams/engines/unity/mcp-wrap/cli.mjs status        --path "$P"

# single tool call (direct-HTTP, transparent CLI-spawn fallback). --raw = tool's raw data only.
node .playdreams/engines/unity/mcp-wrap/cli.mjs play-state get --path "$P"     # isPlaying / isPaused / isCompiling
node .playdreams/engines/unity/mcp-wrap/cli.mjs run-tool rql-query --input '{"query":"objects | where name == \"Game\" | select path name active"}' --raw --path "$P"
node .playdreams/engines/unity/mcp-wrap/cli.mjs run-tool screenshot-game-view --raw --path "$P"   # base64 PNG in data
#   ^ --raw on a screenshot returns the PNG as base64 INTO your context — never do that for a frame you
#     will look at; use the `unity-capture` skill (writes a file, returns pngPath). Base64 in context is
#     also a documented safety-classifier false-positive trigger on Fable-tier models.
node .playdreams/engines/unity/mcp-wrap/cli.mjs run-tool <tool> --input-file ops/foo.json --path "$P"

# BULK READS — PREFER THIS over N single calls. ops.json = { "ops": [ {op,id,…}, … ] } or a bare [ … ].
#   Supported batch ops: scene-roots, gameobject-get (path + optional "Component.member" field).
#   One editor round-trip for the whole list (zero Roslyn via the owned reflection method).
node .playdreams/engines/unity/mcp-wrap/cli.mjs batch ops.json --path "$P"          # full envelope incl. via/transport
node .playdreams/engines/unity/mcp-wrap/cli.mjs batch ops.json --raw --path "$P"    # just the results envelope

# version + capability-gate verdict (what transport will be used and why)
node .playdreams/engines/unity/mcp-wrap/cli.mjs version --path "$P"
```

**Rules when on the wrapper path:**
- **Relay <10s / "split, don't retry":** the whole batch is ONE editor-side call, so op COUNT is
  the duration proxy. `batch` **refuses** >50 ops up front (override `MCPWRAP_MAX_OPS`) — chunk
  into ≤50-op batches and issue them sequentially; never retry an oversized call. Same <10s
  ceiling applies to any single `run-tool`.
- **Prefer batch-reads** to collapse N reads into one round-trip; reach for single `run-tool` only
  for one-off calls or tools the batch registry doesn't cover.
- **Gate auto-falls-back:** `gate.mjs` records the resolved `unity-mcp-cli` identity + a cached direct-vs-CLI
  contract smoke and routes the session down the raw CLI on any contract mismatch (TTL-file-cached,
  not per-call). The wrapper is safe to default to — it degrades, it doesn't break.
- **Kill switches** (no config change, take effect immediately): `MCPWRAP_FORCE_CLI=1` forces the
  raw CLI-spawn transport for every call (verified to still return correct results);
  `MCPWRAP_NO_REFLECTION=1` skips the reflection batch and uses the C# exec path (`csharp-exec`);
  `MCPWRAP_NO_GATE=1` skips the gate smoke. `MCPWRAP_BENCH=1` (instrumentation) is **OFF by
  default** — leave it off in normal use.
- **`wait-for-ready` discipline is unchanged** — run it (via the wrapper or raw CLI; both delegate
  to the pinned `unity-mcp-cli` contract) after every `cli.mjs refresh` and
  `cli.mjs play-state enter|exit`.
- **Requires one-time per-project setup** (`mcp-wrap/setup.mjs` + `mcp-wrap/install.mjs` — see
  `../VERSION.md`) before the reflection batch resolves; until then the gate falls back to raw CLI.

**Fallback (DEFAULT when the gate var is unset) — the raw CLI transport.** `MCPWRAP_FORCE_CLI=1`
sends every call through the project-local `unity-mcp-cli` (resolved from `.playdreams/mcp-external`;
PATH only as the labelled fallback). Never call a bare `unity-mcp-cli` yourself:
```bash
node .playdreams/engines/unity/mcp-wrap/cli.mjs wait-for-ready --path "$P" --timeout 60000
MCPWRAP_FORCE_CLI=1 node .playdreams/engines/unity/mcp-wrap/cli.mjs play-state get --path "$P"
MCPWRAP_FORCE_CLI=1 node .playdreams/engines/unity/mcp-wrap/cli.mjs run-tool rql-query --input-file query.json --path "$P" --raw
```
(PowerShell: `$env:MCPWRAP_FORCE_CLI='1'` first, then the same `node …` line.)
The native deferred `unity` MCP tools (via `ToolSearch`) remain a valid path too; the wrapper does
not replace them, it accelerates the CLI-shaped loop.

## Core loop: edit → refresh → read console
1. Edit C# with file tools. 2. `cli.mjs refresh` (recompile + domain reload). 3. `wait-for-ready`
(below). 4. Read the console; fix by category; repeat.
**"0 console errors" is the only proof the project compiles** — never infer a green build from
edits alone.

## wait-for-ready is mandatory
A refresh or play-mode toggle triggers a domain reload; the bridge returns HTTP 401 for ~5–15s,
then recovers. After **every** `cli.mjs refresh` and `cli.mjs play-state enter|exit`:
`node .playdreams/engines/unity/mcp-wrap/cli.mjs wait-for-ready --path "$P" --timeout 60000`. A single ping timing out
at 60s is that window — wait, don't tight-loop.

## Play mode
`cli.mjs play-state enter --path "$P"` → `wait-for-ready` → confirm `isPlaying && !isPaused` via
`cli.mjs play-state get` before trusting any read. Exit with `cli.mjs play-state exit`.

## Verify with PlayMode tests (not interactive play)
For **verification**, prefer running PlayMode tests via the MCP `tests-run` tool over driving play by
hand: it spins a **clean, deterministic** play session and **sidesteps the stale-assembly flake**. The
standing runtime gate is the **`unity-playmode-smoke`** skill (boot-and-soak + zero-tolerance console).
Interactive play is for hands-on debugging, not sign-off.

## csharp-exec
- `csharp-exec` (older plugins: `script-execute`; the wrapper picks the one listed). Param is
  `csharpCode` (not `code`). `isMethodBody:true` wraps a `void Main()` — you can't
  `return`; `Debug.Log(...)` and read it from the console.
- Pass `--path <dir holding Assets/ + ProjectSettings/>` to every CLI call.

## Gotchas
- **Static fields reset on a domain reload.** Singleton reads `null` after a recompile → exit
  play → `CompilationPipeline.RequestScriptCompilation()` → `wait-for-ready` → re-enter. **Stale
  assembly:** a freshly-entered play after a recompile can run the OLD assembly — newly-added methods
  read "method not found" (via reflection), recent guards look reverted. **Confirm a known new symbol
  resolves before trusting the session;** for verification prefer `tests-run` (clean play session).
- **A refresh timing out (~90s) during a recompile + domain reload is EXPECTED, not a failure** —
  it completes during the subsequent `wait-for-ready`. Gate on console errors read AFTER `wait-for-ready`,
  not on the refresh call returning.
- **A modal dialog blocks the bridge** (main thread). All calls time out but the editor is
  `Responding` → a dialog ("scene modified externally", "save scene?") is open; enumerate the
  Unity windows.
- **`screenshot-game-view` is stale when paused/unfocused** — identical bytes; after a play-enter or
  reload it can return the previous/splash frame. Verify play state **and confirm the EXPECTED screen is
  active**, then `Canvas.ForceUpdateCanvases()` + `InternalEditorUtility.RepaintAllViews()` before
  capturing. The runtime scene query is the source of truth, not the image.
- **Runtime `csharp-exec` edits die at play-exit** (scene instance, not prefab). Persist by
  baking into the prefab via an **idempotent** editor menu (`PrefabUtility.LoadPrefabContents` →
  mutate → `SaveAsPrefabAsset`).
