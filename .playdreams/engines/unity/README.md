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
Still deferred: an end-to-end smoke test on a live Unity 6 project.

**"Not verified" is not a pass.** `unity-verify-record.mjs` needs real test counts: a result that only says it succeeded is saved as `not-verified` and the command exits 1. Test-first reads `unity-test.mjs`, which runs the tests with the editor closed. A feature begun before that command existed keeps the notice "test-first: not verified, no Unity runner", which does not block; smoke, tests and capture still do.

Character Studio runtime: `node .playdreams/scripts/characters-engine.mjs install` copies `com.playdreams.characters` into the Unity project's `Packages/` as an embedded package (`check` reports pass / fail / absent).

## Builds

`node .playdreams/scripts/unity-build.mjs --project <dir> --target android-aab|android-apk|windows --out <new folder>`
builds from the command line. Exit 0 = built (what the checks found is a warning, and a store upload refuses it), 1 = failed, 2 = no proof (a missing module or profile), 3 = the build copy is in use.

- **It needs a build profile** for the platform: in Unity, File > Build Profiles > Add Build Profile. With several, the obvious one for players is taken and named; `--profile <asset>` chooses another.
- **It builds in a copy** (`.playdreams/var/cache/unity-build/`), never in the game folder, because Unity changes the project it builds. The first build imports everything and is slow; later ones reuse the copy. The editor may stay open, but only saved changes are built.
- **Android:** the target decides the format, not the profile's "Build App Bundle" setting. An `.aab` also goes through the manifest and package checks of the release rules. Without a custom keystore the file has Unity's debug signature, which Google Play refuses. The command cannot pass keystore passwords, so a project with a custom keystore does not build this way.
- **Windows:** the program, its `_Data` folder and `UnityPlayer.dll` must be there, and the program must start and load its first scene. On another system the start test says "not checked here".
- **A password or key** in the code, in a StreamingAssets or Resources folder, or in the finished app stops the build until the user allows it (`agent-extensions/_export-security.md`).
- iOS and web are not covered.
