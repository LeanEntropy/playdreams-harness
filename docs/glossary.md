# Glossary

Short definitions for the words you will meet in PlayDreams. Alphabetical.

- **AAB.** The app file that Google Play takes. An APK is the kind you put on a phone yourself.
- **Adopt vs dispatch.** Two ways an agent works. *Adopt* (`/civi`, `/jen`, `/dani`) brings it into
  your session for conversation and light work. *Dispatch* runs it in the background for a big job.
  `/orchestrator` returns you to the coordinator.
- **Art direction.** Jen's decided look: palette, style, UI rules, things to avoid. Stored in
  `.playdreams/var/jen/art-direction.json`; you approve it at Gate A.
- **Art Studio.** The local page where Jen generates and organises art, with chat. Tell Claude
  "start the art studio". See [Art Studio](art-studio.md).
- **Boot-smoke.** The runtime check for a Godot feature: it boots the real main scene and fails on
  any runtime error. Unity and Web have `unity-playmode-smoke` and `web-smoke`.
- **Brief (game brief).** Civi's one or two page starting document, `docs/game-brief.md`. In the
  prototype lane it is approved in conversation.
- **Capacitor.** The tool that puts a web game inside a phone app.
- **CC0 Assets Library.** A hosted library of 71,500+ CC0 assets (`assets_*` tools). Needs your
  PlayDreams key.
- **Civi.** The game designer agent. Owns the brief, the GDD, feature documents, the economy model
  and the design log.
- **Companion.** A browser page the harness builds so you can review art, compare options, playtest
  and send feedback to agents.
- **Dani.** The growth lead agent. Owns the store listing, store images, growth model and UA verdict.
- **Economy model.** Civi's model of currencies, sources and sinks, simulated for solvency
  (`economy-model.json`).
- **Engine gate.** The step where the engine (Godot, Unity or Web) is chosen, after Gate B and before
  technical design. `/select-engine`.
- **Game look.** A tab in the 3D Character Studio with settings for your game's own effects, such as
  how wet a coat is. It appears when the project has a studio extension.
- **Gate A, B, C.** The three production-lane stops where the harness asks you and waits. **A**
  approves the art direction, **B** the GDD, **C** that design, plan and tech agree and are ready to
  build. Answer yes, no with reasons, or yes with notes.
- **GDK (game-design knowledge).** The hosted genre, design-guide and camera library (`gdk_*` tools).
  See [Game-design knowledge](game-design-knowledge.md).
- **GDD.** The Game Design Document, `docs/GDD.md`. It holds systems and how they relate; tuned
  numbers live in `docs/balancing.csv`.
- **Growth model.** Dani's positioning and UA plan (`growth-model.json`). Benchmarks carry a source
  and date.
- **Jen.** The art director agent. Owns art direction, UI, generated art and the VFX plan.
- **Lanes.** *Production* (default): the full pipeline with Gates A, B and C. *Prototype*: for
  original mechanics; a short brief, greybox art and no gates. Play first, then `/promote` to
  production.
- **Plan and execute.** The one build path: `/write-plan`, then `/execute-plan`. Tests first, a fresh
  implementer for each task.
- **PlayDreams key.** `PLAYDREAMS_MCP_TOKEN=pdk_...`. Free: a temporary key starts automatically,
  and signing in with Google or GitHub keeps it. See [Sign-in and keys](sign-in-and-keys.md).
- **Reconcile.** `/reconcile` compares the finished build with the design and flags what is missing
  or changed.
- **Scope ledger (scope-state).** `.playdreams/var/state/scope-state.json`: which gates are
  approved, the engine and the lane. `/game-status` prints it.
- **Stages.** 0 Intake, 1 Discovery (Civi), 1.5 Visual (Jen), 2 GDD (Civi), 3 Tech design (Tim), 3.5
  Plans, 4 Implementation.
- **Studio extension.** A small folder in your game that tells the studio which settings an effect has
  and how to preview it. See
  [3D Character Studio](art-studio-characters.md#game-look-and-studio-extensions).
- **Templates.** Complete starter games in a hosted catalog (mahjong, match-3, bubble shooter and
  more). The harness checks for one before writing a game from scratch: `match-template.mjs` finds
  it, `apply-template.mjs <id>` clones it.
- **Tim.** The architect role that writes `docs/technical-design.md`: a workflow persona, not a
  separate agent.
- **VFX plan.** Jen's list of effects and juice (`vfx-plan.json`). Optional, never a gate.
