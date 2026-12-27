# What is included

The full inventory. The short tour by topic is [What the harness can do](tools-and-abilities.md).

## Counts

- **56 skills** (39 engine-agnostic, 17 engine-specific: Godot 7, Unity 4, Web 6) and **23 slash commands**. A project gets only those that work with its engine.
- **About 1,800 zero-dependency Node modules** under `.playdreams/scripts/` (not counting tests), unit tested. The agent-invocable CLIs are listed in `.playdreams/agent-extensions/scripts-index.md`.

## MCP servers

Composed per engine into `.mcp.json` by `mcp-build.mjs`:

- **`playdreams`:** one local, zero-dependency server for every engine. It runs the Godot engineering tools in-process (`godot_*`), forwards the PlayDreams service with a local cache (`gdk_*` game-design knowledge, `assets_*` CC0 Assets Library with 71,500+ assets, `templates_*` code templates; these need a PlayDreams key), and drives the Art Studio (`studio_*`, `art_*`, `chat_*`). `pd_guide {task}` names the tools and skills for a task. Tools are named `mcp__playdreams__<group>_<tool>`.
- **`context7`:** current engine and library docs.
- **`framelink-figma`** (when `FIGMA_PAT` is set), **`gopeak`** (optional Godot editor bridge), **`unity`** (the Unity MCP you install).

Your own servers go in `.playdreams/mcp-user.json` (`{ "mcpServers": { … } }`). The harness never edits it and composes it last, so a same-name entry wins. More: [Recommended MCPs](recommended-mcps.md).

## Art

- **Art Studio:** a local page beside your session (Gallery, Images, Sprites, 3D, Characters, Settings, Keys) with a docked chat with Jen. Jen can do everything the page can (a parity test enforces it); paid generation waits for your Approve click and destructive actions need a confirm. One studio per repository, shared by its git worktrees. In the Characters tab, a game can add settings for its own effects and see them drawn by its own engine. Guide: [Art Studio](art-studio.md).
- **Art registry:** every generated, imported or exported image and video is registered with its provenance and shown in the Gallery.
- **Sprite records:** an engine-independent bundle per sprite (`art/sprites/<id>/`) with states, frame durations, source clips, prompts and cost. Adopts existing sheets (Aseprite, Godot SpriteFrames, TexturePacker, grids, Unity meta) and exports Godot, Phaser and Aseprite JSON.
- **Generation:** GPT Image, Gemini and RunComfy images; Wan 2.2 and Gemini Omni video. Plus CC0 asset sourcing, web CC0 fetch, background removal, engine import presets, procedural PBR surfaces and video-to-sprite-frames. `art-gen.mjs` generates without the studio and records every run the same way.
- **Spend control:** every paid job is priced first and logged. Limits live in `.playdreams/config.json` `costLedger`; agents cannot raise their own and must file a request you approve. Detail: [Costs and budget](costs-and-budget.md).

## Verification

GDScript rules checked on every write, GUT boot smoke, Unity PlayMode smoke, Playwright web smoke, screenshot capture, a performance regression check, export smoke, and Android manifest and package audits. For Unity, `unity-test.mjs` runs the EditMode and PlayMode tests with the editor closed.

## Store and growth

- **Store deployment (Godot, Unity):** Google Play and the App Store over Fastlane, with iOS release preflight, Apple listing and TestFlight lanes (external TestFlight is opt-in per project). [Publishing](publishing.md).
- **Windows (Godot):** `export-windows.mjs` makes a checked `.zip` for players. [Publishing](publishing.md#windows-godot).
- **Unity builds:** `unity-build.mjs` builds for Android and Windows from the command line. [Publishing](publishing.md#unity-builds).
- **Web release (Phaser, three.js):** `web-release.mjs` builds, checks and plays a static folder for any host. You upload it yourself. [Publishing](publishing.md#web-release-phaser-and-threejs).
- **Android app from a web game (Phaser, three.js):** `mobile-release.mjs` makes a test app for your phone and a signed, checked AAB. You upload it yourself. iOS goes through Capacitor too, on a Mac or a service such as GitHub Actions. [Publishing](publishing.md#phaser-and-threejs-games).
- **Metrics pull:** GA4, Google Play and AdMob into Dani's growth observations, plus manual UA spend.
- **CivCharts market data (optional):** store charts, rank history, genre trends and publishers via `civcharts_get`. Needs its own `CIVCHARTS_API_KEY`. [Market data](market-data.md).
- **Advisory models:** the economy model and solvency simulation (Civi) and the growth positioning and UA verdict (Dani). They produce a verdict to review; they never block a build.

## Other

- **The Companion:** a local page where you compare art, review screenshots, run playtest rounds and reply to the agents.
- **Worktree hygiene:** `worktree-hygiene.mjs --apply` removes worktrees whose work is merged, with their branches.
