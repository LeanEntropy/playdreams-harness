# Coloring Game Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__puzzle__coloring_metagame.md](casual__puzzle__coloring_metagame.md) for palette UI, gallery system, progress manager, and metagame systems.

## Overview

Technical specification for implementing coloring and paint-by-number games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
coloring_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── ProgressManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── ColoringImage.gd
│   │   ├── Region.gd
│   │   ├── Palette.gd
│   │   └── FillTool.gd
│   └── ui/
│       ├── ColoringUI.gd
│       ├── GalleryUI.gd
│       └── PaletteUI.gd
├── scenes/
│   ├── main/
│   │   ├── MainMenu.tscn
│   │   └── ColoringScreen.tscn
│   └── ui/
│       ├── Gallery.tscn
│       └── ColorButton.tscn
├── resources/
│   └── images/
│       └── data/
└── assets/
    ├── images/
    └── audio/
```

---

## Core Systems

### 1. Coloring Image

```gdscript
extends Node2D
class_name ColoringImage

signal region_filled(region_id: int, color_index: int)
signal image_completed
signal progress_updated(percentage: float)

@export var image_id: String
@export var outline_texture: Texture2D
@export var region_map: Texture2D  # Color-coded region mask

var regions: Dictionary = {}  # region_id -> Region
var palette: Array[Color] = []
var filled_count: int = 0
var total_regions: int = 0

var region_image: Image
var display_texture: ImageTexture

func _ready() -> void:
    _load_image_data()
    _create_regions()
    _setup_display()

func _load_image_data() -> void:
    var data_path = "res://resources/images/data/%s.json" % image_id
    var file = FileAccess.open(data_path, FileAccess.READ)
    if file:
        var data = JSON.parse_string(file.get_as_text())
        palette = _parse_palette(data.palette)
        _load_region_assignments(data.regions)

func _parse_palette(palette_data: Array) -> Array[Color]:
    var colors: Array[Color] = []
    for color_hex in palette_data:
        colors.append(Color(color_hex))
    return colors

func _create_regions() -> void:
    region_image = region_map.get_image()

    # Scan image for unique colors (region IDs encoded as colors)
    var found_colors: Dictionary = {}

    for y in range(region_image.get_height()):
        for x in range(region_image.get_width()):
            var pixel = region_image.get_pixel(x, y)
            if pixel.a > 0:  # Not transparent
                var color_key = _color_to_key(pixel)
                if not found_colors.has(color_key):
                    found_colors[color_key] = []
                found_colors[color_key].append(Vector2i(x, y))

    # Create regions
    var region_id = 0
    for color_key in found_colors:
        var region = Region.new()
        region.id = region_id
        region.pixels = found_colors[color_key]
        region.bounds = _calculate_bounds(found_colors[color_key])
        regions[region_id] = region
        region_id += 1

    total_regions = regions.size()

func _color_to_key(color: Color) -> int:
    return int(color.r8) << 16 | int(color.g8) << 8 | int(color.b8)

func _calculate_bounds(pixels: Array) -> Rect2i:
    var min_x = INF
    var min_y = INF
    var max_x = -INF
    var max_y = -INF

    for pixel in pixels:
        min_x = min(min_x, pixel.x)
        min_y = min(min_y, pixel.y)
        max_x = max(max_x, pixel.x)
        max_y = max(max_y, pixel.y)

    return Rect2i(min_x, min_y, max_x - min_x + 1, max_y - min_y + 1)

func _load_region_assignments(region_data: Dictionary) -> void:
    for region_id_str in region_data:
        var region_id = int(region_id_str)
        if regions.has(region_id):
            regions[region_id].assigned_color_index = region_data[region_id_str]

func _setup_display() -> void:
    # Create display texture from region image
    var display_image = Image.create(region_image.get_width(),
                                      region_image.get_height(),
                                      false, Image.FORMAT_RGBA8)
    display_image.fill(Color.WHITE)
    display_texture = ImageTexture.create_from_image(display_image)

func fill_region(region_id: int, color_index: int) -> bool:
    if not regions.has(region_id):
        return false

    var region = regions[region_id]

    # Check if correct color (for paint-by-number mode)
    if region.assigned_color_index >= 0 and color_index != region.assigned_color_index:
        return false

    if region.is_filled:
        return false

    # Fill the region
    var display_image = display_texture.get_image()
    var fill_color = palette[color_index]

    for pixel in region.pixels:
        display_image.set_pixel(pixel.x, pixel.y, fill_color)

    display_texture.update(display_image)
    region.is_filled = true
    region.filled_color_index = color_index
    filled_count += 1

    region_filled.emit(region_id, color_index)
    progress_updated.emit(get_progress())

    if filled_count >= total_regions:
        image_completed.emit()

    return true

func get_region_at_position(pos: Vector2) -> int:
    var pixel_pos = Vector2i(pos)

    if pixel_pos.x < 0 or pixel_pos.x >= region_image.get_width():
        return -1
    if pixel_pos.y < 0 or pixel_pos.y >= region_image.get_height():
        return -1

    var pixel_color = region_image.get_pixel(pixel_pos.x, pixel_pos.y)
    if pixel_color.a == 0:
        return -1

    # Find region by checking bounds first (optimization)
    for region_id in regions:
        var region = regions[region_id]
        if region.bounds.has_point(pixel_pos):
            if pixel_pos in region.pixels:
                return region_id

    return -1

func get_regions_for_color(color_index: int) -> Array[int]:
    var result: Array[int] = []
    for region_id in regions:
        if regions[region_id].assigned_color_index == color_index:
            result.append(region_id)
    return result

func get_unfilled_regions_for_color(color_index: int) -> Array[int]:
    var result: Array[int] = []
    for region_id in regions:
        var region = regions[region_id]
        if region.assigned_color_index == color_index and not region.is_filled:
            result.append(region_id)
    return result

func get_progress() -> float:
    return float(filled_count) / float(total_regions)

func undo_last() -> bool:
    # Implement undo stack
    return false

func get_save_data() -> Dictionary:
    var filled_regions = {}
    for region_id in regions:
        if regions[region_id].is_filled:
            filled_regions[region_id] = regions[region_id].filled_color_index
    return {
        "image_id": image_id,
        "filled": filled_regions,
        "progress": get_progress()
    }

func load_save_data(data: Dictionary) -> void:
    for region_id_str in data.filled:
        var region_id = int(region_id_str)
        fill_region(region_id, data.filled[region_id_str])
```

### 2. Region Data

```gdscript
extends RefCounted
class_name Region

var id: int
var pixels: Array = []  # Array of Vector2i
var bounds: Rect2i
var assigned_color_index: int = -1  # -1 for free mode
var is_filled: bool = false
var filled_color_index: int = -1

func get_center() -> Vector2:
    return Vector2(bounds.position) + Vector2(bounds.size) / 2
```

### 3. Coloring Controller

```gdscript
extends Node2D
class_name ColoringController

signal color_selected(color_index: int)

@export var coloring_image: ColoringImage
@export var camera: Camera2D

var selected_color_index: int = 0
var zoom_level: float = 1.0
var is_dragging: bool = false
var drag_start_pos: Vector2

const MIN_ZOOM = 0.5
const MAX_ZOOM = 4.0

func _ready() -> void:
    coloring_image.region_filled.connect(_on_region_filled)
    coloring_image.image_completed.connect(_on_image_completed)

func _input(event: InputEvent) -> void:
    if event is InputEventMouseButton:
        _handle_mouse_button(event)
    elif event is InputEventMouseMotion:
        _handle_mouse_motion(event)
    elif event is InputEventScreenTouch:
        _handle_touch(event)
    elif event is InputEventScreenDrag:
        _handle_drag(event)
    elif event is InputEventMagnifyGesture:
        _handle_pinch(event)

func _handle_mouse_button(event: InputEventMouseButton) -> void:
    if event.button_index == MOUSE_BUTTON_LEFT:
        if event.pressed:
            _try_fill_at_position(get_global_mouse_position())
    elif event.button_index == MOUSE_BUTTON_WHEEL_UP:
        _zoom(1.1)
    elif event.button_index == MOUSE_BUTTON_WHEEL_DOWN:
        _zoom(0.9)
    elif event.button_index == MOUSE_BUTTON_MIDDLE:
        is_dragging = event.pressed
        if event.pressed:
            drag_start_pos = get_global_mouse_position()

func _handle_mouse_motion(event: InputEventMouseMotion) -> void:
    if is_dragging:
        var delta = get_global_mouse_position() - drag_start_pos
        camera.position -= delta
        drag_start_pos = get_global_mouse_position()

func _handle_touch(event: InputEventScreenTouch) -> void:
    if event.pressed:
        var world_pos = _screen_to_world(event.position)
        _try_fill_at_position(world_pos)

func _handle_drag(event: InputEventScreenDrag) -> void:
    camera.position -= event.relative / zoom_level

func _handle_pinch(event: InputEventMagnifyGesture) -> void:
    _zoom(event.factor)

func _try_fill_at_position(world_pos: Vector2) -> void:
    var local_pos = coloring_image.to_local(world_pos)
    var region_id = coloring_image.get_region_at_position(local_pos)

    if region_id >= 0:
        coloring_image.fill_region(region_id, selected_color_index)

func _zoom(factor: float) -> void:
    zoom_level = clamp(zoom_level * factor, MIN_ZOOM, MAX_ZOOM)
    camera.zoom = Vector2.ONE * zoom_level

func _screen_to_world(screen_pos: Vector2) -> Vector2:
    return camera.get_global_transform().affine_inverse() * screen_pos

func select_color(color_index: int) -> void:
    selected_color_index = color_index
    color_selected.emit(color_index)

func use_hint() -> void:
    # Find and highlight unfilled regions for current color
    var unfilled = coloring_image.get_unfilled_regions_for_color(selected_color_index)
    if not unfilled.is_empty():
        _highlight_region(unfilled[0])

func _highlight_region(region_id: int) -> void:
    var region = coloring_image.regions[region_id]
    var center = region.get_center()

    # Move camera to region
    var tween = create_tween()
    tween.tween_property(camera, "position", center, 0.3)

    # Pulse highlight effect
    # ...

func _on_region_filled(region_id: int, color_index: int) -> void:
    # Play fill sound
    # Show particle effect
    pass

func _on_image_completed() -> void:
    # Show completion screen
    # Award rewards
    pass

func reset_view() -> void:
    camera.position = Vector2.ZERO
    zoom_level = 1.0
    camera.zoom = Vector2.ONE
```

---

## Scene Structure

```
ColoringScreen
├── Camera2D
├── ColoringImage
│   ├── OutlineSprite
│   └── FillSprite
└── RegionHighlighter
```

---

## Image Data Format

### Database JSON

```json
{
    "images": [
        {
            "id": "cat_001",
            "name": "Cute Cat",
            "category": "animals",
            "difficulty": "easy",
            "region_count": 45,
            "color_count": 12,
            "premium": false,
            "thumbnail": "res://assets/thumbnails/cat_001.png"
        }
    ]
}
```

### Image Region Data JSON

```json
{
    "image_id": "cat_001",
    "width": 1024,
    "height": 1024,
    "palette": ["#FF5733", "#33FF57", "#3357FF"],
    "regions": {
        "0": 0,
        "1": 0,
        "2": 1,
        "3": 2
    }
}
```

---

## Testing Checklist

- [ ] All regions are fillable
- [ ] Correct colors match numbers
- [ ] Zoom and pan work smoothly
- [ ] Undo functions properly
- [ ] Completion triggers correctly
- [ ] Touch targets are adequate
- [ ] Performance is acceptable

---

*This document provides core gameplay implementation patterns for coloring games in Godot 4.6 / 4.7.*
