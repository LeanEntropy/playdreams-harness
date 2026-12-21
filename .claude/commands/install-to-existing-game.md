---
description: Install the harness into an existing game project (safe, non-destructive). Run from the harness clone with the project path.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/pd-key.mjs" *), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/mcp-probe.mjs" *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name install-to-existing-game`

You are the orchestrator installing the harness into an existing game project (path in `$ARGUMENTS`).
Run `/test-existing-game $ARGUMENTS` first if you haven't reviewed the pre-flight.

1. Run: `node .playdreams/scripts/onboard.mjs $ARGUMENTS`
   - It re-runs the pre-flight and **refuses on an unsupported engine** (Unreal/unknown) — `--yes` does not
     override that. If the engine was mis-detected, re-run with the real one:
     `node .playdreams/scripts/onboard.mjs $ARGUMENTS --engine godot|unity|web`.
   - A game nested one or two levels down is found and recorded as `gameDir <sub>`. If it finds SEVERAL
     engine projects it stops, lists them and prints the command — ask the user which is the game, then
     re-run with `--game-dir <sub>`.
   - It also refuses a project that doesn't look like a game. Only if the user has explicitly confirmed
     they want to proceed anyway, re-run with `--yes`: `node .playdreams/scripts/onboard.mjs $ARGUMENTS --yes`.
   - It reuses the safe, non-destructive installer (preserves the project's CLAUDE.md / .mcp.json / config;
     **never touches game code, scenes, or assets**) and writes `.playdreams/var/state/onboarding-report.json` (and its `.md` twin) into the project.
2. Report what was installed (the script prints copied / preserved / removed counts).
3. Tell the user the final step — switch **into the project** and run the guided setup:
   ```bash
   cd $ARGUMENTS
   cd .playdreams/mcp-servers && npm install && cd ../..
   node .playdreams/scripts/tool-currency.mjs install
   claude
   /setup-game
   ```
4. Tell the user, in two lines: "PlayDreams services start on a free 7-day trial. Sign in any time with
   Google or GitHub: the Keys page or say 'sign me in'." and "Paid art generation stays off until you
   set a spend budget: Art Studio Settings, Budget fields." Don't ask for a GitHub username and don't run
   sign-in: the project works with no key.

Safety: only ADD harness files; never edit the game's code (EXTEND-not-replace). Deep detail:
`.playdreams/agent-extensions/_onboard-existing-game.md`.

$ARGUMENTS
