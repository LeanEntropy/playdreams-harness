<!-- on-demand: implementation workflow over the pd-godot-engineering MCP. Read before implementation. -->
# Godot Game Engineering — usage notes

Tested, genre-specific implementation knowledge via the `pd-godot-engineering` MCP (25 tools —
schemas load with the tools; inventory: `mcp-quick-reference.md`). This file is the workflow:

## Implementation workflow

1. Approved design → `get_implementation_blueprint(genre_id)` — call **FIRST** (build order, collision
   layers, input actions, physics, autoloads, display settings).
2. Blueprint hints at a technical design → `get_technical_design(genre_id)` (signal flows, system
   interactions, constraints).
3. `/write-plan` from blueprint + technical-design data.
4. For each system in `build_order`: `get_system_recipe(system, genre_id)` → create scene tree → write
   GDScript → configure `project.godot` → run the recipe's verification checks → on failure consult its
   `error_recovery` → next system. (The write hook auto-validates every `.gd`.)
5. Wiring verification (cross-system check) → trigger build.

## If no recipe exists

Context7 MCP for the Godot API docs matching this project's version (`_godot-docs.md`) → search the
project for similar existing code → build from Godot
fundamentals (the validation hook still catches 3.x syntax).
