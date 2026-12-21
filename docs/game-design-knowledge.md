# Game-design knowledge

**The game-design knowledge service is a hosted library of 122 genre documents, the 352-node PlayDreams Taxonomy of genres, 18 camera guides with GDScript, deep design guides and a KPI feature template. Agents read it before they design. It needs a PlayDreams key (the free trial works).** This page lists what is in it, measured from the live service on 2026-12-07, and how the agents use it.

Hosted service: `pd-gdk`. Tools: `mcp__playdreams__gdk_*`, served by the `playdreams` MCP server.

The hosted service and the content it serves are not part of the open-source licence. The offline PlayDreams Taxonomy bundled in this repository is (Apache 2.0): [what the licence covers](../README.md#what-the-licence-covers).

## Headline numbers

| What | Count |
|---|---|
| Tools | 8 |
| Searchable documents (server-reported) | 140: 122 genre documents and 18 camera guides |
| Genre entries in the taxonomy (leaf genres) | 116 |
| GDK taxonomy tree | 5 categories, 13 subcategories, 116 genres |
| PlayDreams taxonomy tree | 352 nodes: 4 categories, 16 genres, 118 subgenres, 6 topics, 208 variants |
| Taxonomy nodes that point at a GDK document | 122 |
| Example games named in the taxonomy | 288 (on 181 nodes) |
| Vendor-name aliases for search | 167 |
| Camera guides | 18 (10 in 2D, 8 in 3D), each with GDScript |
| Deep design guides | 81 of the 116 genres, up to 9 sections each, plus a hyper-casual family guide and specialist supplements (match-3 has 6) |
| Feature design template | 1 (KPI-focused) |
| Content version | `2026.11.29-1`, published 2026-11-29 |

Why 140 and not 116? The 116 are the genre entries in the tree. Six more are the match-3 supplements, so 122 genre documents. The other 18 are the camera guides.

## The genre tree

Two views of the PlayDreams Taxonomy, both from `gdk_get_taxonomy`.

**GDK view (default).** The id layout every other tool uses: `category/subcategory/genre`, for example `casual/puzzle/match-3`.

| Category | Subcategories (genres) | Genres |
|---|---|---|
| Casual | arcade 7, hyper-casual 7, lifestyle 7, adventure 1, puzzle 33, simulation 11 | 66 |
| Mid-core | rpg 11, shooter 8, horror 2, strategy 8, action 7 | 36 |
| Card games | (flat) | 4 |
| Casino | (flat) | 5 |
| Sports and driving | driving 2, sports 3 | 5 |

Puzzle alone is 33 genres: match-3, collapse, bubble shooter, merge, block, jam and unblock, screw puzzle, sort, tile-matching solitaire (mahjong, triple tile), hidden objects, word games and more. Some entries are families with a stated split axis, and they say what they are not. Triple tile match, for example, says it is not match-3 and that grid and cascade recipes do not apply.

**PlayDreams view (`view: "playdreams"`).** An extended industry-standard taxonomy, four levels deep: category, genre, subgenre, then variant or topic. 258 of the 352 nodes are PlayDreams additions; 94 follow the industry trees. Every node has aliases (so "Candy Crush" finds match-3), most have a definition (264) and example games, and 122 point at a GDK document. `root` returns one subtree and `include_variants` adds the 208 variant nodes. The full tree with variants is about 270,000 characters, so ask for a `root`.

`gdk_search_genres` searches names, tags, summaries, variants, aliases and example games. A hit through a variant adds a `matchedVia` field. Example: "candy crush" returns `casual/puzzle/match-3`, score 90.

## What one genre entry holds

`gdk_get_genre_details` returns one document per genre. Checked on `casual/puzzle/match-3` and `mid-core/rpg/action-rpg`.

- **21 fixed fields:** description, player fantasy and audience, core rules, core loop, session shape, win and lose conditions, additional rules, common input, camera and perspective, screens and popups with the usual flow, power-ups and boosters, metagame, retention hooks, themes, platforms and monetization, additional features, level design and balance, key metrics, common pitfalls, classic and modern examples, and an AI image prompt.
- **Design axes table:** the choices where shipped games differ, and what each value implies. Action RPG has six (business model, structure, control depth, party, power source, social). Match-3 has seven.
- **Variants, cross-references, implementation reference.** Cross-references say which neighbours are the same lineage and which are not. The implementation reference is engine-neutral and points at the Godot recipes by name.
- **Reference screens.** Store screenshots of shipped games, with notes on HUD and layout. For layout and readability only, never art to copy. Open one with `node .playdreams/scripts/gdk-screen.mjs <url>`.
- **Volatility tags.** Each claim is `[STABLE]`, `[VOLATILE, date]` or `[HYPOTHESIS]`. Volatile claims carry an inline citation and a dated source list at the end. So the agent knows which facts to re-check.

## Design guides

`gdk_get_game_design_guide` goes deeper than the entry: the how and why, not the what.

- **Match-3 guide:** nine sections (core loop, psychology, sub-genre analysis, mechanics, balance, retention, monetization, difficulty curve, testing). It carries concrete tables: move counts per level type, difficulty zones with win rates per level range, a day-1-to-7 retention plan, live-ops event formats, revenue stream shares and testing targets.
- **Match-3 supplements:** six more documents on level design, blockers, special pieces, difficulty, metagame and art.
- **Action RPG guide:** nine sections (combat, progression, loot and equipment, world, skills, difficulty, UI and UX, monetization). It ends with a Godot implementation appendix: health, hurtbox and hitbox components, a status-effect resource, an entity component layout.

Coverage across the guides, by theme:

- **Economy and monetization:** revenue streams, the ads-first against IAP-first split, near-win design, currency tuning, ethical and predatory practice side by side.
- **Retention and live ops:** day-by-day hooks, events, passes, leagues, team features.
- **Level design and difficulty:** levers ranked by strength, difficulty bands, the sawtooth curve, bot testing and A/B targets.
- **UX:** screens and popups per genre, HUD layouts, input schemes, feedback.
- **Metrics:** named KPIs and target ranges.

## Cameras

`gdk_get_available_cameras` lists 18 types. `gdk_get_camera_guide {dimension, type}` returns parameter ranges, tuning notes, controls for web and mobile, a GDScript implementation and a scene layout.

- **2D (10):** fixed-area, free-pan-rts, multi-target, orientation-flip, rail-path, room-based, side-scrolling, split-screen, static, top-down.
- **3D (8):** first-person, fixed-camera, free-camera, isometric, over-the-shoulder, tank, third-person, top-down.

The side-scrolling guide, for one, covers follow axes, four elasticity modes, a look-ahead variant and a dead-zone variant. Ranges, not fixed values: tune by feel.

## Feature template

`gdk_get_feature_template` returns a KPI-focused spec skeleton: overview, measurable objectives (retention, monetization, and a counter-metric that must not degrade), risks, non-goals, client, visual, backend, analytics and admin sections, numbered acceptance criteria and a results block.

## Who uses it

- **Civi** (game designer) and **Dani** (growth lead) have all eight tools in their agent definitions.
- **`gds-create-game-brief`:** discovery runs `search_genres`, then `get_genre_details`, then `get_game_design_guide`.
- **`economy-model-generation`:** genre benchmarks come from the matching guide.
- **`growth-model-generation`:** resolves the genre id through `search_genres`.
- **`reference-game-intake`:** resolves the reference game's genre.
- **`store-listing-authoring`:** category wording.
- **`/new-game`, `/setup-game`:** start discovery through Civi with this service as input.

The routing and the failure table (what each error means and what the agent does) are in `.playdreams/agent-extensions/_game-design-knowledge.md`. The tool list is pinned in `.playdreams/mcp-contracts/pd-gdk.tools.json`. The reference is advice, never a rule: it does not override what you want.

## Key and offline

- **Needs a PD key.** The free 7-day trial starts by itself on the first call. See [Sign-in and keys](sign-in-and-keys.md).
- **Offline:** only the PlayDreams Taxonomy (GDK view), as `.playdreams/genre-taxonomy.fallback.json` (116 genres). `gdk_get_taxonomy` and `gdk_search_genres` fall back to it when the service cannot answer. Genre details, guides and camera guides are online-only.
- **Game code templates are separate and online-only.** The catalog is served through `templates_*`, not this service.
- **Market data is separate too.** Live chart data comes through `civcharts_get`. See [Market data](market-data.md).

## Takeaways

- **Broad:** 116 genres in 5 categories, from hyper-casual to 4X, with the 352-node PlayDreams Taxonomy behind the search.
- **Deep:** each genre has an entry, 81 have a deep guide and, for the big ones, supplements with numbers you can tune against.
- **Honest about age:** volatile facts are dated and cited.
- **Costs a key:** the trial is enough to try it.
