<!-- on-demand: Unity import rules for generated art (AssetPostprocessor). Read before bringing Jen's art into a Unity project. -->
# Unity art import rules

Generated art must import correctly with no Inspector work (broader AssetPostprocessor pipelines:
`unity-skills/scenario-unity-pipeline-automation`). `install-into.mjs` installs the rules
when it installs the harness into a Unity project; otherwise install once per Unity project:

    node .playdreams/scripts/unity-art-import.mjs install      # --ppu N, --pixel-art, --dry-run, --force
    node .playdreams/scripts/unity-art-import.mjs check        # pass | fail (stale/modified) | absent
    node .playdreams/scripts/unity-art-import.mjs explain Assets/Art/hero.png

- Installs `Assets/PlayDreams/ArtImport/Editor/` (Editor-only asmdef): `PlayDreamsArtImport.cs` and
  the resolved `playdreams-import-rules.json`. Inside the game's Unity project, so the game stays
  self-contained.
- Rules apply on a texture's FIRST import only. Builder scripts (`emit-unity-sprite-anim.mjs`) and
  Inspector edits are never overwritten. After a rules change, run
  `PlayDreams/Art Import/Reapply Rules` in the editor (or via the Unity MCP menu call).
- First matching rule wins: `Assets/Art/Anim/**` sheets (Multiple, Point, Uncompressed),
  `Assets/UI/**` and `Assets/Art/UI/**` (Single, HighQuality), backgrounds, `Assets/Art/Textures/**`
  (Default, mipmaps), then `Assets/Art/**` sprites. Put art where a rule expects it.
- PPU comes from `art-direction.json` `resolution.pixelsPerUnit`; `artStyle: "pixel"` switches every
  sprite rule to Point + Uncompressed.
- Edit the installed rules JSON to tune a project; reinstall keeps an edited file (`--force` resets
  it). The canonical rules are versioned (`rulesVersion`); `check` fails when the project is behind.
- UI system choice follows the decision matrix (`_unity-ui.md`); this covers textures only. Effects
  stay code-driven.
- Godot's analog is `jen-import-presets.mjs` (`.import` sidecars).
