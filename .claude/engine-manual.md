<!-- GENERATED from .playdreams/engines/godot/doctrine.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->

## Godot engine manual

The harness checks, by name, on Godot:

- **Write check:** the write-time hook checks every `.gd` write (Godot-3 syntax, security, autoload `class_name`; `# validate-allow: <rule-id>` acknowledges a finding).
- **Compile check:** the `validate` skill's compile gate is compile-truth: project-wide `node .playdreams/scripts/godot-import.mjs`, then a one-file GUT run. Never `godot --check-only` (autoload blind spot).
- **Tests:** GUT (`_gut-testing.md`) — green before merge. `test-first.mjs` command: `-s addons/gut/gut_cmdln.gd -gtest=<file> -gexit`.
- **Start check:** `boot-smoke`.
- **Capture:** `capture-screenshot`.
- **Plans:** GDScript plan rules are in `_gut-testing.md` § Plan checks.

| Engine deep-dive (`.playdreams/engines/<engine>/agent-extensions/`) | Topic |
|---|---|
| `godot/coding-standards.md` | Godot 4.6+ style guide + per-version deltas. **Read before writing GDScript.** |

- **Web** (browser iframes; full rule set `security-guardrails.md`, Godot/HTML5 scope): no
  `OS.execute`/`shell_open`, no dynamic `JavaScriptBridge.eval` or `Expression.execute` on user input,
  `user://` paths only, HTTPS only, COOP/COEP for SharedArrayBuffer (`_web-runtime-smoke.md`), never
  embed secrets in exported code.
- **Code templates:** the catalog holds mahjong, match-3, bubble-shooter, flappy, arrow-puzzle,
  character-creator, tanks-3d and more; `.playdreams/code-templates/` holds only shared helpers.
  **EXTEND** also with child nodes, signals and new `.tscn` screens. **NEVER** replace `Sprite2D`
  with `_draw()`, or `.tscn` scenes with programmatic `.new()`+`add_child()`.
