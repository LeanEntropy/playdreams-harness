<!-- on-demand: build-vs-addon decision protocol for Godot. Read before recommending addons. -->
# Godot Addon Library — usage notes

Curated Godot 4.x addon catalog via the `pd-godot-engineering` MCP (`search_addons`,
`get_addon_details` — schemas load with the tools). This file is the decision protocol:

## When to search before building custom

Dialogue systems · state machines / behavior trees · camera controllers · save/load systems ·
localization · testing frameworks · input remapping.

## Web compatibility (hard rule)

Games export to HTML5 — **always filter `web_compatible=true`**; native-only addons (filesystem,
threads, etc.) break web builds.

## Workflow

Identify the functional need → `search_addons(query, web_compatible=true)` → `get_addon_details` for
top candidates → present an `addon_choice` block → user approves → follow `install_instructions`.
No suitable addon → build custom.

## Addon Choice Block (output contract)

When recommending an addon, output an `addon_choice` block so the user sees an interactive summary:

```
<addon_choice>
{
  "id": "dialogic-2",
  "name": "Dialogic 2",
  "description": "Full dialogue editor with branching, variables, and timeline system",
  "install_complexity": "medium",
  "pros": ["Visual editor", "Branching support"],
  "cons": ["Learning curve"],
  "web_compatible": true
}
</addon_choice>
```
