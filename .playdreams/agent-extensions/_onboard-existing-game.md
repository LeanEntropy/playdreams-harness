# Onboarding the harness into an EXISTING game project (deep procedure)

The guided flow for adopting the harness over a user's existing Godot/Unity game. **Three commands**, run from
the fresh harness clone (steps 1–2) then in the project (step 3):

| Step | Command | Run from | Does |
|------|---------|----------|------|
| 1 | `/test-existing-game <path>` | harness clone | read-only analysis (engine, is-a-game, Unreal warning, GDD scan, stage) |
| 2 | `/install-to-existing-game <path>` | harness clone | safe, non-destructive install of the harness |
| 3 | `/setup-game` | the game project | agent-led setup (GDD gate, config, art ethos, → functional) |

Steps 1–2 are thin orchestrator wrappers over the `onboard.mjs` script (`--dry-run` = test; no flag = install).
Step 3 must run **in the project** because Civi/scope-state/Jen write project-relative files.

**Steps 1–2 exist only in the harness clone.** A game project does not list those two commands: an
install leaves them out, and an update removes untouched copies (an edited copy stays). A clone you
update with `/update-playdreams-harness` counts as a game project; to keep installing from it, update
it with `git pull`, or set `"commands": { "showAll": true }` in its `.playdreams/config.json`.

## Steps 1–2 — analyze + install (from the fresh harness clone)

```
# /test-existing-game <path>  →  node .playdreams/scripts/onboard.mjs <path> --dry-run   (analysis only)
# /install-to-existing-game <path>  →  node .playdreams/scripts/onboard.mjs <path>        (installs)
```

Pre-flight is **read-only**: locate the game (below), then `detectEngine` (markers: Godot `project.godot`; Unity
`ProjectSettings/ProjectVersion.txt` + `Assets/`; Unreal `*.uproject`) → `verifyIsGame` → `findGddCandidates`
→ a coarse stage. **Unsupported engine (Unreal/unknown) ⇒ refuse** (`--engine godot|unity|web` if
mis-detected; the installer needs an explicit engine). **"Not a game" ⇒ warn + refuse** unless `--yes`.
On proceed it reuses `install-into.mjs` (safe, non-destructive: SEED_IF_ABSENT preserves the project's
CLAUDE.md/.mcp.json/config; only the REMOVE_IF_PRESENT allowlist deletes), writes
`.playdreams/var/state/onboarding-report.json` + its `.md` twin beside it (never in `docs/`), and prints the
step-3 handoff (`/setup-game`; `/civi` on the web track).

**Where the game is — located, not assumed.** Target the **repo root** (where the harness should live).
`onboard.mjs` then locates the engine project: a marker at the root wins and is recorded as
`gameDir "."`, mode `repo-root`. Otherwise a **single** engine project one or two levels down (Godot
`project.godot`, Unity `ProjectSettings/ProjectVersion.txt`, web `package.json` declaring phaser/three;
`node_modules`, `.git`, dot dirs, harness dirs and worktrees are skipped) is recorded as
`gameDir <sub>`, mode `subdir`, and the pre-flight analyses that dir. **Several candidates are never
guessed between:** onboard lists them, prints the exact `--game-dir <sub>` command, and writes
nothing. Pass `--game-dir <sub>` to choose explicitly (install-into takes the same flag; the legacy
`--unity-dir` still works). The runners and the Unity emitters resolve `config.gameDir` themselves.

**Godot repo-root games: harness folders stay out of `res://`.** Godot skips dot dirs (`.playdreams/`,
`.claude/`) on its own; for the rest, `.gdignore` goes only in a folder the harness itself created and
that holds only harness files: `_bmad/` ships one, and the capture autoload seeds `screenshots/.gdignore`
when it creates `screenshots/`. Onboarding creates no `docs/` (its report lives in the state dir). A
`docs/` or `screenshots/` that already existed may hold the game's own resources and is never touched;
there is no migration for already-installed projects for the same reason (an earlier install's
`docs/onboarding-report.md` is left alone). Add the file by hand if that folder is harness-only.

**Placement is checked in code, not remembered.** `game-dir-doctor.mjs --json` reports
`placement.action`: `record` (no `gameDirMode`, as after a raw `install-into`), `offer-move` (a
repo-root game whose owner was never asked) or `none`. `adopt-brownfield` refuses while the mode is
unset, so `/setup-game` cannot adopt an unrecorded project. A kept root game is recorded with
`node .playdreams/scripts/game-dir.mjs --set . --mode repo-root --declined-move`, which writes
`placement.decision` to the committed config, re-reads it and exits non-zero if the write did not
stick; from then on the check answers `none` and the move is never offered again.

**Be straight with the user about what `repo-root` costs.** Installing the harness at the game's own
root puts `.playdreams/` INSIDE the game directory, so the game can no longer be copied out on its own
— it fails the self-containment rule by construction. This shape is **grandfathered**: the containment
gate never blocks it (the harness's root files are allowed; only escaping references and harness state
nested under a game folder block) and everything keeps working. But `game-dir-doctor.mjs` reports it `not-portable`,
correctly, and that report is honest rather than a false alarm. If the user wants portability, the
remedy is a one-time migration — `node .playdreams/scripts/game-dir-doctor.mjs --fix --to Game` moves
the game under `Game/` with `git mv`, verifies tracking survived, runs the moved entrypoint, and
re-proves the isolated copy. Offer it; never run it on someone's existing project without asking.

## Step 3 — `/setup-game` in the project (the orchestrator-led setup)

Run `cd <game-path> && claude`, then `/setup-game`. Steps (the command lists them; detail below):

### Stage assessment (advisory)
`get_project_index` (Godot) gives scripts/scenes/autoloads/signals; map to a label:
`conception` (no code) · `prototype` (<10 scripts) · `in-development` (10–50) · `polish` (50+). This is for
the user-facing brief and to set expectations — it does NOT relax the GDD gate.

### GDD hard-gate — decision tree
The harness is design-first; it **requires a current `docs/GDD.md`**. Never proceed to "functional" without it.

```
Scan for a GDD (docs/GDD.md, docs/game-brief.md, docs/game-design*.md, Docs/, GDD.md, .playdreams/gdds/, docs/features/)
├─ FOUND → run `gds-gdd` Validate → present findings
│         ├─ passes → propose stamping Gate B (user approves) → done
│         └─ weak   → offer `gds-gdd` Update to fix gaps → re-validate
└─ MISSING → tell the user plainly: the harness can't function without a current GDD. Offer:
   (a) "I have a design doc" → point to it → `gds-document-project` extracts structure → Civi shapes docs/GDD.md
   (b) "Build one with me"   → Civi runs `gds-gdd` Create (existing code/assets as discovery input + pd-game-design-knowledge MCP)
   (c) "Later"               → mark the project design-incomplete; STOP at not-yet-functional (re-run /setup-game after)
```
Gate B (`B_gdd`) is stamped **only** after a valid `docs/GDD.md` exists AND the user approves. Move/copy any
imported design into `docs/GDD.md` (the canonical path Civi reads/writes).

### Config checklist (param → file → mandatory? → how to get)
Check presence only — **never read or print secret values** (the block-secret-reads hook enforces this). For
each missing one, tell the user the file + how to obtain it.

| Param | File | Mandatory? | How to get it |
|-------|------|-----------|---------------|
| Godot binary (`GODOT_BIN`) | `.env` | **Godot: yes** if `godot` isn't on PATH | path to the Godot executable matching the project's declared version (4.6+) |
| Unity editor + the Unity MCP | via `/select-engine unity` (3-layer preflight) | **Unity: yes** | install Unity 6 + the Ivan Murzak MCP package (`com.ivanmurzak.unity.mcp`) |
| `UNITY_MCP_URL` / `UNITY_MCP_TOKEN` | `.env` | Unity, optional (hosted relay) | the relay URL+token, or run the local MCP server (no token) |
| `OPENAI_API_KEY` | `.env` | optional (character art gen) | platform.openai.com → API keys |
| `RUNCOMFY_TOKEN` | `.env` | optional (general art gen) | runcomfy.com dashboard |
| `FIGMA_PAT` | `.env` | optional (Figma UI sync) | Figma → Settings → personal access token (needs a paid Dev/Full seat) |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | `.env` | optional (art notifications) | @BotFather for the token; the chat id from the bot |
| `GODOT_LSP_*` (`MODE`/`HOST`/`PORT`) | `.claude/settings.local.json` | optional (Godot code intel) | the Godot editor's built-in LSP (default port 6005); harness runs fine without it |
| `GITLEAKS_BIN` | `.env` | optional (pre-commit secret scan) | install gitleaks; point at the binary |

Everything except the engine binary/MCP **degrades gracefully** if unset (art falls back to mockups/asset-bank).

**Publisher file (optional — only for games heading to a commercial store release; never suggest
it for a prototype, jam or non-store project).** A studio shipping several games can keep its shared keys (store
accounts, Apple team, AI/Figma/Telegram tokens) in ONE publisher file and declare it in each
project's `.env` as `PUBLISHER_ENV_FILE=<absolute path>`. It must live outside every repo and
outside the home directory (e.g. `C:\projects\<studio>\.env.publisher`, `/srv/<studio>/`,
`/opt/<studio>/`). Project values override it. Check where each key comes from, names only:
`node .playdreams/scripts/env-sync.mjs --explain`. Full rules: `_env-config.md`.

### Jen art ETHOS → Gate A (stamped WITH the user)
Adopt or dispatch **Jen** → she proposes the canonical `ART_ETHOS.md` (palette discipline, silhouette-at-scale,
constraint = identity). On the user's tweaks, Jen writes the resolved `.playdreams/var/jen/art-ethos.md` (per-project, takes
precedence). This is the art-direction touchpoint, so it is where **Gate A** is stamped — **on the user's
decision only** (Non-negotiable #1: gates STOP and ask; never auto-approve). Brownfield captures art
**retroactively** from the shipped game, so the honest stamp variants are `skipped-by-user` (art lock
deferred) or `approved-with-notes` (citing `art-ethos.md`) — never a plain `approved` without the user
affirming it:
```
node .playdreams/scripts/scope-state.mjs stamp-gate --gate A_artDirection --variant skipped-by-user --notes "<the user's words>"
```
Stamping Gate A here is what satisfies the code-enforced A-before-B precondition, so the GDD gate below can
stamp Gate B without throwing.

### scope-state (import posture)
Run:
```
node .playdreams/scripts/scope-state.mjs adopt-brownfield --engine <detected> --version <v> [--lane production|prototype]
```
Omit `--version` when detection has no exact version (`4.x`, `unknown`, `phaser`): an unparseable or
below-floor version is refused. `adopt-brownfield` initializes the ledger in **import** posture (`intake:"import"`) if absent and **resolves
the engine gate from the detected engine** — brownfield knows the engine as a *detected fact* before any
design, so `adoptBrownfield` skips the greenfield `B_gdd` precondition that `resolveEngineGate` enforces.
It **stamps no gate**: Gate A is driven at the ethos step above and Gate B at the GDD gate, both with the
user. Then set `stage` so the GDD gate is the immediate next step. Existing code means the project is
*functionally* mid-implementation, but design intent is captured **retroactively** — the GDD gate is still
mandatory before the harness drives new feature work. (Because the engine resolves here, brownfield never
reaches `/select-engine`; if it is run anyway, its `canSelectEngine` precheck passes on the import posture.)

### Present + guide
A brief: engine + version, is-a-game, stage, GDD status + chosen path, the config checklist (set / missing
+ how-to), ethos status, and the exact remaining steps to "functional." Then walk the user through them.

## Safety doctrine (must hold)
- The flow **only adds** harness files + creates `docs/GDD.md`, `.playdreams/var/state/`, `.env`, `.playdreams/var/jen/art-ethos.md`, config.
  It **never edits the game's code, scenes, or assets**. EXTEND-not-replace (CLAUDE.md "Working with code
  templates"): don't rewrite working systems, don't replace scenes with programmatic construction, don't
  delete polished features to "simplify."
- Pre-flight is read-only; nothing is written to the target until the engine is confirmed supported (or the
  user explicitly overrides). `--dry-run` previews the analysis + what would copy, writing nothing.
- `install-into` is non-destructive and idempotent (re-runnable). The user's existing CLAUDE.md / .mcp.json /
  config are preserved (seed-if-absent).
