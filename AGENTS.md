# AGENTS.md — Codex entrypoint

This project is managed by the **PlayDreams harness** (a multi-agent game-building
framework). The full operating manual is **`CLAUDE.md`** at the repo root — read it first; it
governs how work is orchestrated, gated, and verified here. Everything in it applies regardless of
which agent or CLI you are.

The generic operating doctrine lives in **`.playdreams/harness-doctrine.md`** (Claude Code loads it
automatically via an `@`-import in `CLAUDE.md`; non-Claude tools must read it directly). `CLAUDE.md`
itself now holds only this project's game identity and directives.

## Where things live

- **`.playdreams/`** — the entire harness: `scripts/`, `hooks/`, `skills/`, `contexts/`, `personas/`,
  `engines/`, `code-templates/`, config. Per-project harness **state** is under
  **`.playdreams/var/`** (`state/`, `jen/`, `tracking/`, `companion/`, `memory/`) — do not hand-edit it.
- **`.claude/`** — generated Claude Code projection (skills/commands/agents/settings). Generated from
  `.playdreams/`; never hand-edit (a hook blocks it). Rebuild with
  `node .playdreams/scripts/projection-build.mjs`.
- **`.mcp.json`** — composed MCP config (`node .playdreams/scripts/mcp-build.mjs`); edit `mcp-base.json`
  / `engines/<engine>/mcp.json`, not `.mcp.json`.
- **Everything else at the root is the GAME** — source, scenes, assets, `docs/` (design docs), `tests/`.

## Ground rules (see CLAUDE.md for the full set)

- Don't hand-edit the generated `.claude/**` or vendored `_bmad/**` (hook-enforced).
- Never hardcode a model — resolve via `.playdreams/scripts/model-router.mjs`.
- Validate at boundaries; keep the project a working game at all times.
- Preview removal with `node .playdreams/scripts/eject.mjs`. On `--apply`, eject copies project
  state and custom files to a sibling backup and verifies them before deletion. Use `--backup <dir>`
  for another location outside the project. Git cannot recover ignored files.
