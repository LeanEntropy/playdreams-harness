# Godot Engine — Supported Versions

Engine version is **per-project** — each project declares its own version in its own
`project.godot` (`config/features`). A project picks its version and it never changes
underneath existing games.

**Policy:** floor 4.6, no ceiling. 4.6, 4.7 and 4.8 are tested; a newer version is accepted
and labelled untested until verified.

| Field | Value |
|---|---|
| Default for new projects | None. A new project takes the active binary's version (`engine-version.mjs`); no binary → the agent asks |
| Also supported | **4.6** (stable) — existing projects stay on it; still fully supported, never migrated underneath you |
| 4.8 | **tested** (2026-12-20; evidence: the Character Studio Godot proof, 10 of 10 checks on `4.8.stable.official.6b1d9928d`) |
| Default policy | **No default version since 2026-12-20** (it was 4.7 from 2026-08-10, 4.6 before). The version comes from the active binary; with none the agent asks which version the user will use, or suggests installing the latest release. Existing projects are UNAFFECTED — the version is per-project and derived from each project's own binary |
| Export templates | Version-matched and NOT interchangeable. A 4.7.2 binary needs `export_templates/4.7.2.stable/`; a 4.7.1 binary needs `4.7.1.stable/`; a 4.7 binary needs `4.7.stable/`; a 4.6.2 binary needs `4.6.2.stable/`. Install via Editor → Manage Export Templates, or run `/upgrade-engine` for the checklist |
| Model training cutoff (approx) | Claude models know ~Godot 4.5 with partial 4.6 coverage; **4.7 postdates all model knowledge entirely** |
| Risk level | **MEDIUM-HIGH** for 4.6; **HIGH** for 4.7 — 4.7 postdates model knowledge, so verify every API against the 4.7 docs before assuming it exists or behaves as in 4.6 |
| Last review | 2026-08-31 |

## Post-cutoff version timeline

| Version | Date | Risk | Key changes for AI |
|---|---|---|---|
| 4.4 | March 3, 2025 | MEDIUM | Typed dictionaries, performance work; smaller surface delta |
| 4.5 | September 15, 2025 | MEDIUM-HIGH | Forward+/Mobile renderer refinements; new shader features; some `RenderingServer` additions |
| 4.6 | January 26, 2026 | HIGH (supported) | New default project layout; further `RenderingServer` work; updated GUT compatibility |
| 4.7 | June 18, 2026 | HIGH (tested) | `RichTextLabel.add_image/update_image` percent-bool params → `width_unit`/`height_unit` `ImageUnit` enum (int→float); overrides of typed-return methods now REQUIRE an explicit `return` (previously-valid 4.6 code can fail to parse); input device `0` → `InputEvent.DEVICE_ID_MOUSE`/`DEVICE_ID_KEYBOARD`; setting a packed-array element no longer fires the whole-property setter (SILENT); `Object.is_class()` param `String`→`StringName`; `OptimizedTranslation.generate()` `void`→`bool`; `Animation.length` `float`→`double`; `Control.accessibility_live` enum moved `DisplayServer`→`AccessibilityServer`; `get_format()` moved to `Texture2D` base. New-project defaults: 2D stretch `disabled`→`canvas_items`, aspect `keep`→`expand`, font hinting `1`→`3`. CLI/headless + web export UNCHANGED; Android OBB removed |
| 4.7.1 | August 10, 2026 | HIGH (tested) | First 4.7 point release; the release that moved the harness default off 4.6. No API changes over 4.7 |
| 4.7.2 | August 18, 2026 | HIGH (tested) | Maintenance patch — 57 fixes, **no API changes** and "no known incompatibilities with the previous Godot 4.7.1 release"; upgrade recommended for all. Notable: threading stability fix preventing multiple main threads; Windows high-polling-rate mouse input performance; mbedTLS network-entropy security fix |
| 4.8 | 2026 | HIGH (tested 2026-12-20) | See `agent-extensions/coding-standards.md` § "Godot 4.7 → 4.8 deltas" |

## Required reading for code-writing agents

Before writing any GDScript or `.tscn`:

1. Read this file. **First determine the target project's version** — read
   `config/features` in that project's `project.godot` (4.6 or newer). New projects use
   the active binary's version; an existing project stays on whatever it declares, and
   plenty still declare 4.6. Apply each delta block in `agent-extensions/coding-standards.md` whose
   version ≤ the project's — never assume.
2. Verify APIs via the `context7` MCP or the official Godot docs for the **matching**
   version:
   - **4.6 project** → `/websites/godotengine_en_4_6` (docs: `docs.godotengine.org/en/4.6/`).
   - **4.7 project** → `/websites/godotengine_en_4_7` (**verified 2026-07-08**; docs:
     `docs.godotengine.org/en/4.7/`). **4.7 is brand new and postdates all model
     knowledge — ALWAYS verify against the 4.7 docs / Context7 lib; do not carry a 4.6
     API forward on assumption.** See the "Godot 4.6 → 4.7 deltas" table in
     `agent-extensions/coding-standards.md` for the code-facing traps, and the 4.7
     migration guide: `docs.godotengine.org/en/4.7/tutorials/migrating/upgrading_to_godot_4.7.html`.
3. Prefer typed APIs (`@export var x: int = 0`, `typed_dictionaries`, etc.)
   over untyped — these are stable across recent versions.
4. When in doubt about a renderer-specific feature, check whether it's in the
   GL Compatibility backend (the project's targeted backend for web export).
