---
name: ui-template-consolidate
description: Jen proactively consolidates a game's popups/screens into engine-agnostic, reusable UI templates (tokens + templates + instances) reviewed in Figma/HTML and regenerated to engine scenes. Trigger at ~3 UI screens, or on request.
globs: ["docs/ui/**", "scenes/ui/**", ".playdreams/var/state/scope-state.json"]
---
<!-- GENERATED from .playdreams/skills/ui-template-consolidate/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# UI Template Consolidation (Jen)

Make all UI (popups, screens, HUD) **engine-agnostic, template-based designs** so the user can review/
edit them independently of the engine (Figma or HTML), and **proactively** propose consolidation once a
few screens exist — without slowing early development. Engine scenes are GENERATED downstream and
regenerable; the design system is the source of truth.

## The engine-agnostic model

```
docs/ui/tokens.json            semantic design tokens (palette, typography by role, component styles)
docs/ui/templates/<t>.template.json   reusable SEMANTIC component (overlay/panel/title/button-row + slots)
docs/ui/instances/<s>.instance.json   a screen = extends a template + slot fills + overrides
        │  ui-resolve.mjs  (compose + engine-map + font resolution; validates vs ui-spec-schema.json)
        ▼
  resolved ui-spec.json (Godot)  →  godot-ui-generation (existing)  →  scenes/ui/<s>.tscn + theme.tres
```
Templates use SEMANTIC node types (`button/text/vstack/panel/...`), never Godot node types — the only
place engine specifics live is `.playdreams/engine-maps/<engine>.json`. Schemas:
`.playdreams/ui-schemas/ui-{tokens,template,instance}-schema.json`.

## When to run

- **Auto-routed (proactive):** the orchestrator dispatches Jen when `ui-screen-census` reports **>=3**
  distinct UI screens and `scope-state.uiTemplates.proposed != true` (the SessionStart banner nudges).
- **On request:** the user asks to consolidate/templatize the UI, or to set up the design system early.

Keep it NON-BLOCKING — proposing is an inbox item, never a gate; never interrupt a mid-feature build.

## Workflow

1. **Census.** `node .playdreams/scripts/ui-screen-census.mjs --root .` → the distinct screens + sources.
2. **Propose (non-blocking).** Author the companion registry page `art-ui-templates` (a Jen `art-*`
   `document`-table page; see `_companion.md`): one row per screen `| Screen | Proposed template |
   Shared elements | Source | Status |`, status `candidate`. Add a short prose summary of the duplication
   found ("3 popups each hand-roll the same overlay+panel+button styling → 1 confirm-dialog template +
   shared tokens"). Build the site **without `--notify`** (lands silently in "Needs your attention"):
   `node .playdreams/scripts/render-companion-site.mjs`. Then stamp the one-shot so the nudge stops:
   `node .playdreams/scripts/scope-state.mjs stamp-ui-templates --registry-page art-ui-templates`.
   STOP here — wait for the user to approve which screens to convert.
3. **Capture existing screens** (per approved row). Get a ground-truth PNG with `run-capture.mjs`. For a
   `.tscn` screen, seed a skeleton: `node .playdreams/scripts/ui-spec-scaffold.mjs scenes/ui/<s>.tscn`
   (best-effort — VERIFY against the capture; it is NOT a decompiler). Code-built `*_screen.gd` screens
   have no scaffold path → author from the screenshot only, and convert them **last** (highest risk).
4. **Author the design system.** Extract the shared structure + styling into `docs/ui/tokens.json`
   (palette/typography/styles) + `docs/ui/templates/<t>.template.json` (with `slots`), and write each
   approved screen as a thin `docs/ui/instances/<s>.instance.json` (`extends` + `slots` + minimal
   `overrides`). If `ui-resolve` warns `needs-variant` (a heavy/structural override), make a template
   variant instead of bloating the instance.
5. **Resolve.** `node .playdreams/scripts/ui-resolve.mjs --root .` → writes validated resolved ui-specs
   to `docs/ui/specs/`. Any validation error → fix the design system; do not proceed.
6. **Regenerate engine scenes.** Run the **godot-ui-generation** skill on each resolved ui-spec → `.tscn`
   + `.gd` + the shared `resources/themes/game_theme.tres` (now token-derived). Work on a branch; stage
   and validate before overwriting a working scene.
7. **Verify (don't break working code).** Per screen: **boot-smoke** (`run-smoke.mjs`, zero runtime
   errors) → **run-capture** → Jen scorecard vs `art-direction.json`/`ART_ETHOS.md`. Open a
   `revision-review` companion session (before = step-3 capture, after = step-6 capture) — that's the
   approval gate for a row to flip to `applied`. Any boot-smoke red / scorecard Automatic Failure = STOP
   and surface to the user.
8. **Record.** Set the registry rows `applied`; rebuild the site; stamp
   `node .playdreams/scripts/scope-state.mjs stamp-ui-templates-applied --screens <a,b,c>`.

## Review/edit surfaces (both edit the semantic layer, not the .tscn)

- **Figma:** the **figma-ui-compose** skill (resolve → push → pull edits → `ui-diff-apply`).
- **HTML mockup:** the **ui-mockup-edit** skill (annotated mockup → Playwright-MCP readback →
  `mockup-parse` → `ui-diff-apply`).
Both route every change through `ui-diff-apply.mjs` by provenance (token → `tokens.json`, propagates to
all screens; instance → one screen's overrides; template → shared structure).

## Guardrails

- Engine scenes are regenerable OUTPUT — never hand-edit a resolved `.tscn` and expect it to survive;
  edit the design system and re-resolve.
- Code-built `.gd` screens convert last, opt-in per row, boot-smoke-gated.
- The proposal is an offer, not a gate. Don't block the build to consolidate.
