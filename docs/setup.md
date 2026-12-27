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
| **Claude Code** (CLI) | The harness is a Claude Code project | Yes |
| **Node.js 18+** (CI runs 22) | Every harness tool and the local MCP server | Yes |
| **Git** | Install, updates, your game's history | Yes |
| **Godot 4.6+** (newer versions accepted, labelled untested until verified), as `godot` on `PATH` or `GODOT_BIN` in `.env` | Validation, smoke tests, screenshots. Web/mobile builds also need export templates matching your exact build | Godot projects |
| **Unity 6+** with the Ivan Murzak Unity MCP (`com.ivanmurzak.unity.mcp`) and `unity-mcp-cli` | The Unity lane; `/select-engine unity` refuses until it is reachable | Unity projects |
| Nothing extra | Web (Phaser 4 for 2D, three.js for 3D): each prototype carries its own tooling. An Android app of the game needs Node 24, Java 21 and the Android SDK ([Publishing](publishing.md#what-you-need-for-android)) | Web projects |
| **Codex CLI** | Optional cross-provider review and Codex sessions | Optional |
| **Blender 4.2 LTS+** (`BLENDER_BIN`) | 3D models to sprites and props | Optional |
| **ffmpeg** | Video to frames, sprite clips, reference video | Optional |
| Android SDK + JDK; macOS + Xcode | Android / iOS export | Optional |

Engine detail: [Engine setup](engine-setup.md).

## 1. New project

1. **Clone the harness into a new folder.** That folder becomes your game project (and its git
   repository):
   ```bash
   git clone https://github.com/LeanEntropy/playdreams-harness.git my-game
   cd my-game
   ```
2. **Settings (optional).** Copy the settings file and fill in only what you use
   ([Settings](#settings)), or set keys later on the Keys page (`/playdreams-keys`):
   ```bash
   cp .env.example .env
   ```
3. **Start Claude Code and begin:**
   ```
   claude
   /new-game
   ```
   `/new-game` asks the lane (production or prototype), the engine and the targets (`web`,
   `android`, `ios`, `windows`, any subset), then starts the design with Civi. If Claude Code was already open
   in the folder, restart it first: it loads new commands and tools only at start.
4. **Check the install:** [First 10 minutes](#first-10-minutes).

**Helper tools** from other developers give Claude extra abilities; the installer adds the ones your
engine uses, and nothing breaks without them:

- context7: current documentation for code libraries (every engine).
- GoPeak: connects Claude to a running Godot editor. Off in new projects;
  [how to add it](engine-setup.md).
- Figma bridge: reads your Figma designs; needs `FIGMA_PAT` (Godot, Unity).
- Unity MCP CLI: sets up the Unity editor connection.

Install or update them with `node .playdreams/scripts/tool-currency.mjs install`. Godot only: three
extra code-search tools need `cd .playdreams/mcp-servers && npm install` once.

**Installing into another folder:** `node <harness>/.playdreams/scripts/install-into.mjs <folder>
--engine godot|unity|web` (`--engine` is required unless the project declares one). It copies the
harness in, installs the helper tools and prints the next steps. `--no-trial` and `--no-tools` skip
the trial key and the tools. Run `git init` first if the folder is not a git repository.

## 2. Existing game (Godot or Unity)

The first two commands exist only in the harness clone; a game project does not list them.

1. In the harness clone, run `claude`, then check the project (read-only):
   ```
   /test-existing-game <path-to-your-game>
   ```
2. Install the harness into it. It is additive: it never edits game code, scenes or assets, and it
   refuses unsupported engines (such as Unreal) before touching anything:
   ```
   /install-to-existing-game <path-to-your-game>
   ```
3. Switch into the project and run the guided setup (`git init` first if needed):
   ```bash
   cd <path-to-your-game>
   claude
   /setup-game
   ```
   `/setup-game` needs a current GDD. If there is none, it points at your design doc or builds one
   with Civi.

## 3. Updating

Run `/update-playdreams-harness` in Claude Code, then restart Claude Code. Your customised files are
kept. Detail: [Updating and removing](updating-and-removing.md).

## Settings

All settings live in `.env` (a copy of `.env.example`; gitignored; never commit it), or on the Keys
page (`/playdreams-keys`). Every key is optional: a missing one turns off only the feature that needs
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
| `RUNCOMFY_TOKEN` (spares `RUNCOMFY_TOKEN_1`, `_2`) | RunComfy images (FLUX, or `gpt-image-2` as an option) and Wan 2.2 video. A spare is tried only when a token is refused before the job is accepted, so never a double charge |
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

- `.mcp.json` is **composed** by `node .playdreams/scripts/mcp-build.mjs` from `mcp-base.json` and
  the engine fragment. Never edit it by hand; `/select-engine` recomposes it.
- Add your own servers in `.playdreams/mcp-user.json` (`{ "mcpServers": { ... } }`). The harness
  never edits it; it composes last and wins on a name clash.
- **Any MCP change needs a Claude Code restart.** `/mcp` in Claude Code shows each server's state.

### Art Studio

Tell Claude **"start the art studio"**: it opens in your browser with Jen's chat docked on the right.
Before the first paid job, set a budget in its Settings (with none, paid generation is refused).
Guide: [Art Studio](art-studio.md).

## First 10 minutes

Run in the project root; each prints a plain report.

```bash
node .playdreams/scripts/pd-key.mjs status              # key present, and from which source
node .playdreams/scripts/preflight.mjs                  # engine, export templates, MCP; what this machine can build
node .playdreams/scripts/mcp-env-doctor.mjs             # ${VAR}s the MCP client cannot resolve from .env
node .playdreams/scripts/projection-build.mjs --check   # generated .claude/ layer in sync (exit 0 = yes)
```

Then in Claude Code: `/mcp` (the `playdreams` server shows connected) and `/game-status` (the gate
ledger). If a tool is missing, fix the key or `.env`, **restart Claude Code** and run `/mcp` again.
Still stuck: [Troubleshooting](troubleshooting.md).
