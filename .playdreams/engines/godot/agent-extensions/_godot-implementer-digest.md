<!-- The Godot standards digest an implementer brief carries (hooks/implementer-brief.mjs, on by default).
Kept small on purpose: implementer-brief.test.mjs bounds it at 1,500 estimated tokens. The full rules
stay in coding-standards.md; this file only names the ones an implementer breaks most. -->
**Godot standards digest.** Full rules: `.playdreams/engines/godot/agent-extensions/coding-standards.md`
(read it before your first `.gd` write). Real APIs: `template-api.json` at the game root (singletons,
autoloads, global classes); call only what it or the target file declares, never a guessed method.

- **Version first.** Read `config/features` in `project.godot`; apply each delta block in
  coding-standards.md whose version ≤ that version. Never rewrite the declared version.
- **Godot 4 syntax only:** `@export`, `@onready`, `await`, `signal.connect(callable)`,
  `signal_name.emit()`, `CharacterBody2D/3D`, `Node3D`, `super()`. Never the 3.x forms.
- **Static typing everywhere:** every variable, parameter and return carries a type
  (`var hp: float = 100.0`, `Array[Item]`, `func hit(n: int) -> void`). A typed-return override on 4.7+
  must end in an explicit `return`.
- **Naming:** `PascalCase` classes, `snake_case` funcs/vars/files, `SCREAMING_SNAKE_CASE` constants,
  past-tense signals (`health_changed`), `_private` members; one `class_name` per file, file name =
  class name in snake_case.
- **Never shadow a Node built-in** (`set_owner`, `get_path`, `get_parent`, `set_name`): use a domain name.
  Match built-in return types exactly (`AStar2D.get_id_path()` is `PackedInt64Array`).
- **Config over hardcoding:** tunables go in `@export` vars or a `.tres`; a committed resource value
  overrides the script default, so read the shipped `.tres`/`.tscn` before claiming a value is missing.
- **Scenes (`.tscn`):** header `format=3`, then all `ext_resource`, all `sub_resource` (defined before
  use), nodes, connections. Paths are case-sensitive. Extend template scenes; never replace a `.tscn`
  with `.new()` + `add_child()` or a `Sprite2D` with `_draw()`.
- **`project.godot`:** read before editing, keep `config_version=5`, never hand-generate it.
- **Engine traps:** an unset shader uniform reads `null`; a same-named node added while its predecessor
  is queued for deletion gets renamed (keep a reference); a missing key on a `const` Dictionary is a
  parse error (use `.get()` in a red test).
- **GUT tests:** set up in `before_each`; create nodes with `add_child_autofree()` and end with
  `assert_no_new_orphans()`; `watch_signals()` + `assert_signal_emitted()` for events; `await
  get_tree().physics_frame` for physics, never a timer; inject a `RandomNumberGenerator` with a fixed
  `seed`.
- **Compile truth** is the `validate` skill plus `node .playdreams/scripts/godot-import.mjs`;
  never `godot --check-only` (it misses autoloads). Runtime truth is `boot-smoke` (`run-smoke.mjs`).
