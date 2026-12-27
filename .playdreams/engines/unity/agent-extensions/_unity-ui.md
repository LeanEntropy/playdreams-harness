# Unity UI

How Jen builds UI for a Unity project. Unity supports BOTH UI systems; which one a given screen uses
is decided by the matrix below — the source of truth for every other doc that touches this choice.

## UI system decision matrix

| Situation | System |
|---|---|
| New UI, no other signal | **UI Toolkit** (UXML + USS + UIDocument) — the default |
| Needs data binding, USS styles/transitions, dynamic atlases, right-to-left text, or designer-led layout | **UI Toolkit** (required) |
| Driven by Animation Clips / Timeline, needs serialized `UnityEvent`s, or is authored in the Scene view | **UGUI** |
| Neither has a hard requirement | keep the project's existing UI system |
| Anything else | never IMGUI, never third-party NGUI, for new UI |

The resolved per-project choice lives in `config.json.unityUiSystem` (`ugui` | `uitoolkit`); a project
with no explicit choice yet should be set by applying this matrix, not a flat default. Unset resolves
to `uitoolkit`; install/update records an existing project's system when the key is absent (Canvas
prefabs/scenes → `ugui`, `.uxml`/`.uss` → `uitoolkit`) and never overwrites an explicit one. Verified with
`unity-validate` + `unity-capture`. MCP mechanics: `_unity-mcp-workflow.md`.
Deeper (vendored): `unity-skills/scenario-unity-ui` (use its UI Toolkit guidance when the matrix calls
for UI Toolkit) and `unity-skills/scenario-unity-2d` (sprite import and PPU, atlases, tilemaps, 2D lights).

## Three paths
- **Design-system (PREFERRED when `docs/ui/` exists).** The engine-agnostic tokens/templates/instances →
  `ui-resolve --engine unity` → a deterministic emitter (`emit-unity-ugui.mjs` / `emit-unity-uitoolkit.mjs`)
  → build via the MCP. This is the round-trip path (Figma/HTML edits flow back through
  `ui-diff-apply` → re-resolve → re-emit). Full rules + node tables: `_unity-ui-generation.md`; run it via
  the **`unity-ui-generation`** skill.
- **MCP-driven (ad-hoc).** Jen's UI spec → drive the editor via the MCP to build the hierarchy directly.
  For one-off screens authored in-harness without the design system.
- **Figma → Unity (non-design-system).** For screens authored or edited directly in Figma:
  1. `node .playdreams/scripts/figma/figma-export-unity.mjs read <figma link> [--screen <name>]`
  2. `… figma-export-unity.mjs export <screen>` → pictures in `Assets/UI/Figma/<screen>/`, the shared
     `Assets/Editor/Figma/FigmaUi.cs` and the builder `FigmaBuild_<Screen>.cs`. **Relay its report**: each
     layer exported as a picture, approximated or NOT reproduced is listed.
  3. In the editor (via the MCP): refresh, then `FigmaBuild_<Screen>.Build()` →
     `Assets/UI/Figma/<screen>.prefab`. Needs TMP Essentials imported, and a TMP font asset named after each
     Figma font (`Lilita One Regular SDF`), or the default font is used with a warning.

  Constraints become anchors, auto-layout becomes layout groups, `CanvasScaler` scales from the Figma frame
  size. **Hand edits are safe:** `Build()` refuses to replace a prefab edited since the last build; the
  `Rebuild` menu item replaces it after saving a `.backup-*` copy (ask the user first). Best habit: keep own
  changes in a **prefab variant**. The export step protects its files the same way (exit 3 → `--beside` or `--force`).

**Unity prefab pack → Figma (the reverse, token-cheap).** To bring an EXISTING Unity UI prefab pack (e.g. a
Layer Lab GUI Pro set) INTO Figma as editable layers — not the model reconstructing it via hundreds of MCP
calls — use `node .playdreams/scripts/jen-prefab-to-figma.mjs <prefab-dir...> --emit-figma`. It parses the
`.prefab`/sprite/`.meta` files deterministically, composites each background PNG, and emits `use_figma`
scripts you forward VERBATIM (structure only) + `upload_assets`-URL byte uploads (image bytes never touch
the model). One Figma component per prefab = a sprite `bg` image layer + LIVE editable text. From there the
Figma → Unity path above reads it back. Guide: `.playdreams/scripts/figma/prefab/README.md`.

## UGUI essentials
- **Canvas** root: `Canvas` (ScreenSpaceOverlay) + `CanvasScaler` (Scale With Screen Size, for
  resolution independence) + `GraphicRaycaster`.
- **RectTransform** = position + size. To mirror Figma (Y down, top-left origin):
  `anchorMin = anchorMax = pivot = (0,1)`, `anchoredPosition = (x, -y)`, `sizeDelta = (w,h)`.
  To stretch, anchor to the parent edges and use `offsetMin`/`offsetMax`.
- **Graphics:** `Image` (solid `color`, or a `Sprite` — the PNG must import as type Sprite) /
  `RawImage`. **Text: `TextMeshProUGUI`**, never legacy `UI.Text`.
- **Auto-layout:** `HorizontalLayoutGroup`/`VerticalLayoutGroup` (+ `ContentSizeFitter`) instead
  of absolute coords when children should flow/space evenly.

## Jen spec → build
panel/group → RectTransform (+ LayoutGroup if it flows) · rect/fill → `Image` color · image →
`Image` sprite · text → `TextMeshProUGUI`. Sprites live under `Assets/UI/Figma/<screen>/`.

## Verify
`cli.mjs refresh` (the wrapper picks the tool the installed plugin lists) → `wait-for-ready` →
`unity-validate` (0 errors) → `unity-capture` → hand the
PNG to Jen for a verdict vs `art-direction.json`.
