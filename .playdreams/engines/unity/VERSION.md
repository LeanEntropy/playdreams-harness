# Unity engine module — versions & required install

**Engine:** Unity ≥ 6 (6000.x tested; 7000.x accepted, untested). **Editor:** user-provided (Unity Hub) — not bundled.
**Engine MCP:** **Ivan Murzak Unity MCP** — `com.ivanmurzak.unity.mcp` — **REQUIRED**, user-installed.

Unity support is **bring-your-own-project**: Unity can't be scaffolded headlessly (the editor
generates `.meta`/`Library/` on first open, and the MCP bridges a *running* editor). You create the
Unity 6 project, add the MCP, and overlay the harness (`.playdreams/` + `.claude/`) into its root.
Cold import on a fresh worktree? Warm it first — see `agent-extensions/_unity-preflight.md`.

The Unity MCP is a hard requirement, exactly like the Godot/Unity binaries are for their engines —
`/select-engine unity` runs a preflight that refuses to resolve the engine gate until it is present
and reachable. It is **two separately-installed components** (plus the Unity prerequisite):

## Prerequisite — Unity 6+ project
`ProjectSettings/ProjectVersion.txt` is Unity ≥ 6 (6000.x tested; 7000.x accepted, untested); `Assets/` and
`Packages/manifest.json` exist.

## Component 1 — the Unity editor plugin (installed *inside Unity*)
Use **the current release of `com.ivanmurzak.unity.mcp` from OpenUPM** — the harness pins no
version. Add it to `Packages/manifest.json` (dependency **and** the OpenUPM scoped registry — not a
git URL), then **open the editor** (the plugin only serves while the editor is running):

```jsonc
// Packages/manifest.json — <current> is the latest version OpenUPM lists for the package
{
  "dependencies": {
    "com.ivanmurzak.unity.mcp": "<current>"
    /* …your other packages… */
  },
  "scopedRegistries": [
    {
      "name": "package.openupm.com",
      "url": "https://package.openupm.com",
      "scopes": ["com.ivanmurzak", "org.nuget.com.ivanmurzak"]
    }
  ]
}
```
(The `.animation` / `.particlesystem` / `.probuilder` add-ons are optional, not required.)

## Component 2 — the Claude Code MCP client (registered with Claude Code)
This is the `"unity"` entry that `/select-engine unity` writes into `.mcp.json` (from
`engines/unity/mcp.json`). Its ~100+ tools are **deferred** — they appear via `ToolSearch "unity mcp"`
once it connects. Fill it in one of two ways:

- **Hosted relay** (the form shipped in the placeholder): `UNITY_MCP_URL=https://<your-relay>/...`
  and `UNITY_MCP_TOKEN=<bearer>` (the reference setup uses `ai-game.dev`). Claude Code expands the
  `${…}` refs in this HTTP entry from **real OS environment variables inherited by the Claude Code
  process only — it never reads `.env` for them.** Keep the values in `.env` (the harness's own tools
  read them there) and start the session with them inherited, without persisting them:
  `node .playdreams/scripts/env-run.mjs --only UNITY_MCP_URL,UNITY_MCP_TOKEN -- claude` (or set them
  as real OS env vars yourself). Set only in `.env`, the entry never receives them and cannot connect.
- **Local MCP server:** replace the `"unity"` entry in `engines/unity/mcp.json` with your local
  `stdio` command, then re-run `node .playdreams/scripts/mcp-build.mjs`.

The orchestration CLI `unity-mcp-cli` (used for `wait-for-ready`, `run-tool` etc.) is
**installed by `node .playdreams/scripts/tool-currency.mjs install` to match your plugin** — unless
you already have one (in the project, or a global npm install), which is then used as-is. Always run
it through `node .playdreams/engines/unity/mcp-wrap/cli.mjs …`, which resolves the existing install
(`mcp-wrap/cli-resolve.mjs`: the project's `mcp-external` tree, else a global npm install, every hop
contained); a bare `unity-mcp-cli` on PATH is only the labelled fallback. Pass
`--path <unityProjectDir>`.

**Pairing.** The plugin and `unity-mcp-cli` share one version number (one upstream release).
Plugin 1.0+ replaced the per-action tools with RQL and renamed the C# exec tool to `csharp-exec`;
`mcp-wrap` picks the tool the installed plugin lists (`mcp-wrap/tool-names.mjs`). A CLI that `install` puts in is the newest release past the release age — the
plugin's version never caps it. A CLI you already have is never replaced. When a CLI's major differs
from the plugin's, `install` prints one info line naming the joint offer
(`tool-currency.mjs plan unity-plugin`); nothing is changed. The `mcp-wrap` gate stays the runtime
check.
**Real-Unity verification** (Unity 6000.3.1f1, 2026-12-02, two disposable projects): `cli.mjs
version`, the mcp-wrap gate, `verify.mjs`, `unity-validate` (plus one deliberate compile error:
exactly 1), `unity-playmode-smoke`, `unity-capture` and a `batch` are green on
- a fresh project: plugin **2.0.1** + CLI **2.0.1** (CLI put in by `tool-currency.mjs install`);
- an upgraded project: plugin 1.7.1 + CLI 0.91.0 → the joint update (`tool-currency.mjs` apply) →
  plugin **2.0.1** + CLI **2.0.1**.

**Update with the editor closed.** Edit nothing by hand: run `apply` with the editor closed (it
stops at `pending-verify`), open the project, then `tool-currency.mjs recover`. With the editor
open, the running MCP server (`Library/mcp-server/…/gamedev-mcp-server.exe`) locks its own binary
on Windows, the new plugin cannot replace it, and the update rolls back. That server can outlive the
editor: check no `gamedev-mcp-server` process of the project is left before opening it again.

## Setup, end to end
1. Unity Hub → create a **Unity 6** project.
2. Add Component 1 to `Packages/manifest.json` (snippet above); **open the editor** on the project.
3. Overlay the harness into the project root, then run
   `node .playdreams/scripts/tool-currency.mjs install` (install-into runs it for you).
4. Configure Component 2 (relay vars inherited by Claude Code as above, or a local server in
   `engines/unity/mcp.json`).
5. `/select-engine unity` → it recomposes `.mcp.json`, runs the three-layer preflight
   (Unity-6 project → plugin in manifest + editor open → Claude Code MCP reachable), and resolves
   the engine gate **only when all are green**. **Restart Claude Code** so the new `.mcp.json` loads.

Beyond the CLI (and only when you have none), the harness installs nothing and pins no version.

## Optional — accelerated dev loop (`mcp-wrap`)
`.playdreams/engines/unity/mcp-wrap/` is a drop-in accelerator for the Unity-MCP dev loop: one
persistent direct-HTTP connection plus an owned editor-side batch method, transparently falling
back to the CLI on any failure. It mirrors the unity-mcp-cli HTTP contract the gate checks; its
`gate.mjs` detects version/capability drift and forces the raw CLI on a mismatch. It sits *beside*
Component 2 above — not a replacement — and never touches `.mcp.json`.

It needs the owned `PlayDreams.MCP.Editor` asmdef present in the target project's `Assets/`. One-time
per Unity project:
```
node .playdreams/engines/unity/mcp-wrap/setup.mjs   --path   <unityProjectDir>  # local mode + reflection
node .playdreams/engines/unity/mcp-wrap/install.mjs --target <unityProjectDir>  # deploys the C# helpers
```
Adoption is **opt-in**: `PLAYDREAMS_UNITY_MCP_WRAP=1`. The raw CLI transport remains the default and
documented fallback (`MCPWRAP_FORCE_CLI=1 node .playdreams/engines/unity/mcp-wrap/cli.mjs run-tool …`,
the project-local `unity-mcp-cli` through the resolver) — see `agent-extensions/_unity-mcp-workflow.md` for the accelerated command
surface and `mcp-wrap/README.md` for the full reference.
