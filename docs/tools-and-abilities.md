# What the harness can do

**PlayDreams is a Claude Code harness that helps small teams and solo creators develop commercially intended games, in Godot, Unity or the web. Three agents (Civi, Jen, Dani) help with design, art and growth, and you approve the big decisions at gates. You stay in charge of the game.** This page lists what exists in the repo today. The long inventory is in [What is included](whats-included.md). Each line points at the command or file where you can check it.

## Engines

- **Godot 4.6+** (tested: 4.6, 4.7, 4.8). The version comes from your installed binary.
- **Unity 6.** Needs the Unity MCP (`com.ivanmurzak.unity.mcp`) to be reachable.
- **Web.** Phaser 4 for 2D, three.js for 3D. Prototype-first: it carries its own Vite, TypeScript, Biome and Playwright.

Pick or change the engine with `/select-engine`. Not every channel is equal across engines. For example, Unity has no touch replay and web has no shader guide yet. The table is in `.playdreams/engines/PARITY.md`.

## Three ways to start

- **From an idea:** `/new-game`.
- **From existing code:** `/install-to-existing-game <path>`, then `/setup-game`. Godot and Unity.
- **From a reference game:** `/start-from-reference`. Needs a gameplay video. Production lane, Godot only.

`/test-existing-game <path>` checks a project first, read-only.

## Agents

- **Civi, game designer.** Brief, GDD, features, scope, economy model, design log.
- **Jen, art director.** Art direction, UI, generated art, VFX plan.
- **Dani, growth lead.** Store listing, store images, growth model, UA verdict.

Adopt one in your session (`/civi`, `/jen`, `/dani`) to talk, or let the orchestrator dispatch it for a big job. One agent writes each file. Implementers are general workers that build from a plan.

## Gates and lanes

- **Production lane:** Gate A (art direction), Gate B (GDD), Gate C (readiness), each stops and asks you. The engine is resolved before technical design.
- **Prototype lane:** a short brief, greybox art, no gates, for original mechanics. `/promote` turns it into a production project.
- **Build path:** `/write-plan`, then `/execute-plan`. Tests first, with evidence.
- **Reconcile:** `/reconcile` compares what was built with the design. Feature contracts keep approved decisions from drifting.

## Templates

A hosted catalog of complete starter games: mahjong, match-3, bubble shooter, flappy, arrow puzzle, 2D character creator, 3D tanks and a Unity 2D base. `match-template.mjs "<idea>"` finds one, and `apply-template.mjs <id>` clones it in. The harness is template-first: it scans before writing any game code from scratch. The catalog needs your PD key. A smaller bundled list works without it.

## Knowledge and assets

- **Game-design knowledge:** 122 genre documents, 18 camera guides, design guides and a feature template, through your PD key. Inventory: [game-design-knowledge.md](game-design-knowledge.md).
- **Godot engineering recipes:** 190+ system recipes and 24 genre blueprints, local and offline, with project validation tools.
- **CC0 Assets Library:** 71,500+ CC0 assets, searchable with style scoring.
- **Current engine docs:** the `context7` server.

The hosted catalog, game-design knowledge and CC0 Assets Library are PlayDreams services, not part of the open-source licence (the files in this repository are): [what the licence covers](../README.md#what-the-licence-covers).

## Art

- **Art Studio:** Gallery, Images and Sprites, with chat. Details: `docs/art-studio.md`.
- **Generation:** OpenAI, Gemini, FLUX and ComfyUI images; Wan 2.2 and Veo video for sprites. Every job is priced first and recorded.
- **Consistent characters:** an approved baseline is pinned and later views start from it.
- **Sprite animation:** takes from video, frame picking, sheets, exports to Godot, Phaser and Aseprite JSON.
- **Blender:** directional sprite sheets and audited low-poly props. Blender is optional.
- **VFX plan:** Jen plans effects in `vfx-plan.json` for Godot and Unity, using the engine's particle system. An offer, never a gate.

## Economy and growth

- **Economy model (Civi):** currencies, sources and sinks, simulated with Monte Carlo runs for a solvency verdict. It is basic, not a full economy engine. Push to or pull from Google Sheets with `economy-sheets-sync`.
- **Growth model (Dani):** positioning and a UA verdict. Benchmarks carry source and date, and assumptions are flagged as such.
- **Market data:** live store-chart data through CivCharts. See `docs/market-data.md`.
- **KPI page:** the `kpi-dashboard` skill publishes your economy and growth numbers as a private page.

## Store deployment

Google Play and App Store through `store-deploy.mjs` and Fastlane, in three tiers: API, browser-assisted and a manual bundle. Dani writes the listing and makes the store images from real game captures. An iOS cloud build path through GitHub Actions is set up with `ios-ci-init`. Signing secrets are never committed. Debug builds can go to Slack (`slack-deliver.mjs`), and `notify.mjs` pushes to Telegram.

## Figma

Round trip with full editable layers, not flat PNGs. Code to Figma with `figma-ui-compose`. Figma to Godot with `figma-screen-sync`. Unity and web UI come from the same UI spec through emitters (`unity-ui-generation`, `web-ui-generation`). Needs a Figma token.

## Testing and visual verification

- **Compile gate:** `validate` (Godot), `unity-validate` (Unity), `web-validate` (web).
- **Runtime smoke:** `boot-smoke` (real main scene, zero runtime errors), `unity-playmode-smoke`, `web-smoke`.
- **Screenshots:** `capture-screenshot`, `unity-capture`, `web-capture`. A blank-frame check rejects empty captures. Jen judges the capture against the approved art direction.
- **Tests:** GUT for Godot. Hooks check every `.gd` write.
- **Turn-end gate:** a production turn that marks a feature done is blocked until validation, smoke and capture are recorded.

## Companion

Review art, compare alternatives, playtest and send feedback to agents from a browser page the harness builds.

## Reviews

Review is opt-in. If you approve one, it is a fresh dispatch on a model never weaker than the author. Codex can give a cross-provider second opinion through `codex-review.mjs`.

## Learning

Agents write `lesson:` lines that stay local first. Approved ones ship with later updates. Harness problems go in as insights. See `docs/memory.md`.

## Safe to install, safe to remove

`/update-playdreams-harness` updates while keeping your changed files. `/eject-harness` removes the harness. `/playdreams-keys` opens the Keys page in Art Studio: every key grouped (PlayDreams, Engine, App stores, AI models and more), secrets masked to their last 4 characters, tool paths detected for you, and the PlayDreams sign-in. The game folder is self-contained: copied alone elsewhere it still compiles and runs.

## Takeaways

- **Three agents, three engines, a few gates.** You approve the big decisions.
- **Everything spendable is quoted first.**
- **Most of it works without a key.** The PD key adds design knowledge, the CC0 Assets Library and hosted templates.
