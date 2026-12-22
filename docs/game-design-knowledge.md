# Game-design knowledge

**A hosted library on the PlayDreams service: 122 genre documents, the 352-node PlayDreams Taxonomy of genres, 18 camera guides with GDScript, deep design guides and a KPI feature template. Civi and Dani read it before they design. It needs a PlayDreams key; the free trial works ([Sign-in and keys](sign-in-and-keys.md)).**

Tools: `mcp__playdreams__gdk_*`, served by the `playdreams` MCP server. Counts measured from the live service on 2026-12-07 (content version `2026.11.29-1`).

The hosted service and its content are not covered by the open-source licence; the bundled PlayDreams Taxonomy file in this repository is (Apache 2.0): [what the licence covers](../README.md#what-the-licence-covers).

## At a glance

| What | Count |
|---|---|
| Tools | 8 |
| Searchable documents | 140: 122 genre documents (116 genres plus 6 match-3 supplements) and 18 camera guides |
| GDK genre tree | 5 categories, 13 subcategories, 116 genres |
| PlayDreams Taxonomy | 352 nodes: 4 categories, 16 genres, 118 subgenres, 6 topics, 208 variants |
| Example games named | 288 (on 181 nodes), plus 167 vendor-name aliases for search |
| Camera guides | 18 (10 in 2D, 8 in 3D), each with GDScript |
| Deep design guides | 81 of the 116 genres, up to 9 sections each, plus specialist supplements |
| Feature design template | 1 (KPI-focused) |

## The genre tree

`gdk_get_taxonomy` returns two views.

**GDK view (default):** ids as `category/subcategory/genre`, for example `casual/puzzle/match-3`.

| Category | Subcategories (genres) | Genres |
|---|---|---|
| Casual | arcade 7, hyper-casual 7, lifestyle 7, adventure 1, puzzle 33, simulation 11 | 66 |
| Mid-core | rpg 11, shooter 8, horror 2, strategy 8, action 7 | 36 |
| Card games | (flat) | 4 |
| Casino | (flat) | 5 |
| Sports and driving | driving 2, sports 3 | 5 |

Entries that are families state their split axis and what they are not (triple tile match says it is not match-3, so grid and cascade recipes do not apply).

**PlayDreams view (`view: "playdreams"`):** an extended industry taxonomy, four levels deep (category, genre, subgenre, variant or topic). Every node has aliases ("Candy Crush" finds match-3), most have a definition and example games, and 122 point at a GDK document. The full tree is about 270,000 characters, so ask for a `root`; `include_variants` adds the variant nodes.

`gdk_search_genres` searches names, tags, summaries, variants, aliases and example games.

## What one genre entry holds

`gdk_get_genre_details` returns:

- **21 fixed fields:** description, player fantasy, core rules and loop, session shape, win and lose conditions, input, camera, screens and popups, power-ups, metagame, retention hooks, themes, platforms and monetization, level design and balance, key metrics, common pitfalls, examples, and more.
- **Design axes:** the choices where shipped games differ, and what each value implies.
- **Variants, cross-references and an engine-neutral implementation reference** that names the Godot recipes.
- **Reference screens:** store screenshots with HUD and layout notes, for layout only, never art to copy (`node .playdreams/scripts/gdk-screen.mjs <url>`).
- **Volatility tags:** each claim is `[STABLE]`, `[VOLATILE, date]` (with a citation) or `[HYPOTHESIS]`, so agents know what to re-check.

## Design guides, cameras, feature template

- **`gdk_get_game_design_guide`:** the how and why. The match-3 guide has nine sections with concrete tables (move counts, difficulty zones with win rates, a day-1-to-7 retention plan, live-ops formats, revenue shares) plus six supplements; the action RPG guide ends with a Godot implementation appendix. Themes across guides: economy and monetization, retention and live ops, level design and difficulty, UX, metrics.
- **`gdk_get_available_cameras` / `gdk_get_camera_guide {dimension, type}`:** parameter ranges, tuning notes, web and mobile controls, GDScript and a scene layout. 2D: fixed-area, free-pan-rts, multi-target, orientation-flip, rail-path, room-based, side-scrolling, split-screen, static, top-down. 3D: first-person, fixed-camera, free-camera, isometric, over-the-shoulder, tank, third-person, top-down.
- **`gdk_get_feature_template`:** a KPI-focused spec skeleton with objectives (and a counter-metric that must not degrade), risks, non-goals, per-area sections, numbered acceptance criteria and a results block.

## Who uses it

- **Civi** and **Dani** have all eight tools.
- **Skills:** `gds-create-game-brief` (search, details, guide), `economy-model-generation` (genre benchmarks), `growth-model-generation` and `reference-game-intake` (genre id), `store-listing-authoring` (category wording). `/new-game` and `/setup-game` start discovery with it.

The knowledge is advice, never a rule: it does not override what you want. Routing and the failure table: `.playdreams/agent-extensions/_game-design-knowledge.md`; tool list: `.playdreams/mcp-contracts/pd-gdk.tools.json`.

## Without the PlayDreams server

Only the GDK genre tree is bundled (`.playdreams/genre-taxonomy.fallback.json`, 116 genres); `gdk_get_taxonomy` and `gdk_search_genres` fall back to it. Genre details, guides and camera guides need the service. Code templates (`templates_*`) and market data ([Market data](market-data.md)) are separate services.
