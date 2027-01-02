# Engine parity matrix

What each verification/knowledge channel looks like per engine — the checked-in map of where the
three lanes stand, so a missing channel is a visible ROW here, not a surprise in production.
`parity.test.mjs` asserts every path referenced below exists; a cell marked **— gap** is an explicit,
accepted gap (fill it, then update the cell). Update this file in the same commit that adds or moves
an engine channel.

| Channel | Godot | Unity 6 | Web (Phaser/three.js) |
|---|---|---|---|
| Compile/validate | `validate` skill (compile gate) + write-time hook `.playdreams/hooks/validate-gdscript.mjs` | `unity-validate` skill (0 console errors via MCP) | `web-validate` skill (typecheck + Biome) |
| Runtime smoke | `boot-smoke` skill → `.playdreams/scripts/run-smoke.mjs` | `unity-playmode-smoke` skill | `web-smoke` skill → `.playdreams/scripts/run-web-smoke.mjs` |
| Screenshot capture | `capture-screenshot` skill → `.playdreams/scripts/run-capture.mjs` | `unity-capture` skill | `web-capture` skill → `.playdreams/scripts/run-web-capture.mjs` |
| Blank-frame gate | `.playdreams/scripts/pixel-verdict.mjs` (zero-dep `.playdreams/scripts/png-codec.mjs`, fail-closed) | same gate, run per `unity-capture` skill step | same gate, wired into `run-web-capture.mjs` |
| UI generation | `godot-ui-generation` skill (emit `.tscn`/`.tres`) | `unity-ui-generation` skill (UGUI/UITK emitters) | `web-ui-generation` skill → `.playdreams/scripts/emit-web.mjs` |
| UI round-trip (Figma/HTML) | `figma-screen-sync` + `figma-ui-compose` + `ui-mockup-edit` skills | `figma-export-unity.mjs` (`_unity-ui.md`) + `figma-ui-compose` + `ui-mockup-edit` (engine-agnostic docs/ui) | `ui-mockup-edit` (engine-agnostic docs/ui) |
| VFX/juice router | `.playdreams/engines/godot/agent-extensions/_godot-vfx-effects.md` | `.playdreams/engines/unity/agent-extensions/_unity-vfx-effects.md` | **— gap** (plan entries fall back to `_easing-functions.md` + hand-rolled code effects) |
| Touch/input matrix | `.playdreams/code-templates/TouchInputHelper.gd` + `_gut-testing.md` (targets-gated) | **— gap** (no PlayMode touch replay; Q3 spike) | `run-web-smoke.mjs` touch pass (targets-gated) |
| Coding standards | `.playdreams/engines/godot/agent-extensions/coding-standards.md` | `.playdreams/engines/unity/agent-extensions/coding-standards.md` | `.playdreams/engines/web/agent-extensions/coding-standards.md` |
| Performance patterns | `.playdreams/engines/godot/agent-extensions/_godot-performance-patterns.md` | `.playdreams/engines/unity/agent-extensions/_unity-performance-patterns.md` | inside `_phaser-engineering.md` / `_threejs-engineering.md` |
| Shader guide | `.playdreams/engines/godot/agent-extensions/_godot-shader-specialist.md` | `.playdreams/engines/unity/agent-extensions/_unity-shader-guide.md` | **— gap** (three.js materials covered in `_threejs-engineering.md`; no dedicated shader doc) |
| Engine docs lookup | `.playdreams/engines/godot/agent-extensions/_godot-docs.md` (bundled MCP) | via the Unity MCP + context7 | context7 (no engine MCP by design) |
| Addon/asset library | `.playdreams/engines/godot/agent-extensions/_addon-library.md` | **— gap** (no curated Unity package list; use the pd-asset-bank MCP + registry search) | `_web-assets.md` |
| Testing guide | `.playdreams/engines/godot/agent-extensions/_gut-testing.md` (GUT) | `.playdreams/engines/unity/agent-extensions/_unity-mcp-workflow.md` (tests-run via MCP) | template Playwright suite + `web-smoke` |
| Export/deploy | `.playdreams/scripts/export-android.mjs` + `_android-export.md`; `.playdreams/scripts/export-windows.mjs` + `_windows-export.md` | store-deploy (engine-agnostic, compiled artifact) | `web-release` skill → `.playdreams/scripts/web-release.mjs` → a static folder for any host, + `.playdreams/scripts/mobile-release.mjs` (Capacitor 8/9 → APK, signed AAB; the owner uploads; no iOS) (`docs/publishing.md`) |
| Perf budgets (B2) | GUT perf-probe scaffold (`_gut-testing.md`) + `.playdreams/scripts/perf-verdict.mjs` (advisory) | **— gap** (Q3: MCP profiler spike) | rAF sample in `run-web-smoke.mjs` + same verdict (advisory) |
| Motion/feel verify (B1) | `run-capture.mjs --burst` + `.playdreams/scripts/motion-verdict.mjs` (offer) | **— gap** (Q3: frame-sequence capture spike) | `captureBurst()` handle (`.playdreams/scripts/web-run-util.mjs`) + same verdict |
| Art import settings | `.playdreams/scripts/jen-import-presets.mjs` (`.import` sidecars) | `.playdreams/scripts/unity-art-import.mjs` (AssetPostprocessor, first import only) | not needed: PNGs load as-is |
| Engine MCP | bundled `godot_*` tools in the `playdreams` server (+ optional GoPeak) | required user-installed Ivan Murzak MCP | none (empty fragment, by design) |
