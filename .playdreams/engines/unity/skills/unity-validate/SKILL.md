---
name: unity-validate
description: Compile-check a Unity 6 project through the Unity MCP — refresh assets, wait for ready, read the console, report errors by category. "0 console errors" is the only proof a Unity project compiles. Use after editing C# in a Unity project (engine == unity); the Godot analog is `validate`.
---

# Unity validate

The Unity analog of `validate`. Unity's compiler is the authority — a C# LSP only
helps navigation. This skill drives the **running Unity editor** through the
`unity` MCP (Ivan Murzak, `com.ivanmurzak.unity.mcp`) to recompile and read the
console. **"0 errors in the console" is the only proof the project compiles** —
never assert a green build from file edits alone.

## When to use
- After the implementation dispatch edits any C# in a Unity project (the Stage-4 validation gate).
- Before handing a story to review, and before `unity-capture`.
- Only when `config.json` engine is **unity**. For Godot use `validate` instead.

## Preconditions (check first — don't retry blindly)
1. **Engine is unity** (`.playdreams/config.json` → `engine: "unity"`). If not, stop —
   this is the Unity loop.
2. **The Unity editor is open** on the project. The MCP bridges a *running* editor;
   it does not run headless. If it's closed, use the **editor-closed batchmode
   compile check** below, or ask the user to open it (Unity Hub, or
   `<unity> -projectPath <project>` in their own terminal).
3. **The MCP tools are reachable** — look for the tools of
   the server `unity` in your tool list. If there are none, the bridge isn't connected
   (editor closed, package inactive, or the `unity` entry in `.codex/config.toml` not
   configured per `engines/unity/VERSION.md`) — report that and stop. Do **not**
   treat a missing bridge as a compile failure.

## Steps
1. **Refresh / recompile** — run `node .playdreams/engines/unity/mcp-wrap/cli.mjs refresh
   --path <unityProjectDir>`. This triggers a recompile + domain reload. The wrapper picks the
   tool the installed plugin lists (RQL `editor | call RefreshAssets()` on plugin 1.0+) and
   refuses, sending nothing, when it lists none — never call a tool the relay does not list
   yourself: an unknown tool logs a console ERROR.
2. **Wait for ready** — a refresh makes the bridge return HTTP 401 for ~5–15s
   during the domain reload. Run `node .playdreams/engines/unity/mcp-wrap/cli.mjs
   wait-for-ready --path <unityProjectDir> --timeout 60000` (`<unityProjectDir>` =
   `<repo root>/<config.unityProjectDir>`, default `.` — e.g. a nested Unity project) until
   `IsCompiling=false` and `IsUpdating=false`. It runs the project-local `unity-mcp-cli`
   from `.playdreams/mcp-external` (resolved by `mcp-wrap/cli-resolve.mjs`; a global one on
   PATH is only the labelled fallback) — never call a bare `unity-mcp-cli`.
   A single ping timing out at 60s is the reload window, not a real failure — wait,
   don't tight-loop.
3. **Read the console** — run `node .playdreams/engines/unity/mcp-wrap/cli.mjs console-errors
   --path <unityProjectDir>`. It reads Unity's own Console (`UnityEditor.LogEntries`) through
   `csharp-exec` (or `script-execute` on older plugins — whichever the plugin lists), prints the
   counts plus each error's first line, and exits 1 on any error.
   Do NOT count from plugin 1.x's RQL `console` source: it holds only what the plugin captured
   after it started and missed real assembly-load errors on a live project (a false pass).
4. **Report by category** — group errors (missing type / wrong signature / asmdef
   boundary / missing using / obsolete API …) with the `file:line` Unity prints.

## Editor closed: batchmode compile check
When the MCP editor bridge is not running (editor closed, headless box), compile with Unity
itself instead of asking the user to open the editor:

```
node .playdreams/scripts/unity-batch-compile.mjs --project <unityProjectDir> --unity <Unity binary> [--expect-artifact <apk>]
```

(`--unity` defaults to the `UNITY_EDITOR` env var.) It runs `Unity -batchmode -quit -nographics
-projectPath P -logFile L` and records the result in `.playdreams/var/state/unity-compile.json`
via `unity-verify-record.mjs`.
- **Lock is per project, never "any Unity running".** It refuses to start (`blocked: editor open on
  this project`, exit 3) only when `Library/EditorInstance.json` names a live pid, or a running
  process's `-projectPath` resolves to THIS project. Editors or batch builds on other projects
  never block. A stale `EditorInstance.json` (dead pid, left by a crash) is not a lock. The batch
  log's "another Unity instance is running with this project open" is the authoritative fallback
  and also reports `blocked`. A blocked result is infrastructure, not a compile failure: close the
  editor, or use the MCP path above.
- **Any `error CS####` or "Scripts have compiler errors" in the log is FAIL, whatever the exit
  code** (Unity can exit 0 with compile errors). Errors print as `file(line,col): CS#### message`.
- `--expect-artifact` also fails when the artifact is missing or older than the run (a stale build
  from a previous run is not proof).

## Editor closed: run the tests
```
node .playdreams/scripts/unity-test.mjs --project <unityProjectDir> --mode EditMode|PlayMode --results <file> [--filter <class or test names>]
```
It uses the same project lock and `UNITY_EDITOR` as the compile check. Exit 0 = every test that ran
passed, 1 = a test failed or the project does not compile, 2 = no evidence (no test ran, no test
package, no licence, a time-out), 3 = the project is open. `--filter` takes full names separated by
`;`.

**Test-first:** `test-first.mjs red --feature <ID> --tests <files> -- <this command, without --results>`.
- A red is a failed NUnit assertion (`Assert`, `LogAssert`), never an exception, an error log or a
  failed `SetUp`. `UnityEngine.Assertions.Assert` throws, so it does not count.
- Every test that runs must be in a class that one of the `--tests` files declares: narrow the run
  with `--filter`, and keep a test class in one file. A test file with `#if` cannot be read.
- "not verified, no Unity runner" (exit 2) means the feature began before this command existed. It
  stays that way, never a red or a green: write the acceptance tests first all the same;
  `check --accept` still accepts once the `tests-run` record passes.

## Output
- **PASS** — console shows **0 errors**. Safe to proceed (to review / `unity-capture`).
- **FAIL** — list the errors grouped by category with `file:line`. The implementation dispatch
  fixes by category and re-runs `unity-validate` until clean — same loop discipline
  as Godot's GDScript validation gate.
- **UNAVAILABLE** — editor not open / bridge not connected. Report it as
  infrastructure, not a code failure, and tell the user exactly what to open.

## Gotchas
- **Static fields reset on a domain reload.** A singleton reading `null` right after
  a recompile is usually a stale-assembly artifact, not your code — exit play mode,
  `CompilationPipeline.RequestScriptCompilation()`, `wait-for-ready`, re-enter.
- **A modal dialog blocks the bridge** (it sits on the main thread). If every call
  times out but the editor is `Responding`, a dialog (e.g. "scene modified
  externally", "save scene?") is likely open — enumerate the Unity windows.
- Exact MCP tool names vary by package version — **take them from your tool list,
  don't assume.** See `engines/unity/agent-extensions/_unity-mcp-workflow.md` (when present)
  and the user-global `unity-mcp-workflow` skill for the full operations catalogue.
