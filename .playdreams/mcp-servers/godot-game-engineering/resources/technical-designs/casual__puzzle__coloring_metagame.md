# Coloring Game Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__puzzle__coloring.md](casual__puzzle__coloring.md) for core gameplay systems (coloring image, region data, coloring controller, zoom/pan, fill mechanics).

## Overview

Metagame systems for coloring games: palette UI, gallery/image browser, progress manager with achievements, and UI layout.

---

## Systems

### 1. Palette UI

```gdscript
extends Control
class_name PaletteUI

signal color_selected(index: int)

@export var color_button_scene: PackedScene
@export var color_container: HBoxContainer
@export var color_count_label: Label

var palette: Array[Color] = []
var color_counts: Dictionary = {}  # color_index -> unfilled count
var selected_index: int = 0

func setup(colors: Array[Color], regions: Dictionary) -> void:
    palette = colors
    _calculate_counts(regions)
    _create_buttons()

func _calculate_counts(regions: Dictionary) -> void:
    color_counts.clear()
    for i in range(palette.size()):
        color_counts[i] = 0

    for region_id in regions:
        var region = regions[region_id]
        if not region.is_filled and region.assigned_color_index >= 0:
            color_counts[region.assigned_color_index] += 1

func _create_buttons() -> void:
    for child in color_container.get_children():
        child.queue_free()

    for i in range(palette.size()):
        var button = color_button_scene.instantiate()
        button.setup(i, palette[i], color_counts.get(i, 0))
        button.pressed.connect(_on_color_pressed.bind(i))
        color_container.add_child(button)

func _on_color_pressed(index: int) -> void:
    selected_index = index
    color_selected.emit(index)
    _update_selection_visuals()
    _update_count_label()

func _update_selection_visuals() -> void:
    for i in range(color_container.get_child_count()):
        var button = color_container.get_child(i)
        button.set_selected(i == selected_index)

func _update_count_label() -> void:
    var count = color_counts.get(selected_index, 0)
    color_count_label.text = str(count) + " remaining"

func update_count(color_index: int, filled: bool) -> void:
    if filled:
        color_counts[color_index] -= 1
    else:
        color_counts[color_index] += 1

    # Update button
    var button = color_container.get_child(color_index)
    button.update_count(color_counts[color_index])

    if color_index == selected_index:
        _update_count_label()

func scroll_to_color(index: int) -> void:
    # Scroll container to show color button
    pass
```

### 2. Gallery System

```gdscript
extends Control
class_name GalleryUI

signal image_selected(image_id: String)

@export var grid_container: GridContainer
@export var image_card_scene: PackedScene
@export var category_buttons: HBoxContainer

var current_category: String = "all"
var image_database: Array = []

func _ready() -> void:
    _load_image_database()
    _setup_categories()
    refresh_gallery()

func _load_image_database() -> void:
    var file = FileAccess.open("res://resources/images/database.json", FileAccess.READ)
    if file:
        image_database = JSON.parse_string(file.get_as_text())

func _setup_categories() -> void:
    var categories = _get_unique_categories()
    for category in categories:
        var button = Button.new()
        button.text = category.capitalize()
        button.pressed.connect(_on_category_selected.bind(category))
        category_buttons.add_child(button)

func _get_unique_categories() -> Array:
    var categories = ["all"]
    for image in image_database:
        if not image.category in categories:
            categories.append(image.category)
    return categories

func _on_category_selected(category: String) -> void:
    current_category = category
    refresh_gallery()

func refresh_gallery() -> void:
    for child in grid_container.get_children():
        child.queue_free()

    var filtered = _filter_images()

    for image_data in filtered:
        var card = image_card_scene.instantiate()
        card.setup(image_data)
        card.clicked.connect(_on_image_clicked.bind(image_data.id))
        grid_container.add_child(card)

func _filter_images() -> Array:
    if current_category == "all":
        return image_database

    return image_database.filter(func(img): return img.category == current_category)

func _on_image_clicked(image_id: String) -> void:
    image_selected.emit(image_id)
```

### 3. Progress Manager

```gdscript
extends Node

signal progress_saved
signal achievement_unlocked(achievement_id: String)

var user_progress: Dictionary = {}

const SAVE_PATH = "user://progress.json"

func _ready() -> void:
    load_progress()

func save_image_progress(image_id: String, data: Dictionary) -> void:
    user_progress[image_id] = data
    _save_to_file()
    progress_saved.emit()

func get_image_progress(image_id: String) -> Dictionary:
    return user_progress.get(image_id, {})

func is_image_completed(image_id: String) -> bool:
    var progress = get_image_progress(image_id)
    return progress.get("progress", 0.0) >= 1.0

func get_completed_count() -> int:
    var count = 0
    for image_id in user_progress:
        if is_image_completed(image_id):
            count += 1
    return count

func load_progress() -> void:
    if FileAccess.file_exists(SAVE_PATH):
        var file = FileAccess.open(SAVE_PATH, FileAccess.READ)
        user_progress = JSON.parse_string(file.get_as_text())

func _save_to_file() -> void:
    var file = FileAccess.open(SAVE_PATH, FileAccess.WRITE)
    file.store_string(JSON.stringify(user_progress))

func check_achievements() -> void:
    var completed = get_completed_count()

    if completed >= 10 and not _has_achievement("10_complete"):
        _unlock_achievement("10_complete")
    if completed >= 50 and not _has_achievement("50_complete"):
        _unlock_achievement("50_complete")

func _has_achievement(id: String) -> bool:
    return user_progress.get("achievements", {}).get(id, false)

func _unlock_achievement(id: String) -> void:
    if not user_progress.has("achievements"):
        user_progress["achievements"] = {}
    user_progress["achievements"][id] = true
    _save_to_file()
    achievement_unlocked.emit(id)
```

---

## Scene Structure (Metagame UI)

```
UI (CanvasLayer)
├── TopBar
│   ├── BackButton
│   ├── ImageName
│   └── ToolButtons
├── PaletteUI
│   ├── ColorContainer
│   └── CountLabel
├── ProgressBar
└── CompletionPopup
```

---

## Testing Checklist

- [ ] Progress saves correctly
- [ ] Gallery filters by category
- [ ] Palette shows correct remaining counts
- [ ] Achievement milestones unlock
- [ ] Save/load preserves progress across sessions
- [ ] Completion popup displays correctly

---

*This document provides metagame implementation patterns for coloring games in Godot 4.6 / 4.7.*
