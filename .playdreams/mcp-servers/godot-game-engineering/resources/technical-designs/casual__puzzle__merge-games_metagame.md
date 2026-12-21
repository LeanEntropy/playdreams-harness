# Merge Game Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__puzzle__merge-games.md](casual__puzzle__merge-games.md) for core gameplay systems (merge grid, merge item, generator, item database, item data resource).

## Overview

Metagame systems for merge games: quest/objective system, drag-and-drop controller, and metagame UI layout.

---

## Systems

### 1. Quest System

```gdscript
extends Node
class_name QuestManager

signal quest_progressed(quest_id: String, progress: int, target: int)
signal quest_completed(quest_id: String)
signal reward_claimed(rewards: Dictionary)

var active_quests: Array[Quest] = []
var completed_quests: Array[String] = []

func _ready() -> void:
    _load_quests()

func _load_quests() -> void:
    var file = FileAccess.open("res://resources/quests/quests.json", FileAccess.READ)
    if file:
        var data = JSON.parse_string(file.get_as_text())
        for quest_data in data.quests:
            var quest = Quest.new()
            quest.from_dict(quest_data)
            if quest.id not in completed_quests:
                active_quests.append(quest)

func on_merge(item_id: String, count: int) -> void:
    for quest in active_quests:
        if quest.type == "merge" and quest.target_item == item_id:
            quest.progress += count
            quest_progressed.emit(quest.id, quest.progress, quest.target_count)
            _check_completion(quest)

func on_item_created(item_id: String) -> void:
    for quest in active_quests:
        if quest.type == "create" and quest.target_item == item_id:
            quest.progress += 1
            quest_progressed.emit(quest.id, quest.progress, quest.target_count)
            _check_completion(quest)

func _check_completion(quest: Quest) -> void:
    if quest.progress >= quest.target_count:
        quest_completed.emit(quest.id)

func claim_reward(quest_id: String) -> Dictionary:
    for quest in active_quests:
        if quest.id == quest_id and quest.progress >= quest.target_count:
            active_quests.erase(quest)
            completed_quests.append(quest_id)
            reward_claimed.emit(quest.rewards)
            return quest.rewards
    return {}

class Quest:
    var id: String
    var type: String  # "merge", "create", "collect"
    var target_item: String
    var target_count: int
    var progress: int = 0
    var rewards: Dictionary

    func from_dict(data: Dictionary) -> void:
        id = data.id
        type = data.type
        target_item = data.get("target_item", "")
        target_count = data.target_count
        rewards = data.get("rewards", {})
```

### 2. Drag Controller

```gdscript
extends Node
class_name DragController

var grid: MergeGrid
var dragging_item: MergeItem = null
var drag_origin: Vector2i
var drag_offset: Vector2

func _ready() -> void:
    grid = get_parent()

func _input(event: InputEvent) -> void:
    if event is InputEventMouseButton:
        if event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
            _start_drag(event.position)
        elif not event.pressed:
            _end_drag(event.position)

    elif event is InputEventMouseMotion and dragging_item:
        dragging_item.global_position = event.position - drag_offset

func _start_drag(pos: Vector2) -> void:
    var grid_pos = grid.world_to_grid(grid.to_local(pos))

    if grid.is_valid_position(grid_pos):
        var item = grid.grid[grid_pos.y][grid_pos.x]
        if item and item is MergeItem:
            dragging_item = item
            drag_origin = grid_pos
            drag_offset = pos - item.global_position
            dragging_item.z_index = 100

func _end_drag(pos: Vector2) -> void:
    if not dragging_item:
        return

    var grid_pos = grid.world_to_grid(grid.to_local(pos))

    if grid.is_valid_position(grid_pos) and grid_pos != drag_origin:
        if not grid.move_item(drag_origin, grid_pos):
            # Return to original position
            dragging_item.position = grid.grid_to_world(drag_origin)
    else:
        # Return to original position
        dragging_item.position = grid.grid_to_world(drag_origin)

    dragging_item.z_index = 0
    dragging_item = null
```

---

## Scene Structure (Metagame UI)

```
Main
├── DragController
├── UI (CanvasLayer)
│   ├── TopBar
│   │   ├── Currency
│   │   └── Energy
│   ├── QuestPanel
│   ├── ChainViewer
│   └── Inventory
└── Managers
    ├── QuestManager
    └── SaveManager
```

---

## Testing Checklist

- [ ] Quest progress tracks merges and creations
- [ ] Quest completion fires correctly
- [ ] Reward claiming works
- [ ] Drag and drop is smooth
- [ ] Drop on invalid position returns item to origin
- [ ] Quest panel displays active quests

---

*This document provides metagame implementation patterns for merge games in Godot 4.6 / 4.7.*
