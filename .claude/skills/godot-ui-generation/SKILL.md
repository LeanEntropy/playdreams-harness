---
name: godot-ui-generation
description: Generate production-ready Godot 4.6+ UI scenes (.tscn + .tres + .gd) from a resolved ui-spec.json. Use once a screen's ui-spec.json exists (from ui-concept-generation or ui-resolve.mjs) and needs to become real engine scenes.
globs: ["**/ui-spec*.json", "**/ui_specs/**", "**/*.tscn", "**/*.gd"]
---
<!-- GENERATED from .playdreams/engines/godot/skills/godot-ui-generation/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Godot UI Generation

> **Deterministic emitter (PREFERRED for resolved specs).** A resolved ui-spec (carries `resolved_from`)
> compiles to a scene with the pure script **`emit-godot.mjs`** — `node .playdreams/scripts/emit-godot.mjs
> docs/ui/specs/<screen>.json --root .` writes `scenes/ui/<screen>.tscn` + `scripts/ui/<screen>.gd`
> (deterministic, golden-tested, node name == element id so the `.gd` wires by id). Use it for resolved
> specs and for round-trip regeneration; then run `validate` → `boot-smoke` → `capture`. **Mobile targets:**
> first `node .playdreams/scripts/mobile-ui-check.mjs spec <spec>` (it reads the targets from scope-state
> and finds the safe-area inset code of `_godot-responsive-layout.md` in the screen's scene, its
> scripts or a scene that hosts it — no flag), and capture the aspect matrix
> (`mobile-ui-check.mjs aspects <pngs>`); doctrine `_mobile-ui.md`. The prose rules
> below are the emitter's reference AND the fallback for HAND-AUTHORED specs / nodes the emitter doesn't
> cover yet — keep them in sync with `emit-godot.mjs` (golden test `emit-godot.test.mjs`).

> **Resolved specs (engine-agnostic templates).** A ui-spec may be COMPILED output — it carries a
> `resolved_from: {template, instance}` field and a `screen_type`, produced by `ui-resolve.mjs` from the
> `docs/ui/` design system. Treat it like any other ui-spec for the scene tree; two adjustments: use
> `screen_type` to pick the root node (overlay/dialog/menu/hud → `CanvasLayer`; fullscreen → `Control` —
> the root is never in `elements`), and derive the shared `game_theme.tres` from the project's
> `docs/ui/tokens.json` when present (real shared theming) instead of per-screen StyleBox duplication.
> Never hand-edit a resolved scene and expect it to survive — edit the design system and re-resolve.

## When to Use
- After ui-spec.json is approved (from concept generation + Figma review)
- Director says "export to Godot", "generate the scenes", "build the UI"
- When regenerating after spec changes

## Prerequisites
1. Approved `ui-spec.json` for the target screen(s)
2. Target Godot project directory
3. Font files available (or default to Godot built-in fonts)

## Output Files

Per screen:
- `scenes/ui/{screen_id}.tscn` — Scene file
- `scripts/ui/{screen_id}.gd` — Screen script

Shared (one per game):
- `resources/themes/game_theme.tres` — Shared theme (if multiple screens)
- `scripts/autoloads/screen_manager.gd` — Screen transitions (if multiple screens)

## .tscn Generation Rules

### Format
- Always `format=3` (Godot 4.x)
- Count `load_steps`: 1 (base) + ext_resources + sub_resources
- Generate unique uid: `uid://` + 12 random alphanumeric chars

### Gold-Standard Reference (bubble-shooter game_over.tscn)
```
[gd_scene load_steps=3 format=3 uid="uid://gameover001"]

[ext_resource type="Script" path="res://scripts/ui/game_over_screen.gd" id="1_gameover"]

[sub_resource type="StyleBoxFlat" id="StyleBoxFlat_panel"]
bg_color = Color(0.25, 0.15, 0.35, 0.95)
border_width_left = 3
border_width_top = 3
border_width_right = 3
border_width_bottom = 3
border_color = Color(1, 0.7, 0.8, 0.5)
corner_radius_top_left = 20
corner_radius_top_right = 20
corner_radius_bottom_right = 20
corner_radius_bottom_left = 20

[node name="GameOverScreen" type="CanvasLayer"]
script = ExtResource("1_gameover")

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

[node name="VBoxContainer" type="VBoxContainer" parent="Panel"]
layout_mode = 2
theme_override_constants/separation = 25

[node name="TitleLabel" type="Label" parent="Panel/VBoxContainer"]
layout_mode = 2
theme_override_font_sizes/font_size = 48
text = "Game Over"
horizontal_alignment = 1

[node name="PlayAgainButton" type="Button" parent="Panel/VBoxContainer"]
custom_minimum_size = Vector2(0, 60)
layout_mode = 2
theme_override_font_sizes/font_size = 24
text = "Play Again"
```

### Node Type Mapping

| ui-spec node_type | .tscn type | Key Properties |
|---|---|---|
| Button | Button | text, custom_minimum_size, theme_override_font_sizes/font_size |
| Label | Label | text, horizontal_alignment (0=left, 1=center, 2=right), theme_override_font_sizes/font_size, theme_override_colors/font_color |
| RichTextLabel | RichTextLabel | text, bbcode_enabled, fit_content |
| TextureRect | TextureRect | texture = ExtResource("id"), stretch_mode |
| NinePatchRect | NinePatchRect | texture, patch_margin_left/top/right/bottom |
| VBoxContainer | VBoxContainer | theme_override_constants/separation |
| HBoxContainer | HBoxContainer | theme_override_constants/separation |
| GridContainer | GridContainer | columns |
| MarginContainer | MarginContainer | theme_override_constants/margin_left/top/right/bottom |
| PanelContainer | PanelContainer | theme_override_styles/panel = SubResource("id") |
| ScrollContainer | ScrollContainer | — |
| TabContainer | TabContainer | — |
| Control | Control | — |
| ColorRect | ColorRect | color = Color(r, g, b, a) |
| Panel | Panel | theme_override_styles/panel = SubResource("id") |
| ProgressBar | ProgressBar | min_value, max_value, value |
| HSlider / VSlider | HSlider / VSlider | min_value, max_value, value, step |
| CheckButton | CheckButton | text |
| CheckBox | CheckBox | text |
| OptionButton | OptionButton | — |
| LineEdit | LineEdit | placeholder_text |
| TextEdit | TextEdit | placeholder_text |

### Anchor Presets

| Name | Value | anchor_left | anchor_top | anchor_right | anchor_bottom |
|---|---|---|---|---|---|
| top_left | 0 | 0.0 | 0.0 | 0.0 | 0.0 |
| top_right | 1 | 1.0 | 0.0 | 1.0 | 0.0 |
| bottom_left | 2 | 0.0 | 1.0 | 0.0 | 1.0 |
| bottom_right | 3 | 1.0 | 1.0 | 1.0 | 1.0 |
| center_left | 4 | 0.0 | 0.5 | 0.0 | 0.5 |
| center_top | 5 | 0.5 | 0.0 | 0.5 | 0.0 |
| center_right | 6 | 1.0 | 0.5 | 1.0 | 0.5 |
| center_bottom | 7 | 0.5 | 1.0 | 0.5 | 1.0 |
| center | 8 | 0.5 | 0.5 | 0.5 | 0.5 |
| left_wide | 9 | 0.0 | 0.0 | 0.0 | 1.0 |
| top_wide | 10 | 0.0 | 0.0 | 1.0 | 0.0 |
| right_wide | 11 | 1.0 | 0.0 | 1.0 | 1.0 |
| bottom_wide | 12 | 0.0 | 1.0 | 1.0 | 1.0 |
| full_rect | 15 | 0.0 | 0.0 | 1.0 | 1.0 |

### Color Format
Godot uses `Color(r, g, b, a)` with 0.0-1.0 floats.
- `#e94560` → `Color(0.914, 0.271, 0.376, 1.0)`
- Use `tools.ui_sanitize.hex_to_godot_color()` for conversion

### StyleBoxFlat Sub-Resources
For each style in ui-spec.json `styles`:
```
[sub_resource type="StyleBoxFlat" id="StyleBoxFlat_{style_name}"]
bg_color = Color(r, g, b, a)
border_width_left = {border_width}
border_width_top = {border_width}
border_width_right = {border_width}
border_width_bottom = {border_width}
border_color = Color(r, g, b, a)
corner_radius_top_left = {corner_radius}
corner_radius_top_right = {corner_radius}
corner_radius_bottom_right = {corner_radius}
corner_radius_bottom_left = {corner_radius}
content_margin_left = {margin[0]}.0
content_margin_top = {margin[1]}.0
content_margin_right = {margin[2]}.0
content_margin_bottom = {margin[3]}.0
```

### Root Node Pattern
- **Overlay screens** (menu, settings, game_over, pause): Root = `CanvasLayer`
  - First child: `ColorRect` full_rect, semi-transparent black (Color(0, 0, 0, 0.5))
  - Second child: `PanelContainer` or `Control` with content
- **HUD screens**: Root = `CanvasLayer` (layer = 1)
- **Embedded UI**: Root = `Control`

### Container Children
ALL children of containers MUST have `layout_mode = 2`.

### Script Reference
```
[ext_resource type="Script" path="res://scripts/ui/{screen_id}.gd" id="1_script"]
```
On root node: `script = ExtResource("1_script")`

## .gd Script Generation

```gdscript
extends CanvasLayer
class_name {ClassName}

# Signals for parent communication
signal play_pressed
signal settings_pressed
signal back_pressed

# Node references
@onready var title_label: Label = $Panel/VBoxContainer/TitleLabel
@onready var play_button: Button = $Panel/VBoxContainer/PlayButton

func _ready() -> void:
	visible = false
	# Connect button signals
	play_button.pressed.connect(func(): play_pressed.emit())

func show_screen() -> void:
	visible = true

func hide_screen() -> void:
	visible = false
```

Rules:
- class_name: PascalCase of screen_id (`main_menu` → `MainMenu`)
- Start hidden (`visible = false`)
- Emit signals for navigation (don't change scenes directly)
- `@onready var` with `$` paths for node references
- `show_screen()` / `hide_screen()` for visibility

## ScreenManager Autoload

Generate when 2+ screens exist. Boilerplate: `.playdreams/code-templates/ScreenManager.gd`.
Copy to `res://scripts/autoloads/screen_manager.gd` and populate `_screens` with the project's screens.

## Theme .tres Generation

For shared styles across screens:
```
[gd_resource type="Theme" format=3]

[sub_resource type="StyleBoxFlat" id="StyleBoxFlat_button_normal"]
bg_color = Color(0.914, 0.271, 0.376, 1.0)
corner_radius_top_left = 12
corner_radius_top_right = 12
corner_radius_bottom_right = 12
corner_radius_bottom_left = 12

[resource]
Button/colors/font_color = Color(1, 1, 1, 1)
Button/font_sizes/font_size = 24
Button/styles/normal = SubResource("StyleBoxFlat_button_normal")
Label/colors/font_color = Color(0.918, 0.918, 0.918, 1)
Label/font_sizes/font_size = 18
```

## Validation Checklist
Before outputting files:
- [ ] `load_steps` matches actual ext_resource + sub_resource count + 1
- [ ] All ExtResource/SubResource IDs referenced
- [ ] No duplicate node names at same parent level
- [ ] Container children have `layout_mode = 2`
- [ ] Colors use `Color(float, float, float, float)` format
- [ ] Sizes use `Vector2(x, y)` format
- [ ] Anchor presets are integers
- [ ] Script path matches the .gd file
- [ ] class_name is valid PascalCase

## Security
- Sanitize all text from ui-spec.json before placing in .tscn
- Node names: use `tools.ui_sanitize.sanitize_node_name()`
- Text content: use `tools.ui_sanitize.sanitize_tscn_string()`
- Script identifiers: use `tools.ui_sanitize.sanitize_gdscript_identifier()`
- Class names: use `tools.ui_sanitize.sanitize_class_name()`
