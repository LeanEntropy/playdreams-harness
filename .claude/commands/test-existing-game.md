---
description: Analyze an existing game project for harness compatibility (engine, is-it-a-game, GDD) — read-only. Run from the harness clone with the project path.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name test-existing-game`

You are the orchestrator. The user wants to check whether an existing game project (path in `$ARGUMENTS`) can
take the harness. Run the **read-only** pre-flight and present it — write nothing to the target.

1. Run: `node .playdreams/scripts/onboard.mjs $ARGUMENTS --dry-run`
2. Present its report: engine + version and its version class (tested / untested-forward /
   below-floor), supported?, is-it-a-game, GDD found?, rough stage.
3. **If the engine is unsupported (Unreal / unknown):** state plainly the harness supports **Godot 4.6+** and
   **Unity 6+** only; don't recommend proceeding unless the user insists.
4. **If no GDD was found:** remind the user the harness **requires a current Game Design Document** (it is not
   a vibe-design framework) — step 3 (`/setup-game`) will help import or construct one.
5. If it looks good, point to the next step: **`/install-to-existing-game $ARGUMENTS`**.

This command never modifies the target. Deep detail: `.playdreams/agent-extensions/_onboard-existing-game.md`.

$ARGUMENTS
