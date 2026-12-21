# Glossary

**Short definitions for the words you will meet while building with PlayDreams.** Alphabetical.

- **Adopt vs dispatch.** Two ways to use an agent. *Adopt* (`/civi`, `/jen`, `/dani`) puts the agent in your own session for conversation and light work. *Dispatch* runs it in the background for a big job. `/orchestrator` returns you to the coordinator.
- **Art direction.** Jen's decided look: palette, style, UI rules, things to avoid. Stored in `.playdreams/var/jen/art-direction.json`. You approve it at Gate A.
- **Art Studio.** The local page where Jen generates and organises art, with chat. See `docs/art-studio.md`.
- **CC0 Assets Library.** A hosted library of 71,500+ CC0 assets (`pd-asset-bank`, tools `assets_*`). Needs your PD key.
- **Boot-smoke.** The runtime check for a Godot feature: it boots the real main scene and fails on any runtime error. The Unity and web versions are `unity-playmode-smoke` and `web-smoke`.
- **Brief (game brief).** Civi's one or two page starting document, `docs/game-brief.md`. In the prototype lane it is approved in conversation.
- **Civi.** The game designer agent. Owns the brief, the GDD, feature documents, the economy model and the design log.
- **Companion.** A browser page the harness builds so you can review art, compare options, playtest and send feedback to agents.
- **Dani.** The growth lead agent. Owns the store listing, store images, growth model and UA verdict.
- **Economy model.** Civi's model of currencies, sources and sinks, simulated for solvency. Stored as `economy-model.json`.
- **Engine gate.** The step where the engine (Godot, Unity or web) is resolved. It happens after Gate B and must be done before technical design. `/select-engine`.
- **Field knowledge.** Owner-approved, project-agnostic know-how that ships with the harness and is added to an agent's context when it matches your genre, engine and stage.
- **Gate A, B, C.** The three production-lane stops where the harness asks you and waits. **A** approves the art direction. **B** approves the GDD. **C** approves that design, plan and tech agree and are ready to build. You can say yes, no with reasons, or yes with notes.
- **GDK (game-design knowledge).** The hosted genre, design-guide and camera library, `gdk_*` tools. Inventory: `docs/game-design-knowledge.md`.
- **GDD.** The Game Design Document, `docs/GDD.md`. It holds systems and how they relate. Tuned numbers live in `docs/balancing.csv`.
- **Growth model.** Dani's positioning and UA plan, `growth-model.json`. Benchmarks carry a source and date.
- **Insights.** Notes about the harness itself (something broke, is missing or could be better). Logged with `harness-insights.mjs`. See `docs/memory.md`.
- **Jen.** The art director agent. Owns art direction, UI, generated art and the VFX plan.
- **Lanes.** *Production* (default): the full pipeline with Gates A, B and C. *Prototype*: for original mechanics, a short brief, greybox art and no gates. Play first, then `/promote` to production.
- **Lessons.** `lesson:` lines an agent writes when it learns something reusable. They are applied to that agent's local log automatically. Only the harness owner can admit one to the shared knowledge.
- **PD key.** Your PlayDreams key, `PLAYDREAMS_MCP_TOKEN=pdk_...`. Free: a 7-day trial starts by itself, and signing in with Google or GitHub keeps it. See `docs/sign-in-and-keys.md`.
- **Plan and execute.** The one build path: `/write-plan`, then `/execute-plan`. Tests first, a fresh implementer for each task.
- **Reconcile.** `/reconcile` compares the finished build with the design and flags what is missing or changed.
- **Scope ledger (scope-state).** `.playdreams/var/state/scope-state.json`. It records which gates are approved, the engine and the lane. `/game-status` prints it.
- **Stages.** 0 Intake, 1 Discovery (Civi), 1.5 Visual (Jen), 2 GDD (Civi), 3 Tech design (Tim), 3.5 Plans, 4 Implementation.
- **Templates.** Complete starter games in a hosted catalog (mahjong, match-3, bubble shooter and more). `match-template.mjs` finds one and `apply-template.mjs <id>` clones it. The harness checks templates before writing from scratch.
- **Tim.** The name for the architect role that writes `docs/technical-design.md`. It is a workflow persona, not a separate agent file.
- **VFX plan.** Jen's list of effects and juice, `vfx-plan.json`. Optional, never a gate.

## Takeaways

- **Three agents, three gates, two lanes.**
- **Adopt to talk, dispatch to build.**
- **Lessons stay local. Insights go to the maintainers, if telemetry is on.**
