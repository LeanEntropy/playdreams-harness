---
name: character-identity
description: Jen keeps a recurring character looking like itself across every asset — interview, brief, a user-approved hero baseline pinned in a character sheet, views generated only from that baseline, rejects recorded. Run when a character will appear in more than one asset (poses, views, expressions, animations, marketing).
---
<!-- GENERATED from .playdreams/skills/character-identity/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Character Identity

Global style lives in `art-direction.json`; a recurring character also needs its own baseline.
The sheet is `.playdreams/var/jen/character-sheet-<name>.json` (Jen single-writes it through the
CLI; shape `.playdreams/ui-schemas/character-sheet-schema.json`).

## Lifecycle

1. **Interview → brief.** One line of who it is, then `identity`: silhouette, 2 to 4 palette hexes,
   `mustKeep` (details that make it this character), `mayVary` (pose, expression, outfit layer).
2. **Hero baseline (gated).** Generate candidates, show them, and get the USER's approval. Then pin it:
   `node .playdreams/scripts/jen-character-sheet.mjs baseline --name <n> --image <png> --brief "..."`.
3. **Views from the baseline only.** Generate each view from the pinned sheet (the studio page is
   optional):
   `node .playdreams/scripts/art-gen.mjs generate --character <n> --prompt "<n>, side view" --out art/<n>/side.png`.
   art-gen adds the approved baseline as the character ref, refuses a stale view or a rejected
   attempt, and refuses a label naming a sheeted character without `--character`. The run records
   the baseline's path and sha256. Never chain from the last attempt. In the studio, the same rule
   is `art_generate_image` with `fromImageId: <baseline i-NNN>`. After approval:
   `jen-character-sheet.mjs view --name <n> --view <front|side|back|...> --image <png>`.
4. **Record rejects** with `reject --reason "..."`, so the next agent never builds from them.
5. **Validate:** `jen-character-sheet.mjs validate` (sha256 pins, baseline ancestry, rejects).
   A baseline edited on disk fails: approved art is frozen at pixel level; re-approve instead.

## Consistency ladder (climb only when the lower rung fails)

baseline + delta prompt → reference image → style reference → control map (pose/depth) →
reference-to-video → a trained model. Record the rung in `consistencyRung`.

## Rules

- Chaining output to output compounds drift. Always regenerate from the approved baseline.
- Compare item by item: check each `mustKeep` entry against every new asset before the verdict.
- A sheet is rebuilt, not patched: a new baseline means re-deriving the views from it. Each
  baseline has a rising `revision`; each view pins the parent baseline sha256 + revision. Replacing
  the baseline keeps the old views as history marked `stale`, and generation refuses them. Swapping
  back to an earlier baseline (A → B → A) does NOT revive them: the revision differs. Only
  re-recording a view (`view --name <n> --view <v> --image <png>`) clears it.
- A legacy view with no recorded ancestry is unproven: `validate` and generation refuse it until it
  is re-recorded.

Adapted from scenario-labs/skills `skills/scenario-consistency` and `skills/scenario-identity-library` (MIT, (c) 2026 Scenario).
