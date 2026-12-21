# Unity engine module

Makes **Unity 6** a first-class engine in the harness, alongside Godot. Selected via
`/select-engine unity`, which resolves the engine gate and recomposes `.mcp.json` so the
**Ivan Murzak Unity MCP** loads and the Godot server does not.

## What this module provides
- **`mcp.json`** — the Unity engine MCP fragment (the `"unity"` client entry). Merged with
  `.playdreams/mcp-base.json` by `mcp-build.mjs` to produce `.mcp.json` for Unity projects.
- **`VERSION.md`** — the **required** install: Unity 6 + the two Ivan Murzak MCP components
  (editor plugin + Claude Code MCP client) + `unity-mcp-cli`. Read this first.
- **`agent-extensions/coding-standards.md`** — C# / Unity 6 conventions (read before writing C#).

## How Unity differs from Godot here
- **MCP bridges a *running* editor** — not headless. Keep the Unity editor open; the MCP serves
  from it. (Godot's `run-capture`/validation spawn Godot on demand; Unity's loop drives the live
  editor through the MCP.)
- **Engine MCP is user-installed, not bundled.** `pd-godot-engineering` ships in the harness;
  the Unity MCP is installed by the user and is a hard requirement (preflight-gated).
- **Compile-truth is the Unity console** (read via the MCP), not a regex validator.

## Status
Built: engine selection + the required MCP (this module), the `unity-validate` / `unity-capture`
overlay skills, implementation/Jen engine-branch notes, and the Figma→Unity emitter
(`scripts/figma/figma-export-unity.mjs` — generates a C# UGUI editor-builder).
Still deferred: the `_unity-mcp-workflow.md` / `_unity-ui.md` deep-dive extensions, and an
end-to-end smoke test on a live Unity 6 project.

Character Studio runtime: `node .playdreams/scripts/characters-engine.mjs install` copies `com.playdreams.characters` into the Unity project's `Packages/` as an embedded package (`check` reports pass / fail / absent).
