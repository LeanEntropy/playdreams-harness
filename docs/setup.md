# Setup

Every install step, setting and first check. The short version is the
[README quick start](../README.md#quick-start).

**Connect to the PlayDreams service (recommended):** it makes the harness much better. No
registration is needed to start; a temporary free key starts automatically, and signing in with
Google or GitHub keeps it. Details, and how to work without the PlayDreams server:
[Sign-in and keys](sign-in-and-keys.md).

## 0. Prerequisites

| Need | For | Required |
|---|---|---|
| **Codex 0.179.0** or newer (CLI) | The harness runs in it. An older one gets a warning. Install or update it: `npm install -g @openai/codex@latest` | Yes |
| **Node.js 18+** (CI runs 22) | Every harness tool and the local MCP server | Yes |
| **Git** | Install, updates, your game's history | Yes |
| **Godot 4.6+** (newer versions accepted, labelled untested until verified), as `godot` on `PATH` or `GODOT_BIN` in `.env` | Validation, smoke tests, screenshots. Web/mobile builds also need export templates matching your exact build | Godot projects |
| **Unity 6+** with the Ivan Murzak Unity MCP (`com.ivanmurzak.unity.mcp`) and `unity-mcp-cli` | The Unity lane; `$select-engine unity` refuses until it is reachable | Unity projects |
| Nothing extra | Web (Phaser 4 for 2D, three.js for 3D): each prototype carries its own tooling. An Android app of the game needs Node 24, Java 21 and the Android SDK ([Publishing](publishing.md#what-you-need-for-android)) | Web projects |
| **Blender 4.2 LTS+** (`BLENDER_BIN`) | 3D models to sprites and props | Optional |
| **ffmpeg** | Video to frames, sprite clips, reference video | Optional |
| Android SDK + JDK; macOS + Xcode | Android / iOS export | Optional |

Engine detail: [Engine setup](engine-setup.md).

## 1. New project

1. **Get the harness.** Clone it beside your games, once:
   ```bash
   git clone --single-branch --branch codex-release https://github.com/LeanEntropy/playdreams-harness.git playdreams-codex
   ```
2. **Make the project** with your engine (`godot`, `unity` or `web`). Only that engine's files go in:
   ```bash
   git init my-game
   node playdreams-codex/.playdreams/scripts/install-into.mjs my-game --engine web
   cd my-game
   ```
3. **Settings (optional).** Copy the settings file and fill in only what you use
   ([Settings](#settings)), or set keys later on the Keys page (`$playdreams-keys`):
   ```bash
   cp .env.example .env
   ```
4. **Start Codex:** type `codex`. Choose **Trust and continue**, then **Trust all and continue** for
   the hooks. The hooks are the harness's checks: without this step they do not run. The agent tells
   you at the start whether they are active.
5. **Begin:** type `$new-game`. It asks the lane (production or prototype), the engine and the targets
   (`web`, `android`, `ios`, `windows`, any subset), then starts the design with Civi. If Codex was
   already open in the folder, restart it first: it loads new skills and tools only at start.
6. **Check the install:** [First 10 minutes](#first-10-minutes).

Your own rules go into `AGENTS.md`, below the harness's part.

**Helper tools** from other developers give Codex extra abilities. Nothing breaks without them, and
Codex sees one only after you add it ([Recommended add-ons](recommended-mcps.md)):

- context7: current documentation for code libraries (every engine).
- GoPeak: connects Codex to a running Godot editor.
- Unity MCP CLI: sets up the Unity editor connection.

Install or update them with `node .playdreams/scripts/tool-currency.mjs install`. Godot only: three
extra code-search tools need `cd .playdreams/mcp-servers && npm install` once.

**Installer options:** `--engine` is required unless the project declares one. `--no-trial` and
`--no-tools` skip the trial key and the tools.

## 2. Existing game (Godot or Unity)

1. Get the harness ([New project](#1-new-project), step 1), then check your game. This only reads:
   ```bash
   node playdreams-codex/.playdreams/scripts/onboard.mjs <path-to-your-game> --dry-run
   ```
2. Install the harness into it. It is additive: it never edits game code, scenes or assets, and it
   refuses unsupported engines (such as Unreal) before touching anything:
   ```bash
   node playdreams-codex/.playdreams/scripts/onboard.mjs <path-to-your-game>
   ```
3. Open Codex in the project (`git init` first if needed), accept the folder and the hooks as above, and
   type `$setup-game`:
   ```bash
   cd <path-to-your-game>
   codex
   ```
   `$setup-game` needs a current GDD. If there is none, it points at your design doc or builds one
   with Civi.

## How it behaves in Codex

| | |
|---|---|
| **Questions** | Codex runs commands in a sandbox without network. It asks you before `npm install` and before a harness update |
| **Checks** | They run only after you accept the hooks, also when files are changed by a patch. A web project has its own short list |
| **Not checked** | Text typed into a program that is already running. "Only this helper may write this file" is advice |
| **Approvals** | Typed words approve nothing. Approve spending on the Studio card, and a budget in the Studio or your own terminal. To let a build go on although a password or key is inside it, type the line it shows in your own terminal. Approve a store upload in your own terminal too: `node .playdreams/scripts/store-deploy.mjs approve --manifest <id>` |
| **Studio** | `$art-studio` opens it. Your Codex session answers as Jen when you write to it. A message in the Studio does not wake it |
| **Long chats** | Before Codex shortens a chat, the state of the project and the agent's own handoff note are saved, but no summary of the talk |
| **Models** | Every agent uses the model of your session |
| **Subagents** | They are Codex's standard child agents. The checks ask for the feature's name and count the fix rounds. They cannot keep a subagent inside its own files: Codex does not say which task it was started for |
| **Done** | A feature is closed only with fresh proof: the command refuses, and the end of a turn looks again. To close without proof, type the line in your own terminal |
| **Your words as rules** | Codex keeps no record of what you typed, so a rule you give there is saved as second-hand, not as a direct quote |
| **Second opinion** | `$claude-review` (optional): after your yes, Claude reads one change. It cannot write or run anything. It needs the Claude Code program, signed in, and uses your Claude plan |
| **KPI page** | `$kpi-dashboard` gives you the file to open. It publishes no page |
| **Figma** | The harness does not set up the Figma server. Its own Figma tools work with your token |

## 3. Updating

Run `$update-playdreams-harness` in Codex, then restart Codex. The update needs the network and
writes to folders that Codex protects, so Codex asks you first. Your customised files are
kept. Detail: [Updating and removing](updating-and-removing.md).

## Settings

All settings live in `.env` (a copy of `.env.example`; gitignored; never commit it), or on the Keys
page (`$playdreams-keys`). Every key is optional: a missing one turns off only the feature that needs
it. Lookup order: `.env`, `.env.local`, the main checkout's pair (git worktrees; for a
game in a subfolder of its repo: the same subfolder's pair, then the top one), the optional publisher
file, then the OS environment. A blank `KEY=` counts as unset.
`node .playdreams/scripts/env-sync.mjs --explain` shows where each key comes from (names only).

| Key | Enables |
|---|---|
| `PLAYDREAMS_MCP_TOKEN` | Your PlayDreams key. Set for you by the trial or by sign-in ([Sign-in and keys](sign-in-and-keys.md)) |
| `GODOT_BIN` | Godot path when `godot` is not on `PATH`; also how the project's engine version is found, and needed as a full path for [Character Studio pictures](art-studio-characters.md#game-look-and-studio-extensions) |
| `GODOT_EXPORT_TEMPLATES` | Web / Android / iOS / Windows exports |
| `BLENDER_BIN` | 3D models to sprites (found on `PATH` otherwise) |
| `OPENAI_API_KEY` | GPT Image models (the default image backend) |
| `GEMINI_API_KEY` (alias `GOOGLE_API_KEY`) | Google Nano Banana image models and Gemini Omni video |
| `RUNCOMFY_TOKEN` (spares `RUNCOMFY_TOKEN_1`, `_2`) | RunComfy images (FLUX, or `gpt-image-2` while RunComfy keeps it) and Wan 2.2 video. A spare is tried only when a token is refused before the job is accepted, so never a double charge |
| `DASHSCOPE_API_KEY` (+ `DASHSCOPE_API_BASE`) | Wan 2.2 image-to-video via Alibaba Cloud Model Studio; the base host must match the key's region |
| `ELEVEN_LABS_KEY` | Sound effects, voice lines, music |
| `FIGMA_PAT` (+ `JEN_FIGMA_ENABLED`) | Figma round trip (needs a paid Dev/Full seat) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (+ `JEN_TELEGRAM_ENABLED`) | Art-review pings |
| `JEN_DEFAULT_ART_TOOL`, `JEN_COMFYUI_URL` | Default image backend: `openai` (default), `google` or `runcomfy`; local ComfyUI URL (not usable for generation yet) |
| `JEN_MONTHLY_BUDGET_USD`, `JEN_APPROVAL_ABOVE_USD` | Spend cap and per-image approval threshold ([Costs and budget](costs-and-budget.md)) |
| `UNITY_MCP_URL`, `UNITY_MCP_TOKEN` | Unity editor bridge |
| `ANDROID_SDK_ROOT`, `JAVA_HOME`, `GODOT_ANDROID_KEYSTORE_*` | Android build and signing (keep keystores outside the repo) |
| `GOOGLE_PLAY_*`, `APPLE_ASC_*`, `IOS_DIST_P12_*` | Headless store upload ([Publishing](publishing.md)) |
| `SLACK_BOT_TOKEN`, `SLACK_DELIVERY_CHANNEL` | Deliver builds to a Slack channel |
| `COMPANION_PORT`, `COMPANION_CLOUDFLARE_*` | Local review site port; optional phone access |
| `PLAY_*`, `ADMOB_*`, `GA4_SERVICE_ACCOUNT_JSON` | Metrics for Dani's growth observations |
| `PUBLISHER_ENV_FILE` | Absolute path to a shared studio-level env file, for several commercial games under one publisher account (`.env.publisher.example`) |

Full list with comments: `.env.example`.

### The `playdreams` MCP server

One local, zero-dependency server. Its tools are named `mcp__playdreams__<group>_<tool>`: `godot_*`
(engineering recipes, validation), `gdk_*` (game-design knowledge), `assets_*` (CC0 Assets Library),
`templates_*`, `studio_*` / `art_*` / `chat_*` (Art Studio and chat with Jen) and `pd_guide`. The
hosted groups are forwarded with a local cache and need your PlayDreams key.

- `node .playdreams/scripts/mcp-build.mjs` writes the server's entry into `.codex/config.toml`. Codex
  reads that file only in a folder you trusted.
- Add your own servers in the same file, each in its own `[mcp_servers.<name>]` table
  ([Recommended add-ons](recommended-mcps.md)). The harness changes only its own entries.
- **Any MCP change needs a Codex restart.** `/mcp` in Codex shows each server's state.

### Art Studio

Tell Codex **"start the art studio"**: it opens in your browser with Jen's chat docked on the right.
Before the first paid job, set a budget in its Settings (with none, paid generation is refused).
Guide: [Art Studio](art-studio.md).

## First 10 minutes

Run in the project root; each prints a plain report.

```bash
node .playdreams/scripts/pd-key.mjs status              # key present, and from which source
node .playdreams/scripts/preflight.mjs                  # engine, export templates, MCP; what this machine can build
node .playdreams/scripts/projection-build.mjs --check   # generated .agents/ skills in sync (exit 0 = yes)
```

Then in Codex: `/mcp` (the `playdreams` server shows connected) and `$game-status` (the gate
ledger). If a tool is missing, fix the key or `.env`, **restart Codex** and run `/mcp` again.
Still stuck: [Troubleshooting](troubleshooting.md).
