# Getting Started — PlayDreams Harness

A game-development harness for **Claude Code**: tools, agents and workflows that help small teams
and solo creators build commercially intended games in Godot, Unity or the web, with art made and
managed in the Art Studio (Jen, the art director).

This page is the practical onboarding: what to install, how to start, where the config lives, the
workflow, and everything the harness ships with. `.playdreams/harness-doctrine.md` is the full
operating manual for the AI orchestrator; you rarely need to read it to *use* the harness.

Recent user-facing changes: see the repository's release notes.

---

## 1. Prerequisites — what to install

| | What | Why |
|---|---|---|
| **Required** | [Claude Code CLI](https://claude.com/claude-code) | The harness *is* a Claude Code project. |
| **Required** | **Node.js 18+** (CI runs 22) | Runs the harness tools (`.playdreams/scripts/*.mjs`) and the local MCP servers. Pure JS/WASM — no C++ toolchain. |
| **Required (Godot projects)** | **Godot 4.6 or newer** (the latest release is a good choice): on `PATH` as `godot`, or set `GODOT_BIN` | Self-screenshot verification, headless validation, optional GDScript LSP. The project's version is **derived from your binary**, not stored — an existing 4.6 project is never migrated underneath you. For web/HTML builds also install the **export templates matching your exact build**: Godot loads only the dir named after the running build (e.g. `4.8.stable`), so a 4.7.2 editor cannot use 4.7.1 templates. |
| **Required (Unity projects)** | **Unity 6** + the **Ivan Murzak Unity MCP** (`com.ivanmurzak.unity.mcp`) + `unity-mcp-cli` | The Unity engine MCP is a hard requirement, like the editor itself — `/select-engine unity` preflight-gates on it. Bring-your-own Unity 6 project; install per `.playdreams/engines/unity/VERSION.md`. |
| **Required (web projects)** | Nothing extra up front | Each prototype carries its own `node_modules` (Vite + TypeScript + Biome + Playwright). The harness itself stays zero-dependency. See `.playdreams/engines/web/VERSION.md`. |
| **Optional (Godot projects)** | `npm install` in `.playdreams/mcp-servers/` | Not needed to start the `playdreams` MCP server. It only enables the three Godot project-index tools (`godot_get_project_index`, `godot_get_dependency_graph`, `godot_get_signal_flow`). |
| **Optional (art generation)** | **RunComfy** *or* local **ComfyUI** *or* an **OpenAI** key *or* a **Gemini** key | Image generation. Pick what you use — see §3 and §6. |
| **Optional (UI screens)** | A **Figma** paid Dev/Full seat + a Personal Access Token | The Figma round-trip. Free seats are rate-limited to ~6 calls/month. |
| **Optional (notifications)** | A **Telegram** bot token + chat id | AFK art-review pings. Off by default. |
| **Optional (Android builds)** | Android SDK/NDK + JDK | `preflight.mjs` reports what this machine can actually build. |

---

## 2. Quick start

**Connect to the free PlayDreams service: it is recommended.** It gives the agents the game-design
knowledge base, the CC0 asset library and the hosted templates, and the harness does noticeably
better work with it. A free key starts by itself (a 7-day trial); sign in with Google or GitHub on
the website to keep it. Sign-in happens only on the website: nothing from your machine's GitHub or
SSH login is read or sent.

No registration is needed to start. If you choose not to connect, the core harness still works
locally, without the PlayDreams server: the agents, every gate, all engines, validation, the Art
Studio (with your own image keys) and the bundled template catalog. If you prefer not to connect,
see [Sign-in and keys](docs/sign-in-and-keys.md#if-you-prefer-not-to-connect).

Each step says what it is, why, and whether you must do it.

1. **Get the harness (required).** Clone it into a new folder; that folder is your game project. A
   clone is already a git repository, which the harness needs: it keeps your game's history, and its
   own updates, in git. To add the harness to a folder you already have instead, run
   `node <harness>/.playdreams/scripts/install-into.mjs <folder> --engine godot|unity|web`
   (`--engine` is required unless the project already declares one). If that folder is not a git
   repository yet, run `git init` in it.
2. **Sign in to PlayDreams (optional; free with Google or GitHub).** Your PlayDreams key unlocks
   game-design knowledge, the CC0 Assets Library and game templates. You can skip this: the first service
   call starts a free 7-day trial (1,500 calls, 300 a day) with no steps. To keep the key, sign in
   once per machine; every project reuses it:
   ```bash
   node .playdreams/scripts/pd-key.mjs connect
   ```
   It opens the website, where you choose Google or GitHub (or say "sign me in", or use the Keys
   page in Art Studio). Nothing from your machine's GitHub or SSH login is read or sent. The installer asks nothing and signs nothing in: it prints
   the trial line. `--no-trial` (old name `--no-sign-in`) turns the trial off (for CI).
3. **Settings (optional).** One settings file holds the engine path, secrets and art settings:
   ```bash
   cp .env.example .env        # then fill in only what you use
   ```
   Or skip the file and use the Keys page once Claude Code runs (`/playdreams-keys`): it groups
   every key, masks secrets and detects tool paths like Godot and Blender for you.
4. **Start Claude Code (required).** Run `claude` in the project folder. If it was already open
   there, restart it: Claude Code loads new commands, agents and tools only when it starts.
5. **Begin (required).** Inside Claude Code, type:
   ```
   /new-game        # begins the gated workflow and prompts you
   ```
6. **Helper tools from other developers (optional).** These "external tools" give Claude extra
   abilities when installed; nothing breaks without them. The installer installs the ones your engine
   uses:

   | Tool | What it does | Engine |
   |---|---|---|
   | context7 | Looks up current documentation for code libraries | All |
   | GoPeak | Connects Claude to a running Godot editor | Godot |
   | Figma bridge | Reads your Figma designs (needs a Figma token in `.env`) | Godot, Unity |
   | Unity MCP CLI | Sets up the Unity editor connection | Unity |

   Install or update them any time: `node .playdreams/scripts/tool-currency.mjs install`. Godot
   only: three extra code-search tools need one `cd .playdreams/mcp-servers && npm install`.

`/new-game` asks which **targets** the project ships to (`web`, `android`, `ios` — any subset; the
harness assumes none) and, when a mobile target is declared, which **base device** you are targeting.
Both land in the gate ledger, and the export and release gates read them.

### Start from a REFERENCE game

If you already know the game you want to build — you have its name, its developer, some links and a
gameplay video — use the third intake route. It runs an evidence pass *before* any design work:

```
/start-from-reference
```

It starts by telling you **what to film**: a capture brief derived from the game's genre — the one
required clip (the core loop) plus the optional ones that each remove a guess (a losing attempt, the
moment a limit is hit, a level transition, the power-ups, a screen tour). Supply what you have; a clip
you cannot film is never a refusal. It also asks you for footage with **no ads** in it, and records
that as your declaration rather than pretending to verify it.

Then it resolves the store identity (one lookup, identity only), cuts the video into candidate spans
and classifies each span's camera motion **on its own** (never one global model), asks **you** to
validate which spans show the mechanic, and writes a **capability matrix** marking every dimension
`observed / researched / user-specified / defaulted / unsupported / unknown` — **and every unknown
names the clip that would resolve it**, so the gap report is a shopping list rather than a complaint.
A dimension that matters and is unknown **blocks the intake**. From there it is an ordinary
production project: Gate A, Gate B, engine gate, technical design, Gate C.

The route continues past intake: an absence list before any code, measurement anchoring on every
claim taken off footage, art produced from isolated source regions, a verification runner, and a GDD
terminus that stamps `[observed]` / `[inferred]` / `[user-specified]` / `[unknown-unfilmed]`
provenance on every mechanics claim.

Godot only. Greybox art only — it extracts no assets. It makes no completeness claim, and it is not
legal advice: **commercial cloning requires actual legal counsel.**

### Onboard an EXISTING game project

To adopt the harness over a game you already have (Godot or Unity), use the guided onboarding rather
than copying by hand — it analyses the project, **refuses on an unsupported engine (e.g. Unreal)
before touching anything**, and never edits your game code. **Three commands:**

```bash
# 1+2 — in the freshly-cloned harness, run `claude`, then:
/test-existing-game <path-to-your-game>        # read-only: engine, is-it-a-game, GDD scan (writes nothing)
/install-to-existing-game <path-to-your-game>  # safely installs the harness into the project

# 3 — switch into the project for the guided setup:
cd <path-to-your-game>
git init                                       # only if it is not a git repository yet
claude
/setup-game                                    # GDD gate (required), config checklist, art ethos
```

The install prints the PlayDreams trial line (sign-in is optional, as in the Quick start) and the next steps.
The helper tools from Quick start step 6 apply here too.

The harness **requires a current Game Design Document** — it is not a vibe-design framework. If your
project has no GDD, `/setup-game` helps you point at an existing design doc or construct one with
Civi. Deep detail: `.playdreams/agent-extensions/_onboard-existing-game.md`.

### Verify the harness itself

```bash
npm test
```

That runs the whole suite. CI (`.github/workflows/ci.yml`) runs the same.

---

## 3. Configuration — where everything lives

| File | Tracked? | Purpose |
|---|---|---|
| **`.env`** / `.env.local` | gitignored | **The single config file** — copy from `.env.example` (every setting documented, all optional). Secrets, engine paths, Jen's settings, Companion, telemetry toggles. |
| `.playdreams/var/jen/art-ethos.md` | tracked | Per-project art doctrine (optional override of the canonical ETHOS — see §6). |
| `.playdreams/var/jen/art-direction.json` | tracked | The concrete visual state (palette, style, asset mapping). |
| `.playdreams/var/state/scope-state.json` | gitignored | The **gate ledger** — the workflow's source of truth. Auto-created by `/new-game`. |
| `.claude/settings.local.json` | gitignored | **Optional, LSP-only.** Everything per-machine lives in `.env`; this file is only for the optional GDScript **LSP attach** (`GODOT_LSP_*`), which Claude Code reads directly. Omit it if you don't use the LSP. |

### `.env` — the settings you are most likely to need

| Var | Needed for |
|---|---|
| `GODOT_BIN` | Path to the Godot executable if it isn't `godot` on `PATH`. Also how the harness derives the project's engine version. |
| `GODOT_EXPORT_TEMPLATES` | Export-templates dir, if not Godot's per-OS default. Needed to BUILD web/Android/iOS. |
| `ANDROID_SDK_ROOT`, `JAVA_HOME` | Android export builds. |
| `GODOT_ANDROID_KEYSTORE_*` | Debug/release signing. **Never committed** — the templates' `.gitignore` keeps keystores out. |
| `GOOGLE_PLAY_*`, `APPLE_ASC_*`, `APPLE_TEAM_ID` | Store deployment credentials. |
| `OPENAI_API_KEY` | GPT Image (default model `gpt-image-2.5-flare`). |
| `GEMINI_API_KEY` | The `google` art tool (Nano Banana: `gemini-3-pro-image` / `gemini-nano-banana-3` / `gemini-3.1-flash-image`). |
| `RUNCOMFY_TOKEN` | RunComfy cloud generation (Jen's default for general art). |
| `JEN_DEFAULT_ART_TOOL` | `runcomfy` (default) \| `comfyui-local` \| `openai` \| `google`. |
| `JEN_MONTHLY_BUDGET_USD`, `JEN_APPROVAL_ABOVE_USD` | Art-spend guardrails in USD (defaults `10` / `0.5`). |
| `JEN_FIGMA_ENABLED`, `JEN_TELEGRAM_ENABLED` | Turn Figma sync / Telegram on. |
| `FIGMA_PAT` | The Figma round-trip + the `framelink-figma` MCP. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional notifications. |
| `PLAYDREAMS_MCP_TOKEN` | **Optional.** Your one PlayDreams key (`pdk_...`) for game-design knowledge, the CC0 Assets Library and the code-template catalog. A free 7-day trial key is made on the first call and stored per user. Paste a key into `.env` — that is enough — or sign in free with Google or GitHub: `node .playdreams/scripts/pd-key.mjs connect`, then `pd-key.mjs status` (should say `ok`). Then reconnect the MCP servers (`/mcp`, or restart Claude Code). |
| `PLAYDREAMS_TEMPLATES_URL` | The code-template catalog — `match-template.mjs` / `apply-template.mjs`. |
| `UNITY_MCP_URL`, `UNITY_MCP_TOKEN` | Unity projects. |
| `COMPANION_PORT`, `COMPANION_CLOUDFLARE_*` | Companion server port; optional private publish to Cloudflare. |
| `HARNESS_TELEMETRY` | Telemetry defaults to on. Set it per project or machine-wide as an OS environment variable. `off` sends no usage rows. `none` also stops local telemetry logging. It does not affect insights or lessons. Unrecognised non-blank values act like `off`. See `TELEMETRY.md` for the field list. The central endpoint and key are built in. |
| `GITLEAKS_BIN` | gitleaks path for the pre-commit secret scan (`PATH` preferred). |

`.env.example` documents all 61 with their defaults. Everything degrades gracefully: with no keys
set, generation falls back to mockups + the CC0 Assets Library, and Figma/Telegram simply stay off.

**Publisher file (optional — only for games heading to a commercial store release; prototypes and
jams skip it).** Keys shared by every game a studio ships (store accounts, Apple
team, AI and design tokens) can live in one file, copied from `.env.publisher.example` and declared
per project with `PUBLISHER_ENV_FILE=<absolute path>` in `.env`. It must sit outside every repo and
outside your home directory (`C:\projects\<studio>\`, `/srv/<studio>/`, `/opt/<studio>/`); project
values override it. `node .playdreams/scripts/env-sync.mjs --explain` shows each key's source,
names only. Rules, CI secrets and migration: `.playdreams/agent-extensions/_env-config.md`.

> **MCP servers do not read `.env`.** A `${VAR}` placeholder in `.mcp.json` is resolved by Claude
> Code from **real OS environment variables** only. Stdio servers are shimmed through
> `mcp-env-launch.mjs` so they see `.env` and the publisher file; the local `playdreams` server
> resolves the key itself.

**GDScript LSP** is the one setting not in `.env` (Claude Code reads it directly): the optional
`GODOT_LSP_*` + `GODOT_EDITOR_PATH` live in `.claude/settings.local.json`. LSP is never a gate — the
harness runs fine without it (project index + the write-time GDScript hook).

### Toolchain preflight (Godot exports)

`node .playdreams/scripts/preflight.mjs` prints what this machine can build — a capability matrix
(Godot binary + version, GUT addon, export templates and their resolved dir, Android SDK/JDK/keystore,
bundletool, iOS toolchain) and the **buildable targets** here. For builds you need:

- **Export templates** for your exact Godot build (Editor → *Manage Export Templates*), or
  `GODOT_EXPORT_TEMPLATES`.
- **GUT addon** in the game project (`addons/gut/`) for the boot-smoke gate — it isn't shipped.
- **Android:** SDK/NDK/JDK + Godot's Android export templates. Headless signed builds via
  `export-android.mjs` (it self-discovers JDK/SDK/keystore); set a box up with `android-doctor.mjs --fix`.
- **iOS:** real builds need macOS + Xcode (do them in CI); elsewhere the harness validates iOS export
  *config* only.

`export-smoke.mjs` builds only the targets your project declared **and** that this box can build; the
rest are skipped with a logged reason.

### Secret protection (3 layers)

Secrets live in `.env` (gitignored) and must never reach a committed file or the chat transcript.

1. **`.gitignore`** — `.env`, `.env.*` (except `.env.example` and the `.env.*.example` templates), and `*.pem/*.key/*.p12/*.pfx` are
   never committed.
2. **PreToolUse hook** — `.playdreams/hooks/block-secret-reads.mjs` blocks the agent from reading
   `.env`, private keys, and mobile signing material (`.p8`, `.jks`/`.keystore`,
   `service-account*.json`) via Read/Edit/Grep/Bash/PowerShell. A mention is not a read — a command
   only blocks when it pairs a secret path with a read verb. If *you* need such a command, run it
   yourself with the `!` prefix.
3. **gitleaks pre-commit** — `.githooks/pre-commit` scans staged changes and blocks any commit
   containing secrets. **Enable once per clone:**

   ```bash
   git config core.hooksPath .githooks      # activate the committed git hooks
   winget install Gitleaks.Gitleaks         # the scanner (scoop/brew also work)
   ```

   The hook resolves `gitleaks` from `PATH`, falling back to `GITLEAKS_BIN` — handy on Windows, where
   winget's PATH change needs a new login. If neither resolves, the commit is blocked (fail-closed).

---

## 4. The workflow — stages & gates

The root Claude Code session is the **orchestrator**. It coordinates: it reads and stamps the gate
ledger before every dispatch, and hands real work to isolated subagents.

```
/new-game ─▶ Discovery (Civi) ─▶ Visual direction (Jen) ════ GATE A (approve art direction)
          ─▶ GDD + features (Civi) ═══════════════════════ GATE B (approve the design)
          ─▶ /select-engine (godot|unity|web) ════════════ engine gate (hook-enforced)
          ─▶ Technical design (GDS architecture workflow) ══ GATE C (implementation readiness)
          ─▶ /write-plan ─▶ /execute-plan per feature   ║  Visual track: Jen
             feature → runtime smoke → capture → verdict ║  generate / source / compose UI
          ─▶ /reconcile (keep design docs in sync with what actually shipped)
```

- **Gates A / B / C stop and ask you.** Nothing auto-approves. On a "no", your objections go verbatim
  into one revision dispatch to that gate's owner (A: Jen, B: Civi, C: the architect), and you are
  asked again. After a third "no" it stops and asks how to proceed.
- **The engine gate** is forced before any technical-design work — a `PreToolUse` hook physically
  blocks premature architecture writes.
- **The template-scan gate** blocks the first new `.gd`/`.tscn` until `match-template.mjs` has run.
  For a proven genre, cloning a complete starter game from the hosted catalog
  (`apply-template.mjs <id>`, sha-verified) is the default — not building from scratch.
- **Code review is opt-in.** The routine proof of a feature is its tests plus the runtime gate. The
  orchestrator *proposes* a review for risky work and waits for your yes; it never dispatches one
  unsolicited. When you approve, implementation and review are two separate fresh dispatches (the
  implementer never reviews its own code), and a `PreToolUse` gate blocks a reviewer weaker than the
  author.
- **Turn-end gates.** A production turn that marks a feature done must have recorded validate +
  runtime smoke + a capture; the generated `.claude/` layer must be in sync with the canonical
  sources. Both are non-trapping — they skip the prototype lane, docs-only turns, and mid-feature
  states.

### The prototype lane

For original mechanics, `/new-game` can route to the lighter lane: a 1–2 page brief with
conversational approval (**no Gates A/B/C**), greybox art, build the kernel via `/write-plan` →
`/execute-plan`, then playtest rounds published to the Companion. `/promote` backfills art direction,
GDD and technical design from the working game and flips it to production. The runtime gates still
apply — the game must always run.

Web-engine projects are prototype-lane-first and live **many-per-workspace** under `prototypes/<id>/`,
managed by `prototype-registry.mjs`.

### Commands

`/new-game` · `/start-from-reference` · `/test-existing-game` · `/install-to-existing-game` ·
`/setup-game` · `/select-engine` · `/upgrade-engine` · `/promote` · `/reconcile` · `/game-status` ·
`/civi` · `/jen` · `/dani` · `/orchestrator` · `/learn` · `/read-video` · `/save-context` ·
`/save-context-with-prompt` · `/update-playdreams-harness` · `/migrate-claude-md` · `/eject-harness` ·
`/playdreams-keys`.

Skills are invocable the same way — `/brainstorm`, `/write-plan`, `/execute-plan`, `/validate`,
`/boot-smoke`, `/capture-screenshot`, and the rest.

`/select-engine` recomposes `.mcp.json` for the chosen engine — **restart Claude Code after**.
`/game-status` prints the full one-screen panel (lane, stage, gates, engine, feature, inbox, next action).
`/playdreams-keys` opens Art Studio on the Keys page, where you set your API keys and tool paths (grouped, secrets masked, paths detected for you). It works with no
PD key and no setup. Without a session: `node .playdreams/scripts/studio.mjs open --route keys`.

---

## 5. What's included in the harness

**Agents** (`.claude/agents/`, generated from `.playdreams/personas/`):

| Agent | Role |
|---|---|
| **Civi** | Game designer — GDD, features, pillars, scope, narrative, the economy model. |
| **Jen** | Art director — art direction, UI, visual review, generation, the VFX plan. |
| **Dani** | Growth lead — store listing text and images, positioning, the growth model and UA verdict. |

Each is **dual-use**: adopt (`/civi`, `/jen`, `/dani`) for conversation + light work, or dispatch as
an isolated subagent for heavy work. Civi and Jen also carry **read-only** engine-MCP access, so a
design or art decision can be checked for feasibility without a dispatch.

Implementation / review / architecture are **not agents** — implementation and review run as fresh
isolated dispatches (`/write-plan` → `/execute-plan`); architecture is the `gds-game-architecture` skill.

> "Tim" is **not** an agent — it's the display name of the vendored GDS game-architect persona.

**MCP servers** (`.mcp.json`, composed per engine by `mcp-build.mjs`):

| Server | Mode | Purpose |
|---|---|---|
| `playdreams` | **local** (one zero-dependency node server) | Tools `mcp__playdreams__<group>_<tool>`: `godot_*` *(Godot only, runs locally)* blueprints, recipes, GDScript validation, build-error diagnosis, project index; `gdk_*` game-design knowledge, `assets_*` CC0 Assets Library (71,500+ assets), `templates_*` code-template catalog — these three are hosted, forwarded with a local cache and your PlayDreams key; plus `studio_*` / `art_*` / `chat_*` (Art Studio). |
| `context7` | cloud | Current Godot / Phaser / library docs. |
| `framelink-figma` | cloud, only when `FIGMA_PAT` is set | Read Figma designs. |
| `gopeak` | optional *(Godot only)* | Live editor bridge. Never a gate; reads `GODOT_BIN` from `.env`. |
| `unity` | *(Unity only)* | The user-installed Ivan Murzak Unity MCP. |

The web engine has **no engine MCP** — docs come from `context7`, runtime from Playwright loaded out
of the prototype's own `node_modules`.

> Edit `.playdreams/mcp-base.json` or `engines/<engine>/mcp.json` — **never `.mcp.json` directly**.
> `/select-engine` recomposes it; MCP changes need a Claude Code restart.

**Skills:** 54 total — 38 engine-agnostic under `.playdreams/skills/` plus 16 engine skills (Godot 7,
Unity 4, Web 5). They cover design (`gds-gdd`, `gds-create-narrative`, `gds-investigate`), UI
(`ui-concept-generation`, the three per-engine UI generators, `figma-ui-compose`, `ui-mockup-edit`,
`ui-template-consolidate`), verification (`validate`/`boot-smoke`/`capture-screenshot` and their
Unity and web analogs, `perf-gate`), the reference lane (six skills), art (`art-investigate`,
`vfx-plan-generation`, `video-to-frames-import`), economy, growth, and store publishing.

**Harness tools** (`.playdreams/scripts/`, zero-dep Node ESM, unit-tested — about 1,400 modules not counting
tests; the agent-invocable CLIs are indexed in `.playdreams/agent-extensions/scripts-index.md`). The ones worth
knowing by name:

- **Workflow:** `scope-state.mjs` (gate ledger) · `model-router.mjs` (per-task model tier + the
  reviewer floor) · `game-dir.mjs` · `projection-build.mjs` (builds `.claude/` from the canonical
  layer) · `mcp-build.mjs`.
- **Verification:** `run-smoke.mjs` · `run-capture.mjs` · `run-perf.mjs` · `run-web-smoke.mjs` ·
  `run-web-capture.mjs` · `verify-feature.mjs` · `arch-lint.mjs` · `preflight.mjs`.
- **Templates:** `match-template.mjs` · `apply-template.mjs`.
- **Release:** `export-smoke.mjs` · `export-android.mjs` · `verify-manifest.mjs` ·
  `audit-package.mjs` · `local-launch-smoke.mjs` · `store-deploy.mjs` · `marketing-shots.mjs`.
- **Companion:** `decision-companion.mjs` · `companion-page.mjs` + `companion-blocks.mjs` ·
  `render-companion-site.mjs` · `companion-serve.mjs` · `companion-publish.mjs`.
- **Telemetry & learning:** `telemetry.mjs` · `telemetry-report.mjs` · `harness-insights.mjs` ·
  `model-report.mjs` · `run-log.mjs`.
- **Economy & growth:** `economy-compose.mjs` · `economy-review.mjs` · `solvency-sim.mjs` ·
  `growth-validate.mjs` · `growth-review.mjs`.
- **Maintenance:** `install-into.mjs` · `update-harness.mjs` · `harness-status.mjs` ·
  `smoke-import.mjs` · `eject.mjs` · `opus-compat-migrate.mjs`.

**Engine-agnostic UI** (`.playdreams/ui-schemas/` + `.playdreams/engine-maps/`): UI is authored as a
semantic design system (`tokens` + reusable `templates` + per-screen `instances`); `ui-resolve.mjs`
compiles it to a `ui-spec`, and a deterministic emitter turns that into a Godot `.tscn`, Unity
UGUI **or** UI Toolkit, or a web DOM overlay. Jen proposes consolidating popups into shared templates
once a project has a few screens (`ui-template-consolidate`); review engine-agnostically in Figma
(`figma-ui-compose`) or HTML (`ui-mockup-edit`).

> **Figma is full editable layers by default, both directions.** A flattened PNG per screen is a
> failure, not an export — rasterize only when you explicitly ask for it.

**Also bundled:** the three engine modules (`.playdreams/engines/{godot,unity,web}/` — coding
standards, version pins, per-engine skills and MCP fragment), the vendored read-only **BMAD GDS**
workflows (`_bmad/`), the **economy knowledge base** (`.playdreams/economy-kb/`, from which the genre
presets are generated), live **store specs** for Play and Apple, and the **procedural surface
catalog** (`.playdreams/art-surfaces/`).

**Complete starter games are not bundled** — they are served from a hosted catalog:
`node .playdreams/scripts/match-template.mjs "<core mechanic>"` finds a match,
`apply-template.mjs <id>` clones it in (sha-verified, cached). `.playdreams/code-templates/` keeps
only shared helpers.

> **Canonical → projection:** edit sources under `.playdreams/{skills,personas,contexts}/` and
> `.playdreams/engines/`, then run `node .playdreams/scripts/projection-build.mjs` to regenerate
> `.claude/`. Never hand-edit `.claude/{skills,contexts,agents}` (they carry `<!-- GENERATED -->`
> markers and a hook blocks it). `.claude/settings.json` and `.claude/commands/` are hand-authored.

---

## 6. Art production (Jen)

Jen is a first-class art director with a real toolchain, driven by the `JEN_*` settings in `.env`.

**Art source is your choice, asked once.** Before sourcing any art — placeholder or production — Jen
asks which source to use: **asset-bank** (the CC0 Assets Library), **web CC0** (a URL or category page, fetched
and imported by `jen-fetch-web.mjs`), or **GenAI**. The answer is recorded in
`.playdreams/var/jen/art-source.json`. GenAI is the default if you defer; the cost gate still applies.

- **Generate** — `jen-generate.mjs`: one interface over **RunComfy** (cloud, Jen's default), **local
  ComfyUI**, **GPT Image** (OpenAI, default model `gpt-image-2.5-flare`), and **Gemini**
  (Nano Banana). Prompts are automatically "de-sloppified" — strips "8K/masterpiece/artist-name"
  noise, injects your palette and a 64px-readability cue.
- **Transparency** — GPT Image outputs **native alpha**, and the asset type picks the default:
  sprite/character/item/vfx are transparent, icon/background and anything unspecified are opaque.
  Override with `--background transparent|opaque`. Native output is auto-cropped of dead margins
  (large transparent borders crash Godot's PNG importer). Backends without native alpha (Gemini,
  FLUX, local ComfyUI) and art the harness didn't generate use the flat key colour + `jen-remove-bg.mjs`.
- **Land it in the engine** — `jen-import-presets.mjs` writes the correct `.import` sidecar per asset
  type (pixel vs. smooth, sRGB vs. linear, web-safe compression) so generated art doesn't look broken.
- **Procedural surfaces** — `jen-bake-surfaces.mjs` bakes seamless, seeded, CPU-only PBR sets
  (albedo / normal / ORM) from the data-only catalog in `.playdreams/art-surfaces/`, validated by
  `surface-validate.mjs`. Honest ceiling: **greybox-plus** — no parallax occlusion, no stochastic
  de-tiling. It is a production *method*, not a fourth art source.
- **Animation** — the `video-to-frames-import` skill turns a supplied video clip into a registered
  sprite-frame animation and wires playback in Godot or Unity.
- **Cost control** — every paid generation is logged to `.playdreams/var/jen/cost-ledger.jsonl`; Jen
  must ask before any action above `JEN_APPROVAL_ABOVE_USD`, under a `JEN_MONTHLY_BUDGET_USD` cap
  (`node .playdreams/scripts/cost-ledger.mjs --report`).
- **UI from Figma** — `figma-screen-sync` reads a real (possibly hand-edited) Figma frame and exports
  a Godot `.tscn`; `figma-ui-compose` pushes a screen to Figma as editable layers and pulls the edits
  back. Unity export exists too (`figma/figma-export-unity.mjs`, UGUI and UI Toolkit).
- **VFX / juice** — once the core loop works, `vfx-plan-generation` plans which effects go on which
  game moments at what intensity into `vfx-plan.json`, reviewed like an art gate. An offer, never a
  gate.
- **Doctrine** — `ART_ETHOS.md` is the canonical taste rubric. On the first art touchpoint Jen
  proposes it and, if you tweak it, writes the result to `.playdreams/var/jen/art-ethos.md` for that
  project (override wins over canonical).
- **Notifications & memory** — optional `notify.mjs` (Telegram) and automatic taste memory (a Companion
  `approve` on an image is recorded against its asset key and steers the next generation of it).

**The Companion** — a visual, bi-directional human↔AI site at `.playdreams/var/companion/`
(git-tracked history). Jen, Civi and Dani publish block-based pages (art versions, before/after
compares, galleries, decision rounds, playtest rounds, review sessions) against one owned stylesheet;
you respond *through* the page (approve / request-changes / comment) via the local
`companion-serve.mjs`, and the replies land where the agents read them. It also gives you review
management (archive / delete, a Recent strip, the embedded **Latest Build**) and surfaces, as
always-current read-only pages, each agent's core contract files and a Game Design section (the live
GDD + every feature doc). Optional private publishing to Cloudflare via `companion-publish.mjs`.
See `.playdreams/agent-extensions/_companion.md`.

---

## 7. Advisory layers, and what is not finished

**Advisory — an offer, never a gate:**

- **Economy** (Civi) — `economy-model-generation` authors `economy-model.json` from the genre KB;
  `economy-review.mjs` validates it, runs a solvency simulation (optionally Monte-Carlo), and
  publishes a Companion page. Round-trip through Google Sheets is available (main session only).
- **Growth** (Dani) — `growth-model-generation` authors positioning, ASO hypotheses, paid-channel
  plan and kill thresholds; `growth-review.mjs` turns LTV → CPI → ROAS into a verdict
  (`scalable | marginal | underwater | unmeasured`). It never blocks a build.

**Known limits:**

- **three.js (web 3D) is young.** Phaser 4 is the proven 2D path; the `threejs-vite` template ships
  but is not burned in. The web lane overall is prototype-lane-first and young — expect to burn in on the
  first prototypes before hardening any gate.
- **Unity is bring-your-own-project.** It cannot be scaffolded headlessly, and the MCP bridges a
  *running* editor.
- **Godot 4.7 and 4.8 postdate model knowledge** (models know ~4.5 with partial 4.6). Verify every
  4.7+ API against the docs rather than assuming it behaves as in 4.6.
- **iOS release builds need macOS + Xcode.** Elsewhere the harness validates export config only.
- **Signed is not shippable.** A mobile store upload is fail-closed on launch-and-render evidence
  from the packaged, signed artifact on a real GPU device — plus a human on-device check for
  closed/open/production tracks. There is no tool-driven path around it.
