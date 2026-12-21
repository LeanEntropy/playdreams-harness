---
description: Guided setup of the harness over THIS game project — analysis, GDD gate, config, art ethos — without breaking the game. Run in the project after /install-to-existing-game.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/pd-key.mjs" *), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/mcp-probe.mjs" *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name setup-game`

You are the orchestrator running the guided setup over this **existing** game project (step 3 of onboarding).
`/install-to-existing-game` already placed the harness files and wrote `.playdreams/var/state/onboarding-report.json`. Read the
deep procedure `.playdreams/agent-extensions/_onboard-existing-game.md` and follow it. The analysis
answers the facts; put each remaining decision to the user one at a time with your recommended
answer (`.playdreams/agent-extensions/_questioning.md`). In order:

0. **Placement check** — run `node .playdreams/scripts/game-dir-doctor.mjs --json` and act on `placement.action`:
   `none` → go on. `record` → record it now: a detected nested game with
   `node .playdreams/scripts/game-dir.mjs --set <sub> --mode subdir`; a root game, ask as for `offer-move`.
   `offer-move` → ask once: "Move your game into `Game/` so the game and the harness stay separate?" — yes:
   `node .playdreams/scripts/game-dir-doctor.mjs --fix --to Game`; no:
   `node .playdreams/scripts/game-dir.mjs --set . --mode repo-root --declined-move` (never asked again).
   Step 6 refuses while the placement is unrecorded.
1. **Read the pre-flight report** `.playdreams/var/state/onboarding-report.json` (engine, is-a-game, GDD candidates, stage).
   If it's absent (someone ran a raw `install-into` instead), run the analysis inline:
   `node .playdreams/scripts/engine-detect.mjs .` + scan for a GDD + `get_project_index`.
2. **Deepen the analysis** — `get_project_index` (Godot) / project scan (Unity) for the real stage; read the
   project's CLAUDE.md + `docs/**` to learn what's already documented.
3. **GDD HARD-GATE** — the harness **requires a current GDD** ("not a vibe-design framework"). Locate it; if
   found, run `gds-gdd` **Validate** and present findings. If missing/weak, present the user three paths and
   say plainly the harness can't become fully functional without it: (a) point to a design doc →
   `gds-document-project` extracts → **Civi** shapes `docs/GDD.md`; (b) **Civi** constructs one via `gds-gdd`
   **Create** + the `pd-game-design-knowledge` MCP (use the existing code/assets as discovery input); (c) defer
   (stay clearly "design-incomplete, not yet functional"). **Do NOT stamp Gate B** until a valid `docs/GDD.md`
   exists AND the user approves. **The GDD holds systems, not values:** when Civi writes it she also emits
   `docs/balancing.csv`, seeded from the tunable constants `gds-document-project` extracted — the numbers
   live in the sheet, the GDD names the parameters. (An existing game already has a balancing sheet under
   another name? Point at it via `balancingSheet` in `.playdreams/config.json` — the gate accepts any sheet;
   it never forces a rename or a migration on a grandfathered project.)
4. **Config** — check presence (never print secret values; the block-secret-reads hook is on) of each param in
   `.env` + `.claude/settings.local.json`. For every **missing** one, name the **file** and **how to get it**
   (see the procedure's checklist). State which are mandatory-to-run (the engine binary / Unity MCP) vs optional.
   Tell the user, in two lines: "PlayDreams services start on a free 7-day trial. Sign in any time with Google or GitHub: the Keys page or say 'sign me in'." and "Paid art generation stays off until you set a spend budget: Art Studio Settings, Budget fields." Don't ask for a GitHub username and don't run sign-in: the project works with no key.
5. **Jen ETHOS → Gate A (with the user).** Adopt/dispatch **Jen** to propose the canonical `ART_ETHOS.md`;
   on the user's tweaks, write the resolved `.playdreams/var/jen/art-ethos.md`. This is the art-direction
   touchpoint, so it is where **Gate A** is stamped — **only on the user's decision**, never automatically.
   Brownfield captures art retroactively from the shipped game, so the honest variants are
   `skipped-by-user` (art lock deferred) or `approved-with-notes` (citing `art-ethos.md`); do NOT stamp a
   plain `approved` without the user affirming it:
   `node .playdreams/scripts/scope-state.mjs stamp-gate --gate A_artDirection --variant skipped-by-user --notes "<the user's words>"`.
   Gate A satisfies the A-before-B precondition so the GDD gate (§3) can stamp Gate B.
6. **scope-state** — run `node .playdreams/scripts/scope-state.mjs adopt-brownfield --engine <detected> [--version <v>] [--lane <lane>]`;
   omit `--version` unless detection gave a concrete version (`4.6`, `6`) — never `4.x`, `phaser`, `three`, `unknown`.
   It initializes the ledger in **import** posture if absent and **resolves the engine gate from the
   detected engine** (the engine is a known fact for an existing game — no B_gdd precondition), then set
   `stage` so the GDD gate is the immediate next step. `adopt-brownfield` stamps **no gate**: Gate A is
   driven in §5 and Gate B in §3, both with the user. (Because the engine resolves here, brownfield never
   needs `/select-engine`.) Then record the **genre** (a question, never a gate): propose the closest
   game-design taxonomy id from the analysis, confirm it with the user, and run
   `node .playdreams/scripts/scope-state.mjs set-genre <taxonomy-id>` (e.g. `casual/puzzle/match-3`;
   an unknown id exits 1 and prints the nearest ids).
7. **Present the setup brief in exactly this format** (then guide the user through the remaining steps):

   ```
   ## Setup brief
   - Engine: <engine> <version> (<detected|user-confirmed>)
   - Placement: <gameDir>/ (<subdir|repo-root>) — recorded [V] · scan <ok|n findings> · proof <pass|pending: what to check|fail>
   - Is a game: <yes|no> — <one-line evidence>
   - Stage: <detected stage>
   - GDD: <found at <path> | missing> → path: <a-extract|b-civi-builds|c-defer>
   - Config: [V] <param> ... | [X] <param> — file: <where> — get it: <how>
   - Art ethos: <proposed|approved → .playdreams/var/jen/art-ethos.md>
   - To functional: <numbered remaining steps>
   ```

**Safety (non-negotiable):** only ADD harness files + create design/config docs; **NEVER edit the game's
code, scenes, or assets** (EXTEND-not-replace, per CLAUDE.md). Stay read-only until the user confirms each gate.

$ARGUMENTS
