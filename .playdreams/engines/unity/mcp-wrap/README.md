# mcp-wrap — Unity-MCP acceleration harness package

A self-contained, **additive, non-breaking** wrapper that speeds up the IvanMurzak Unity MCP
dev loop (`unity-mcp-cli` / `com.ivanmurzak.unity.mcp`) without forking or modifying upstream.
It keeps one long-lived direct-HTTP connection to the local relay, collapses N reads into one
editor-side batch via an owned precompiled Editor method (zero Roslyn), and transparently falls
back to the pinned `unity-mcp-cli` on any failure.

> Ported from a sibling project's hardened prototype; this directory
> (`.playdreams/engines/unity/mcp-wrap/`) is the harness-canonical copy.

## Package contents

```
mcp-wrap/
  client.mjs            persistent direct-HTTP runner + transparent CLI-spawn fallback (Lever 2)
  batch.mjs              reflection batch through the owned editor method + allow-list (Lever 3)
  gate.mjs               version/capability gate (direct-vs-CLI contract smoke, TTL-cached)
  cli.mjs                the drop-in command entrypoint (Plan A1)
  tool-names.mjs         capability seam: picks the tool the installed plugin lists, else refuses
  console.mjs            Unity's own Console counts (the unity-validate authority)
  install.mjs            idempotent installer for the Editor templates into a target project (B2)
  setup.mjs               reversible local-mode + reflection-enable setup (B2)
  verify.mjs              correctness/fallback proof against a live editor (not a unit test)
  templates/Editor/       the owned C# the installer deploys (B3)
    McpBatch.cs             read-only batch executor (RunBatchFile)
    McpAssetBatch.cs        bulk asset-WRITE batch (RunAssetBatchFile, Start/StopAssetEditing)
    PlayDreams.MCP.Editor.asmdef   Editor-only asmdef (name: PlayDreams.MCP.Editor)
```

`.meta` files are intentionally NOT shipped — Unity regenerates them on import after install.

> **Benchmarks are NOT part of this production package.** Instrumentation is a removable toggle
> (`MCPWRAP_BENCH`), off by default — never run or shipped here.

## Usage — `cli.mjs` (the drop-in surface)

A near drop-in for `unity-mcp-cli`, so skills switch with a minimal command change:

```
node .playdreams/engines/unity/mcp-wrap/cli.mjs <command> [...]

run-tool <name>        [--input <json> | --input-file <f>] [--raw] [--path/--url/--token/--timeout]
run-system-tool <name> [--input <json> | --input-file <f>] [--raw] ...
batch <ops.json>       [--path <p>] [--raw]      # JSON array of ops, or { "ops":[...], "continueOnError":bool }
wait-for-ready         [--path <p>] [--timeout <ms>]
status                 [--path <p>]
console-errors         [--path <p>]              # Unity's own Console counts; exit 1 on any error
refresh                [--path <p>]              # refresh assets (recompile + domain reload)
play-state get|enter|exit [--path <p>]           # read / enter / exit play mode
version                                          # mcp-wrap + unity-mcp-cli versions + gate verdict
```

`refresh`, `play-state` and `console-errors` use the tool the installed plugin lists
(`tool-names.mjs`: RQL and `csharp-exec` on plugin 1.0+, the per-action tools and `script-execute`
before), and refuse — sending nothing — when it lists none.

- `--raw` prints the tool's raw response **data** as JSON (semantic match with `unity-mcp-cli … --raw`).
  Without `--raw`, prints the full wrapper envelope (`{ via, kind, httpStatus, data, … }`).
- `--path` resolves the project's relay URL/token from its config (preferred); `--url/--token` override.
  Omitting `--path` resolves the project directory from `MCPWRAP_PROJECT_PATH`, then this harness's
  `.playdreams/config.json` `unityProjectDir` (relative to cwd), then falls back to `cwd()` — never a
  hardcoded path.
- Exit code 0 on success, 1 on failure.

Always `wait-for-ready` after a `refresh` or a `play-state enter|exit` before the next call —
the relay 401s during a domain reload.

## Opt-in adoption flag

Adoption is **opt-in**. Raw `unity-mcp-cli` stays the DEFAULT; an agent takes the accelerated
path only when:

```
PLAYDREAMS_UNITY_MCP_WRAP=1
```

is set (the workflow doc documents raw CLI as the labeled fallback). Nothing switches wholesale.

## Kill switches (env — instant rollback, module still imported)

| Env var | Effect |
|---|---|
| `MCPWRAP_FORCE_CLI=1` | Force every call down the CLI-spawn path (status-quo transport). |
| `MCPWRAP_NO_REFLECTION=1` | Skip the reflection batch; use the `script-execute` path (Lever-1 mechanism). |
| `MCPWRAP_NO_GATE=1` | Skip the version/capability gate (assume direct healthy). |
| `MCPWRAP_BENCH=1` | Instrumentation: one stderr line per call/batch. OFF by default = zero overhead. |
| `MCPWRAP_MAX_OPS=<n>` | Override the 50-op batch cap. |
| `MCPWRAP_PROJECT_PATH=<dir>` | Override the default project path used when `--path` is omitted. |

The wrapper also auto-degrades: a contract mismatch (gate) routes the session to the CLI; an
unavailable reflection mechanism degrades a batch to `script-execute`; any transport/HTTP failure
on a single call transparently falls back to a CLI spawn.

## The relay <10s rule (an API constraint, not just advice)

Every editor-side call must stay under ~10s or the relay re-delivers it (up to 10×). A batch runs
all its ops in one main-thread tick, so op COUNT is the proxy for duration. `batch.mjs` **refuses**
a batch above the 50-op cap with a "split into <=cap chunks, do NOT retry the oversized call"
error rather than issuing one call the relay would re-deliver. Prefer **batch reads** over many
single calls.

## Install into a target Unity project

The owned C# must be present in the target's `Assets/` for the zero-Roslyn reflection batch to
resolve. The installer deploys the templates into a harness-owned, stable path
(`Assets/PlayDreams/MCP/Editor/`) so it never collides with a project's own script layout.

```
# preview only — mutates nothing, detects an existing PlayDreams.MCP.Editor asmdef and skips
node .playdreams/engines/unity/mcp-wrap/install.mjs --target <unityProjectDir> --dry-run

# real install: manifest + backup, copy, refresh -> wait-for-ready -> compile -> one-op batch smoke
node .playdreams/engines/unity/mcp-wrap/install.mjs --target <unityProjectDir>

# remove (restores backups / removes copied files from the manifest)
node .playdreams/engines/unity/mcp-wrap/install.mjs --target <unityProjectDir> --uninstall
```

The installer is **idempotent**: if a `PlayDreams.MCP.Editor` asmdef already exists anywhere under
the target's `Assets/`, it SKIPS with a conflict message rather than dropping a duplicate asmdef
(which would break compilation).

## Setup (reversible) — local mode + reflection

```
# preview
node .playdreams/engines/unity/mcp-wrap/setup.mjs --path <unityProjectDir> --dry-run

# apply: flip to LOCAL (backs up config first), enable the reflection tools, print the relay rule
node .playdreams/engines/unity/mcp-wrap/setup.mjs --path <unityProjectDir>

# roll the local-mode flip back from the backup
node .playdreams/engines/unity/mcp-wrap/setup.mjs --path <unityProjectDir> --restore
```

Both steps are idempotent: already-LOCAL and already-reflection-enabled report a NO-OP. The flip
backs up `UserSettings/AI-Game-Developer-Config.json` to `….cloud-backup` before running
`bootstrap-local`, and a flip may require an editor restart to take effect.

Enabling the reflection tools is **config-only and additive** (native-MCP parity). The wrapper's
`METHOD_ALLOW_LIST` in `batch.mjs` is the real safety boundary — reflection can call any method,
so anything not allow-listed is refused before the call.

## Write-guard (McpAssetBatch.cs)

`McpAssetBatch.RunAssetBatchFile` requires every op's path to resolve under the project's
`Assets/` folder: absolute paths are rejected, any `..` path segment is rejected outright, and a
defense-in-depth check re-verifies the fully-resolved on-disk path lands under `Assets/`. The
request envelope may additionally set a `root` field (e.g. `"root": "PlayDreams/Scratch"`) to
further scope every op to `Assets/<root>/`; omitting `root` allows any path under `Assets/`. A
rejected path is a per-op error in the results envelope — it never aborts the rest of the batch.

## Unit tests

Colocated `*.test.mjs` files (Node's built-in `node:test`, no npm deps) cover the pure/exported
logic that doesn't need a live editor: connection/port resolution and default-project-path
resolution in `client.mjs`, op-count cap + allow-list + envelope parsing in `batch.mjs`, and
gate-cache staleness in `gate.mjs`. Run any of them directly: `node client.test.mjs`. `verify.mjs`
is NOT a unit test — it requires a running Unity editor with the MCP relay reachable.
