# Setup

Install, first run, existing games, updating, settings and keys. The shortest path is in the root [`README.md`](../README.md#quick-start); this page has every step.

**Connect to the free PlayDreams service: it is recommended.** It gives the agents the game-design
knowledge base, the CC0 asset library and the hosted templates, and the harness does noticeably
better work with it. A free key starts by itself (a 7-day trial); sign in with Google or GitHub on
the website to keep it. Sign-in happens only on the website: nothing from your machine's GitHub or
SSH login is read or sent.

No registration is needed to start. If you choose not to connect, the core harness still works
locally, without the PlayDreams server: the agents, every gate, all engines, validation, the Art
Studio (with your own image keys) and the bundled template catalog. If you prefer not to connect,
see [Sign-in and keys](sign-in-and-keys.md#if-you-prefer-not-to-connect).

## 0. Prerequisites

| Need | For | Required |
|---|---|---|
| **Claude Code** (CLI) | The harness is a Claude Code project | Yes |
| **Node.js 18+** (CI runs 22) | Every harness tool (`.playdreams/scripts/*.mjs`) and the local MCP server | Yes |
| **Git** | Install/update fetch, per-project history, commits | Yes |
| **Godot 4.6+**, as `godot` on `PATH` or `GODOT_BIN` in `.env` | Validation, smoke tests, screenshots; web/mobile builds also need export templates that match your exact build (`GODOT_EXPORT_TEMPLATES`) | Godot projects |
| **Unity 6** + the Ivan Murzak Unity MCP (`com.ivanmurzak.unity.mcp`) + `unity-mcp-cli` | The Unity lane. `/select-engine unity` refuses until it is reachable (`.playdreams/engines/unity/VERSION.md`) | Unity projects |
| Nothing extra | Web (Phaser 4 / three.js): each prototype carries its own Vite + TypeScript + Biome + Playwright | Web projects |
| **Codex CLI** | Optional cross-provider review (`.playdreams/scripts/codex-review.mjs`) and Codex sessions | Optional |
| **Blender 4.2 LTS+** (`BLENDER_BIN`) | `blender-assets` skill: 3D model to sprites / props | Optional |
| **ffmpeg** | Video-to-frames / sprite clips and reference-video work | Optional |
| Android SDK + JDK; macOS + Xcode | Android / iOS export (`node .playdreams/scripts/preflight.mjs` shows what this box can build) | Optional |

## 1. New project

1. **Get the harness (required).** Clone it into a new folder. That folder becomes your game
   project.
   ```bash
   git clone https://github.com/LeanEntropy/playdreams-harness.git my-game
   cd my-game
   ```
   A clone is already a git repository. The harness keeps your game's history, and its own updates,
   in git.
2. **Sign in to PlayDreams (optional; free with Google or GitHub).** Your PlayDreams key unlocks
   game-design knowledge, the CC0 Assets Library and game templates. Claude's designer and artist use them on
   every game. The harness comes with a temporary 7-day key, so nothing is needed to start. Before it
   runs out, register your own personal key (still free) once per machine; every project reuses it:
   ```bash
   node .playdreams/scripts/pd-key.mjs connect
   ```
   It opens the website, where you choose Google or GitHub.
3. **Settings (optional).** Copy the settings file, then fill in only what you use (engine path,
   image-generation keys). See [Settings and keys](#settings-and-keys).
   ```bash
   cp .env.example .env
   ```
4. **Start Claude Code and begin (required).**
   ```
   claude
   /new-game
   ```
   `/new-game` asks the lane (production or prototype), the engine and the targets (`web`, `android`,
   `ios`, any subset), and starts the design with Civi. Change the engine later with
   `/select-engine`. Gates A/B/C stop and ask you. If Claude Code was already open in this folder,
   restart it first: it loads new commands and tools only when it starts.
5. **Helper tools from other developers (optional).** These "external tools" give Claude extra
   abilities when they are installed; nothing breaks without them:
   - context7: looks up current documentation for code libraries (every engine).
   - GoPeak: connects Claude to a running Godot editor (Godot). It is the default editor bridge;
     `editorBridge` in `.playdreams/config.json` picks another one or `"none"`.
   - Figma bridge: reads your Figma designs; needs a Figma token in `.env` (Godot, Unity).
   - Unity MCP CLI: sets up the Unity editor connection (Unity).

   Install or update them any time: `node .playdreams/scripts/tool-currency.mjs install`. Godot only:
   three extra code-search tools need one `cd .playdreams/mcp-servers && npm install`.
6. **Check the install:** [First 10 minutes](#first-10-minutes).

**Installing into another folder.** `node <harness>/.playdreams/scripts/install-into.mjs <folder>
--engine godot|unity|web` (`--engine` is required unless the project already declares one). It copies
the harness in, prints the trial line (it asks nothing and signs nothing in), installs the helper
tools, and then prints the next steps. Each step says whether it is required. `--no-trial` (old name
`--no-sign-in`; for CI) and `--no-tools` skip those two parts. If the folder
is not a git repository yet, run `git init` in it.

## 2. Existing game (Godot or Unity)

1. In the harness clone, run `claude`, then check the project first (read-only, writes nothing):
   ```
   /test-existing-game <path-to-your-game>
   ```
2. Install the harness into it. This is additive: it never edits game code, scenes or assets, and it
   refuses unsupported engines such as Unreal before touching anything. It also prints the
   PlayDreams trial line (sign-in is optional) and the next steps.
   ```
   /install-to-existing-game <path-to-your-game>
   ```
3. Switch into the project and run the guided setup. If the project is not a git repository yet,
   run `git init` first. The settings file is optional:
   ```bash
   cd <path-to-your-game>
   cp .env.example .env
   claude
   /setup-game
   ```
   `/setup-game` needs a current GDD. If there is none, it points at your design doc or builds one with
   Civi. The helper tools from step 5 above apply here too. Detail:
   `.playdreams/agent-extensions/_onboard-existing-game.md`.

## 3. Updating

In the project, inside Claude Code, run `/update-playdreams-harness`. It previews, updates, and
auto-resolves the `.harness-new` sidecars it can. Your customised files, `CLAUDE.md`, `.mcp.json` and
`.playdreams/config.json` are kept. It needs a clean git tree (or `--force`). Then **restart Claude
Code**: MCP and hook changes load only on start.

The summary names every file it resolved. A file that already holds upstream's change is "already
merged" (no sidecar), and `.env.example` files take new keys by themselves (never your `.env`). To
finish a sidecar by hand, merge it and delete the `.harness-new`; for one you merged before v1.193.3,
run `node .playdreams/scripts/resolve-sidecars.mjs --mark-resolved <path>` once. Persona edits go in
`.playdreams/var/<id>/persona.md`, which updates never overwrite.

## Settings and keys

**1. PlayDreams key (optional; free).** One key, `PLAYDREAMS_MCP_TOKEN=pdk_...`, unlocks
game-design knowledge, the CC0 Assets Library and game templates. The harness comes with a temporary
7-day key (1,500 calls, 300 a day), so you can start with no steps. To keep access after that, register
your own personal key, still free, by signing in with Google or GitHub:

```bash
node .playdreams/scripts/pd-key.mjs status
node .playdreams/scripts/pd-key.mjs connect
```

The key is per user, so it carries over to every project. With no key (`--no-trial`, or a trial
that ended) Claude cannot reach the game-design knowledge, the CC0 Assets Library or the templates, and the
service says so with the command that fixes it.

**2. `.env`** (copy of `.env.example`; gitignored; never commit it). Lookup order: `.env`, `.env.local`,
the main checkout's pair (git worktrees), the optional publisher file, then the OS environment. A blank
`KEY=` counts as unset. `node .playdreams/scripts/env-sync.mjs --explain` shows where each key comes
from (names only). No key is required: the PlayDreams trial or sign-in stores its key for you outside the
project, and any missing key disables only the feature that needs it.

| Key | Enables | Needed |
|---|---|---|
| `PLAYDREAMS_MCP_TOKEN` | Game-design knowledge, CC0 Assets Library, game templates. Prefer `pd-key.mjs connect`, which stores it per user | Optional (the temporary key or sign-in sets it) |
| `GODOT_BIN` | Godot path when `godot` is not on `PATH`; also how the project's engine version is derived | Godot, if not on PATH |
| `GODOT_EXPORT_TEMPLATES` | Web / Android / iOS exports | Exports |
| `BLENDER_BIN` | `blender-assets` (auto-discovered on PATH) | Optional |
| `OPENAI_API_KEY` | GPT Image models in Art Studio / Jen | Optional |
| `GEMINI_API_KEY` (alias `GOOGLE_API_KEY`) | Google Nano Banana image models | Optional |
| `RUNCOMFY_TOKEN` | RunComfy images and Wan 2.2 video (Jen's default art tool) | Optional |
| `RUNCOMFY_TOKEN_1`, `RUNCOMFY_TOKEN_2` | Spare RunComfy tokens, tried in order only when a token is refused before the job is accepted (401/403/402/429); never a double charge | Optional |
| `DASHSCOPE_API_KEY` (+ `DASHSCOPE_API_BASE`) | Wan 2.2 image-to-video via Alibaba Cloud Model Studio. With both it and RunComfy set, pick the provider in Art Studio Settings. The base host must match the key's region | Optional |
| `ELEVEN_LABS_KEY` | Generated sound effects, voice lines, music | Optional |
| `FIGMA_PAT` (+ `JEN_FIGMA_ENABLED`) | Figma round-trip (needs a paid Dev/Full seat). The Figma server is added to `.mcp.json` only when it is set | Optional |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (+ `JEN_TELEGRAM_ENABLED`) | Art-review pings | Optional |
| `JEN_DEFAULT_ART_TOOL`, `JEN_COMFYUI_URL` | Default art tool (`runcomfy` / `comfyui-local` / `openai`); local ComfyUI URL | Optional |
| `JEN_MONTHLY_BUDGET_USD`, `JEN_APPROVAL_ABOVE_USD` | Spend cap and per-image approval threshold (env can only tighten `costLedger`) | Optional |
| `UNITY_MCP_URL`, `UNITY_MCP_TOKEN` | Unity editor bridge | Unity projects |
| `ANDROID_SDK_ROOT`, `JAVA_HOME`, `GODOT_ANDROID_KEYSTORE_*` | Android build and signing (keep keystores outside the repo) | Android |
| `GOOGLE_PLAY_*`, `APPLE_ASC_*`, `IOS_DIST_P12_*` | Headless store upload (Tier 1); browser-assisted and manual bundle need none | Store release |
| `SLACK_BOT_TOKEN`, `SLACK_DELIVERY_CHANNEL` | Deliver builds to a Slack channel | Optional |
| `COMPANION_PORT`, `COMPANION_CLOUDFLARE_*` | Local review site port; optional phone access | Optional |
| `PLAY_*`, `ADMOB_*`, `GA4_SERVICE_ACCOUNT_JSON` | Metrics pull into Dani's growth observations | Optional |
| `PUBLISHER_ENV_FILE` | Absolute path to a shared studio-level env file, for several commercial games under one publisher account (`.env.publisher.example`). Prototypes need nothing | Optional |

Full list and comments: `.env.example`. Layers: `.playdreams/agent-extensions/_env-config.md`.

**3. The `playdreams` MCP server.** One local, zero-dependency server that gives Claude: `godot_*`
(engineering recipes, validation), `gdk_*` (game-design knowledge), `assets_*` (CC0 Assets Library),
`templates_*`, `studio_*` / `art_*` / `chat_*` (Art Studio and chat with Jen) and `pd_guide {task}`.
Tools are named `mcp__playdreams__<group>_<tool>`. The hosted groups are forwarded with a local
cache and need the key. Every fresh install (a clone, `/new-game`, `install-into.mjs`,
`/install-to-existing-game`) starts on it: the shipped `.playdreams/config.json` sets
`mcp.unified: true`. It is the only layout: a project installed before the unified server is moved
over by the one-time migration `/update-playdreams-harness` runs (no rollback to the `pd-*` servers).

- `.mcp.json` is **composed** by `node .playdreams/scripts/mcp-build.mjs` from `mcp-base.json` and the
  engine fragment. Never edit it by hand; `/select-engine` recomposes it.
- Add your own servers in `.playdreams/mcp-user.json` (`{ "mcpServers": { ... } }`). The harness never
  ships or edits it; it composes last and wins on a name clash.
- **Any MCP change needs a Claude Code restart.** Check connections with `/mcp` inside Claude Code; a
  server that failed to connect shows there with its error.

**4. Art Studio and chat** (since v1.191.0). Start Claude Code in the project (`claude`), then ask
Jen: *"open the art studio"*. The studio opens in your browser with chat docked on the right.
Type there to drive everything: filter the gallery, open an image, generate, build sprites. Jen
replies in the panel, and the chat header shows whether she is listening.

- Each studio tab talks to the session that opened it. **Send to another session** in the chat
  header moves a conversation.
- If the header says Jen is away, type anything in her terminal.
- `node .playdreams/scripts/studio.mjs open` opens the studio without a session, for browsing.
  Chat messages wait until a session starts.
- Optional live push: start with `node .playdreams/scripts/studio-launch.mjs` and set
  `"studio": { "channelPush": true }` in `.playdreams/config.json`. It uses a Claude Code dev
  flag, so it warns on every launch and asks once to approve the server.

The studio lives at `/art-studio/...`: Gallery, Images and Sprites. "Work on this" opens a thread
per image.

- **Budgets:** gear icon, Settings. Set a budget there first: with none, paid generation is refused
  (`BUDGET_NOT_SET`). Every model then defaults to a $3 monthly budget; edit it there. Agents
  cannot raise their own limits.
- **Approving spend:** paid generation waits for you. When an agent needs a raise it files a request.
  You approve it with the Approve button on its studio card, in Settings, or by typing
  `approve budget <id>` in chat. An agent never types it for you.
- Models without a key show "(no token)". Help: `.playdreams/agent-extensions/_art-studio.md`.

## First 10 minutes

Run in the project root; each prints a plain report.

```bash
node .playdreams/scripts/pd-key.mjs status              # key present, and from which source
node .playdreams/scripts/preflight.mjs                  # engine binary, export templates, key source, MCP; what this box can build
node .playdreams/scripts/mcp-env-doctor.mjs             # ${VAR}s the MCP client cannot resolve from .env
node .playdreams/scripts/projection-build.mjs --check   # generated .claude/ layer in sync (exit 0 = yes)
```

Then inside Claude Code: `/mcp` (the `playdreams` server shows
connected) and `/game-status` (the gate ledger panel). If a tool is missing, fix the key or
`.env`, **restart Claude Code**, and run `/mcp` again. Full onboarding, workflow and every setting:
[`GETTING-STARTED.md`](../GETTING-STARTED.md).

## What works without signing in

**What works without signing in:** the three agents, every workflow and gate, all three engines,
Godot engineering recipes and validation, the Art Studio with your own image-generation keys, and
template matching against the bundled catalog. **What needs a PlayDreams key (the temporary one or your own):**
game-design knowledge (genres, mechanics, design guides), the CC0 Assets Library (71,500+ assets)
and downloading templates from the hosted catalog. With no key these say so, with the sign-in
command, and everything else carries on.

## Telemetry

**Telemetry is on by default.** The harness sends usage data (which tools and workflows ran, not
your game) to the maintainer. You are told once, on screen, before anything is sent. Turn it off
with one line in your project's `.env`: `HARNESS_TELEMETRY=none`. Harness insights
(`PLAYDREAMS_REPORT_INSIGHTS`) and agent lessons (`PLAYDREAMS_SHARE_LESSONS`) have their own
independent switches, on by default and recommended on. Every field, the endpoint and retention:
[`TELEMETRY.md`](../TELEMETRY.md).

Art Studio extras: the studio also has a **3D tab** that views your models ([3D models](art-studio.md#3d-models)), and Jen can run in her own terminal with live chat ([dedicated Jen session](jen-studio-session.md)). Guide: [Art Studio](art-studio.md).
