---
name: brainstorm
description: Game brainstorming using BMAD GDS. Use when starting a new game idea or exploring design directions.
---
<!-- GENERATED from .playdreams/skills/brainstorm/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Brainstorm

Full Game mode uses the BMAD Game Dev Studio brainstorming workflow — NOT superpowers:brainstorming.

**NEVER invoke `superpowers:brainstorming` or any superpowers brainstorm variant.** The BMAD workflow provides game-specific techniques (MDA Framework, core loop ideation, player fantasy mining, genre mashup) that are far more appropriate for structured game development.

## Instructions

1. Adopt the **game-designer** persona by reading `_bmad/gds/agents/gds-agent-game-designer/SKILL.md`
2. Execute the **gds-brainstorm-game** workflow: read and follow `_bmad/gds/workflows/1-preproduction/gds-brainstorm-game/SKILL.md`
3. The workflow will guide the session using game-specific brainstorming techniques and output a session document to the configured output folder
4. **Ask the director one question at a time** with your recommended answer, after settling from the docs and code what you can (`.playdreams/agent-extensions/_questioning.md`). Where the workflow batches questions, this wins.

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
- `{installed_path}` = `_bmad/gds/workflows/1-preproduction/gds-brainstorm-game` (the workflow's own directory)

## Harness constraints (these override the workflow's defaults)

- **No [A] Advanced Elicitation or [P] Party Mode, and no persona menu.** The skills those
  options call (`bmad-advanced-elicitation`, `bmad-party-mode`) were never vendored, and most
  persona-menu targets were pruned (`_bmad/gds/PRUNE.json`). Never offer them: where a step's menu
  lists [A] or [P], show only its other choices (continue / revise). To probe a point deeper, ask
  the next question (`.playdreams/agent-extensions/_questioning.md`).
