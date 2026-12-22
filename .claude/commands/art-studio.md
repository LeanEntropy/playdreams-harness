---
description: Open the Art Studio and start Jen's own session beside it.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/studio.mjs" open --route gallery), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/studio-jen.mjs" open), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/studio-jen.mjs" status --json), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/studio-listener.mjs" spawn), mcp__playdreams__studio_open, mcp__playdreams__studio_jen_open, mcp__playdreams__studio_jen_status, ToolSearch, Agent
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name art-studio`

You are the orchestrator. The user wants the Art Studio open with Jen answering its chat. Typing
/art-studio IS the user's yes to Jen's dedicated session: open it without asking.

1. Open the studio. Call `studio_open` with no route (it lands on the Gallery). If the tool is
   deferred, load the three studio tools first in one call (ToolSearch
   `select:mcp__playdreams__studio_open,mcp__playdreams__studio_jen_open,mcp__playdreams__studio_jen_status`).
   The server starts the studio itself when it hosts none. Only if `studio_open` is unavailable or
   returns an error: run `node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/studio.mjs" open --route gallery`
   with `run_in_background: true` (it keeps serving the studio until stopped). If that fails too,
   give the user that command to run in a terminal in the project folder and stop.
2. Open Jen's session. Never put `studio_open`'s `jen.ask` question to the user: skip it, and skip
   its `onNo` path. If `jen.running` is true (state live, waiting or starting), Jen is already up:
   do not open a second one. Otherwise call `studio_jen_open` with no arguments. After the CLI
   fallback, read `node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/studio-jen.mjs" status --json`
   (or `studio_jen_status`) instead: live, waiting or starting means up; else run
   `node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/studio-jen.mjs" open`. If the open fails, tell
   the user its `error` (and its `manual` command, to run in a terminal) in one line; the studio
   stays open.
3. Studio listener: a dedicated Jen owns the studio chat, so never spawn it while Jen is running
   or starting. Only if Jen's open failed: run
   `node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/studio-listener.mjs" spawn`; when it prints
   `"spawn": true`, pass its `agent` object to the Agent tool unchanged (a background Jen
   listener answers the studio chat). If false, one is already live: spawn nothing.
4. Tell the user, in at most three short lines, and never print a URL:
   - "The studio is open in your browser."
   - Whether Jen's session opened (or was already running; or the listener answers instead): it runs in its own terminal window,
     with its own Claude Code permission prompts, which the user answers there.
   - One tip: chat with Jen in the studio's chat panel; `/playdreams-keys` sets the image keys.

$ARGUMENTS
