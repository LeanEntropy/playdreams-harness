---
description: One-screen project status — lane, stage, gates, engine, feature, inbox, next action. Read-only.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name game-status`

You are the orchestrator. Produce the status screen — read-only: change nothing, dispatch nothing.

1. `node .playdreams/scripts/scope-state.mjs --status` — the ledger panel (project, lane, stage, gates with dates/notes, engine, economy verdict, feature, next action; a feature the user closed without proof reads `done, not verified` with their reason: keep that label), then `offers:` — every pending advisory offer (env, ui, vfx, economy, growth, playable, lessons, knowledge, reconcile, measure) as its full line, the ones the SessionStart banner collapses into `[offers] N pending (…)`.
2. `node .playdreams/scripts/gdk-cache.mjs discovery` — one line: whether discovery used pd-game-design-knowledge (and which catalogue version).
3. `node .playdreams/scripts/decision-companion.mjs --unread-banner` — companion inbox (silent at 0).
4. `node .playdreams/scripts/migrations/gds-stories.mjs --check` — one line naming any unfinished legacy GDS story and its bridge plan (silent when none).
5. Milestones, if `.playdreams/var/tracking/milestones.jsonl` exists: append the last line's phase + date.
6. `node .playdreams/scripts/harness-status.mjs` — installed harness version, and any harness modules this project has customized (the update preserved them, so they are running older code than the version number suggests). Silent about preservation when there is none.
7. Economy (advisory): the panel's `economy:` line carries the last solvency verdict (`economy: not modeled` until Civi runs `economy-model-generation`); if a model exists but the verdict looks stale after economy tuning, note that `node .playdreams/scripts/economy-review.mjs` refreshes it.

Present ONE compact block (tool output verbatim, no commentary). If something contradicts the ledger (e.g. a sprint exists but stage is not implementation), flag it in one closing line.

$ARGUMENTS
