<!-- on-demand: Context7 library IDs for the Godot API docs. Read when looking up Godot APIs. -->
# Godot Documentation (Context7)

Look up Godot APIs, classes, and code examples via Context7. **The library ID must match the
project's own version** — engine version is per-project, so read `config/features` in that
project's `project.godot` before choosing:

| Project declares | Library ID | Notes |
|---|---|---|
| `"4.8"` | `/websites/godotengine_en_4_8` | 4.8 postdates all model knowledge; if the library is absent, use the nearest lower one plus `docs.godotengine.org/en/4.8/` |
| `"4.7"` | `/websites/godotengine_en_4_7` | 4.7 postdates all model knowledge — always verify here rather than carrying a 4.6 API forward on assumption |
| `"4.6"` | `/websites/godotengine_en_4_6` | 8,000+ code snippets |

**Usage:** Call `mcp__context7__query-docs` with the matching library ID and a specific query (e.g., "CharacterBody2D move_and_slide velocity").

**Important:** Godot 4.x has breaking changes from 3.x, and 4.7 has its own deltas from 4.6. See
`coding-standards.md` for both sets of traps, and `../VERSION.md` for the supported-version policy.
