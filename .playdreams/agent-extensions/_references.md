<!-- on-demand: the routing index of every harness and engine deep-dive file, one row per file with its topic. Read when you need to know which on-demand file owns a topic before opening it. -->
# References

Paths relative to `.playdreams/agent-extensions/` (engine deep-dives, second table:
`.playdreams/engines/<engine>/agent-extensions/`). The engine's checks, style guide and web
rules are always on: `.claude/engine-manual.md`, generated from `.playdreams/engines/<engine>/doctrine.md`.

## Harness deep-dives

| File | Topic |
|---|---|
| `mcp-quick-reference.md` | MCP tool inventory + per-phase routing |
| `scripts-index.md` | Generated index of every agent-invocable CLI (purpose, key flags); rebuild via `scripts-index-build.mjs` |
| `_agent-operating-model.md` | Adoption, light/heavy, variation pipeline, anti-thrash, shared tree, `opus-compat-migrate.mjs` |
| `_dev-story-harness-wrapper.md` | The old pasted rules, used only with `implementerBrief.paste: true` |
| `_domain-ownership.md` | Art→Jen / design→Civi / growth→Dani — full rule + advisory hook |
| `_auto-routes.md` | The four one-shot offers: triggers, skills, stamps |
| `_reference-lane.md` | `/start-from-reference` — route map, gates, isolation |
| `/reference-teardown` (optional private kit; its doctrine ships with it) | Research-only data ‖ footage teardown (off by default) — only where the kit is installed |
| `_verdict-contract.md` | The pass/fail/unverifiable gate contract |
| `_game-containment.md` | The self-contained game-dir rule + the four places that must agree |
| `_game-design-knowledge.md` | Discovery knowledge (Civi) |
| `_telemetry.md` · `_harness-insights.md` · `_memory-budget.md` | Telemetry CLIs · insight lifecycle · memory caps |
| `_companion.md` · `_superpowers-workflow.md` · `_easing-functions.md` | Human↔AI site + reply inbox · when to plan before building · easing curves |
| `security-guardrails.md` · `_web-runtime-smoke.md` | Web + mobile export rules · COOP/COEP smoke |
| `_art-direction.md` | Art direction, **Art Source Selection**, production methods (`procedural-bake`, `video-to-frames`) |
| `_asset-bank.md` · `_image-generation.md` · `_web-art-sourcing.md` · `_video-to-frames.md` | Pack search+import · GenAI prompting · web CC0 · AI clip → sprite frames |
| `_art-studio.md` | Art Studio help (`art-gen.mjs`) |
| `_art-characters.md` | 3D Character Studio: `char_` tools, lineage, publishing, engine wiring |
| `_postcard-sampler.md` | Seeded random-view visual QA for 3D worlds: reachable views, fixed + held-out sets, blind judge |
| `_world-distance.md` | 3D world distance troubleshooting: shared atmosphere, fades, layered LOD, scatter rings, water |
| `_jen-tools.md` | Jen's tool reference: image threads, MCPs, skills, Node tools, spend rules |
| `_economy-design.md` | Civi economy doctrine → `economy-model-generation` → `economy-review.mjs`; KB composition, Sheets round-trip. **ADVISORY, never a gate.** |
| `_growth-design.md` | Dani's five-file growth pack (indexes the other four) → `growth-model-generation` → `growth-validate.mjs` → `growth-review.mjs`. **ADVISORY, never a gate.** |
| `_civcharts.md` | Market data: store charts, rank history, trends, publishers (CivCharts; optional key) |
| `_store-deployment.md` · `_env-config.md` | Store listing/image skills, `marketing-shots.mjs`, `store-deploy.mjs` · env layers, publisher file |
| `../personas/{jen/ART_ETHOS,dani/GROWTH_ETHOS}.md` | Jen's art doctrine (incl. her Node tooling) · Dani's growth doctrine |

## Engine deep-dives

| File | Topic |
|---|---|
| `godot/_godot-game-engineering.md` · `_gut-testing.md` · `_godot-docs.md` | Engineering · GUT tests · docs lookup |
| `godot/_godot-performance-patterns.md` · `_godot-shader-specialist.md` · `_addon-library.md` | Perf · shaders · vetted addons |
| `godot/_godot-responsive-layout.md` | Fixed-ratio Godot game → responsive (board fills, HUD spreads, popups stay cards) |
| `godot/_godot-mcp-preflight.md` · `_android-export.md` · `_android-release-verification.md` · `_ios-export.md` | GoPeak preflight · mobile export + release verification |
| `godot/_windows-export.md` | Windows build, preset, signing, SmartScreen, Steam |
| `{godot,unity}/_<engine>-vfx-effects.md` | VFX recipe routers (`vfx-plan-generation` plans; these route) |
| `unity/_unity-preflight.md` · `_unity-ui.md` · `_unity-art-import.md` | Unity MCP preflight · UGUI/UI-Toolkit branch · art import rules |
| `.playdreams/engines/unity/README.md` § Builds | Unity builds for Android and Windows from the command line (`unity-build.mjs`) |
| `web/_web-prototype-flow.md` · `_phaser-engineering.md` · `_threejs-engineering.md` | Web prototype lane · Phaser 4 · three.js |
| `web/_realgpu-perf.md` · `_postcard-sampler-web.md` | Real-GPU perf diagnostic (WebGL2, opt-in) · postcard sampler web kit |
## Feature recipes

Feature recipes live in the engineering MCP (`get_system_recipe` — e.g. `character_customization`).
