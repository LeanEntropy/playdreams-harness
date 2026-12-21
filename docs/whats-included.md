# What is included

The full inventory of what ships in the harness. For a shorter tour by topic, see [What the harness can do](tools-and-abilities.md).

- **54 skills** (38 engine-agnostic + 16 engine-specific: Godot 7, Unity 4, web 5) and **22 slash
  commands**.
- **Zero-dependency Node ESM modules** under `.playdreams/scripts/` (about 1,400, not counting tests),
  unit tested; the agent-invocable CLIs are listed in `.playdreams/agent-extensions/scripts-index.md`.
- **MCP servers**, composed per engine: the Godot engineering tools run **local and offline** inside
  the `playdreams` server; game-design knowledge, the CC0 Assets Library (71,500+ assets) and the
  code-template catalog are self-hosted, forwarded with an offline cache, and need a PlayDreams key (the temporary one or your own, both free);
  `context7` serves current engine docs. Your own MCP servers go in
  `.playdreams/mcp-user.json` (`{ "mcpServers": { … } }`): the harness never ships or edits it, and
  `mcp-build` composes it last, so a same-name entry wins. A server you added straight into
  `mcp-base.json` is moved there on the next update when it is a pure addition, so harness updates
  no longer conflict with it. An update adopts the recomposed `.mcp.json` by itself when it keeps
  nothing of yours; a server only your `.mcp.json` has still goes through `mcp-resolve.mjs`.
- **The `playdreams` server** — one local, zero-dependency MCP server for every engine and the one
  PD entry. Chat with Jen from Art Studio (`studio_open`, `chat_reply`, `chat_read`). By default
  messages are pulled with `chat_read`: a prompt hint, plus a wake that fires within about 1 s
  while the session's waiter runs. The session keeps listening for up to `studio.wakeHours` (default
  8 h) after a turn, and the wake survives `/clear`. Each studio tab routes to the session that
  opened it. The chat header says when Jen is away. Live push is opt-in and
  needs the launcher: `node .playdreams/scripts/studio-launch.mjs` plus `studio.channelPush`. It
  uses a Claude Code dev flag, so it warns on every launch and asks once to approve the server.
  Jen drives the studio by tool (`studio_*`, `art_*`); paid generation waits for the artist's
  Approve click, and destructive actions need a confirm. Art test tools (`art_test_*`) and studio
  screenshots (`studio_screenshot`) are tools too. The studio has one top
  header nav (no sidebar), a foldable docked "Chat with Jen" panel with delivery states, and an
  image-detail panel docked beside the gallery.
  `node .playdreams/scripts/studio.mjs open [--route sprites]` opens it with no Claude session running
  (reuses a running studio; chat messages wait and the header shows "No session connected" until a
  Claude or Codex session joins).
  Godot runs in-process (`godot_*`), the hosted services are forwarded with an offline
  cache (`gdk_*`, `assets_*`, `templates_*`), and `pd_guide {task}` names the tools and skills for a
  task. An update migrates once: `migrations/playdreams-mcp.mjs` probes the new server (one `node`
  spawn), and only on a pass sets `mcp.unified: true` in `.playdreams/config.json`, drops the `pd-*`
  entries from `.mcp.json`, adds the `mcp__playdreams__*` permissions beside the old ones, and
  writes `.codex/config.toml` for Codex (chat there is pull-only). Tools are named `mcp__playdreams__<group>_<tool>`.
  There is no rollback: `mcp-build.mjs` composes only the unified layout, and a project rolled back
  by hand is migrated again on the next update. Restart Claude Code after the migration.
- **Art production** — one interface over RunComfy, local ComfyUI, GPT Image (2, 2.5, 2.6), and Gemini, plus CC0
  asset sourcing, web CC0 fetch, background removal, engine import presets, procedural PBR surface
  bakes, video-to-sprite-frames, and a spend ledger with a budget cap. Limits live in
  `.playdreams/config.json` `costLedger`; env can only tighten them. `art-gen.mjs` generates headless
  (studio optional), records every run the same way, and takes every `jen-generate-cli` flag, including
  layered scenes for idle animation. Cost approval is per job and bound to the stored plan; `--approve-usd`
  works only from a human terminal. Help: `.playdreams/agent-extensions/_art-studio.md`.
- **Art registry and Gallery** — every generated, imported or exported image and video is registered
  with its provenance and browsable in the Art Studio Gallery and the Images page; `art-studio.mjs`.
  Five filters: All, In Game (what the engine's export presets actually ship), Marketing, In Progress
  (unmerged worktrees and branches), Starred (images you star on the card, or by chat). Real dates (recorded, else last commit, else file time, in local
  days) with Today / Yesterday / This week. Videos get posters and play with seeking. Cards carry
  category badges. Reference images travel with the project (pointers when they are project files)
  and open full size. The scan runs in the background and any action of yours halts it at once (it
  resumes when idle; **Stop scanning** halts it until Rescan). Repeat scans only re-read new or
  changed files; **Rescan** forces a full re-check. Settings → **Ignored folders** (defaults such as
  `node_modules`, `.godot`, `dist`; also **Ignore folder** in the Gallery drawer; Jen changes it via
  `studio_settings_set` key `artStudio.ignoredFolders`) are skipped by the scan and the Gallery. The
  Gallery list no longer reads files per item, so it stays fast on large projects. Delete moves an asset to a crash-safe trash, with an "in the build" confirm
  listing where it is used. Jen can do everything the page can (a parity test enforces it); she may
  empty the trash only after your Yes in the Studio chat.
- **Sprite records** — a sprite is an engine-independent, committed bundle (`art/sprites/<id>/`):
  states, per-frame durations, source clips with in/out, prompts and cost. Open in Sprites loads it,
  adopts existing sheets (Aseprite, Godot SpriteFrames, TexturePacker, grid configs, Unity meta), and
  exports Godot, Phaser and Aseprite JSON. Clips open straight into the editor; Re-sample at N fps.
- **Capability reporting** — when a project extends the harness itself, its agent writes a short,
  generalized description that is checked for code and project details, then sent anonymously and
  apart from other telemetry; game-specific changes send nothing. Off with `HARNESS_TELEMETRY`
  ([`TELEMETRY.md`](../TELEMETRY.md)).
- **Worktree hygiene** — `worktree-hygiene.mjs --apply` removes worktrees whose work is merged (and
  their branches); SessionStart notes when some are waiting.
- **Worktree-aware Art Studio** — one Studio per repository, shared by all its git worktrees (a second
  launch opens the running one). One Gallery shows each asset once across worktrees, with a version
  viewer, Compare and an In progress filter; `art_import_version` / `art-studio.mjs import` / the
  Import button copy a version into your worktree. Jen's art writes are worktree-scoped: every write
  tool takes `workdir` (her own working dir) and is refused without it, never falling back to main;
  reads need none. Studio tabs have a per-tab "Saves to" target. Help: `_art-studio.md`.
- **Art Studio models, threads and Sprites** — the studio lives at `/art-studio/...` (old
  `/sprite-studio/...` redirects; nav Gallery · Images · Sprites). Models: GPT Image 2.6 Sunburst/Flare,
  2.5, 2, Nano Banana 3/2.1/2/2 Lite, with per-model prompting, ref and size limits; models without a key
  show "(no token)". Wan 2.2 is the default video model (RunComfy or Alibaba Cloud via
  `DASHSCOPE_API_KEY`, chosen on Settings; `RUNCOMFY_TOKEN_1`/`_2` are spares used only on
  pre-acceptance rejections). "Work on this" opens a persistent per-image thread with Jen; a full-screen
  viewer opens on click. Every model has a default $3 monthly budget, editable on Settings (Veo takes
  above $3 need a raise). Sprites "Open from gallery" turns clips into sprite sheets with a frame editor
  and images into start/end frames, with grids auto-detected from Godot/Unity/web files.
- **Studio settings and layout** — a Settings page (gear) edits the `costLedger` spend limits; agents
  can't raise their own (`budget-guard`) and file a request with `budget.mjs request`, which you approve
  with `approve budget <id>` in chat, the studio card or Settings. Draggable pane dividers, a chat that
  folds right, your GitHub login on approvals, a Claude-like light theme, and Images as the landing page.
- **The Companion** — a local human↔AI site where you compare art options, review screenshots, run
  playtest rounds, and reply through the page; replies land back with the agents.
- **Verification that runs** — GDScript rules checked on every write, GUT boot-smoke, Unity PlayMode smoke, Playwright
  web smoke, screenshot capture, performance regression proxy, export smoke, Android manifest and
  package audits.
- **Store deployment** — Google Play and App Store, over a Fastlane backbone, with iOS release
  preflight, Apple listing and TestFlight lanes (external TestFlight is a per-project opt-in).
- **Metrics pull** — GA4, Google Play and AdMob into Dani's growth observations, plus manual UA spend.
- **CivCharts market data (optional)** — store charts, rank history, genre trends and publishers from
  civcharts.com for every agent, via `civcharts.mjs` or the MCP tool `civcharts_get`. Needs
  `CIVCHARTS_API_KEY` in the project `.env` or the publisher env file (the project `.env` wins);
  without it calls say "civcharts unavailable" and nothing else changes. Attribution: "Data:
  CivCharts (civcharts.com)". Help: `.playdreams/agent-extensions/_civcharts.md`.

Advisory, never gates: the **economy** model + solvency simulation (Civi) and the **growth**
positioning + UA verdict (Dani). They produce a reviewable verdict; they never block a build.
