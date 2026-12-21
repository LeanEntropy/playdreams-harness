---
description: Start a new web game (Phaser or three.js) — the idea in a sentence, a template check, then build it. Optional; you can also just describe the game.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name new-game`

Start a new web game. This is the web track: no gates, no ledger, no lanes, no platform questions.
This command is optional — a user who just says "make me a game where…" gets the same result.

1. **Check the track.** Read `engine` in `.playdreams/config.json`. If it is not `web`, say so: this
   project is a Godot/Unity project and its own `/new-game` starts a game there. Don't switch engines
   unless the user asks (`/select-engine`).
2. **The idea.** Ask for the game in one or two sentences: a working title and the core mechanic. Pick
   the framework from it — **Phaser** for 2D, **three.js** for 3D — and ask only if it's unclear.
3. **Where the game lives.** Each game is a self-contained folder.
   - If `config.gameDirMode` is `subdir`, the project is already one web game in `config.gameDir`:
     build there.
   - Otherwise scaffold a prototype:
     `node .playdreams/scripts/prototype-registry.mjs new --id <slug> --name "<title>" --framework phaser|three`.
     It creates `prototypes/<slug>/` from the template and records the prototypes workspace if nothing
     was recorded yet. An existing workspace just gets one more prototype.
4. **Template check.** `node .playdreams/scripts/match-template.mjs --engine web "<title + core mechanic>"`.
   On a strong match, offer to build on it (`node .playdreams/scripts/apply-template.mjs <id>`); else
   build fresh. Nothing to stamp — the web track has no template gate.
5. **A short brief (offer, never force).** If the user wants one, adopt Civi (`/civi`) for a few lines
   in `docs/game-brief.md`: core mechanic, controls, win/lose, what's out of scope. Otherwise skip it.
6. **Build it now**, the web way (`.playdreams/engines/web/agent-extensions/_web-prototype-flow.md`):
   start the dev server with `node .playdreams/scripts/web-dev-server.mjs start --dir <abs game dir>`,
   give the user its URL (`… url --dir <abs game dir>`), and iterate on the playable with HMR.
   Placeholders first (shapes, emoji); `/jen` for real art when asked. Tell the user they can ask for
   a real-browser check (`web-smoke`) or a screenshot (`web-capture`) any time.

$ARGUMENTS
