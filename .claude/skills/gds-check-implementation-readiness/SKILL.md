---
name: gds-check-implementation-readiness
description: Check that GDD, design and epics agree, then present Gate C. Run after the technical design. MAIN SESSION ONLY.
mainSessionOnly: true
---
<!-- GENERATED from .playdreams/skills/gds-check-implementation-readiness/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Implementation Readiness (Gate C)

Readiness is the last check before production: every GDD requirement is covered, and the technical
design supports it. It ends in **Gate C**, a
STOP-and-ask the user answers, so it runs in the main session; `hooks/main-session-skill-gate.mjs`
denies it inside a subagent.

**Precondition.** `docs/GDD.md` (Gate B stamped) and `docs/technical-design.md` exist.

## Instructions

1. Execute the **gds-check-implementation-readiness** workflow: read and follow
   `_bmad/gds/workflows/3-technical/gds-check-implementation-readiness/SKILL.md` and its step files
   in order.
2. Present the findings to the director, then **STOP and ask** for Gate C. Never self-approve.
3. On a yes, stamp it: `node .playdreams/scripts/scope-state.mjs stamp-gate --gate C_readiness`
   (`--variant approved-with-notes --notes "<the user's words>"` for a yes with reservations). On a
   no, follow the doctrine's gate rejection path: capture the objections verbatim, one revision to
   the architect, re-present, ask again.

## Variable bindings

The harness ships no BMAD config: `_bmad/gds/config.yaml` and `_bmad/scripts/resolve_customization.py`
do not exist. Wherever the workflow loads config or resolves one of these variables, use the value
below instead; read the `workflow` block straight from the workflow's own `customize.toml`. Where a
harness constraint names a file path, that path wins.

- `{output_folder}` = `docs`
- `{planning_artifacts}` = `docs`
- `{project_name}` = the game's name — the title of `docs/GDD.md`, else the project folder's name
- `{user_name}` = the director (the user)
- `{communication_language}` = the language the user writes in (default English)
- `{document_output_language}` = English, unless the user asks otherwise
- `{date}` = today's date as `YYYY-MM-DD`
- `{module_config}` = none — this list replaces the config file; do not look for it

## Harness constraints (these override the workflow's defaults)

- **No [A] Advanced Elicitation or [P] Party Mode, and no persona menu.** The skills those
  options call (`bmad-advanced-elicitation`, `bmad-party-mode`) were never vendored, and most
  persona-menu targets were pruned (`_bmad/gds/PRUNE.json`). Never offer them: where a step's menu
  lists [A] or [P], show only its other choices (continue / revise). To probe a point deeper, ask
  the next question (`.playdreams/agent-extensions/_questioning.md`).
- **The architecture document is `docs/technical-design.md`**, wherever the workflow looks for
  `game-architecture.md`.
- **There are no epics or stories.** In this harness features are planned with `/write-plan` after
  Gate C. Judge GDD-to-design coverage and skip the epic steps; do not invent epics to fill them.
- **Write the report to `docs/implementation-readiness-report-<date>.md`.**
- **Read-only on the inputs.** Gaps go back to their owner as findings (GDD: Civi; technical design:
  the architect); never edit the GDD or the design here.
- **Do not create stories or plans.** After Gate C each feature is planned with `/write-plan`.
