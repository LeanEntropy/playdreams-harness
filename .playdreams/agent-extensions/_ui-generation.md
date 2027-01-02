<!-- on-demand: UI generation pipeline. Read when generating screens-spec.json from GDD, or generating Godot scenes from ui-spec.json. -->
# UI Generation Pipeline

Two-stage pipeline for turning game designs into production Godot UI scenes.

Visual quality bar for generated screens: the UI slop list in `personas/jen/ART_ETHOS.md` § Anti-Patterns.

**Pipeline flow:**
```
GDD / screen list  -->  [Screen Spec Generator]  -->  docs/screens-spec.json
                                                           |
                                           (Art director populates visual spec)
                                                           |
ui-spec.json(s)    -->  [Scene Generator]     -->  .tscn + .gd + .tres files
```

**Schemas:** `.playdreams/ui-schemas/screens-spec-schema.json` and `ui-spec-schema.json`

## Engine-agnostic design-system layer (templates) — above ui-spec

For reuse + tool-agnostic review, UI can be authored as an **engine-agnostic SEMANTIC design system**
that COMPILES to the Godot ui-spec below — so engine scenes become regenerable output and the design is
editable in Figma/HTML independent of the engine. Source of truth lives in the game at `docs/ui/`:

- `tokens.json` — semantic palette + typography (by role) + component `styles` (the shared theme base).
- `templates/<t>.template.json` — a reusable semantic component (e.g. `confirm-dialog`) with named `slots`.
  Element `node` values are SEMANTIC (`button/text/vstack/panel/...`), never Godot node types.
- `instances/<s>.instance.json` — a screen = `extends` a template + `slots` fills + `overrides`.

`node .playdreams/scripts/ui-resolve.mjs --root .` composes template+instance+tokens, maps semantic →
Godot via `.playdreams/engine-maps/godot.json` (the ONLY place engine specifics live), resolves font
roles → paths, and writes a FLAT `ui-spec.json` (carrying `resolved_from` + `screen_type`) that
**Stage 2 below consumes unchanged**. The root/overlay (`CanvasLayer`) is NOT an element — it's chosen by
Stage 2 from `screen_type`. Schemas: `ui-{tokens,template,instance}-schema.json`. Proactive consolidation
of existing popups into this layer is the **`ui-template-consolidate`** skill (auto-routed to Jen at ≥3
screens); review/edit via **`figma-ui-compose`** or **`ui-mockup-edit`**, both routing edits back through
`ui-diff-apply.mjs` by provenance (token → all screens, instance → one, template → shared). **Figma
round-trips are FULL LAYERS, element by element, by default** (both directions) — never a flattened
PNG/screenshot per screen; rasterize only on an explicit user request. See `figma-ui-compose`.

A second engine adds `engine-maps/<engine>.json` — for **Unity 6+ that map targets UI Toolkit (UXML/USS)**,
not UGUI.

---

## Stage 1: Screen Spec Generator

**Input:** GDD text (`docs/GDD.md`) or informal screen list
**Output:** `docs/screens-spec.json` conforming to the screens-spec schema

### Extraction Rules

1. Read the GDD and extract every distinct screen/UI state the game needs
2. For each screen, determine:
   - `id`: snake_case identifier (e.g., `main_menu`, `game_over`, `settings`)
   - `name`: Human-readable name
   - `type`: One of `menu`, `overlay`, `hud`, `dialog`, `fullscreen`
   - `parent`: For overlays/dialogs, which screen they appear on top of
   - `elements`: All UI elements (buttons, labels, sliders, etc.)
   - `transitions`: Which elements navigate to which screens

3. Type inference:
   - Title/main screen with navigation buttons -> `menu`
   - Pause, settings, confirmation popups -> `overlay`
   - Score, health, ammo displays during gameplay -> `hud`
   - Short messages with OK/Cancel -> `dialog`
   - Loading, credits, cutscene -> `fullscreen`

4. Build `flow_graph` from all transitions (screen_id -> [connected_screen_ids])

5. Read viewport from `project.godot` if available. Default: `720x1280` portrait.

### Validation Checklist

Before writing the file, verify:
- [ ] Every transition target exists as a screen id
- [ ] No orphan screens (every screen reachable from at least one other, except the entry screen)
- [ ] Element ids are unique within each screen
- [ ] All screen ids are snake_case matching `^[a-z][a-z0-9_]*$`
- [ ] At least one screen exists

### Example Output

```json
{
  "game": "bubble_pop",
  "version": "1.0",
  "viewport": { "width": 720, "height": 1280, "orientation": "portrait", "stretch_mode": "canvas_items" },
  "screens": [
    {
      "id": "main_menu",
      "name": "Main Menu",
      "type": "menu",
      "elements": [
        { "id": "title", "type": "label", "text": "Bubble Pop!", "role": "title" },
        { "id": "btn_play", "type": "button", "text": "Play", "role": "primary_action" },
        { "id": "btn_settings", "type": "button", "text": "Settings", "role": "nav" }
      ],
      "transitions": {
        "btn_play": { "target": "gameplay_hud", "type": "fade" },
        "btn_settings": { "target": "settings", "type": "overlay" }
      }
    },
    {
      "id": "settings",
      "name": "Settings",
      "type": "overlay",
      "parent": "main_menu",
      "elements": [
        { "id": "title", "type": "label", "text": "Settings", "role": "title" },
        { "id": "sfx_slider", "type": "slider", "text": "SFX Volume", "role": "input" },
        { "id": "music_slider", "type": "slider", "text": "Music Volume", "role": "input" },
        { "id": "btn_back", "type": "button", "text": "Back", "role": "back" }
      ],
      "transitions": {
        "btn_back": { "target": "main_menu", "type": "close_overlay" }
      }
    },
    {
      "id": "gameplay_hud",
      "name": "Gameplay HUD",
      "type": "hud",
      "elements": [
        { "id": "score_label", "type": "label", "text": "Score: 0", "role": "info" },
        { "id": "lives_display", "type": "container", "role": "info", "children": [
          { "id": "heart_1", "type": "icon" },
          { "id": "heart_2", "type": "icon" },
          { "id": "heart_3", "type": "icon" }
        ]}
      ]
    },
    {
      "id": "game_over",
      "name": "Game Over",
      "type": "overlay",
      "parent": "gameplay_hud",
      "elements": [
        { "id": "title", "type": "label", "text": "Game Over", "role": "title" },
        { "id": "final_score", "type": "label", "text": "Score: 0", "role": "info" },
        { "id": "btn_retry", "type": "button", "text": "Play Again", "role": "primary_action" },
        { "id": "btn_menu", "type": "button", "text": "Main Menu", "role": "secondary_action" }
      ],
      "transitions": {
        "btn_retry": { "target": "gameplay_hud", "type": "fade" },
        "btn_menu": { "target": "main_menu", "type": "fade" }
      }
    }
  ],
  "flow_graph": {
    "main_menu": ["gameplay_hud", "settings"],
    "settings": ["main_menu"],
    "gameplay_hud": ["game_over"],
    "game_over": ["gameplay_hud", "main_menu"]
  }
}
```

---

## Stage 2: Godot Scene Generator

**Input:** Approved `ui-spec.json` (one per screen, populated by art director)
**Output per screen:**
- `scenes/ui/{screen_id}.tscn` -- Scene file
- `scripts/ui/{screen_id}.gd` -- Screen script

**Shared output (one per game, generated when 2+ screens):**
- `resources/themes/game_theme.tres` -- Shared StyleBoxFlat theme
- `scripts/autoloads/screen_manager.gd` -- Transition orchestrator

### Input Sanitization (SECURITY CRITICAL)

All strings from ui-spec.json MUST be sanitized before entering generated files:

**Node names:** Only `[a-zA-Z0-9_]`, no leading digits. Replace invalid chars with `_`, collapse runs, strip leading/trailing `_`. Empty -> `unnamed_node`.

**Text content in .tscn:** Escape `"` as `\"`, `\` as `\\`, newlines as `\n`, tabs as `\t`.

**Class names:** Convert snake_case to PascalCase. `main_menu` -> `MainMenu`. Must be valid GDScript identifiers.

**GDScript identifiers:** Only `[a-zA-Z0-9_]`, no hyphens. Leading digit -> prefix with `_`.

### Color Conversion

Hex to Godot: `#RRGGBB` or `#RRGGBBAA` -> `Color(r, g, b, a)` with 0.0-1.0 floats, 3 decimal places.

```
#e94560   -> Color(0.914, 0.271, 0.376, 1.000)
#1a1a2ecc -> Color(0.102, 0.102, 0.180, 0.800)
```

### Art Direction Integration

When a ui-spec.json references palette keys (via `color_key` on elements):
1. Read `.playdreams/var/jen/art-direction.json` for the project palette
2. Map palette key names to hex colors
3. The ui-spec.json `palette` section may override or extend art-direction colors
4. Priority: ui-spec palette > art-direction.json palette

### Anchor Preset Constants

| Name | Value | | Name | Value |
|------|-------|-|------|-------|
| top_left | 0 | | center | 8 |
| top_right | 1 | | left_wide | 9 |
| bottom_left | 2 | | top_wide | 10 |
| bottom_right | 3 | | right_wide | 11 |
| center_left | 4 | | bottom_wide | 12 |
| center_top | 5 | | full_rect | 15 |
| center_right | 6 | | | |
| center_bottom | 7 | | | |

### .tscn Generation Rules

**Header:**
```
[gd_scene load_steps=N format=3 uid="uid://XXXXXXXXXXXX"]
```
- `format=3` mandatory (Godot 4.x)
- `load_steps` = 1 + count(ext_resources) + count(sub_resources)
- `uid://` + 12 random alphanumeric characters

**Section order:** `[ext_resource]` -> `[sub_resource]` -> `[node]` -> `[connection]`

**Root node by screen type:**

| Screen Type | Root Node | Notes |
|-------------|-----------|-------|
| menu, overlay, dialog, game_over | `CanvasLayer` | First child: `ColorRect` (anchors_preset=15, semi-transparent black) |
| hud | `CanvasLayer` | layer = 1, no overlay backdrop |
| fullscreen | `Control` | anchors_preset = 15 for embedded UI |

**Overlay pattern (gold standard from bubble-shooter):**
```
[node name="ScreenName" type="CanvasLayer"]
script = ExtResource("1_script_id")

[node name="ColorRect" type="ColorRect" parent="."]
anchors_preset = 15
anchor_right = 1.0
anchor_bottom = 1.0
grow_horizontal = 2
grow_vertical = 2
color = Color(0, 0, 0, 0.5)

[node name="Panel" type="PanelContainer" parent="."]
anchors_preset = 8
anchor_left = 0.5
anchor_top = 0.5
anchor_right = 0.5
anchor_bottom = 0.5
offset_left = -280.0
offset_top = -220.0
offset_right = 280.0
offset_bottom = 220.0
grow_horizontal = 2
grow_vertical = 2
theme_override_styles/panel = SubResource("StyleBoxFlat_panel")
```

**Container children MUST have `layout_mode = 2`** (this is the Layout Container mode in Godot).

**Node type mapping from ui-spec:**

| ui-spec node_type | .tscn type | Key properties |
|-------------------|-----------|----------------|
| Button | Button | `text`, `custom_minimum_size`, `theme_override_font_sizes/font_size` |
| Label | Label | `text`, `horizontal_alignment` (0=left, 1=center, 2=right), `theme_override_font_sizes/font_size`, `theme_override_colors/font_color` |
| TextureRect | TextureRect | `texture = ExtResource("id")`, `stretch_mode` |
| VBoxContainer | VBoxContainer | `theme_override_constants/separation` |
| HBoxContainer | HBoxContainer | `theme_override_constants/separation` |
| GridContainer | GridContainer | `columns` |
| PanelContainer | PanelContainer | `theme_override_styles/panel = SubResource("id")` |
| ColorRect | ColorRect | `color = Color(r, g, b, a)` |
| ProgressBar | ProgressBar | `min_value`, `max_value`, `value` |
| HSlider / VSlider | HSlider / VSlider | `min_value`, `max_value`, `value` |
| MarginContainer | MarginContainer | `theme_override_constants/margin_*` |

**StyleBoxFlat sub-resources:**
```
[sub_resource type="StyleBoxFlat" id="StyleBoxFlat_{style_name}"]
bg_color = Color(r, g, b, a)
border_width_left = {value}
border_width_top = {value}
border_width_right = {value}
border_width_bottom = {value}
border_color = Color(r, g, b, a)
corner_radius_top_left = {value}
corner_radius_top_right = {value}
corner_radius_bottom_right = {value}
corner_radius_bottom_left = {value}
content_margin_left = {value}
content_margin_top = {value}
content_margin_right = {value}
content_margin_bottom = {value}
```

### .gd Script Generation

```gdscript
extends CanvasLayer
class_name {PascalCaseScreenId}

# Navigation signals
signal play_pressed
signal settings_pressed
signal back_pressed

# Node references
@onready var title_label: Label = $Panel/VBoxContainer/TitleLabel
@onready var play_button: Button = $Panel/VBoxContainer/PlayButton

func _ready() -> void:
	visible = false
	play_button.pressed.connect(func(): play_pressed.emit())
	settings_button.pressed.connect(func(): settings_pressed.emit())

func show_screen() -> void:
	visible = true

func hide_screen() -> void:
	visible = false
```

**Rules:**
- `class_name`: PascalCase of screen_id (`main_menu` -> `MainMenu`)
- Start hidden: `visible = false`
- Emit signals for navigation -- never call `get_tree().change_scene()` directly
- `@onready var` with `$` paths for all interactive node references
- `show_screen()` / `hide_screen()` methods for visibility control
- Connect button `.pressed` signals in `_ready()`
- Type annotations on all function signatures

### ScreenManager Autoload

Generate when 2+ screens exist. Register in `project.godot` as autoload.

```gdscript
extends Node
class_name ScreenManager

var _current_screen: CanvasLayer = null
var _screen_stack: Array[CanvasLayer] = []

var _screens: Dictionary = {
	"main_menu": preload("res://scenes/ui/main_menu.tscn"),
	"settings": preload("res://scenes/ui/settings.tscn"),
	"game_over": preload("res://scenes/ui/game_over.tscn"),
}

func _ready() -> void:
	change_screen("main_menu")

func change_screen(screen_id: String) -> void:
	if _current_screen:
		_current_screen.hide_screen()
		_current_screen.queue_free()
	var scene: PackedScene = _screens[screen_id]
	var instance: CanvasLayer = scene.instantiate()
	add_child(instance)
	instance.show_screen()
	_current_screen = instance

func push_overlay(screen_id: String) -> void:
	var scene: PackedScene = _screens[screen_id]
	var instance: CanvasLayer = scene.instantiate()
	add_child(instance)
	instance.show_screen()
	_screen_stack.push_back(instance)

func pop_overlay() -> void:
	if _screen_stack.size() > 0:
		var overlay: CanvasLayer = _screen_stack.pop_back()
		overlay.hide_screen()
		overlay.queue_free()
```

### Theme .tres Generation

Generate `resources/themes/game_theme.tres` from palette:

```
[gd_resource type="Theme" format=3 uid="uid://XXXXXXXXXXXX"]

[sub_resource type="StyleBoxFlat" id="StyleBoxFlat_button_normal"]
bg_color = Color(0.914, 0.271, 0.376, 1.0)
corner_radius_top_left = 12
corner_radius_top_right = 12
corner_radius_bottom_right = 12
corner_radius_bottom_left = 12
content_margin_left = 16.0
content_margin_top = 8.0
content_margin_right = 16.0
content_margin_bottom = 8.0

[sub_resource type="StyleBoxFlat" id="StyleBoxFlat_button_hover"]
bg_color = Color(1.0, 0.4, 0.5, 1.0)
corner_radius_top_left = 12
corner_radius_top_right = 12
corner_radius_bottom_right = 12
corner_radius_bottom_left = 12
content_margin_left = 16.0
content_margin_top = 8.0
content_margin_right = 16.0
content_margin_bottom = 8.0

[sub_resource type="StyleBoxFlat" id="StyleBoxFlat_panel"]
bg_color = Color(0.149, 0.141, 0.220, 0.950)
corner_radius_top_left = 8
corner_radius_top_right = 8
corner_radius_bottom_right = 8
corner_radius_bottom_left = 8

[resource]
Button/colors/font_color = Color(1, 1, 1, 1)
Button/font_sizes/font_size = 24
Button/styles/normal = SubResource("StyleBoxFlat_button_normal")
Button/styles/hover = SubResource("StyleBoxFlat_button_hover")
Label/colors/font_color = Color(0.949, 0.949, 0.902, 1)
Label/font_sizes/font_size = 20
PanelContainer/styles/panel = SubResource("StyleBoxFlat_panel")
```

---

## Gold Standard Reference

The bubble-shooter template's `scenes/ui/game_over.tscn` is the canonical reference for .tscn structure. Key patterns demonstrated:

1. `CanvasLayer` root with script reference
2. `ColorRect` overlay (anchors_preset=15, black 50% alpha)
3. `PanelContainer` centered (anchors_preset=8) with StyleBoxFlat sub-resource
4. `VBoxContainer` child with `layout_mode = 2` and separation
5. Label nodes with `theme_override_font_sizes` and `theme_override_colors`
6. Button nodes with `custom_minimum_size` for touch targets

---

## Workflow Summary

### When starting a new game (after GDD approval):
1. Read `docs/GDD.md`
2. Generate `docs/screens-spec.json` using Stage 1 rules
3. Validate: all transitions resolve, no orphans, unique element ids
4. Present screens-spec to user for review

### When art director provides ui-spec.json:
1. Read each `ui-spec.json` file
2. Read `.playdreams/var/jen/art-direction.json` for palette integration
3. Sanitize all input strings
4. Generate .tscn + .gd per screen using Stage 2 rules
5. Generate shared theme .tres
6. Generate ScreenManager autoload if 2+ screens
7. Register ScreenManager in `project.godot` autoloads
8. Validate generated GDScript with headless Godot if available
