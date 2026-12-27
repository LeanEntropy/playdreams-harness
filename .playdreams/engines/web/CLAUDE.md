# Game Project — CLAUDE.md

<!-- GAME REGION (project-owned; harness updates never touch this file). Put the workspace's
identity and your own directives here. -->

## This game
<!-- What this workspace is for: one game, or many prototypes side by side. -->

## Project directives (override the defaults below)
<!-- e.g. "Phaser only", "no third-party analytics SDKs". -->

<!-- TRACK REGION (web track; `node .playdreams/scripts/engine-track.mjs web` refreshes it) -->
## How this workspace works (web track)

A web game workspace (Phaser 4 or three.js). This is near-vanilla Claude Code: **no gates, no
ledger, no lanes, no required reviews, no required plans.** Describe the game and build it.

- **Start a game:** `/new-game` walks through it (optional — a plain "make me a game where…" works
  the same). By hand: `node .playdreams/scripts/prototype-registry.mjs new --id <slug> [--framework phaser|three]`
  scaffolds `prototypes/<slug>/` from the template (each prototype is its own npm project). A second
  game is just another `new`. Ask the genre once and record it (optional, never blocks):
  `node .playdreams/scripts/scope-state.mjs set-genre <taxonomy-id>` (e.g. `casual/puzzle/match-3`).
- **Dev-server loop:** `node .playdreams/scripts/web-dev-server.mjs start --dir <abs prototype dir>`
  (also `url`, `status`, `stop`). Edit, let HMR reload, look, repeat.
- **Checks, only when asked** (or when you want them): `web-validate` (typecheck + lint),
  `web-smoke` (real-browser run), `web-capture` (screenshot). Nothing runs them automatically.
- **Engineering references** (read on demand): `.playdreams/engines/web/agent-extensions/`
  — `_phaser-engineering.md`, `_threejs-engineering.md`, `phaser-skills/`, `coding-standards.md`,
  `_web-template-contract.md`. Library docs: the `context7` MCP.
- **Design:** `/civi` (or a `civi` subagent) for ideas, scope and feel; `brainstorm` for ideation.
- **Art:** placeholders first (shapes, emoji). `/jen` only when you ask for real art — she asks the
  source once (asset-bank pack via the `pd-asset-bank` MCP / web CC0 / GenAI, the fast
  low-quality gpt-image-2.5-flare path, inside your spend budget), no art-direction ceremony.
- **Hand-off to production:** `/promote` builds a rebuild pack for a Godot/Unity project.
- **Shareable link (on request):** `node .playdreams/scripts/web-release.mjs init --id <slug>` once, then
  `build --id <slug>`; the user uploads the folder it prints to any static host. No deploy command.
- **Android app (only when asked):** the `web-release` skill. The user uploads it to the store.

Keep each prototype self-contained: no import, `tsconfig`, Vite alias or `file:` dependency should
reach above `prototypes/<id>/`, and no harness file belongs inside it. (Plain guidance — nothing
enforces it; `node .playdreams/scripts/game-dir-doctor.mjs --prove --game prototypes/<id>` checks it.)

**Secrets:** never read `.env` or key files. The dev server, smoke and capture runners scrub
secrets from the browser build; for a hand-run build use
`node .playdreams/scripts/env-run.mjs --web --root <prototype dir> -- npm run build`.

**Hooks wired here (only these four):** `block-secret-reads` (stops `.env`/key contents reaching
the conversation), the telemetry loggers (`log-mcp`, `log-dispatch`, `log-knowledge`), the
memory pair (`session-memory` at session start, `precompact-save` before compaction;
`/save-context` saves on demand), and the Art Studio wake (`studio-rewake`, async after a turn:
it waits for a studio chat message and wakes the session, never delays it). Nothing else runs on a
tool call or at turn end.
