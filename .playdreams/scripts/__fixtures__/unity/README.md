# Unity reality-check fixtures

Read-only recon against the real Unity project at `<unity-project>` (its own
git repo; nothing there was modified, staged, or committed -- confirmed via `git status`, see
"Verification" below). All excerpts in this directory are verbatim (optionally trimmed) copies of
real bytes from that project. Where the project did not contain a shape this task asked for, that
gap is called out explicitly below rather than fabricated.

## Environment observed

- **Unity editor:** `6000.4.6f1` (`ProjectSettings/ProjectVersion.txt`:
  `m_EditorVersionWithRevision: 6000.4.6f1 (0b051c2e5d54)`).
- **Unity MCP (Ivan Murzak) packages**, from `Packages/manifest.json`:
  - `com.ivanmurzak.unity.mcp`: `0.82.4` (core -- GameObject/Assets/Scene/Console/Profiler/
    Script/Reflection/Package/Editor/Tool/SystemTool)
  - `com.ivanmurzak.unity.mcp.animation`: `1.2.23`
  - `com.ivanmurzak.unity.mcp.particlesystem`: `1.2.13`
  - `com.ivanmurzak.unity.mcp.probuilder`: `1.2.13`
  - `scopedRegistries`: OpenUPM `package.openupm.com`, scoped to `com.ivanmurzak`, `extensions.unity`,
    `org.nuget.*` -- present, matching the harness's documented preflight check #2.
- **Other notable packages:** `com.unity.render-pipelines.universal` 17.4.0 (URP), `com.unity.2d.*`
  (animation, aseprite, psdimporter, sprite, spriteshape, tilemap) 13-14.x, `com.unity.inputsystem`
  1.19.0, `com.unity.ugui` 2.0.0, `com.unity.timeline` 1.8.12, `com.unity.visualscripting` 1.9.11.
  This is a 2D/URP mobile-style project (UGUI popups/screens, sprite atlases, Aseprite import),
  not a 3D/ProBuilder-first one -- ProBuilder and the particle-system MCP extension are installed
  but the sampled content doesn't exercise them.

## Live MCP was NOT run

Per the task's read-only constraint, no Unity editor was launched and no Unity MCP tool was
invoked against `unity-game`. `mcp-tools.json` was built entirely by reading the MCP packages'
own **C# source** in `Library/PackageCache/com.ivanmurzak.unity.mcp*@*/`  -- see "How
`mcp-tools.json` was built" below -- which is more authoritative than a live call would be for
classification purposes (it reads the library's own declared intent), but it does NOT prove the
MCP actually connects/responds in this project. I also ran `ToolSearch("unity mcp")` in this
session: it returned zero `mcp__unity*` tools (only unrelated already-loaded tools), consistent
with the Unity MCP not being wired into *this* harness-dev session -- expected, since Unity MCP is
an `http` relay entry (`${UNITY_MCP_URL}` / `${UNITY_MCP_TOKEN}`) that only appears when the
harness's own `.mcp.json` is composed for the Unity engine and the env vars are set; this
session's `.mcp.json` is the harness-dev repo's own (non-Unity) composition.

## Artifacts

| File | Real source | Note |
|---|---|---|
| `scene-excerpt.unity` | `Assets/Scenes/Main.unity` (lines 1-243, verbatim) | Header (OcclusionCullingSettings/RenderSettings) + two real GameObject/Transform/MonoBehaviour triples (`CountryManager`, `StringManager`), each with a real `m_Script: {fileID: 11500000, guid: <32hex>, type: 3}`. **No Sprite/Texture2D field of any kind appears in this excerpt or anywhere else in this scene** -- see "Gap: no Sprite/Texture2D field in any scene document" below. |
| `prefab-excerpt.prefab` | `Assets/Resources/Prefabs/UI/General/RosterPageIndicatorElement.prefab` (full file, 275 lines, verbatim) | A real, small, self-contained UI prefab with **three** `MonoBehaviour` documents: a `UnityEngine.UI.Button` and two `UnityEngine.UI.Image`s. One `Image` has an **unassigned** `m_Sprite: {fileID: 0}` (line ~115); the other has an **assigned** `m_Sprite: {fileID: 3249025073065140111, guid: bb1bb090c8522de45bc0cc201ec17f56, type: 3}` (a real sprite-atlas sub-asset reference) -- both shapes co-occur in this single real document, so no gap-filling was needed here. |
| `script.cs.meta` | `Assets/Scripts/Placeholder/PlaceholderCreatureVisual.cs.meta` (verbatim, 2 lines) | Real `guid: 73e2f9a5ab1c9ea48a96f42ce9a80d1a`, matching the `m_Script` reference on the `PlaceholderCreatureVisual` MonoBehaviour in `VisualDarkAngel1.prefab:257`. **Unusually minimal** for a script `.meta` -- no `MonoImporter:` block (no `executionOrder`/`icon`/`userData`/`assetBundleName` fields) -- confirmed with `wc -l` (1 line of content) and `cat`, not a truncated read. This project's `.cs.meta` files may not all carry the importer block; only this one was checked. |
| `texture.png.meta` | `Assets/Resources/Prefabs/UI/Atlases/TEX_Atlas_UI.png.meta` (trimmed from 4744 lines) | Real `guid: bb1bb090c8522de45bc0cc201ec17f56` (the same atlas `prefab-excerpt.prefab`'s assigned sprite points into), real `TextureImporter:` block (`spriteMode: 2` = multiple, `textureType: 8` = sprite, real per-platform `platformSettings`), and 3 of the real ~193 `spriteSheet.sprites` entries kept verbatim. Two of the three kept entries (`UI_Page_Indicator` / `internalID: -4285671265188470480`, `UI_Page_Indicator_Background` / `internalID: 3249025073065140111`) are the **exact** sub-asset fileIDs `prefab-excerpt.prefab`'s two assigned `m_Sprite` fields reference -- cross-checked with `grep` against the untrimmed 4744-line source, not asserted from memory. Trimming = whole `platformSettings`/`sprites` list entries and the `nameFileIdTable:` block deleted; every remaining line is unedited. |
| `entrypoints.md` | Multiple real files, cited by `file:line` | See its own content; summarized below. |
| `mcp-tools.json` | Derived from real C# source, not fabricated | See "How `mcp-tools.json` was built". |

## Scene/prefab serialization: MIXED, not uniformly YAML

Checked all 25 `Assets/**/*.unity` files by their first 5 bytes (`%YAML` vs binary):

- **YAML (text):** `Assets/Scenes/Main.unity`, `Assets/Settings/Scenes/URP2DSceneTemplate.unity`,
  the three `Assets/Plugins/Demigiant/DOTweenPro Examples/*.unity` sample scenes, and 12 of the 13
  files under `Assets/_Recovery/*.unity`.
- **Binary:** `Assets/Scenes/Dev/Lineup.unity`, `LoadingOffline.unity`, `pet_grid.unity`,
  `test.unity`, `tile_test.unity`, `tile_test2.unity`, `tile_test_new.unity`,
  `Assets/Scenes/Loading.unity`, and one `_Recovery/0 (11).unity`.

Notably, **both scenes in the real bootstrap chain before `Main.unity`**
(`LoadingOffline.unity`, `Loading.unity` -- see `EditorBuildSettings.asset`) are binary. This
project's own `Editor > Project Settings > Editor > Asset Serialization` is very likely set to
"Mixed" (not "Force Text") -- I did not additionally confirm this from
`ProjectSettings/EditorSettings.asset` beyond what's implied by the mixed files observed;
flagging as an inference, not a read fact. Any later tool that parses `.unity` files by assuming
`%YAML` must treat a binary scene as `unsupported`, per this task's brief -- this is a REAL
shape in this project, not a hypothetical.

All 1154 `Assets/**/*.prefab` files sampled (via `head -c 5`) started `%YAML` -- I did not
byte-check all 1154, only a representative sample plus every prefab this fixture set reads from;
no binary prefab was observed, but exhaustive proof was not attempted (out of scope / would need a
1154-file byte scan).

## Gap: no Sprite/Texture2D field in any scene document

The task asked for a `scene-excerpt.unity` showing a MonoBehaviour with Sprite/Texture2D fields
both assigned and unassigned, "closest real ones" if they don't co-occur. In this project **no
`.unity` scene document -- YAML or otherwise inspectable -- contains a `m_Sprite:` or
`m_Texture:` field at all**: `grep -c "m_Sprite: {fileID:"` and `grep -c "m_Texture: {fileID:"`
returned `0` on every YAML scene checked (`Main.unity`, all 13 `_Recovery/*.unity`). This makes
sense structurally: this game's screens/popups are UI **prefabs** (instantiated at runtime from
`Resources/Prefabs/UI/**`, per the `MenuManager`/`ScreenCaptureRunner` pattern in
`entrypoints.md`), not objects placed directly in a scene -- scenes here hold only manager
singletons (`CountryManager`, `StringManager`, ~26 more) and engine/render settings.
`scene-excerpt.unity` is therefore a real MonoBehaviour-bearing scene excerpt (for `m_Script`
fidelity) with an explicit note that it has no Sprite/Texture2D field; the assigned+unassigned
Sprite co-occurrence this task needs is fully satisfied by `prefab-excerpt.prefab` instead, which
is the real location this project puts that shape. Later tooling that expects "some `.unity`
scene has a Sprite field" for this project's genre should not assume that -- treat scene-level
Sprite/Texture2D absence as a real, observed pattern for prefab-driven UI projects, not a parser
gap.

## How `mcp-tools.json` was built (method, not a live call)

I did **not** call any Unity MCP tool. Instead I read the four installed Unity-MCP packages' own
**C# source**, cached at `Library/PackageCache/com.ivanmurzak.unity.mcp*@*/` (real code the
project's package manager already resolved -- not downloaded by me). Each tool method is declared
with a real `[AiTool(<ToolId>, ..., ReadOnlyHint = true|false, ...)]` C# attribute directly above
it, e.g. (`Editor/Scripts/API/Tool/GameObject.Find.cs:27-34`, verbatim):

```csharp
public const string GameObjectFindToolId = "gameobject-find";
[AiTool
(
    GameObjectFindToolId,
    Title = "GameObject / Find",
    ReadOnlyHint = true,
    IdempotentHint = true
)]
```

vs. `GameObject.Create.cs:27-31` (verbatim, no `ReadOnlyHint`):

```csharp
public const string GameObjectCreateToolId = "gameobject-create";
[AiTool
(
    GameObjectCreateToolId,
    Title = "GameObject / Create"
)]
```

I wrote a small script (not committed -- scratch only) that walked every non-`pre-Unity.6.5`
`.cs` file under the four packages' `Tool`/`SystemTool`/`Tools` directories, extracted each
`public const string ...Id = "<toolid>"` declaration and the nearest following `[AiTool(...)]`
attribute block, and recorded `ReadOnlyHint = true` -> `read-only`, anything else (including tools
with no `ReadOnlyHint` at all, which the library itself treats as "not read-only", i.e. mutating
by default) -> `mutating`. This is **more authoritative than classifying from a natural-language
description**, since it reads the exact machine-readable flag the MCP server itself uses to
annotate the tool for its own clients. Spot-checked against behavior for sanity: `ping` (no
side effect) -> `read-only`; `script-execute` (arbitrary code execution) and
`reflection-method-call` (arbitrary reflection invocation) -> `mutating`; `gameobject-create` /
`gameobject-destroy` -> `mutating`. All matched expectations.

**Totals:** 97 real tools found across all four packages (main: 76 incl. `SystemTool`; animation:
6; particlesystem: 2; probuilder: 13) -- **36 `read-only`, 61 `mutating`**.

**Bonus honest detail found but NOT encoded in the required `read-only`/`mutating` schema:** many
tools also carry `Enabled = false` in their `[AiTool(...)]` attribute, meaning the library ships
them **disabled by default** even though they exist in the assembly (e.g. `assets-copy`,
`package-add`, all `profiler-*`, all `probuilder-*`, `reflection-method-call`,
`script-update-or-create`, `unity-skill-create`). A disabled tool cannot be invoked regardless of
its read-only/mutating classification. This distinction is real and verified in source but is
**not** represented in `mcp-tools.json`'s two-value schema -- flagging here so a later task
doesn't assume every listed tool is actually callable out of the box.

## Verification run

- `node --test .playdreams/scripts/line-budget.test.mjs` -- exit 0.
- `node .playdreams/scripts/projection-build.mjs --check` -- exit 0 (no drift).
- `git -C <unity-project> status --porcelain` -- confirmed empty/unchanged by
  this task (checked before and after; nothing in `unity-game` was written, staged, or committed).

## Everything I could NOT observe (treat as `unsupported`/unknown downstream)

- Which MonoBehaviour drives the scene-to-scene handoff out of `LoadingOffline.unity` /
  `Loading.unity` -- both are binary-serialized; see `entrypoints.md`.
- Whether `ProjectSettings/EditorSettings.asset` explicitly declares "Mixed" serialization --
  inferred from the observed file mix, not read directly from that asset.
- Whether any of the other 1153 prefabs (beyond the ones this fixture set reads) are binary --
  only a representative sample was byte-checked, not all 1154.
- Whether the live Unity MCP (a running editor + the harness's Unity `.mcp.json` composition)
  actually responds with this exact 97-tool set at runtime -- classification here is from
  installed-package source, not a live handshake. A future task with a running Unity editor and
  the Unity engine gate resolved should treat this file as a strong prior, not a substitute for
  `ToolSearch "unity mcp"` succeeding for real.
- The `ScreenCaptureBatch` editor-batch class referenced in `ScreenCaptureRunner.cs`'s comments
  was not located/read.
- Whether every `.cs.meta` in this project is as minimal as `PlaceholderCreatureVisual.cs.meta`
  (missing the usual `MonoImporter:` block) -- only this one file was checked.
