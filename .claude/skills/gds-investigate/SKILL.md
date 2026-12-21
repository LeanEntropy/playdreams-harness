---
name: gds-investigate
description: Forensic investigation of a bug, incident or unfamiliar code area (BMAD GDS) into an evidence-graded case file. Use when a failure needs tracing or an unfamiliar area needs a mental model. MAIN SESSION ONLY.
mainSessionOnly: true
---
<!-- GENERATED from .playdreams/skills/gds-investigate/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Investigate

Reconstruct what is happening — or what an unfamiliar area does — from the available evidence,
and leave behind a structured case file. Findings are **evidence-graded**: what was confirmed,
what remains an open hypothesis, and what would confirm or refute each one.

Reach for it when the cause is genuinely unknown. A bug whose cause is already understood is a
fix dispatch, not an investigation.

## Instructions

1. Adopt the **game-dev** persona by reading `_bmad/gds/agents/gds-agent-game-dev/SKILL.md`.
2. Execute the **gds-investigate** workflow: read and follow
   `_bmad/gds/workflows/4-production/gds-investigate/SKILL.md`. It carries the case-file
   lifecycle (open / resume), the defect-chasing ↔ area-exploration calibration, and the
   evidence-grading rules. Its `customize.toml` resolves where case files land.

## Variable bindings

The harness ships no BMAD config: `_bmad/gds/config.yaml` and `_bmad/scripts/resolve_customization.py`
do not exist. Wherever the workflow loads config or resolves one of these variables, use the value
below instead; read the `workflow` block straight from the workflow's own `customize.toml`. Where a
harness constraint names a file path, that path wins.

- `{output_folder}` = `docs`
- `{implementation_artifacts}` = `docs`
- `{project_knowledge}` = `docs`
- `{user_name}` = the director (the user)
- `{communication_language}` = the language the user writes in (default English)
- `{document_output_language}` = English, unless the user asks otherwise
- `{date}` = today's date as `YYYY-MM-DD`

## Harness constraints (these override the workflow's defaults)

- **No [A] Advanced Elicitation or [P] Party Mode, and no persona menu.** The skills those
  options call (`bmad-advanced-elicitation`, `bmad-party-mode`) were never vendored, and most
  persona-menu targets were pruned (`_bmad/gds/PRUNE.json`). Never offer them: where a step's menu
  lists [A] or [P], show only its other choices (continue / revise). To probe a point deeper, ask
  the next question (`.playdreams/agent-extensions/_questioning.md`).
- **Run this with the user, in an adopted Civi session or the main session.** The user confirms
  the symptom and the hypotheses as they firm up; the skill gate denies it inside a subagent. Keep
  the case file, not the search trail, as the record.
- **Ignore the persona's QA/testing lines.** The game-dev persona points QA and E2E work at
  `gametest/qa-index.csv` and `gametest/knowledge/`; that knowledge was pruned. Testing evidence
  comes from the project's own tests (GUT or the engine's test runner) and the runtime gates.
- **Investigate, do not fix.** The deliverable is the case file. Applying the fix is a separate
  dispatch — that separation is what keeps the diagnosis honest and keeps the implementer from
  reviewing its own reasoning. Return the proposed fix as `nextSteps`.
- **Read-mostly.** Write the case file and nothing else. Do not edit game code, design docs, or
  any single-writer contract while investigating.
- **Grade the evidence, and say what you could not determine.** An unresolved hypothesis
  recorded with its confirm/refute criteria is a deliverable; a confident guess presented as a
  finding is a defect.
- **Measure with `execFileSync`, never a shell pipe.** Counts taken through the agent shell can
  be silently truncated — a real case read 50 where the true value was 260. Any large count
  obtained through a pipe is suspect until re-measured.
