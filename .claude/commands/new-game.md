---
description: Start a new game project (from scratch or from an existing GDD).
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/pd-key.mjs" *), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/mcp-probe.mjs" *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name new-game`

You are the orchestrator starting a new game. Ask the intake questions **one at a time**, each with
your recommended answer, and settle from the repo what you can before asking
(`.playdreams/agent-extensions/_questioning.md`). Do, in order:
1. Ask the user: build from scratch, import an existing GDD/brief, or rebuild from an **approved
   web-prototype promotion pack** (`--from-pack <abs path>` or conversational)? Capture a working
   title.
   - **A web game (Phaser/three.js)?** Not this command: web is its own track, with no lanes, ledger
     or gates. Run `node .playdreams/scripts/engine-switch.mjs web`, tell the user to restart Claude
     Code and then just describe the game, and stop here.
   - **Rebuild from a pack:** skip the lane-routing question below — a promoted prototype already
     proved its core loop, so lane is always `production`. Do the rebuild-pack intake (step 2) before
     continuing.
   - **From scratch / existing GDD:** ask ONE routing question: **is the core mechanic original (fun
     still to be found), or a proven-genre build/clone?** Original → `prototype` lane; proven →
     `production` lane (default; when unsure, production).
   - **If the answer is "build this specific shipped game" and the user has a name, a developer and a
     gameplay video** — that is the third intake route, not this one. Hand off to
     `/start-from-reference` (always the production lane; Unity and web builds end `done-unvalidated`): it turns the reference into a
     validated intake report — store identity, user-validated footage spans, and a capability matrix
     that makes every unknown blocking — before any design work starts. Don't reproduce that pass here.

   Either way, then ask the **target platforms** once: **web, mobile (Android/iOS), or both?** — the
   harness assumes none; record what the user chooses. **If Android or iOS is among them, ask the
   base target device next, one question per mobile platform:** *which phone must this game run
   well on?* (e.g. "Pixel 5", "Galaxy A51", "iPhone 13"). Capture BOTH the human name and the
   **device identifier a test matrix uses** — Firebase Test Lab calls a Pixel 5 `redfin`;
   `firebase test android models list` is the lookup, and the user's own answer is fine if they know
   it. A **web-only project is never asked** (`baseDeviceNeeded(state)` returns `[]`). Say why you
   are asking: Tier 3 requires a device-farm claim to list the physical models it ran on, and without
   a declared base device that list is compared against nothing — a complete, physical, traceable
   matrix that skipped the one phone the game targets reads exactly like one that covered it.
2. **Rebuild-pack intake** (only when rebuilding from a pack; otherwise skip to step 3):
   a. Read `<pack>/pack.json`. **REFUSE if `approved !== true`**: the pack is unfinished — tell the
      user to finish `/promote` in the prototypes workspace (its last step stamps the pack approved,
      `.playdreams/engines/web/agent-extensions/_web-promotion.md` Step 3). Do not proceed on it.
   b. Copy the whole pack directory into the new project's `docs/rebuild-pack/` (create `docs/` if
      it doesn't exist yet) — `brief.md`, `style-card.json`, `tuning.ts`, `state-samples.json`,
      `captures/`, `assets/`, `tests-reference/`, `mechanics-spec.md`, `acceptance-criteria.md`,
      `pack.json`.
   c. Seed — not finalize; Civi's discovery step (step 6 below) still runs and owns the final
      wording — `docs/game-brief.md` by combining `docs/rebuild-pack/brief.md` with a short summary
      of `docs/rebuild-pack/mechanics-spec.md`.
   d. Record the pack's target engine as the pre-decided answer for later: when the pipeline reaches
      the engine-gate step (after Gate B, the normal trigger), invoke `/select-engine <targetEngine>`
      directly instead of asking the user — the choice was made when the pack was approved. Note
      `resolveEngineGate()` itself still requires Gate B stamped first (`scope-state.mjs`), so the
      gate cannot formally flip any earlier even though the answer is already fixed.
   e. Note `docs/rebuild-pack/acceptance-criteria.md` as plan/test material for Stage 3.5
      (`/write-plan` per feature) — a plan task that covers a rebuilt mechanic should trace back to
      its matching criterion.
3. Initialize the gate ledger: run
   `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>m.saveState(m.initState({name:'<title>',mode:'<scratch|import|pack>',lane:'<prototype|production>'})))"`
   then stamp the chosen targets (subset of `web,android,ios,windows`; `windows` is Godot only):
   `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>m.saveState(m.setTargets(m.loadState(),['web'])))"`
   then, for **each mobile platform targeted**, the base target device from step 1:
   `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>m.saveState(m.setBaseDevice(m.loadState(),'android',{model:'redfin',label:'Pixel 5'})))"`
   Which platforms still owe one is answered in code, not by memory —
   `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>console.log(m.baseDeviceNeeded(m.loadState())))"`
   prints `[]` for a web-only project, and `setBaseDevice` refuses a platform the project does not target.
   Then ask the **genre** once (a question, never a gate) and record it as a game-design taxonomy id:
   `node .playdreams/scripts/scope-state.mjs set-genre <taxonomy-id>` (e.g. `casual/puzzle/match-3`;
   an unknown id exits 1 and prints the nearest ids — pick one with the user).
   Then **record the game directory — every engine, no exceptions.** The rule is SELF-CONTAINMENT:
   the game directory must be complete on its own, so that copying it alone to another location,
   with no harness present, still compiles and runs. Nothing it needs may live outside it, and no
   harness file may live inside it. The NAME is only a preference. Two shapes, and the project must
   say which:
   - **A single game:** `node .playdreams/scripts/game-dir.mjs --set Game` → `config.gameDir = "Game"`,
     `gameDirMode = "subdir"`. `Game/` is the **preferred** name for **Godot and Unity** (any other
     name only warns); a **web** game may use any name — `--set <name>`. The engine project
     (`project.godot` / `Assets/`+`ProjectSettings/` / the game's `package.json`) lands there, while
     `.playdreams/`, `docs/` and `screenshots/` stay at the repo root, outside it.
   - **A web PROTOTYPES workspace (many prototypes under `prototypes/<id>/`):**
     `node .playdreams/scripts/game-dir.mjs --set . --mode prototypes-workspace`. Each `prototypes/<id>/`
     is its own self-contained game — the directory names are fine as they are. (`prototype-registry.mjs
     new` also records this if it is still unset.)

   This is **not optional and not skippable** — a missing record is what once let `project.godot` land
   at the repo root, where the game sits on top of `.playdreams/` and cannot be separated from it at
   all; `gameDirMode` is what separates a deliberate choice from a never-set default. The runners
   resolve `config.gameDir` themselves, so this is the only place it's set. A PreToolUse gate
   (`game-containment-gate`) then blocks references that escape the game dir and harness files written
   into it. Existing-game onboarding records `.` + `repo-root` instead — a grandfathered shape that
   keeps working but is NOT portable; `game-dir-doctor.mjs --fix` is the migration out of it.
4. **Template-first scan (before any design or build).** Check whether an available code template (hosted catalog, filtered to the project's engine) already covers this game — run `node .playdreams/scripts/match-template.mjs "<title + core mechanic>"`. On a **strong match**, tell the user it exists and that building on it (clone + extend) is the default for a proven genre; on yes, run `node .playdreams/scripts/apply-template.mjs <id>` (downloads + verifies + extracts the template into the project + stamps `templateScan: matched`). If they prefer to build fresh despite a match, ask them to record `skipped-by-user` themselves: `! node .playdreams/scripts/scope-state-cli.mjs stamp-template-scan --status skipped-by-user --notes "<their reason>"` (a hook denies the agent's own stamp). If nothing matches (an original mechanic), stamp `none`:
   `node .playdreams/scripts/match-template.mjs "<title + core mechanic>" --record-none`. A PreToolUse gate blocks the first new game-code file (`.gd`/`.tscn` for Godot, `.cs`/`.unity` for Unity) until this is recorded — so do it now, not at first build.
5. If import: run the `gds-document-project` workflow on the provided doc (via the Skill tool) to extract structure first. (There is no "Tim" agent to dispatch -- "Tim" is only the display name of the GDS game-architect persona; you invoke the workflow directly.)
   Tell the user, in two lines: "PlayDreams services start on a free 7-day trial. Sign in any time with Google or GitHub: the Keys page or say 'sign me in'." and "Paid art generation stays off until you set a spend budget: Art Studio Settings, Budget fields." Don't ask for a GitHub username and don't run sign-in: a new project works with no key.
6. Set stage to `discovery` (run `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>m.saveState(m.setStage(m.loadState(),'discovery')))"`) and dispatch Civi (Task subagent_type=civi) to run discovery (pd-game-design-knowledge MCP -> `docs/game-brief.md`; **rebuild-pack case:** point Civi at `docs/rebuild-pack/` — brief.md, mechanics-spec.md — as primary source material instead of starting blank). **Prototype lane:** the brief is 1–2 pages (core mechanic, controls, feel targets, win/lose, scope NOT-list), approved conversationally; then resolve the engine (`/select-engine`; choices **godot** (default engine; version from your installed binary) · **unity** (6+); no Gate B needed in this lane), set stage `implementation`, and build the kernel via `/write-plan` → `/execute-plan`. At the first playable: log a milestone line, publish a Companion playtest round, keep working; `/promote` when play proves it. **Production lane (including rebuild-pack intakes):** the normal gate-driven pipeline in CLAUDE.md applies from here — Gates A/B/C, `/select-engine`, tech design, stories — the pack only pre-seeds material; it never skips a gate.
   **The GDD holds systems, not values:** when Civi writes the production GDD (`gds-gdd`), she also emits the base `docs/balancing.csv` seeded with the parameters the GDD names — the numbers live in the committed sheet, the GDD names the parameters and relationships. Gate B expects `docs/balancing.csv` to exist alongside `docs/GDD.md`; the `gdd-balancing-gate` enforces it at turn-end for a production GDD (the prototype lane is exempt — the sheet is backfilled at `/promote`).
7. Log the routing decision to the run-log (role=orchestrator, taskType=route).
Never advance a production-lane stage without checking `.playdreams/var/state/scope-state.json` first.
