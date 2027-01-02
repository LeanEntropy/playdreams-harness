# Coding Standards

These standards apply to ALL code you write for this game project.

## Godot 3.x Traps (the most-fired rules — DO NOT USE left side)

| Godot 3.x (WRONG) | Godot 4.x (CORRECT — identical on 4.6+) |
|---|---|
| `export var` | `@export var` |
| `onready var` | `@onready var` |
| `yield()` | `await` |
| `connect("signal", obj, "method")` | `signal.connect(method)` |
| `emit_signal("name")` | `signal_name.emit()` |
| `KinematicBody2D` | `CharacterBody2D` |
| `KinematicBody` | `CharacterBody3D` |
| `Spatial` | `Node3D` |
| `PRESET_TOP_CENTER` | `PRESET_CENTER_TOP` |
| `.func_name()` (parent call) | `super()` |

## Godot 4.6 → 4.7 deltas (apply every delta block whose version ≤ the project's version)

Godot 4.7 (stable, 2026-06-18) is tested; 4.6 is the floor,
still fully supported, and newer versions are accepted (see `../VERSION.md`). Engine version is
**per-project**, so never assume:
- **Read `config/features` in `project.godot` first.**
- Apply each delta block whose version is ≤ the project's version: the 4.7 deltas on 4.7 and 4.8
  projects, the 4.8 deltas on 4.8. On a 4.6 project the left column below is correct.
- On a version newer than the newest block (untested), apply every block and also read that
  version's official migration guide.
- On a new major, treat every API as unverified.

These are the code-facing traps an agent actually writes — they do
NOT fire in the `validate-gdscript` hook (it can't know a project's version), so get them right
by hand. **4.7 postdates model knowledge — verify every 4.7 API against the 4.7 docs / Context7
`/websites/godotengine_en_4_7`.**

| Concern | 4.6 way | 4.7 way (4.7+ project) |
|---|---|---|
| `RichTextLabel.add_image()` / `update_image()` size flags | `width_in_percent`/`height_in_percent` **bool** args; `width`/`height` **int** | `width_unit`/`height_unit` taking the `RichTextLabel.ImageUnit` **enum**; `width`/`height` are **float**. Update mask `ImageUpdateMask.UPDATE_WIDTH_IN_PERCENT` → `UPDATE_WIDTH_UNIT` |
| Overriding a method that has a typed return | override body may fall through without returning | override **must** include an explicit `return` — the typed return is now inherited, and a fall-through **fails to parse**. (4.6 code that overrode a typed-return method without returning can break on 4.7) |
| Mouse/keyboard input device id | `if event.device == 0:` | `if event.device == InputEvent.DEVICE_ID_MOUSE:` / `== InputEvent.DEVICE_ID_KEYBOARD` — the literal `0` is no longer these devices |
| Writing one element of a packed-array **property** | element-set also fired the property's whole-array **setter** (side effects ran) | element-set **no longer** calls the whole-property setter (**SILENT** behavior change). If you relied on a setter to react, re-assign the whole array (`arr[i] = v; my_prop = arr`) or move the logic |
| `Object.is_class(name)` argument | `String` | `StringName` — prefer a `&"..."` literal (`obj.is_class(&"Node2D")`) |
| New-project `project.godot` defaults | 2D stretch mode `disabled`; stretch aspect `keep`; font hinting `1` | 2D stretch mode `canvas_items`; stretch aspect `expand`; font hinting `3`. Match these when **creating** a 4.7 `project.godot`; don't rewrite an existing project's declared values |

Smaller 4.7 API type/signature shifts to verify before use on a 4.7 project (all from the 4.7
migration guide): `OptimizedTranslation.generate()` `void`→`bool`; `Animation.length`
`float`→`double`; `Control.accessibility_live` enum moved `DisplayServer`→`AccessibilityServer`;
`ImageTexture`/`PortableCompressedTexture2D` `get_format()` moved up to the `Texture2D` base;
`EditorSceneFormatImporter` `IMPORT_*` consts → `ImportFlags` enum; tighter shader preprocessor.
Non-GDScript but worth knowing on 4.7 physics/rendering: Jolt `WorldBoundaryShape3D` plane sign
reversed, `SoftBody3D` mass default `0`→`1kg`; `CanvasItem` lines drop the AA feather;
`LinearToSRGB` no longer clamps to `[0,1]`. CLI/headless and web/HTML5 export are UNCHANGED from
4.6; Android OBB support was removed. Migration guide:
`https://docs.godotengine.org/en/4.7/tutorials/migrating/upgrading_to_godot_4.7.html`.

## Godot 4.7 → 4.8 deltas (apply on a 4.8+ project)

4.8 is tested (2026-12-20; see `../VERSION.md`).
Context7: `/websites/godotengine_en_4_8` if present, else the nearest lower lib +
`docs.godotengine.org/en/4.8/`. Migration guide:
`https://docs.godotengine.org/en/4.8/tutorials/migrating/upgrading_to_godot_4.8.html`.

- A script may not `extends` its **own inner class**; extend by path (`extends "res://..."`).
- Node3D `_enter_world` / `_exit_world` are **removed**; use
  `_notification(NOTIFICATION_ENTER_WORLD / NOTIFICATION_EXIT_WORLD)`.
- `ClassDB.can_instantiate("<class_name>")` **no longer sees global script classes**; use
  `ProjectSettings.get_global_class_list()`.
- `AnimationNodeBlendSpace2D.triangles` is **removed**.
- `Skeleton3D.reset_bone_pose(s)` takes an optional `reset_bone_skin_scale`; scaling a bone scales
  its direct child bones; there is a new `BoneSpaceAdjuster3D` and a bone `skin_scale`.
- OneShot / Transition / BlendSpace1D/2D emit new signals; Makima interpolation is added.
- Text resources are written one property per line (re-save churn; the Project Upgrade Tool
  rewrites them).
- Alt+Enter `ui_toggle_fullscreen` and gyro auto-calibration are on by default.
- New-project defaults: Balloon focus, joypad ignored while unfocused, game embedded in the editor.
- C# needs .NET 10.
- `EditorInterface.get_editor_main_screen` is deprecated.
- SpinBox Format (prefix/suffix deprecated), TabBar Tab Sizing, Label/RichTextLabel automatic font
  size.

Changes the 4.8 migration guide does not name (found in Godot's source):

- **Headless window is 64x64** (4.7: 0x0) and its size can now be set. The headless safe area is empty,
  as in 4.7. Layout tests: set `get_window().size` first, and treat an empty safe area as no insets
  (`_godot-responsive-layout.md`).
- **`ScrollContainer` drags on touch events only.** Tests send `InputEventScreenTouch` and
  `InputEventScreenDrag`; a simulated mouse drag scrolls only with `emulate_touch_from_mouse` on. On web,
  lists may move about half as far per finger drag (reported, not verified): check them by hand.
- **Three new texture import settings:** `compress/high_quality_mode`,
  `mipmaps/preserve_alpha_test_coverage`, `mipmaps/alpha_test_threshold`. `.import` files change on the
  first import.
- **Android build template is new:** Android Gradle plugin 8.13.2, Gradle 8.14.5, and two library modules,
  `dataLib/` (now holds `res/` and `GodotApp.java`) and `fusedDepsLib/`. A template of 4.7 does not
  export with 4.8; see `_android-export.md`. `dataLib` names no Build Tools version, so Gradle asks for
  35.0.0: install it if the build cannot download it.

Export templates belong to one exact version: install those of 4.8. The command line and GUT work as in 4.7.

## Validator blind spots (the write-time hook passes; GUT parse / runtime fails)

The write-time GDScript hook checks syntax and obvious API misuse but does NOT model the Node method table or
built-in return types. These slip past it and fail only at GUT parse time or runtime — write them right
the first time:

- **Never shadow a Node built-in method.** A custom `set_owner` / `get_owner` / `get_path` /
  `get_parent` / `set_name` (etc.) on a `Node` subclass overrides the engine method; calling it on a
  `Node`-typed reference is a parse/runtime failure. Use a domain name — `claim_cell` / `assign_owner` /
  `find_path` — never the built-in's name.
- **Match built-in return types exactly.** e.g. `AStar2D.get_id_path()` returns **`PackedInt64Array`**,
  not `PackedInt32Array`; assigning to the wrong packed type is a parse/runtime failure the validator
  misses. Check the documented return type before annotating the receiving variable.

## Configuration Over Hardcoding

**CRITICAL:** Never hardcode game variables. Always use configuration files.

### What Must Be Configurable

Player stats, enemy stats, game balance, physics values, timing, economy, progression.

### How to Implement

Use `.tres` Resource files:

```gdscript
# config/player_config.tres
class_name PlayerConfig
extends Resource

@export var max_health: float = 100.0
@export var move_speed: float = 300.0
```

```gdscript
# player.gd
@export var config: PlayerConfig
func _ready() -> void:
    health = config.max_health
```

Store config files in `config/` at the project root.

### Exceptions

These MAY be hardcoded: mathematical constants (PI, TAU), engine-required values (Vector2.ZERO), single-use magic numbers with clear comments.

## project.godot Rules

**NEVER create or overwrite project.godot without these REQUIRED elements:**

```ini
config_version=5

[application]
config/features=PackedStringArray("<engineVersion>", "GL Compatibility")
```

- `config_version=5` MUST exist -- Godot 4.x crashes without it
- The features version MUST equal this project's declared version — read it from `scope-state.json`
  `engine.engineVersion` (or the existing `project.godot`), **never hardcode a literal**. On a fresh
  project with no declaration, use the ACTIVE binary's major.minor
  (`node .playdreams/scripts/engine-version.mjs`); with no binary, STOP and ask the user which
  version they will use, or suggest installing the latest Godot release. Never
  change the token of an existing game: only `$upgrade-engine` does, when the user chose it.
- **If editing:** Read first, preserve all existing content
- **If creating:** Copy from a working template, never generate from scratch

### Working with Template Singletons

BEFORE writing code that uses global APIs:
1. Check the template's "Available Singletons" section (its `CLAUDE.md` or README)
2. Use exact method names from the documentation
3. Don't invent new logging/utility APIs -- use what exists

## Right-to-left layout

**An English-only game with zero translations still mirrors its entire UI on a Hebrew or Arabic
device.** This shipped to Google Play and was found by a user, not by us — no screenshot the harness
takes is in an RTL locale, so the visual gate passes while the game is broken for a whole locale class.

Why, verified against the 4.6/4.7 engine source (not the class reference, which is stale here):

- `TranslationServer::setup()` seeds the **application** locale from `internationalization/locale/test`
  if non-empty, else from `OS.get_locale()`. No debug guard — a shipped build takes the device locale.
- `internationalization/rendering/root_node_layout_direction` defaults to `0`, and `0` means *from the
  application locale*. (`1` = LTR, `2` = RTL, `3` = from the system locale.)
- `Control.is_layout_rtl()` resolves `0` via `TranslationServer.get_locale()` **raw** — there is no
  "only if a translation is loaded" filter, whatever `LAYOUT_DIRECTION_APPLICATION_LOCALE`'s docs say.
- Godot treats `ar dv he fa ff ku ur` as RTL, matched on the language subtag.

So: `OS.get_locale()` = `"en_US"`, `TranslationServer.get_locale()` = `"he"`, `root.is_layout_rtl()` =
`true` — and every plainly-anchored `Control` flips, fixed-offset slots included.

**Pin the locale, not the direction.** Register this **first** in `[autoload]`, ahead of everything else:

```gdscript
# autoload/app_locale.gd — registered FIRST in [autoload]
extends Node

const APP_LANGUAGE: StringName = &"en"

func _init() -> void:
    TranslationServer.set_locale(String(APP_LANGUAGE))
```

`_init()`, not `_ready()`: autoloads are built before the main scene, so no `Control` has resolved its
layout direction yet. Pinning `root_node_layout_direction = 1` also stops the mirroring and the checker
accepts it — but it is a constant someone must find and rip out the day a language selector ships, and
it freezes menus LTR forever. `set_locale()` is the same seam that selector will use.

**Then declare which layers must never mirror — in any language, ever.** Board, tray and HUD have fixed
spatial semantics; menus should mirror once real localization exists. That call is yours to make per
layer, and it must be *made*, not inherited:

- Statically-authored roots: set `layout_direction = 2` (`LAYOUT_DIRECTION_LTR`) on the top-level
  `Control` **in the `.tscn`**, so the intent is visible in the editor.
- Runtime-built nodes: pin them in code before any UI builder runs, and keep covering nodes added
  later — walk the layer's children setting `layout_direction = Control.LAYOUT_DIRECTION_LTR`, and
  connect `child_entered_tree` to do the same for new ones.

**Never drive a progress fill from `size`.** Writing `size` re-derives the node's offsets from an
already-mirrored position and mirrors it a *second* time: the fill escapes its track and grows from the
wrong end. Make the fill a **child** of the track, anchor it to the leading edge, and drive
`offset_right` — that routes through Godot's layout pass instead of bypassing it:

```gdscript
# WRONG — bypasses the layout pass, double-mirrors under RTL
_fill.size.x = _track.size.x * t
# RIGHT — _fill is a child of _track, anchored to the leading edge
_fill.offset_right = _track.size.x * clampf(t, 0.0, 1.0)
```

The checker only flags the *animated* form (`tween_property(x, "size:x", …)`); a one-off
construction-time `panel.size = Vector2(w, h)` is normal and is not reported. Sizing a fill on every
progress update is the bug, and telling those apart needs a human — so it is written here, not checked.

**Never hand-roll BiDi.** No `reverse()` on displayed text, no manual character-order swaps. Godot's
TextServer shapes bidirectional text; reversing it double-reverses under a real RTL locale and mangles
mixed-direction runs everywhere. Force a specific run with `Control.text_direction` if you must.

**Lock it with a test.** A pin nobody asserts gets "simplified" away silently. A GUT test should assert:
boot locale is the pinned one and `root.is_layout_rtl()` is `false`; forcing locale `"he"` **does** flip
`root.is_layout_rtl()` to `true` (this is what fails if someone replaces the seam with a setting); and
every gameplay `Control` still reports `is_layout_rtl() == false` under that forced locale.

**Real RTL support is a different job.** All of the above is defensive correctness for an English-only
game. Actually shipping Hebrew or Arabic also needs fonts with those glyphs — Latin-only Google Fonts
render tofu — and `internationalization/rendering/text_driver` left at the default (`TextServerFallback`
cannot do RTL typesetting at all). Declaring an RTL locale in
`internationalization/locale/translations` turns the locale-pin check off, because from then on
mirroring is the point.

Checked by `node .playdreams/scripts/godot-decidable-rules.mjs` (run by the `validate` skill). Everything
above that the checker does *not* enforce — which layers count as gameplay, whether an icon should
mirror, construction-time vs per-update sizing — is judgment, and lives here on purpose.

## Scene File Rules (.tscn)

**Required structure order:**
1. `[gd_scene load_steps=N format=3 uid="..."]` header
2. ALL `[ext_resource ...]` declarations
3. ALL `[sub_resource ...]` definitions
4. ALL `[node ...]` declarations
5. `[connection ...]` signal connections (if any)

**Sub-resources MUST be defined BEFORE referenced.**

## Build Gotchas

- **Case-sensitive paths:** `res://scenes/Main.tscn` != `res://scenes/main.tscn`. Match exact case.
- **A committed resource value overrides the script default.** An `@export` default is what a NEW instance gets; a value saved in a `.tres`/`.tscn`/`.cfg` is what the shipped game runs. Before claiming a feature or value is missing (a "roadmap" pass, a balance change), read the committed resource and the shipped content under `config.gameDir` (levels, tables, `data/*.json`) — the thing is often already there.
- **Scene format:** Godot 4 scenes require `format=3` in the header
- **export_presets.cfg:** Managed, not fully auto-generated. The **Web** preset is auto-generated — don't hand-edit it. **Android/iOS presets are intentional and committed** (package id, icons, orientation, signing, mobile texture compression) — edit those deliberately for the project's declared mobile targets. Never commit signing secrets (Android keystore / iOS provisioning).
- **Ad-hoc `godot`/`$GODOT_BIN` bash calls must NOT trust the bare OS-env `GODOT_BIN`.** The real OS env var can be a stale/wrong engine (e.g. OS-env points at `4.6.2` while the project targets `4.7`), so a raw `"$GODOT_BIN" --headless …` compiles or exports against the wrong engine and passes locally while shipping the wrong build. The runner scripts (`run-smoke`/`run-capture`/`export-*`) already load the harness `.env` `GODOT_BIN` — `.env` wins over OS env — via `jen-config.mjs` `loadEnvLocalWins`; a manual bash invocation is the gap. Resolve the binary from the harness `.env` the same way (or just use the runner), never from the ambient shell var. Cross-ref `_godot-mcp-preflight.md` (the same real-OS-var caveat bites the GoPeak bridge) and `.playdreams/scripts/jen-config.mjs`.

## Engine gotchas (proven in real projects)

- **An unset shader uniform reads back `null`.** `get_shader_parameter()` returns `null`, not the declared default, until the uniform is set — set it explicitly or null-check.
- **Reparenting a sprite out of a rig drops what it inherited.** Moved into the world y-sort, it no longer gets the rig's visibility (a death clip hiding the rig) or modulate chain (hit flashes). Nothing errors; carry both over yourself.
- **A same-named node added while its predecessor is queued for deletion is auto-renamed** (`@Node2D@N`), so lookups by name or name prefix miss it. Keep a reference, or `remove_child()` the old node before `queue_free()`.
- **`set_size()` right after a theme font override clamps to the stale cached minimum.** Call `update_minimum_size()` first.
- **Built-in input actions bind bare letters.** Godot 4.6 binds `H` (keycode 72) to `ui_filedialog_show_hidden`; check `InputMap` itself before choosing a debug key, not the documented defaults.
- **A negative-width texture rect draws mirrored IN PLACE, but `Rect2.abs()` moves it one width left.** Overlap/hit tests on a flipped sprite must not use `.abs()` of its draw rect.
- **Godot's JSON does not round-trip every full-precision float** (a saved `83.333…` reloads different). Round tuning values on save, or compare with a tolerance.
- **A missing key on a `const` Dictionary is a PARSE-time error** (`RULES.DAMAGE["talon"]`), so a test-first red for a new key breaks the whole file. Use `.get("talon")` in the test, or add the key first.

## File Section Order

Follow Godot's official GDScript style guide ordering:

1. `@tool`                       (if editor script)
2. `@icon("res://...")`          (if custom icon)
3. `class_name MyClass`          (if registered)
4. `extends ParentType`          (if extending a built-in)
5. `## Docstring`                (class description)
6. signals
7. enums
8. constants (`const`)
9. `@export` variables (organize with `@export_group` / `@export_subgroup`)
10. public variables
11. private variables (`_prefixed`)
12. `@onready` variables
13. `_init()`
14. `_ready()`
15. remaining virtuals (`_process`, `_physics_process`, `_input`, `_unhandled_input`, etc.)
16. public methods
17. private methods (`_prefixed`)
18. inner classes / subclasses

**4.6 limitation:** `@export_category` fails to render in nested resources (Array elements, nested `@export`). Use `@export_group` / `@export_subgroup` in those cases (godot#116034). *On a 4.7 project: verify against 4.7 — status unconfirmed (the 4.7 migration guide does not mention this fix).*

## Naming

- Classes: `PascalCase` (`class_name PlayerCharacter`)
- Functions and variables: `snake_case` (`func calculate_damage()`, `var current_health`)
- Constants: `SCREAMING_SNAKE_CASE` (`const MAX_SPEED: float = 500.0`)
- Signals: `snake_case`, past tense (`signal health_changed`, `signal died`)
- Enums: `PascalCase` for the name, `SCREAMING_SNAKE_CASE` for values:
  ```gdscript
  enum DamageType { PHYSICAL, MAGICAL, TRUE_DAMAGE }
  ```
- Private members: underscore prefix (`var _internal_state: int`)
- One `class_name` per file; file name matches class name in `snake_case` (`player_character.gd` -> `class_name PlayerCharacter`)

## Static Typing (Required)

All variables, parameters, and return types must carry type annotations.

```gdscript
var health: float = 100.0              # YES
var inventory: Array[Item] = []        # YES - typed array
var health = 100.0                     # NO  - untyped

func take_damage(amount: float, source: Node2D) -> void:    # YES
func take_damage(amount, source):                            # NO

@onready var health_bar: ProgressBar = %HealthBar           # YES - typed + unique-name access
@onready var sprite: Sprite2D = $Visuals/Sprite2D           # YES - typed path
```

## Signal Architecture

```gdscript
# Declare with typed parameters
signal health_changed(new_health: float, max_health: float)
signal item_added(item: Item, slot_index: int)

# Emit (4.x syntax)
health_changed.emit(50.0, 100.0)

# Connect via Callable (compile-time validated). Prefer in _ready():
func _ready() -> void:
    health_component.health_changed.connect(_on_health_changed)

# One-shot (auto-disconnects after first emission)
button.pressed.connect(_handle_once, CONNECT_ONE_SHOT)
```

**Conventions (following Godot community consensus):**
- Signals for upward awareness (child emits, ancestors react)
- Direct method calls for downward control (parent -> child)
- Keep signal chains shallow. If a signal bubbles through 3+ nodes, use a shared autoload event bus
- Avoid signals for synchronous request-response -- use methods
- Disconnect manually from signals to long-lived objects (autoloads) in `_exit_tree()`. Tree-internal signals auto-clean on node free.
- Prefer code connections for game-logic signals (grep-able). Editor connections are acceptable for simple UI-to-UI wiring.

**4.6 gotcha:** `CONNECT_ONE_SHOT` may fail to disconnect if the reference is freed during signal resolution (godot#71998). Rare, but worth knowing. *On a 4.7 project: verify against 4.7 — status unconfirmed (the 4.7 migration guide does not mention this fix).*

## Coroutines and Async

```gdscript
# Basic await
await get_tree().create_timer(1.0).timeout
await animation_player.animation_finished

# Defensive self-validity check -- the node may be freed during the await
func do_work() -> void:
    await get_tree().create_timer(0.5).timeout
    if not is_instance_valid(self):
        return
    # continue safely

# Expose completion as a Signal so callers can await
signal work_done

func trigger_work() -> void:
    _begin_async_work()
# caller: await obj.work_done
```

For readability, extract long await sequences into named helper functions.

## Performance Idioms

```gdscript
# 1. Cache node references with @onready -- never get_node() in _process
@onready var sprite: Sprite2D = %Sprite                # YES

# 2. StringName literals for frequent string comparisons
if event.is_action_pressed(&"jump"):                   # YES - StringName literal
if anim_player.current_animation == &"idle":          # YES

# 3. Typed or packed arrays for sequential numeric data
var enemies: Array[Enemy] = []                         # typed
var positions: PackedVector2Array = []                 # packed -- fastest for numeric

# 4. Dictionary for O(1) lookup by key (unordered collections)
var enemies_by_id: Dictionary = {}
enemies_by_id[enemy.id] = enemy

# 5. Disable processing when idle
set_process(false)
set_physics_process(false)
# Re-enable only when there's work to do
```

**Rules:**
- Profile first; optimize by measurement. Frame budget at 60 FPS = 16.67ms.
- Consider GDExtension (C++/Rust) only for hot paths confirmed as bottlenecks via profiler. No arbitrary call-count threshold.
- Cache calculations -- don't recompute the same value multiple times per frame.
- Use `VisibleOnScreenNotifier2D/3D` to disable off-screen processing.
- Use `MultiMeshInstance2D/3D` for large numbers of identical meshes.
- Use object pooling for frequently spawned/despawned entities (projectiles, particles, damage numbers) -- maintain a free-list and reset state instead of `queue_free` + instance.
- **GL Compatibility (web target):** `INSTANCE_CUSTOM` is Forward+ only — unavailable in GL-Compat `canvas_item` shaders. For per-instance MultiMesh tinting, set `MultiMesh.use_colors = true` + `set_instance_color()` and read `COLOR.r` in the fragment shader.

## Anti-Patterns (Avoid)

1. **Untyped variables or functions** -- disables compiler optimizations and warnings
2. **`get_node()` or `$NodePath` in `_process`/`_physics_process`** -- cache via `@onready`
3. **Deep inheritance trees (>3 levels)** -- prefer composition via child component nodes
4. **Signals for synchronous request-response** -- use methods
5. **String comparisons instead of enums or `StringName`** -- enums for closed sets, `&"..."` for identifiers
6. **Dictionaries for structured data** -- use a custom `Resource` subclass
7. **God-class autoloads** -- autoloads should be narrow single-responsibility (audio, save, events), not catch-all utility dumps
8. **Editor signal connections for game-logic signals** -- prefer code connections (trackable via grep). Editor connections fine for simple UI-to-UI
9. **Hardcoded pixel centers / absolute-anchored screens** -- author screens **responsive from the start**: use anchors, never a baked half-viewport constant (`x = 360`, `const _VIEWPORT_CENTER_X := 360`, `anchors_preset = 0` absolute panels). Baked centers snap to a fixed design size and drift off-center on every other aspect. Per-project stance (full recipe: `_godot-responsive-layout.md`): the **board fills**, **bars spread** to the physical edges, **panels stay proportioned cards** -- each keys off the real window size, not a literal

## Reachability: a grep is NOT proof that code is dead

**Never delete code as unreachable on the strength of a static search.** A zero-hit grep for a
scene, method or signal name means the name does not appear as a LITERAL — nothing more. In Godot,
three ordinary dispatch mechanisms make live code invisible to a literal search:

1. **`StringName`/`String` built at runtime.** `call(name)`, `callv()`, `emit_signal(name)`,
   `get_node(NodePath(base + id))`, `ResourceLoader.load(dir + "/" + key + ".tscn")` — the name is
   assembled from data, so it never appears at the call site. This is the one that bites: a live
   scene route was declared dead because grepping its name found zero callers.
2. **Dictionary / registry dispatch.** The method or scene sits as a VALUE in a table
   (`{"chest": _open_chest}`, a `Dictionary[StringName, PackedScene]`, a JSON/`.tres` data file
   keyed by id). The caller greps as `_handlers[key].call()`, naming nothing.
3. **Exported properties and project wiring.** A `@export var next_screen: PackedScene` set in the
   inspector lives in the `.tscn`/`.tres`, not in any `.gd`; the same goes for editor signal
   connections, `project.godot` autoloads and input actions, and `res://` paths in data files.

**What DOES constitute proof:**

- A **runtime observation** — the boot-smoke / a GUT test / a capture exercising the path with the
  suspect code instrumented (a `print`, an assert, a counter) and the instrument NOT firing across
  a run that reaches every entry point. That is the only positive evidence of deadness.
- Failing that, a search that is at minimum **content-wide, not `.gd`-wide**: grep `.tscn`, `.tres`,
  `project.godot`, `.json`/`.cfg` data and the id fragments a name could be assembled FROM
  (the bare id, not the full path), and `git log -S` for the removal that orphaned it.
- If neither is available, the code is **UNPROVEN, not dead** — leave it, or annotate it and let a
  real playthrough decide. Deleting on a grep has already cost a working authoring workflow.

## Autoloads

Autoloads (singletons) are for truly global state: `GameManager`, `AudioManager`, `SaveManager`, `EventBus`. Keep each narrow and single-responsibility.

### Rules (empirically verified in Godot 4.6.2)

1. **Never set `class_name X` on a script registered as autoload `X`.** Godot 4.6 rejects this with `Parse Error: Class "X" hides an autoload singleton`. Either drop the `class_name`, or give it a distinct name (e.g., `class_name GameManagerNode` with autoload entry `GameManager`).

2. **Direct autoload-name access works for everything** — methods, signals, constants, and variables. No `get_node("/root/...")` workaround needed in 4.6.
   ```gdscript
   GameManager.add_score(10)                    # method call
   GameManager.score_changed.connect(on_score)  # signal
   print(GameManager.MAX_SCORE)                 # constant
   print(GameManager.score)                     # variable
   ```

3. **Autoloads must not hold references to scene-specific nodes.** Autoloads persist across scene changes; a stored scene-node reference becomes a dangling pointer after the scene unloads.

4. **Typed access is optional and rarely needed.** Direct name access already has full static typing. If you need to pass an autoload reference around, give its script a `class_name` that differs from the autoload entry name, then:
   ```gdscript
   # scripts/game_manager.gd
   class_name GameManagerNode    # distinct from autoload entry "GameManager"
   extends Node
   ```
   ```gdscript
   # caller.gd
   var gm: GameManagerNode = GameManager
   ```

### Idiomatic pattern

```gdscript
# scripts/audio_manager.gd   (no class_name)
extends Node
signal music_changed(track: StringName)
func play_music(track: StringName) -> void:
    music_changed.emit(track)
```
```ini
# project.godot
[autoload]
AudioManager="*res://scripts/audio_manager.gd"
```
```gdscript
# any_caller.gd
AudioManager.music_changed.connect(_on_music_changed)
AudioManager.play_music(&"main_theme")
```

## Boot Scene Transition (defer the FIRST one)

**In `boot._ready()` or an autoload boot script, defer the FIRST scene transition by one idle frame.**
Never make a synchronous `change_scene_to_file()` / `change_scene_to_packed()` the first thing a boot
`_ready()` does — either await one frame first, or defer the call:

```gdscript
# YES — await one idle frame, then transition (check the returned Error)
func _ready() -> void:
    await get_tree().process_frame
    var err := get_tree().change_scene_to_file("res://scenes/main.tscn")
    if err != OK:
        push_error("scene change failed: %d" % err)

# YES — defer the call itself (it runs after tree setup completes)
func _ready() -> void:
    get_tree().change_scene_to_file.call_deferred("res://scenes/main.tscn")

# NO — synchronous first transition during tree setup (silently dropped on device)
func _ready() -> void:
    get_tree().change_scene_to_file("res://scenes/main.tscn")
```

**Why:** during initial `SceneTree` setup the boot node is still mid-`add_child`, so the tree is
blocked. A synchronous `change_scene_to_file` there schedules an engine-internal `remove_child` of the
outgoing node that is **silently dropped** — the swap never lands, the boot scene's clear-color stays on
screen, and the app shows a **blank screen on real devices** (Android defect D4). It is invisible in the
editor and on desktop, which is why it ships. Awaiting one idle frame (or deferring the call) lets tree
setup finish before the swap runs.

**Scope:** only the **FIRST** transition — the one that runs *during* tree setup — is at risk. Later
transitions fired from a tween, timer, signal, or button callback already run inside the main loop and
need no deferral. A write-time lint flags this heuristically (advisory only, never blocks).

## Scene Structure

- One `.tscn` per logical game object (player, enemy, HUD, ability)
- Keep scene trees shallow; deep nesting hurts performance and readability
- Name nodes descriptively (`HealthBar`, `HitboxArea`, not `Node2` or `Control`)
- Prefer composition (attach behavior via child nodes) over deep inheritance

## Backgrounds

- **Full-screen background = full-rect `TextureRect` with `stretch_mode = 6` (`KEEP_ASPECT_COVERED`).**
  Anchor it `PRESET_FULL_RECT`; it covers any window aspect automatically (crops the overflow, never
  letterboxes, never distorts). **Prefer this over a `Sprite2D` + manual `720x1280` cover-scale** —
  the code path recomputes a scale factor on every resize and drifts on off-design aspects; the
  `TextureRect` needs zero per-frame code. In `.tscn`, `stretch_mode = 6`; in GDScript,
  `texture_rect.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_COVERED`.
- Making a fixed-ratio game responsive across aspects (board fills, HUD bars spread, popups stay cards)
  is its own recipe: `_godot-responsive-layout.md`.
