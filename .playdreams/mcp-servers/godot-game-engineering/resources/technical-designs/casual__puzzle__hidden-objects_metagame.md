# Hidden Object Game Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__puzzle__hidden-objects.md](casual__puzzle__hidden-objects.md) for core gameplay systems (HOG scene controller, hidden object data, object list manager, camera controller).

## Overview

Metagame systems for hidden object games: hint system with recharging, scene UI with object list/timer/progress, story manager with chapter progression, and UI layout.

---

## Systems

### 1. Hint System

```gdscript
extends Node
class_name HintSystem

signal hint_used(object: HiddenObject)
signal hint_recharged

@export var max_hints: int = 3
@export var recharge_time: float = 300.0  # 5 minutes

var available_hints: int = 3
var recharge_timer: float = 0.0
var is_recharging: bool = false

func _ready() -> void:
    _load_hint_state()

func _process(delta: float) -> void:
    if is_recharging and available_hints < max_hints:
        recharge_timer -= delta
        if recharge_timer <= 0:
            available_hints += 1
            hint_recharged.emit()
            if available_hints < max_hints:
                recharge_timer = recharge_time
            else:
                is_recharging = false

func use_hint(hog_scene: HOGScene) -> bool:
    if available_hints <= 0:
        return false

    var target = hog_scene.use_hint()
    if not target:
        return false

    available_hints -= 1
    _show_hint_effect(target, hog_scene)
    hint_used.emit(target)

    if not is_recharging:
        is_recharging = true
        recharge_timer = recharge_time

    _save_hint_state()
    return true

func _show_hint_effect(obj: HiddenObject, scene: HOGScene) -> void:
    # Glow effect around object
    var glow = preload("res://scenes/effects/hint_glow.tscn").instantiate()
    glow.position = obj.position
    scene.add_child(glow)

    # Camera focus
    var camera = scene.get_node("Camera2D")
    if camera:
        camera.focus_on_position(obj.position, 1.5)

func add_hints(count: int) -> void:
    available_hints = min(available_hints + count, max_hints)
    _save_hint_state()

func get_recharge_progress() -> float:
    if not is_recharging:
        return 1.0
    return 1.0 - (recharge_timer / recharge_time)

func _save_hint_state() -> void:
    var data = {
        "hints": available_hints,
        "recharge_timer": recharge_timer,
        "timestamp": Time.get_unix_time_from_system()
    }
    # Save to file

func _load_hint_state() -> void:
    # Load and calculate hints based on elapsed time
    pass
```

### 2. Scene UI

```gdscript
extends Control
class_name HOGSceneUI

signal hint_requested
signal pause_requested

@export var object_list_container: VBoxContainer
@export var timer_label: Label
@export var progress_label: Label
@export var hint_button: Button
@export var hint_count_label: Label

var object_items: Dictionary = {}  # object_id -> UI element

func setup_list(objects: Array[String], names: Dictionary) -> void:
    _clear_list()

    for obj_id in objects:
        var item = _create_list_item(obj_id, names.get(obj_id, obj_id))
        object_list_container.add_child(item)
        object_items[obj_id] = item

func _create_list_item(obj_id: String, display_name: String) -> Control:
    var item = preload("res://scenes/ui/ObjectListItem.tscn").instantiate()
    item.setup(obj_id, display_name)
    return item

func mark_found(obj_id: String) -> void:
    if object_items.has(obj_id):
        object_items[obj_id].mark_found()

func update_timer(time_remaining: float) -> void:
    var minutes = int(time_remaining / 60)
    var seconds = int(time_remaining) % 60
    timer_label.text = "%d:%02d" % [minutes, seconds]

    # Change color when low
    if time_remaining < 30:
        timer_label.add_theme_color_override("font_color", Color.RED)
    else:
        timer_label.remove_theme_color_override("font_color")

func update_progress(found: int, total: int) -> void:
    progress_label.text = "%d / %d" % [found, total]

func update_hint_count(count: int, max_count: int) -> void:
    hint_count_label.text = str(count)
    hint_button.disabled = count <= 0

func _on_hint_pressed() -> void:
    hint_requested.emit()

func _on_pause_pressed() -> void:
    pause_requested.emit()

func _clear_list() -> void:
    for child in object_list_container.get_children():
        child.queue_free()
    object_items.clear()

func show_completion(stats: Dictionary) -> void:
    var popup = preload("res://scenes/ui/CompletionPopup.tscn").instantiate()
    popup.setup(stats)
    add_child(popup)
```

### 3. Story Manager

```gdscript
extends Node

signal dialogue_started(dialogue: Dictionary)
signal dialogue_ended
signal chapter_completed(chapter_id: String)

var current_chapter: String = ""
var current_scene_index: int = 0
var story_data: Dictionary = {}

func _ready() -> void:
    _load_story_data()

func _load_story_data() -> void:
    var file = FileAccess.open("res://resources/story/main_story.json", FileAccess.READ)
    if file:
        story_data = JSON.parse_string(file.get_as_text())

func start_chapter(chapter_id: String) -> void:
    current_chapter = chapter_id
    current_scene_index = 0
    _play_intro_dialogue()

func _play_intro_dialogue() -> void:
    var chapter = story_data.chapters[current_chapter]
    if chapter.has("intro"):
        dialogue_started.emit(chapter.intro)

func get_next_scene() -> Dictionary:
    var chapter = story_data.chapters[current_chapter]
    if current_scene_index >= chapter.scenes.size():
        return {}

    var scene_data = chapter.scenes[current_scene_index]
    current_scene_index += 1

    return scene_data

func on_scene_completed(stats: Dictionary) -> void:
    var chapter = story_data.chapters[current_chapter]

    # Check for post-scene dialogue
    if current_scene_index < chapter.scenes.size():
        var scene_data = chapter.scenes[current_scene_index - 1]
        if scene_data.has("dialogue_after"):
            dialogue_started.emit(scene_data.dialogue_after)

    # Check for chapter completion
    if current_scene_index >= chapter.scenes.size():
        chapter_completed.emit(current_chapter)
```

---

## Scene Structure (Metagame UI)

```
UI (CanvasLayer)
├── TopBar
│   ├── PauseButton
│   ├── Timer
│   └── Progress
├── ObjectList
├── HintButton
└── CompletionPopup
```

---

## Testing Checklist

- [ ] Hint system works with recharging
- [ ] Object list updates when items found
- [ ] Timer displays correctly and changes color when low
- [ ] Progress saves correctly
- [ ] Completion screen shows stats
- [ ] Story chapters progress sequentially
- [ ] Dialogue triggers at correct moments

---

*This document provides metagame implementation patterns for hidden object games in Godot 4.6 / 4.7.*
