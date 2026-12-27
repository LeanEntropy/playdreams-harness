# What the harness can do

PlayDreams is a layer underneath your normal work with Claude Code, for building commercial and indie games over many iterations. Civi (game design), Jen (art) and Dani (growth) pick up the tasks that belong to them, and you approve the big decisions at gates. This page is the short tour; the full inventory is [What is included](whats-included.md).

## Engines

- **Godot 4.6+** (newer versions accepted, labelled untested until verified). The version comes from your installed binary.
- **Unity 6+.** Needs the Unity MCP (`com.ivanmurzak.unity.mcp`).
- **Web:** Phaser 4 for 2D, three.js for 3D. Prototype-first, with its own Vite, TypeScript, Biome and Playwright.

Pick or change the engine with `/select-engine`. Engines differ in a few channels (Unity has no touch replay, web has no shader guide yet): `.playdreams/engines/PARITY.md`.

## Ways to start

- **From an idea:** `/new-game`.
- **From existing code:** `/test-existing-game <path>` (read-only check), `/install-to-existing-game <path>`, then `/setup-game`. Godot and Unity.
- **From a reference game:** `/start-from-reference`. Needs a gameplay video. Validated on Godot; Unity and web builds end marked unvalidated.

## Agents, gates and lanes

- **Civi:** brief, GDD, features, scope, economy model. **Jen:** art direction, UI, generated art, VFX plan. **Dani:** store listing, store images, growth model, UA verdict. Adopt one with `/civi`, `/jen` or `/dani`, or let the orchestrator dispatch it.
- **Production lane:** Gates A (art direction), B (GDD) and C (readiness) stop and ask you. **Prototype lane:** short brief, greybox art, no gates; `/promote` moves it to production.
- **Build path:** `/write-plan`, then `/execute-plan`, tests first. `/reconcile` keeps the design docs in step with what was built.

Detail: [How it works](how-it-works.md), [Agent architecture](agent-architecture.md).

## Templates

A hosted catalog of complete starter games (mahjong, match-3, bubble shooter, flappy, arrow puzzle, 2D character creator, 3D tanks, a Unity 2D base). The harness scans it before writing game code from scratch: `match-template.mjs "<idea>"` finds one, `apply-template.mjs <id>` clones it in. The catalog needs your PlayDreams key; a smaller bundled list works without it.

## Knowledge and assets

- **Game-design knowledge:** 122 genre documents, 18 camera guides, design guides and a feature template ([Game-design knowledge](game-design-knowledge.md)).
- **Godot engineering recipes:** 190+ system recipes and 24 genre blueprints, with project validation tools. Run locally, no key needed.
- **CC0 Assets Library:** 71,500+ CC0 assets, searchable with style scoring.
- **Current engine docs:** the `context7` server.

Game-design knowledge, the CC0 Assets Library and the template catalog come from the PlayDreams service ([Sign-in and keys](sign-in-and-keys.md)); they are not covered by the open-source licence ([what the licence covers](../README.md#what-the-licence-covers)).

## Art

- **Art Studio:** a local page beside your session with every image, sprite, 3D model and character, and a docked chat with Jen. Tell Claude "start the art studio". Guide: [Art Studio](art-studio.md).
- **Generation:** OpenAI, Gemini and FLUX images; Wan 2.2 and Gemini Omni video for sprites. Every paid job is priced first and recorded ([Costs and budget](costs-and-budget.md)).
- **Consistent characters:** an approved baseline is pinned and later views start from it.
- **Sprite animation:** takes from video, frame picking, sheets, export to Godot, Phaser and Aseprite JSON.
- **Blender (optional):** directional sprite sheets and audited low-poly props.
- **VFX plan:** Jen plans effects per game moment in `vfx-plan.json`, with a guide to game feel (how strong, how long, in what order). An offer, never a gate.

## Economy and growth

- **Economy model (Civi):** currencies, sources and sinks, Monte Carlo solvency verdict. Basic, not a full economy engine. Sync with Google Sheets via `economy-sheets-sync`.
- **Growth model (Dani):** positioning and a UA verdict; benchmarks carry source and date.
- **Market data:** live store charts through CivCharts ([Market data](market-data.md)).
- **KPI page:** `kpi-dashboard` publishes your economy and growth numbers as a private page.

Both models are advisory: they never block a build.

## Store, Figma, verification

- **Store deployment (Godot and Unity):** Google Play and the App Store via `store-deploy.mjs` and Fastlane; Dani writes the listing and makes store images from real captures. iOS cloud builds via GitHub Actions (`ios-ci-init`). Signing secrets are never committed. Guide: [Publishing](publishing.md).
- **Windows (Godot):** `export-windows.mjs` makes a checked `.zip` for players. Guide: [Publishing](publishing.md#windows-godot).
- **Unity builds:** `unity-build.mjs` builds for Android and Windows from the command line. Guide: [Publishing](publishing.md#unity-builds).
- **Web release:** for Phaser and three.js games, `web-release.mjs` makes a checked static folder. You upload it. Guide: [Publishing](publishing.md#web-release-phaser-and-threejs).
- **Android app from a web game:** for Phaser and three.js games, `mobile-release.mjs` makes a test app for your phone and a signed, checked AAB. You upload it. iOS goes through Capacitor too, on a Mac or a service such as GitHub Actions. Guide: [Publishing](publishing.md#phaser-and-threejs-games).
- **Figma:** round trip with full editable layers, both ways (`figma-ui-compose`, `figma-screen-sync`); Unity and web UI come from the same UI spec. Needs a Figma token ([Figma round trip](figma-round-trip.md)).
- **Verification:** compile gate (`validate`, `unity-validate`, `web-validate`), runtime smoke (`boot-smoke`, `unity-playmode-smoke`, `web-smoke`), screenshots Jen judges against the art direction (`capture-screenshot`, `unity-capture`, `web-capture`), GUT and Unity tests, and a turn-end gate for features marked done.
- **Companion:** a browser page to compare art, playtest and send feedback to the agents.
- **Reviews:** opt-in; a fresh dispatch on a model never weaker than the author. Codex can give a cross-provider second opinion (`codex-review.mjs`).

## Install, update, remove

`/update-playdreams-harness` updates and keeps your changed files; `/eject-harness` removes the harness ([Updating and removing](updating-and-removing.md)). `/playdreams-keys` opens the Keys page. The game folder is self-contained: copied alone elsewhere, it still compiles and runs.
