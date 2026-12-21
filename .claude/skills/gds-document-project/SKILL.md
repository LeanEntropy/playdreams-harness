---
name: gds-document-project
description: Extract an existing game project or design document into AI-usable docs (BMAD GDS). Use when onboarding a brownfield project, importing a GDD, or at /promote, before Civi shapes the GDD. MAIN SESSION ONLY.
mainSessionOnly: true
---
<!-- GENERATED from .playdreams/skills/gds-document-project/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Document Project

This is the **extraction** half of onboarding: it reads what already exists — a codebase, or a
design document the user brought — and produces structured documentation of it. It is the step
`/setup-game`, `/new-game` (import path) and `/promote` all call before Civi writes the GDD.

**It extracts; it does not design.** The output is a description of what is there, not a
proposal for what should be.

## Instructions

1. Adopt the **tech-writer** persona by reading
   `_bmad/gds/agents/gds-agent-tech-writer/SKILL.md`.
2. Execute the **gds-document-project** workflow: read and follow
   `_bmad/gds/workflows/gds-document-project/SKILL.md`. It resolves its own workflow block,
   instructions, and documentation-requirements CSV from the skill root.

## Variable bindings

The harness ships no BMAD config: `_bmad/gds/config.yaml` and `_bmad/scripts/resolve_customization.py`
do not exist. Wherever the workflow loads config or resolves one of these variables, use the value
below instead; read the `workflow` block straight from the workflow's own `customize.toml`. Where a
harness constraint names a file path, that path wins.

- `{output_folder}` = `docs`
- `{project_knowledge}` = `docs`
- `{project_name}` = the game's name — the title of `docs/game-brief.md`, else the project folder's name
- `{user_name}` = the director (the user)
- `{communication_language}` = the language the user writes in (default English)
- `{date}` = today's date as `YYYY-MM-DD`
- `{module_config}` = none — this list replaces the config file; do not look for it
- `{installed_path}` = `_bmad/gds/workflows/gds-document-project` (the workflow's own directory)

## Harness constraints (these override the workflow's defaults)

- **No [A] Advanced Elicitation or [P] Party Mode, and no persona menu.** The skills those
  options call (`bmad-advanced-elicitation`, `bmad-party-mode`) were never vendored, and most
  persona-menu targets were pruned (`_bmad/gds/PRUNE.json`). Never offer them: where a step's menu
  lists [A] or [P], show only its other choices (continue / revise). To probe a point deeper, ask
  the next question (`.playdreams/agent-extensions/_questioning.md`).
- **Never write `docs/GDD.md` or `docs/features/*.md`.** Those are single-write to Civi. This
  workflow's output is the extraction; Civi shapes it into the GDD in a separate pass. Writing
  them here is an ownership violation the hook will block.
- **Do not touch the game code.** This is a read-and-describe pass over an existing project.
  Changes it suggests go back as `nextSteps`, never as edits.
- **Separate what you observed from what you inferred.** An existing project's code is evidence
  of what the game does, not of what it was meant to do — tag anything derived rather than seen,
  and keep the unknowns as an explicit list. That list is the shot list for Civi's discovery pass.
- **Collect tunable code constants as balancing seed material.** While extracting, gather the tunable
  constants (speeds, HP, prices, budgets, spawn rates, cooldowns) into a parameter list — each with
  its value and an `observed` (measured in code) or `inferred` (derived) tag — as seed material for
  Civi's `docs/balancing.csv`. **Do not write the CSV yourself** (Civi single-writes it, and the GDD
  holds the systems while the sheet holds the values). Return the list via `nextSteps` so Civi seeds
  the sheet with `balancing-seed.mjs` when she shapes the GDD.
- **Max 300 lines per file.** Split by subject and index the parts.
- **Hand back to the orchestrator.** Gate B (the GDD gate) follows Civi's pass, not this one.
