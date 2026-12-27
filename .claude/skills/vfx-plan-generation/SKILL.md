---
name: vfx-plan-generation
description: Jen plans a game's VFX/juice — which effects (code/particle/shader/art) go on which game moments and at what intensity/tier — into a reviewable vfx-plan.json, then reviews it with the director like an art gate. Run when the core loop works and it needs feel/polish, or on request ("plan the juice", "add game feel", "what effects go where").
globs: ["docs/GDD.md", "docs/features/**", ".playdreams/var/jen/art-direction.json", ".playdreams/var/state/game-pillars.json"]
---
<!-- GENERATED from .playdreams/skills/vfx-plan-generation/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# VFX Plan Generation (Jen)

Own the game's **feel layer**: decide **what effect goes where, at what intensity**, and point the
implementer at the effect to build. Two capabilities, one artifact:

1. **Decide-what-where** — map game MOMENTS to effects (code/particle/shader/art/text) at an
   intensity/tier. A visual decision → Jen owns it, in coordination with Civi (who supplies the
   event/combo-tier list) and against the current `art-direction.json` palette.
2. **Direct-the-implementation** — every effect carries a `recipe` POINTER into the BUNDLED catalog;
   the engine router doc turns that into concrete code. You do NOT author effects here — you point.

Output: `.playdreams/var/jen/vfx-plan.json` (Jen single-writes it — sibling to `art-direction.json`).
Schema: `.playdreams/ui-schemas/vfx-plan-schema.json`. **Genre-agnostic:** `event` names are semantic,
never a game's nouns. **Non-blocking:** this is an offer/review like an art gate, never a new hard
production gate — never interrupt a mid-feature build.

## Inputs (read before planning)

- **Civi's event + combo-tier list** — the moments worth juicing and the escalation metric. Pull from
  `docs/GDD.md` (score model / combo rules), `docs/features/*.md`, and
  `.playdreams/var/state/game-pillars.json`. If the tier ladder or event list is unclear, request it
  from Civi via `nextSteps` (single-writer: the event/combo list is design, not art) rather than
  inventing game nouns.
- **`.playdreams/var/jen/art-direction.json`** — palette + antiExamples. Tier colors reference palette
  NAMES; never invent off-palette colors (an Automatic Failure in the Visual Scorecard).
- **`.playdreams/agent-extensions/_game-feel.md`** — sizes for a small, normal and big hit, the order
  of effects within one hit, flash limits, reduced motion, and presets (platformer, ball and paddle).
- **The bundled catalog** — resolve each effect to a real recipe/shader (see the router doc for the
  project's engine). Never point at something that isn't bundled unless the router doc lists it as an
  external fallback.

## Flow

**Where the plan offers the director alternative feels** (e.g. crunchy vs floaty impacts), run the
`inspiration` skill (surface `vfx-plan`) and present its checked directions; a plan with one
obvious feel per moment needs no inspiration record.

1. **Gather.** Read the inputs above. List the moments (success, failure, combo escalation, reward,
   selection, level-complete, removal feedback, ...) and any tier metric.
2. **Map** each moment to effects, choosing `kind` by what the moment needs — `code` for
   screen-shake / freeze / flash / tween juice, `particle` for bursts/trails/confetti, `shader` for
   glow/outline/dissolve/post-process, `art` for a celebratory icon at an anchor, `text` for score /
   encouragement labels. A looping background or shape animation (menu, title, loading, ambient
   life) is `code` with `recipe: motion-loop-catalog` and `params.loop` set to a family loop name
   from `.playdreams/agent-extensions/_motion-loops.md`. Coded, never frames or a video clip. Set `intensity` and, for escalation, `tiers` (per-tier intensity + palette
   color ramp + optional encouragement `text`). Set `anchor` (e.g. `event-position` for an icon at the
   thing that happened). For the project's engine, resolve each `recipe` pointer against the router doc:
   - **Godot:** `.playdreams/engines/godot/agent-extensions/_godot-vfx-effects.md`
   - **Unity:** `.playdreams/engines/unity/agent-extensions/_unity-vfx-effects.md`
   - **Web:** the "Phaser" and "three.js" parts of `_game-feel.md`
   Give each impact a size from `_game-feel.md` (small, normal, big) in its `note`, and put its values in
   `params` (`freeze_ms`, `shake_px`, `squash`, `count`). Most impacts are small: no freeze, no shake.
   Consult the bundled engineering MCP where useful (`search_recipes` category `visual_effects`,
   `get_system_recipe <id>`) and report the match (Direct/Partial/None) per the MCP rules.
3. **Web-safety.** If the project targets web, set `webSafe: true` at plan level; any effect without a
   web-safe path (GPU particles, compute/CompositorEffect shaders) must carry a web-safe substitute or
   be dropped. The Godot router's web-safety table is authoritative.
   **Safety, on every platform.** No full-screen flash; at most 3 flashes in any second, the blinking
   after a hit included. The plan names a reduced-motion switch (no shake, tilt, zoom or slow motion;
   half squash) and no moment may depend on an effect that the switch removes.
4. **Write** `.playdreams/var/jen/vfx-plan.json` and **validate** it against the schema (deps-free,
   full draft-07-subset check — replaces the old hand-rolled `node -e` shape probe):
   ```bash
   node .playdreams/scripts/vfx-validate.mjs
   ```
   Exit 0 = valid (or no plan yet); exit 1 prints the field-level errors. (Fields, enums, and pointers
   are documented inline in the schema — keep the plan legible.)
5. **Review — like an art gate (NON-BLOCKING).** Open a Companion `reference` session (Jen owns
   `art-*`), id `art-vfx-plan`: a table of `| Moment | Effect(s) | Intensity/Tier | Recipe | Web-safe |`
   plus a short prose summary of the feel intent. Build the site **without `--notify`** so it lands
   quietly in "Needs your attention":
   `node .playdreams/scripts/render-companion-site.mjs`. STOP and wait for the director's read. On
   change requests, revise the plan and rebuild. This is an OFFER — do not block the build waiting.
   After the page is published, stamp the one-shot so the SessionStart juice nudge stops firing (it
   is armed by `vfx-readiness.mjs` when the core loop works and no plan exists — exactly like
   `ui-template-consolidate` stamps `stamp-ui-templates`):
   ```bash
   node .playdreams/scripts/scope-state.mjs stamp-vfx-plan --registry-page art-vfx-plan
   ```
6. **Hand off.** Once the plan is approved (or accepted-with-notes), implementation of each entry is a
   normal Stage-4 build: the implementer reads the entry + the engine router doc and wires the bundled
   recipe. Visible effects still pass the runtime gate → capture → Jen verdict (Visual Scorecard,
   category 8 VFX/motion).

## Guardrails

- **Point, don't author.** v1 plans effects onto moments; it never writes a new shader, particle scene,
  or VFX autoload. If a moment needs something the bundled catalog + listed externals can't cover, say
  so in the plan `note` and surface an `insight:` — don't invent a recipe.
- **Genre-agnostic.** No game-specific nouns in `event`/`id`. Illustrative labels in review prose are
  fine if marked as examples.
- **Single-writer.** Jen writes `vfx-plan.json`; the event/combo list is Civi's. Request cross-owned
  changes via `nextSteps`.
- **Restraint is feel.** More VFX is not more juice — over-particled, off-palette, or readability-hiding
  effects fail the Scorecard. Tier intensity so the peak reads as special.

## Verifying the juice (vfx-verify — OFFER, never a gate)

A single still cannot verify motion — a dead tween and a perfect one screenshot identically. Once a
plan entry is implemented, verify it MOVED (Godot + web; Unity is a PARITY.md gap):

1. **Burst-capture the moment.** Godot: trigger the moment in a capture scene, then
   `node .playdreams/scripts/run-capture.mjs <scene> <label> --burst 6 [--interval-frames 4]`
   (returns `pngPaths`). Web: `captureBurst()` on the game-test handle (web-run-util), write the
   buffers to disk.
2. **Run the verdict:** `node .playdreams/scripts/motion-verdict.mjs <frames...> --sheet <label>-sheet.png`
   → `static` (dead effect — the finding this exists for), `motion` (+ energy curve), or `flicker`
   (strobing). The contact sheet is ONE image for Jen's review — attach it, not N frames.
3. **Four checks (advice, in the review text).** Play or capture the busiest moment and say yes or no:
   can you still read the game; do small hits stay small beside a big one; is everything back at rest
   after ten quick hits; does the game work with reduced motion on? A "no" is a suggestion with the
   value to change, never a reason to stop the build.
4. **Record (optional):** add a `motion: {verdict, sheetPath}` block to
   `.playdreams/var/state/feature-verify.json` next to the capture record. The turn-end gate never
   reads it — this channel is an offer, per the VFX doctrine.

## Genre-agnostic example (the shape)

A minimal plan showing escalation (combo tiers ramping intensity + palette color + encouragement text),
a celebratory icon at the event position, richer removal feedback, and ambient life — no game nouns:

```json
{
  "version": 1,
  "engine": "godot",
  "webSafe": true,
  "palette": { "tier1": "#59C778", "tier2": "#388CD1", "tier3": "#F2BF26" },
  "ambient": [
    { "id": "idle-motes", "description": "slow drifting motes over the play field",
      "kind": "particle", "recipe": "vfx-manager", "anchor": "screen-center",
      "intensity": "subtle", "webSafe": true }
  ],
  "moments": [
    {
      "id": "element-removed",
      "event": "element_removed",
      "description": "a play element is cleared/consumed — richer feedback than a plain despawn",
      "anchor": "event-position",
      "effects": [
        { "kind": "code", "recipe": "vfx-manager", "call": "flash_white", "intensity": "light",
          "note": "quick hit-flash on the removed element" },
        { "kind": "particle", "recipe": "vfx-manager", "call": "spawn_particles", "intensity": "medium",
          "color": "tier1", "note": "small burst at the removal point" }
      ]
    },
    {
      "id": "combo-escalation",
      "event": "combo_increment",
      "description": "consecutive successes; ramps with the combo count",
      "anchor": "event-position",
      "effects": [
        { "kind": "text", "recipe": "score-popup-effect", "intensity": "light", "text": "{score}",
          "note": "floating score value" }
      ],
      "tiers": [
        { "threshold": 3, "label": "tier 1", "intensity": "medium", "color": "tier1", "text": "Nice!",
          "effects": [ { "kind": "code", "recipe": "juice-animation-catalog", "call": "pulse",
            "intensity": "medium", "note": "combo counter pulse" } ] },
        { "threshold": 6, "label": "tier 2", "intensity": "strong", "color": "tier2", "text": "Great!",
          "effects": [ { "kind": "code", "recipe": "vfx-manager", "call": "screen_shake",
            "intensity": "light" } ] },
        { "threshold": 10, "label": "tier 3", "intensity": "peak", "color": "tier3", "text": "Amazing!",
          "effects": [
            { "kind": "particle", "recipe": "vfx-manager", "call": "spawn_combo_ring", "intensity": "strong",
              "color": "tier3" },
            { "kind": "code", "recipe": "vfx-manager", "call": "freeze_frame", "intensity": "light",
              "note": "brief hit-pause on the peak tier" } ] }
      ]
    },
    {
      "id": "level-complete",
      "event": "level_complete",
      "description": "the celebratory beat",
      "anchor": "screen-center",
      "effects": [
        { "kind": "particle", "recipe": "particle-confetti-celebration", "intensity": "peak",
          "note": "CC0 textures optional / textureless-capable confetti burst" },
        { "kind": "art", "recipe": "cc0-particle-pack", "anchor": "event-position", "intensity": "strong",
          "note": "a celebratory icon at the finishing element's position" }
      ]
    }
  ]
}
```
