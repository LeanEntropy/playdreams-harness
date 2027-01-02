# How this workspace works (web track)

A web game workspace (Phaser 4 or three.js). **No gates, no ledger, no
lanes, no required reviews, no required plans.** Describe the game and build it.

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
  `_web-template-contract.md`. Library docs: the `context7` tools, when the project has them.
- **Design:** `/civi` (or a `civi` subagent) for ideas, scope and feel; `brainstorm` for ideation.
- **Art:** placeholders first (shapes, emoji). `/jen` only when you ask for real art — she asks the
  source once (asset-bank pack through the harness's own tools / web CC0 / GenAI, the fast
  low-quality gpt-image-2.5-flare path, inside your spend budget), no art-direction ceremony.
- **Hand-off to production:** `/promote` builds a rebuild pack for a Godot/Unity project.
- **Shareable link (on request):** `node .playdreams/scripts/web-release.mjs init --id <slug>` once, then
  `build --id <slug>`; the user uploads the folder it prints to any static host. No deploy command.
- **Second opinion (only when asked):** `$claude-review`. Claude reads one change; it needs
  the Claude Code program. Everything else works without it.
- **Android app (only when asked):** the `web-release` skill. The user uploads it to the store.

Keep each prototype self-contained: no import, `tsconfig`, Vite alias or `file:` dependency should
reach above `prototypes/<id>/`, and no harness file belongs inside it. (Plain guidance — nothing
enforces it; `node .playdreams/scripts/game-dir-doctor.mjs --prove --game prototypes/<id>` checks it.)

**Secrets:** never read `.env` or key files. The dev server, smoke and capture runners scrub
secrets from the browser build; for a hand-run build use
`node .playdreams/scripts/env-run.mjs --web --root <prototype dir> -- npm run build`.

**Checks that run here (only these):** secret files (`.env`, keys) are kept out of the conversation,
MCP calls and subagents are logged (telemetry), notes are kept (read at session start, saved before
compaction; `/save-context` saves on demand), and Civi and Jen get what this project taught them (their
project memory: at a prompt, a subagent's start and the end of a turn; it never blocks).
