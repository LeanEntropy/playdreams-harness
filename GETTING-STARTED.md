# Getting started

PlayDreams is a layer underneath your regular work with Claude Code: you keep working the way you
do, and Civi (game design), Jen (art) and Dani (growth) pick up the tasks that belong to them. This
page covers where the configuration lives, the workflow, and art production. Install steps and every
setting: [Setup](docs/setup.md). The full inventory: [What is included](docs/whats-included.md).

## 1. Configuration: where everything lives

| File | Tracked? | Purpose |
|---|---|---|
| **`.env`** / `.env.local` | gitignored | **The settings file.** Copy it from `.env.example` (every setting documented, all optional), or use the Keys page (`/playdreams-keys`). |
| `.playdreams/var/jen/art-ethos.md` | tracked | Optional per-project override of Jen's taste rubric. |
| `.playdreams/var/jen/art-direction.json` | tracked | The decided visual state (palette, style, asset mapping). |
| `.playdreams/var/state/scope-state.json` | gitignored | The **gate ledger**, the workflow's source of truth. Created by `/new-game`. |
| `.claude/settings.local.json` | gitignored | Only for the optional GDScript LSP (`GODOT_LSP_*`, `GODOT_EDITOR_PATH`). The harness runs fine without it. |

- **Publisher file (optional, for games heading to a commercial store release).** Keys shared by
  every game a studio ships (store accounts, Apple team, AI tokens) can live in one file, copied from
  `.env.publisher.example` and named per project with `PUBLISHER_ENV_FILE=<absolute path>`. It must
  sit outside every repo and outside your home directory; project values override it.
- **MCP servers do not read `.env` themselves.** Claude Code resolves `${VAR}` in `.mcp.json` from
  real OS environment variables only, so the harness launches its servers through
  `mcp-env-launch.mjs`, which passes them `.env` and the publisher file.

### Secret protection

Secrets live in `.env` and must never reach a commit or the chat.

1. **`.gitignore`** keeps `.env`, `.env.*` (except the `.example` templates) and `*.pem/*.key/*.p12/*.pfx`
   out of git.
2. **A Claude Code hook** (`block-secret-reads.mjs`) blocks the agent from reading `.env`, private
   keys and mobile signing material, and from sending a folder that holds a `.env` off this computer.
   A copy that stays here runs, with a note. Most plain mentions pass, but a command the hook can't
   fully check is refused. To run such a command yourself, use the `!` prefix. It stops accidents, not
   every possible way to read a file.
3. **gitleaks pre-commit** blocks any commit containing secrets. Enable it once per clone:
   ```bash
   git config core.hooksPath .githooks
   winget install Gitleaks.Gitleaks         # or scoop / brew
   ```
   The hook finds `gitleaks` on `PATH`, else `GITLEAKS_BIN`. If neither resolves, the commit is
   blocked.

### Toolchain preflight (Godot exports)

`node .playdreams/scripts/preflight.mjs` prints what this machine can build: the Godot binary and
version, GUT, export templates, Android SDK/JDK/keystore, bundletool and the iOS toolchain. For
builds you need:

- **Export templates** for your exact Godot build (Editor > *Manage Export Templates*), or
  `GODOT_EXPORT_TEMPLATES`.
- **The GUT addon** in the game project (`addons/gut/`) for the boot-smoke gate.
- **Android:** SDK/NDK/JDK and Godot's Android export templates. `android-doctor.mjs --fix` sets a
  machine up; `export-android.mjs` builds signed.
- **iOS:** real builds need macOS + Xcode (do them in CI); elsewhere the harness checks the export
  configuration only.

`export-smoke.mjs` builds only the targets your project declared that this machine can build.
Publishing: [Publishing](docs/publishing.md).

## 2. The workflow: stages and gates

Your Claude Code session is the **orchestrator**: it coordinates, and hands real work to the agents
and to fresh subagents.

```
/new-game ─▶ Discovery (Civi) ─▶ Visual direction (Jen) ════ GATE A (approve art direction)
          ─▶ GDD + features (Civi) ═══════════════════════ GATE B (approve the design)
          ─▶ /select-engine (godot|unity|web) ════════════ engine gate
          ─▶ Technical design ════════════════════════════ GATE C (ready to build)
          ─▶ /write-plan ─▶ /execute-plan per feature   ║  Visual track: Jen
             feature → runtime smoke → capture → verdict ║  generate / source / compose UI
          ─▶ /reconcile (keep the design docs in sync with what shipped)
```

- **Gates A / B / C stop and ask you.** Nothing auto-approves. On a "no", your objections go word
  for word to that gate's owner (A: Jen, B: Civi, C: the architect), and you are asked again.
- **The engine gate** comes before any technical design; a hook blocks it until the engine is chosen.
- **Templates first.** Before the first new game file, the harness checks the hosted catalog; for a
  proven genre it clones a complete starter game (`apply-template.mjs <id>`) instead of building
  from scratch.
- **Code review is opt-in.** A feature's routine proof is its tests plus the runtime check. The
  orchestrator proposes a review for risky work and waits for your yes. A review always runs in a
  fresh subagent, never weaker than the one that wrote the code.
- **A feature is done only when proven:** validation, a runtime smoke test and a screenshot are
  recorded before a production turn can mark it done.

**The prototype lane.** For original mechanics, `/new-game` can choose the lighter lane: a 1-2 page
brief approved in conversation (**no Gates A/B/C**), greybox art, then `/write-plan` and
`/execute-plan`. `/promote` writes the art direction, GDD and technical design from the working game
and moves it to production. Web projects start here and live under `prototypes/<id>/`.

**Existing game.** `/test-existing-game <path>` (read-only), `/install-to-existing-game <path>`,
then `/setup-game` in the project. The harness needs a current GDD; `/setup-game` helps you point at
one or build it with Civi. Steps: [Setup](docs/setup.md#2-existing-game-godot-or-unity).

### Start from a reference game

If you know the game you want to build (its name, developer, links and a gameplay video), run
`/start-from-reference`. It gathers evidence before any design work:

1. It tells you **what to film**: the one required clip (the core loop) and optional ones that each
   remove a guess (a loss, a limit hit, a level transition, power-ups, a screen tour). It asks for
   footage with no ads.
2. It cuts the video into spans, asks **you** which ones show the mechanic, and marks every design
   dimension as observed, researched, user-specified, defaulted, unsupported or unknown. Each
   unknown names the clip that would resolve it; an unknown that matters blocks the intake.
3. From there it is an ordinary production project (Gates A, B, engine gate, C), with every claim
   taken off footage cited, and a GDD that marks each mechanic `[observed]`, `[inferred]`,
   `[user-specified]` or `[unknown-unfilmed]`.

Godot only. Greybox art only: it extracts no assets. It is not legal advice: **commercial cloning
requires actual legal counsel.**

## 3. Art production (Jen)

Start the Art Studio with `/art-studio` (it also starts Jen's own session), or tell Claude "start the art studio". Guide: [Art Studio](docs/art-studio.md).

- **Art source is your choice, asked once:** the CC0 Assets Library, web CC0 (a URL Jen fetches and
  imports) or GenAI. GenAI is the default if you defer; the cost gate still applies.
- **Generate:** one interface over GPT Image (OpenAI, the default), Gemini (Nano Banana) and
  RunComfy (FLUX). Prompts are cleaned of filler and get your palette and a readability cue.
- **Transparency:** GPT Image outputs native alpha (sprites, characters, items and VFX transparent;
  icons and backgrounds opaque; override with `--background`). Other backends use a flat key colour
  and background removal.
- **Into the engine:** the right import settings per asset type, so generated art does not look
  broken.
- **Procedural surfaces:** seamless, seeded PBR sets (albedo / normal / ORM) baked on the CPU. Good
  for greybox-plus, not final hero surfaces.
- **Animation:** `video-to-frames-import` turns a video clip into a sprite-frame animation and wires
  playback in Godot or Unity.
- **Cost control:** every paid job is priced and logged; Jen asks before anything above your
  approval threshold, under a monthly cap. See [Costs and budget](docs/costs-and-budget.md).
- **UI and Figma:** UI is authored once as an engine-neutral design system and emitted to Godot,
  Unity (UGUI or UI Toolkit) or a web overlay. Figma exports and imports are full editable layers by
  default, never a flat image. See [Figma round trip](docs/figma-round-trip.md).
- **VFX / juice:** once the core loop works, Jen can plan which effects go on which game moments
  (`vfx-plan-generation`). An offer, never a gate.

**The Companion** is a local review site (`.playdreams/var/companion/`) where Jen, Civi and Dani
publish art versions, comparisons, decision rounds and playtests. You answer on the page (approve,
request changes, comment), and the agents read your replies.

## 4. Advisory layers and known limits

**Advisory, never a gate:**

- **Economy (Civi):** an `economy-model.json` from the genre knowledge base, checked by a solvency
  simulation and published for review. Round trip through Google Sheets is available.
- **Growth (Dani):** positioning, ASO hypotheses, a paid-channel plan and kill thresholds, turned into
  a verdict (`scalable`, `marginal`, `underwater`, `unmeasured`). It never blocks a build.

**Known limits:**

- **The web engine is young**, three.js (3D) more so than Phaser 4 (2D). It is prototype-lane-first.
- **Unity is bring-your-own-project.** It cannot be scaffolded headlessly, and the MCP needs a
  running editor.
- **Newer Godot versions postdate what models know.** The agents check newer APIs against the docs
  rather than assume older behaviour.
- **iOS release builds need macOS + Xcode.**
- **Signed is not shippable.** A store upload requires launch-and-render evidence from the packaged,
  signed build on a real device, plus your own on-device check for closed, open and production tracks.
