---
name: gds-game-architecture
description: Design the technical architecture with the director into docs/technical-design.md. Run after Gate B and the engine gate. MAIN SESSION ONLY.
mainSessionOnly: true
---
<!-- GENERATED from .playdreams/skills/gds-game-architecture/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Game Architecture (Stage 3)

The technical design turns the approved GDD into the decisions every implementer must share, so
parallel stories never disagree on structure. It is a **conversation with the director**: the
workflow pauses at each step for the user's choice, which a headless subagent cannot get. Run it in
the main session (the orchestrator, or an adopted persona); `hooks/main-session-skill-gate.mjs`
denies it inside a subagent.

**Precondition.** Refuse while `scope-state.engine.engineGate != resolved` — run `/select-engine`
first. Gate B (`B_gdd`) must be stamped.

## Instructions

1. Adopt the **game-architect** persona ("Tim") by reading
   `_bmad/gds/agents/gds-agent-game-architect/SKILL.md`.
2. Execute the **gds-game-architecture** workflow: read and follow
   `_bmad/gds/workflows/3-technical/gds-game-architecture/SKILL.md` and its step files in order.
   Never advance past a step that waits for the user's approval.
3. Consult the engine's engineering MCP (Godot: `get_technical_design`, `search_recipes`,
   `get_system_recipe`) for the systems the GDD names. Report the match verdict; never silently skip
   the call.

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
- `{installed_path}` = `_bmad/gds/workflows/3-technical/gds-game-architecture` (the workflow's own directory)

## Harness constraints (these override the workflow's defaults)

- **No [A] Advanced Elicitation or [P] Party Mode, and no persona menu.** The skills those
  options call (`bmad-advanced-elicitation`, `bmad-party-mode`) were never vendored, and most
  persona-menu targets were pruned (`_bmad/gds/PRUNE.json`). Never offer them: where a step's menu
  lists [A] or [P], show only its other choices (continue / revise). To probe a point deeper, ask
  the next question (`.playdreams/agent-extensions/_questioning.md`).
- **The engine is already chosen.** The engine gate resolved it (`scope-state.engine`); the
  workflow's engine-selection step confirms that engine and its version, it does not reopen the
  choice.
- **Skip step 3's "Recommend Game Engine MCPs" section.** Do not load `engine-mcps.yaml`, do not
  search the web for engine MCP servers, and do not ask whether to include MCP setup. The harness
  composes its own MCP layer per engine (`.mcp.json`, built by `mcp-build.mjs` at the engine gate).
  The Development Environment section names that layer: the servers in `.playdreams/mcp-base.json`
  (the `playdreams` server among them) plus the engine's `.playdreams/engines/<engine>/mcp.json`. A third-party MCP the director wants goes in
  `.playdreams/mcp-user.json`, never inline in the design.
- **Write to `docs/technical-design.md`**, not the workflow's `{output_folder}/game-architecture.md`.
  The architect single-writes it for the duration of this run.
- **Ask one question at a time** (`.playdreams/agent-extensions/_questioning.md`), each with your
  recommended answer.
- **Template-first.** If `scope-state.templateScan` names a matched template, the architecture
  extends the template's structure; it never redesigns a system the template already ships.
- **The game directory is self-contained.** Every path the design names for game code sits under
  `config.gameDir`.
- **Max 300 lines per file.** Split along the workflow's own seams and index every split file from
  `docs/technical-design.md`.
- **Hand back when the design is done.** Do not run readiness or create stories here: Gate C
  (`gds-check-implementation-readiness`) follows, and only the orchestrator stamps the ledger.
