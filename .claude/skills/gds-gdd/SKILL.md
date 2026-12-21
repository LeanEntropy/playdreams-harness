---
name: gds-gdd
description: Create, update or validate the Game Design Document (BMAD GDS) with the director. Use when the user wants a GDD written, revised or checked. MAIN SESSION ONLY.
mainSessionOnly: true
---
<!-- GENERATED from .playdreams/skills/gds-gdd/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Game GDD

The GDD is the canonical source of truth for game design intent and it feeds every
downstream phase — architecture, epics, production. Producing one is **not optional** for a
game that will be developed and maintained long-term, whichever route the project arrived by:
`/new-game`, onboarding an existing project, or a footage-to-game reconstruction all end with
a proper GDD.

**Civi owns the output.** `docs/GDD.md` and `docs/features/*.md` are single-write to Civi;
this skill is how that writing happens.

## Instructions

1. Adopt the **game-designer** persona by reading
   `_bmad/gds/agents/gds-agent-game-designer/SKILL.md`.
2. Execute the **gds-gdd** workflow: read and follow
   `_bmad/gds/workflows/2-design/gds-gdd/SKILL.md`. It carries the intent modes
   (create / update / validate), the discovery posture, the GDD discipline rules, and the
   `assets/gdd-template.md` section structure.
3. Match the genre against `assets/game-types.csv` and load the matched guide from
   `assets/game-types/` — it fills the `{{GAME_TYPE_SPECIFIC_SECTIONS}}` slot. Check
   `assets/genre-complexity.csv` for the conventions that genre must document.

## Variable bindings

The harness ships no BMAD config: `_bmad/gds/config.yaml` and `_bmad/scripts/resolve_customization.py`
do not exist. Wherever the workflow loads config or resolves one of these variables, use the value
below instead; read the `workflow` block straight from the workflow's own `customize.toml`. Where a
harness constraint names a file path, that path wins.

- `{output_folder}` = `docs`
- `{planning_artifacts}` = `docs`
- `{project_name}` = the game's name — the title of `docs/game-brief.md`, else the project folder's name
- `{user_name}` = the director (the user)
- `{communication_language}` = the language the user writes in (default English)
- `{document_output_language}` = English, unless the user asks otherwise
- `{game_dev_experience}` = `intermediate`, unless the user says otherwise
- `{date}` = today's date as `YYYY-MM-DD`

## Harness constraints (these override the workflow's defaults)

- **No [A] Advanced Elicitation or [P] Party Mode, and no persona menu.** The skills those
  options call (`bmad-advanced-elicitation`, `bmad-party-mode`) were never vendored, and most
  persona-menu targets were pruned (`_bmad/gds/PRUNE.json`). Never offer them: where a step's menu
  lists [A] or [P], show only its other choices (continue / revise). To probe a point deeper, ask
  the next question (`.playdreams/agent-extensions/_questioning.md`).
- **The GDD holds systems, not values.** The GDD (and `docs/features/*.md`) describes game
  *design* — rules, mechanics, the relationships and ratios between parameters, what-affects-what,
  progression structure, win/loss conditions, and, for every mechanic, the **set of parameters it
  exposes** (that a jump has height / air-time / coyote-time / buffer-window; that a level has a move
  budget; that an enemy has HP / speed / damage). It does **not** store the tuned numbers.
  Initial numbers MAY appear only as **illustrative examples, explicitly marked** (`(example)`,
  `e.g.`, or an "illustrative" caption), never as the source of truth. **The exact parameters and
  their values live in `docs/balancing.csv`** — a GDD that hardcodes a value table forces design-doc
  churn on every retune and creates two sources of truth for the same number.
  This **supersedes the BMAD workflow's "concrete numbers in the GDD" instruction**
  (`_bmad/gds/workflows/2-design/gds-gdd/SKILL.md`, which names jump height / air time / coyote frames
  as GDD content) and neutralises the value-carrying template sections (`Economy and Resources`,
  `Difficulty Curve`, `Player Progression`): name the parameters and relationships there; send the
  numbers to the sheet. `_bmad/` is vendored — never edit it; this override is the mechanism.
- **Validate: checklist item Q-2 (Measurability) reads the sheet.** `assets/gdd-validation-checklist.md`
  Q-2 asks for concrete numbers in the GDD. Here a mechanic is measurable when the GDD names its
  parameters and each one has a row in `docs/balancing.csv`. Do not flag a GDD for numbers that live
  in the sheet. Flag instead a parameter with no sheet row, and a number the GDD states as the source
  of truth. Paste this rule into the validator subagent's prompt with the checklist.
- **On create, also emit the base `docs/balancing.csv`.** Seed it with a row per parameter the GDD
  names (value = the illustrative number chosen, so nothing is lost when it leaves the prose):
  `node .playdreams/scripts/balancing-seed.mjs --param "<system>:<parameter>:<value>:<unit>:<type>:<notes>"`
  (repeat per parameter; `--from-gdd` extracts candidates from the docs as a starting point). On an
  update, add rows for newly-named parameters. Civi single-writes `docs/balancing.csv` (committed —
  it is a source of truth, not the gitignored economy projection). A production turn that leaves a
  GDD without a base sheet is blocked at turn-end by the `gdd-balancing-gate` (grandfathered projects
  and the prototype lane are exempt).
- **Discipline pass (Finalize):** run `node .playdreams/scripts/gdd-values-lint.mjs`
  (a value TABLE in the GDD is a hard fail — move it to the sheet; prose value lines are advisory)
  and `node .playdreams/scripts/balancing-validate.mjs` (the sheet exists and parses) before hand-back.
- **Write to `docs/GDD.md`**, with feature specs under `docs/features/*.md`. The workflow's
  own `{output_dir}/gdds/…` convention is a BMAD default; in this harness the GDD lives with
  the game.
- **Max 300 lines per file.** If the GDD exceeds it, split along the workflow's own seams —
  `epics.md` for the development-epic detail, `docs/features/*.md` per feature — and index
  every split file from `docs/GDD.md`.
- **Gate B follows.** When the GDD is complete, hand back to the orchestrator; the GDD gate
  is a STOP-and-ask, never self-approved.
- **Do not invoke downstream workflows.** This skill's output is the GDD and its feature
  docs. Architecture (`gds-game-architecture`) runs in the main session after Gate B and the
  engine gate.

## Create from existing code (brownfield)

The workflow's Create intent assumes a new game. When the game already exists and has no usable
GDD (`/setup-game`, `/install-to-existing-game`, `/promote`), run Create this way:

1. **Extract first.** If `docs/index.md` from `gds-document-project` is missing or older than the
   code, run `gds-document-project` before this skill. Its extraction and its tunable-constants list
   are the inputs.
2. **Draft from the extraction, then discover.** Fill every template section the code answers from
   the extraction, citing it. Ask the director only about intent: what the game is meant to be where
   the code is silent, ambiguous or contradicts the brief. One question at a time.
3. **Apply the backfill rules below:** provenance tags, no laundering, and the unknown list.
4. **Seed `docs/balancing.csv` from the extracted constants** (`balancing-seed.mjs --param …`), keeping
   each value's `observed` / `inferred` tag in its notes. The GDD names the parameters.
5. **Finalize as usual**, including the discipline pass. Gate B follows.

## When the GDD is a backfill, not a proposal

If the design is being *recovered* — from reference footage, from a working prototype at
`/promote`, or from an existing codebase — discovery is inverted and the discipline changes:

- **Tag every claim with its provenance** and never promote one tag to another:
  `observed` (measured, with a pointer to the measurement) · `inferred` (derived, not
  directly seen) · `chosen-not-refuted` (under-determined; an option was chosen and nothing
  contradicts it) · `user-specified` (the director said so — **not** observed) ·
  `unknown-unfilmed` (genuinely absent from the evidence).
- **Never launder a measurement into a design decision**, and never present an unobserved
  screen as designed.
- **Synthesise on top of the evidence layer; do not restate it.** The analysis artifacts stay
  authoritative and become citation targets. A GDD that re-copies them is one more
  overlapping description of the same game.
- **The unknown list is a deliverable**, not an apology — it is the shot list for the next
  recording or the next investigation, and it is worth as much as the rest of the document.
