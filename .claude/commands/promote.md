---
description: Promote a prototype to production — backfill art-direction/GDD/tech-design from the working game, then enter the full pipeline.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name promote`

You are the orchestrator promoting this prototype to production. Play has proven the kernel; now formalize what survived (Cerny: the macro doc is written at production start, describing what was discovered). In order:

0. **Determine which promotion flow applies.** If `.playdreams/config.json`'s `engine` is `"web"` (or
   the user names a specific web prototype id), this is a **rebuild** promotion — a brand-new
   Godot/Unity project rebuilds from a generated pack, not a same-project lane flip — because
   Phaser/three.js code cannot become Godot/Unity code by re-labeling a gate. Ask which prototype
   (`--id`) and target engine (`godot|unity`) if not already given, then follow
   `.playdreams/engines/web/agent-extensions/_web-promotion.md` end to end instead of steps 1-7
   below — that new-project rebuild is the default. **Always offer the alternative too: rebuild in
   THIS repo.** If the user picks it, switch the repo first with ONE step (commit their changes
   first; it refuses a dirty tree) — `node .playdreams/scripts/engine-switch.mjs <godot|unity>` installs the engine's
   harness files, removes the web-only stock ones (a file you changed is kept and named), restores
   the stock settings/CLAUDE.md (game region kept)/commands, recomposes `.mcp.json` and reprojects;
   show the user its report, tell them to restart Claude Code, then run `/new-game` with the pack.
   Otherwise (engine is `godot`/`unity`), continue with the same-project flow:

1. **Verify + gather.** `.playdreams/var/state/scope-state.json` must have `lane: "prototype"` (else STOP — nothing to promote). Summarize what exists: `docs/game-brief.md`, scenes/scripts on disk, play feedback (`node .playdreams/scripts/decision-companion.mjs --unread` + past replies), milestones. Run `node .playdreams/scripts/play-contract-check.mjs` (advisory, exit 0) and carry its findings into the GDD backfill: the brief's Proof line is the core loop's first acceptance check.
2. **Art direction backfill (→ Gate A).** Dispatch Jen to extract the de-facto visual direction from the existing game + propose fills for the gaps → present → **STOP, ask** → on yes stamp `A_artDirection`; Jen writes `.playdreams/var/jen/art-direction.json`.
3. **GDD backfill (→ Gate B).** In the main session, adopt Civi (`/civi`) and give her the brief + the code reality + play feedback to write `docs/GDD.md` + `docs/features/*.md` describing what play validated (extract via `gds-document-project`, shape via `gds-gdd`'s brownfield Create — same path as /setup-game). Both are main-session skills: never dispatch them, a hook denies them inside a subagent → present → **STOP, ask** → on yes stamp `B_gdd`. The GDD holds systems, not values: the GDD backfill also produces `docs/balancing.csv`, seeded from the tunable code constants `gds-document-project` extracted (`balancing-seed.mjs`) — the numbers live in the sheet, the GDD names the parameters. (Promoting an old prototype that predates this rule? It is grandfathered — seed the sheet if you want the values captured, but the gate will not force it.)
4. **Engine.** Already de-facto chosen; if `engineGate` is still `pending`, resolve it formally now (`resolveEngineGate`).
5. **Tech design (→ Gate C).** In the main session (main-session skills, never dispatched): `gds-game-architecture` over the EXISTING code → `docs/technical-design.md` → `gds-check-implementation-readiness` → **STOP, ask** → on yes stamp `C_readiness`.
6. **Plans.** `/write-plan` per feature from the new GDD for the remaining scope.
7. **Flip the lane + record.**
   `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>m.saveState(m.setLane(m.loadState(),'production')))"`
   then set stage `implementation`; log the milestone with `node .playdreams/scripts/milestones.mjs log --phase promoted` (the one writer of `.playdreams/var/tracking/milestones.jsonl`). From here the full production ceremony applies (review dispatches, MCP consultation, doc sync).

$ARGUMENTS
