---
name: gds-create-game-brief
description: Create, update or validate the game brief (BMAD GDS) with the director. Use when a new game needs its Stage-1 discovery document or a brief needs refining. MAIN SESSION ONLY.
mainSessionOnly: true
---
<!-- GENERATED from .playdreams/skills/gds-create-game-brief/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Game Brief

The brief is the Stage-1 Discovery output — the foundational input the GDD is built on. It
captures the core vision honestly: what is known, what is unknown, and what is deliberately
undecided. It does not pad and it does not fabricate a moat.

**Civi owns the output.** `docs/game-brief.md` is single-write to Civi; this skill is how that
writing happens.

## Instructions

1. Adopt the **game-designer** persona by reading
   `_bmad/gds/agents/gds-agent-game-designer/SKILL.md`.
2. Execute the **gds-create-game-brief** workflow: read and follow
   `_bmad/gds/workflows/1-preproduction/gds-create-game-brief/SKILL.md`. It carries the intent
   modes (create / update / validate), the coaching posture, and the brief's section structure.
3. Consult the `pd-game-design-knowledge` MCP during discovery — `search_genres` →
   `get_genre_details` → `get_game_design_guide` (routing: `_game-design-knowledge.md`). Report
   the match verdict; never silently skip the call.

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
- `{date}` = today's date as `YYYY-MM-DD`

## Harness constraints (these override the workflow's defaults)

- **No [A] Advanced Elicitation or [P] Party Mode, and no persona menu.** The skills those
  options call (`bmad-advanced-elicitation`, `bmad-party-mode`) were never vendored, and most
  persona-menu targets were pruned (`_bmad/gds/PRUNE.json`). Never offer them: where a step's menu
  lists [A] or [P], show only its other choices (continue / revise). To probe a point deeper, ask
  the next question (`.playdreams/agent-extensions/_questioning.md`).
- **Ask one question at a time** (`.playdreams/agent-extensions/_questioning.md`): settle from the
  code, docs and ledger what you can, then put each open decision to the director with your
  recommended answer. Where the workflow batches questions, this wins.
- **Write to `docs/game-brief.md`.** The workflow's own `{output_dir}/…` convention is a BMAD
  default; in this harness the brief lives with the game.
- **Right-size to the lane.** On the **prototype** lane the brief is 1–2 pages and approved
  conversationally — no Gates A/B/C. On the **production** lane it is the Stage-1 contract that
  Stage 1.5 (Jen's art direction) and Gate A read.
- **Max 300 lines per file.** Split along the workflow's own seams and index every split file
  from `docs/game-brief.md`.
- **Close with a five-line play contract** under a `## Play contract` heading, one line each:
  `Promise:` the fantasy in one line · `Player verb:` what the player does · `Pressure:` what
  pushes back or can fail · `Recovery:` how a miss is recovered, naming what resets · `Proof:` the
  input and the expected outcome value, and that doing nothing must not progress (e.g. ``Press
  `Space` at the gate → `score` = 1; no input → `score` stays 0``). Both lanes. When the brief is
  written, offer `node .playdreams/scripts/play-contract-check.mjs` — an advisory read (exit 0,
  findings JSON) that flags a missing line, placeholder text, a Recovery that names no reset and a
  Proof with no input, expected value or idle control. Raise its findings with the director; never
  block on them.
- **Hand back to the orchestrator when the brief is done.** Do not self-approve and do not
  advance the stage — the orchestrator stamps the ledger.
- **Do not invoke downstream workflows.** This skill's output is the brief. The GDD (`gds-gdd`)
  runs after art direction and Gate A.
