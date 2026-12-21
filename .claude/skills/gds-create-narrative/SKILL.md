---
name: gds-create-narrative
description: Create the narrative design (story, characters, world, dialogue; BMAD GDS) with the director. Use when a game needs a story/world/character pass. MAIN SESSION ONLY.
mainSessionOnly: true
---
<!-- GENERATED from .playdreams/skills/gds-create-narrative/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Narrative Design

The narrative pass covers story structure, character development, world-building, dialogue
systems, and the production planning that story content implies. It is the theme and
differentiation pass — reach for it when a game's identity is carried by its world, not only by
its mechanics.

**Civi owns the output.** Narrative documents live under `docs/` and are single-write to Civi;
this skill is how that writing happens, in an adopted Civi session with the user.

## Instructions

1. Adopt the **game-designer** persona by reading
   `_bmad/gds/agents/gds-agent-game-designer/SKILL.md`.
2. Execute the **gds-create-narrative** workflow: read and follow
   `_bmad/gds/workflows/2-design/gds-create-narrative/SKILL.md`. It carries the step-by-step
   discovery sequence and the narrative document structure.

## Variable bindings

The harness ships no BMAD config: `_bmad/gds/config.yaml` and `_bmad/scripts/resolve_customization.py`
do not exist. Wherever the workflow loads config or resolves one of these variables, use the value
below instead; read the `workflow` block straight from the workflow's own `customize.toml`. Where a
harness constraint names a file path, that path wins.

- `{output_folder}` = `docs`
- `{project_name}` = the game's name — the title of `docs/game-brief.md`, else the project folder's name
- `{user_name}` = the director (the user)
- `{communication_language}` = the language the user writes in (default English)
- `{document_output_language}` = English, unless the user asks otherwise
- `{game_dev_experience}` = `intermediate`, unless the user says otherwise
- `{date}` = today's date as `YYYY-MM-DD`
- `{main_config}` = none — this list replaces the config file; do not look for it
- `{installed_path}` = `_bmad/gds/workflows/2-design/gds-create-narrative` (the workflow's own directory)

## Harness constraints (these override the workflow's defaults)

- **No [A] Advanced Elicitation or [P] Party Mode, and no persona menu.** The skills those
  options call (`bmad-advanced-elicitation`, `bmad-party-mode`) were never vendored, and most
  persona-menu targets were pruned (`_bmad/gds/PRUNE.json`). Never offer them: where a step's menu
  lists [A] or [P], show only its other choices (continue / revise). To probe a point deeper, ask
  the next question (`.playdreams/agent-extensions/_questioning.md`).
- **Write under `docs/`** (e.g. `docs/narrative.md`, characters and world files beside it), and
  index every file from `docs/GDD.md` so nothing is orphaned. The workflow's own
  `{output_dir}/…` convention is a BMAD default.
- **Serve the pillars, don't replace them.** Narrative that contradicts
  `.playdreams/var/state/game-pillars.json` is a design conflict — surface it, don't quietly
  overwrite the pillars.
- **Max 300 lines per file.** Split by the workflow's own seams (story / world / characters /
  dialogue) rather than truncating.
- **Do not write art or UI direction.** Visual consequences of the narrative go back to Jen via
  `nextSteps`; `.playdreams/var/jen/art-direction.json` is hers.
- **Do not invoke downstream workflows.** Hand back to the orchestrator when the pass is done.
