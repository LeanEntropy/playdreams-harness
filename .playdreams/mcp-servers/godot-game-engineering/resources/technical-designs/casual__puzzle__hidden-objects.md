# Hidden Object Game Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__puzzle__hidden-objects_metagame.md](casual__puzzle__hidden-objects_metagame.md) for hint system, scene UI, story manager, and metagame systems.

## Overview

Technical specification for implementing hidden object games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
hidden_object_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── StoryManager.gd
│   │   └── ProgressManager.gd
│   ├── core/
│   │   ├── HOGScene.gd
│   │   ├── HiddenObject.gd
│   │   ├── ObjectList.gd
│   │   └── HintSystem.gd
│   └── ui/
│       ├── SceneUI.gd
│       ├── ObjectListUI.gd
│       └── DialogueUI.gd
├── scenes/
│   ├── main/
│   │   └── Game.tscn
│   ├── hog_scenes/
│   │   └── library.tscn
│   └── ui/
│       └── HUD.tscn
├── resources/
│   ├── scenes/
│   └── story/
└── assets/
    ├── scenes/
    ├── objects/
    └── audio/
```

---

## Core Systems

### 1. HOG Scene Controller

```gdscript
extends Node2D
class_name HOGScene

signal object_found(object: HiddenObject)
signal scene_completed(stats: Dictionary)
signal time_expired
signal misclick_penalty

@export var scene_id: String
@export var background: Texture2D
@export var time_limit: float = 180.0  # 3 minutes
@export var misclick_limit: int = 5

var objects: Array[HiddenObject] = []
var current_list: Array[String] = []
var found_objects: Array[String] = []
var misclick_count: int = 0
var time_remaining: float = 0.0
var is_active: bool = false
var hints_used: int = 0

func _ready() -> void:
    _load_scene_data()
    _setup_objects()

func _process(delta: float) -> void:
    if is_active and time_limit > 0:
        time_remaining -= delta
        if time_remaining <= 0:
            time_expired.emit()
            _end_scene(false)

func _load_scene_data() -> void:
    var data_path = "res://resources/scenes/%s.json" % scene_id
    var file = FileAccess.open(data_path, FileAccess.READ)
    if file:
        var data = JSON.parse_string(file.get_as_text())
        _parse_scene_data(data)

func _parse_scene_data(data: Dictionary) -> void:
    for obj_data in data.objects:
        var obj = HiddenObject.new()
        obj.id = obj_data.id
        obj.display_name = obj_data.name
        obj.position = Vector2(obj_data.x, obj_data.y)
        obj.hitbox = _create_hitbox(obj_data.hitbox)
        obj.difficulty = obj_data.get("difficulty", 1)
        objects.append(obj)

func _create_hitbox(hitbox_data: Dictionary) -> Polygon2D:
    var polygon = Polygon2D.new()
    var points: PackedVector2Array = []
    for point in hitbox_data.points:
        points.append(Vector2(point[0], point[1]))
    polygon.polygon = points
    return polygon

func _setup_objects() -> void:
    for obj in objects:
        var area = Area2D.new()
        var collision = CollisionPolygon2D.new()
        collision.polygon = obj.hitbox.polygon
        area.add_child(collision)
        area.position = obj.position
        area.input_event.connect(_on_object_clicked.bind(obj))
        add_child(area)
        obj.area = area

func start_scene(object_list: Array[String]) -> void:
    current_list = object_list
    found_objects.clear()
    misclick_count = 0
    hints_used = 0
    time_remaining = time_limit
    is_active = true

func _on_object_clicked(viewport: Node, event: InputEvent, shape_idx: int, obj: HiddenObject) -> void:
    if not is_active:
        return
    if not event is InputEventMouseButton or not event.pressed:
        return

    if obj.id in current_list and obj.id not in found_objects:
        _find_object(obj)
    else:
        _handle_misclick(event.position)

func _find_object(obj: HiddenObject) -> void:
    found_objects.append(obj.id)
    obj.is_found = true

    # Visual feedback
    _play_found_effect(obj)

    object_found.emit(obj)

    if found_objects.size() >= current_list.size():
        _end_scene(true)

func _handle_misclick(position: Vector2) -> void:
    misclick_count += 1
    misclick_penalty.emit()

    # Visual feedback
    _play_misclick_effect(position)

    if misclick_count >= misclick_limit:
        time_remaining -= 10.0  # Time penalty

func _play_found_effect(obj: HiddenObject) -> void:
    var effect = preload("res://scenes/effects/found_sparkle.tscn").instantiate()
    effect.position = obj.position
    add_child(effect)

    # Play sound
    AudioManager.play_sfx("found")

func _play_misclick_effect(position: Vector2) -> void:
    var effect = preload("res://scenes/effects/misclick.tscn").instantiate()
    effect.position = position
    add_child(effect)

    # Play sound
    AudioManager.play_sfx("misclick")

func _end_scene(success: bool) -> void:
    is_active = false

    var stats = {
        "success": success,
        "objects_found": found_objects.size(),
        "total_objects": current_list.size(),
        "time_taken": time_limit - time_remaining,
        "misclicks": misclick_count,
        "hints_used": hints_used
    }

    stats["stars"] = _calculate_stars(stats)

    scene_completed.emit(stats)

func _calculate_stars(stats: Dictionary) -> int:
    if not stats.success:
        return 0

    var stars = 1  # Base star for completion

    if stats.hints_used == 0:
        stars += 1
    if stats.misclicks <= 2:
        stars += 1
    if stats.time_taken < time_limit * 0.5:
        stars += 1
    if stats.misclicks == 0 and stats.hints_used == 0:
        stars += 1

    return min(stars, 5)

func use_hint() -> HiddenObject:
    var unfound = []
    for obj_id in current_list:
        if obj_id not in found_objects:
            unfound.append(obj_id)

    if unfound.is_empty():
        return null

    hints_used += 1

    # Find the object
    var target_id = unfound[randi() % unfound.size()]
    for obj in objects:
        if obj.id == target_id:
            return obj

    return null

func get_unfound_object_positions() -> Array[Vector2]:
    var positions: Array[Vector2] = []
    for obj in objects:
        if obj.id in current_list and obj.id not in found_objects:
            positions.append(obj.position)
    return positions
```

### 2. Hidden Object Data

```gdscript
extends RefCounted
class_name HiddenObject

var id: String
var display_name: String
var position: Vector2
var hitbox: Polygon2D
var difficulty: int = 1  # 1-3
var is_found: bool = false
var area: Area2D
```

### 3. Object List Manager

```gdscript
extends Node
class_name ObjectListManager

var all_objects: Dictionary = {}  # scene_id -> Array of object_ids
var object_pools: Dictionary = {}  # difficulty -> Array of object_ids

func _ready() -> void:
    _load_object_database()

func _load_object_database() -> void:
    var file = FileAccess.open("res://resources/scenes/objects_db.json", FileAccess.READ)
    if file:
        var data = JSON.parse_string(file.get_as_text())
        for scene_id in data:
            all_objects[scene_id] = data[scene_id]

func generate_list(scene_id: String, count: int, difficulty: int = 2) -> Array[String]:
    if not all_objects.has(scene_id):
        return []

    var available = all_objects[scene_id].duplicate()
    available.shuffle()

    var selected: Array[String] = []
    var easy_count = int(count * 0.3)
    var hard_count = int(count * 0.2)
    var medium_count = count - easy_count - hard_count

    # Select objects by difficulty distribution
    for obj_id in available:
        if selected.size() >= count:
            break
        selected.append(obj_id)

    return selected

func get_display_names(scene_id: String, object_ids: Array[String]) -> Dictionary:
    # Return id -> display_name mapping
    var names = {}
    # Load from scene data
    return names
```

### 4. Camera Controller

```gdscript
extends Camera2D
class_name HOGCamera

@export var scene_bounds: Rect2
@export var zoom_min: float = 0.5
@export var zoom_max: float = 2.0
@export var pan_speed: float = 500.0

var target_zoom: float = 1.0
var is_panning: bool = false
var pan_start: Vector2

func _input(event: InputEvent) -> void:
    if event is InputEventMouseButton:
        _handle_mouse_button(event)
    elif event is InputEventMouseMotion:
        _handle_mouse_motion(event)
    elif event is InputEventMagnifyGesture:
        _handle_pinch(event)
    elif event is InputEventPanGesture:
        _handle_pan_gesture(event)

func _handle_mouse_button(event: InputEventMouseButton) -> void:
    if event.button_index == MOUSE_BUTTON_WHEEL_UP:
        target_zoom = clamp(target_zoom * 1.1, zoom_min, zoom_max)
    elif event.button_index == MOUSE_BUTTON_WHEEL_DOWN:
        target_zoom = clamp(target_zoom * 0.9, zoom_min, zoom_max)
    elif event.button_index == MOUSE_BUTTON_MIDDLE:
        is_panning = event.pressed
        if event.pressed:
            pan_start = get_global_mouse_position()

func _handle_mouse_motion(event: InputEventMouseMotion) -> void:
    if is_panning:
        var delta = get_global_mouse_position() - pan_start
        position -= delta
        _clamp_position()
        pan_start = get_global_mouse_position()

func _handle_pinch(event: InputEventMagnifyGesture) -> void:
    target_zoom = clamp(target_zoom * event.factor, zoom_min, zoom_max)

func _handle_pan_gesture(event: InputEventPanGesture) -> void:
    position += event.delta * pan_speed / zoom.x
    _clamp_position()

func _process(delta: float) -> void:
    # Smooth zoom
    zoom = zoom.lerp(Vector2.ONE * target_zoom, delta * 10)
    _clamp_position()

func _clamp_position() -> void:
    var view_size = get_viewport_rect().size / zoom
    var half_view = view_size / 2

    position.x = clamp(position.x, scene_bounds.position.x + half_view.x,
                       scene_bounds.end.x - half_view.x)
    position.y = clamp(position.y, scene_bounds.position.y + half_view.y,
                       scene_bounds.end.y - half_view.y)

func focus_on_position(target: Vector2, zoom_level: float = 1.5) -> void:
    var tween = create_tween()
    tween.set_parallel(true)
    tween.tween_property(self, "position", target, 0.5)
    tween.tween_property(self, "target_zoom", zoom_level, 0.5)

func reset_view() -> void:
    target_zoom = 1.0
    position = scene_bounds.get_center()
```

---

## Scene Structure

```
HOGScene
├── Background (Sprite2D)
├── ObjectAreas (Node2D)
│   └── [Area2D per object]
├── Camera2D
└── EffectsContainer
```

---

## Scene Data Format

```json
{
    "scene_id": "library_01",
    "name": "Old Library",
    "background": "res://assets/scenes/library.png",
    "bounds": {"x": 0, "y": 0, "width": 2048, "height": 1536},
    "objects": [
        {
            "id": "book_red",
            "name": "Red Book",
            "x": 450,
            "y": 320,
            "difficulty": 1,
            "hitbox": {
                "points": [[0, 0], [40, 0], [40, 60], [0, 60]]
            }
        }
    ],
    "time_limit": 180
}
```

---

## Testing Checklist

- [ ] All objects have valid hitboxes
- [ ] Touch targets are adequate size
- [ ] Zoom and pan work smoothly
- [ ] Timer functions correctly
- [ ] Found effects play
- [ ] Star rating calculates correctly

---

*This document provides core gameplay implementation patterns for hidden object games in Godot 4.6 / 4.7.*
