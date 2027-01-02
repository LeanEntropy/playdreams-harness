# Merge Game Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__puzzle__merge-games_metagame.md](casual__puzzle__merge-games_metagame.md) for quest system, drag controller, and metagame UI.

## Overview

Technical specification for implementing merge games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
merge_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── ItemDatabase.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── MergeGrid.gd
│   │   ├── MergeItem.gd
│   │   ├── Generator.gd
│   │   └── ItemChain.gd
│   └── ui/
│       ├── GridUI.gd
│       ├── QuestUI.gd
│       └── InventoryUI.gd
├── scenes/
│   ├── main/
│   │   └── Game.tscn
│   ├── items/
│   │   └── MergeItem.tscn
│   └── ui/
│       └── HUD.tscn
├── resources/
│   ├── items/
│   └── chains/
└── assets/
```

---

## Core Systems

### 1. Merge Grid

```gdscript
extends Node2D
class_name MergeGrid

signal item_placed(item: MergeItem, position: Vector2i)
signal item_removed(item: MergeItem, position: Vector2i)
signal merge_completed(items: Array, result: MergeItem)
signal grid_full

@export var grid_width: int = 7
@export var grid_height: int = 7
@export var cell_size: Vector2 = Vector2(64, 64)
@export var merge_count: int = 3  # Items needed to merge

var grid: Array = []  # 2D array of MergeItem or null
var locked_cells: Array = []  # Array of Vector2i
var dragging_item: MergeItem = null
var drag_start_pos: Vector2i

func _ready() -> void:
    _initialize_grid()

func _initialize_grid() -> void:
    grid.clear()
    for y in range(grid_height):
        var row = []
        for x in range(grid_width):
            row.append(null)
        grid.append(row)

func place_item(item: MergeItem, pos: Vector2i) -> bool:
    if not is_valid_position(pos):
        return false
    if is_cell_locked(pos):
        return false
    if grid[pos.y][pos.x] != null:
        return false

    grid[pos.y][pos.x] = item
    item.grid_position = pos
    item.position = grid_to_world(pos)
    add_child(item)

    item_placed.emit(item, pos)
    _check_merge(pos)

    return true

func remove_item(pos: Vector2i) -> MergeItem:
    if not is_valid_position(pos):
        return null

    var item = grid[pos.y][pos.x]
    if item:
        grid[pos.y][pos.x] = null
        item_removed.emit(item, pos)
    return item

func move_item(from: Vector2i, to: Vector2i) -> bool:
    if not is_valid_position(from) or not is_valid_position(to):
        return false

    var item = grid[from.y][from.x]
    if not item:
        return false

    var target = grid[to.y][to.x]

    if target:
        # Check for merge possibility
        if _can_merge(item, target):
            _execute_merge_at(to, item)
            grid[from.y][from.x] = null
            return true
        else:
            # Swap positions
            grid[from.y][from.x] = target
            target.grid_position = from
            target.position = grid_to_world(from)

    grid[to.y][to.x] = item
    item.grid_position = to
    item.position = grid_to_world(to)

    _check_merge(to)
    return true

func _can_merge(item1: MergeItem, item2: MergeItem) -> bool:
    return item1.item_id == item2.item_id and not item1.is_max_tier()

func _check_merge(pos: Vector2i) -> void:
    var item = grid[pos.y][pos.x]
    if not item or item.is_max_tier():
        return

    var matching = _find_matching_neighbors(pos, item.item_id)
    matching.append(pos)

    if matching.size() >= merge_count:
        _execute_merge(matching)

func _find_matching_neighbors(pos: Vector2i, item_id: String) -> Array[Vector2i]:
    var matching: Array[Vector2i] = []
    var checked: Array[Vector2i] = []
    var to_check: Array[Vector2i] = [pos]

    while not to_check.is_empty():
        var current = to_check.pop_front()
        if current in checked:
            continue
        checked.append(current)

        var current_item = grid[current.y][current.x]
        if current_item and current_item.item_id == item_id:
            if current != pos:
                matching.append(current)

            # Check neighbors
            for offset in [Vector2i(1, 0), Vector2i(-1, 0), Vector2i(0, 1), Vector2i(0, -1)]:
                var neighbor = current + offset
                if is_valid_position(neighbor) and neighbor not in checked:
                    to_check.append(neighbor)

    return matching

func _execute_merge(positions: Array[Vector2i]) -> void:
    var items: Array[MergeItem] = []
    var merge_pos = positions[0]

    for pos in positions:
        var item = remove_item(pos)
        if item:
            items.append(item)
            item.queue_free()

    # Calculate bonus for extra items
    var output_count = 1
    if positions.size() >= 5:
        output_count = 2

    # Create merged item(s)
    var source_item = items[0]
    var next_tier = ItemDatabase.get_next_tier(source_item.item_id)

    if next_tier:
        for i in range(output_count):
            var new_item = _create_item(next_tier)
            var place_pos = merge_pos if i == 0 else _find_empty_cell()
            if place_pos != Vector2i(-1, -1):
                place_item(new_item, place_pos)

    merge_completed.emit(items, new_item if next_tier else null)

func _execute_merge_at(pos: Vector2i, dragged_item: MergeItem) -> void:
    var target = grid[pos.y][pos.x]
    var items = [dragged_item, target]

    # Find all matching neighbors
    var matching = _find_matching_neighbors(pos, target.item_id)
    matching.append(pos)

    if matching.size() + 1 >= merge_count:
        # Add dragged item to merge
        dragged_item.queue_free()
        for merge_pos in matching:
            var item = remove_item(merge_pos)
            if item:
                items.append(item)
                item.queue_free()

        var next_tier = ItemDatabase.get_next_tier(target.item_id)
        if next_tier:
            var new_item = _create_item(next_tier)
            place_item(new_item, pos)
            merge_completed.emit(items, new_item)

func _create_item(item_id: String) -> MergeItem:
    var item = preload("res://scenes/items/MergeItem.tscn").instantiate()
    item.setup(item_id)
    return item

func _find_empty_cell() -> Vector2i:
    for y in range(grid_height):
        for x in range(grid_width):
            var pos = Vector2i(x, y)
            if grid[y][x] == null and not is_cell_locked(pos):
                return pos
    return Vector2i(-1, -1)

func is_valid_position(pos: Vector2i) -> bool:
    return pos.x >= 0 and pos.x < grid_width and pos.y >= 0 and pos.y < grid_height

func is_cell_locked(pos: Vector2i) -> bool:
    return pos in locked_cells

func grid_to_world(pos: Vector2i) -> Vector2:
    return Vector2(pos) * cell_size + cell_size / 2

func world_to_grid(world_pos: Vector2) -> Vector2i:
    return Vector2i(world_pos / cell_size)

func get_empty_count() -> int:
    var count = 0
    for y in range(grid_height):
        for x in range(grid_width):
            if grid[y][x] == null and not is_cell_locked(Vector2i(x, y)):
                count += 1
    return count

func is_full() -> bool:
    return get_empty_count() == 0

func unlock_cell(pos: Vector2i) -> void:
    locked_cells.erase(pos)

func get_save_data() -> Dictionary:
    var items_data = []
    for y in range(grid_height):
        for x in range(grid_width):
            if grid[y][x]:
                items_data.append({
                    "item_id": grid[y][x].item_id,
                    "x": x,
                    "y": y
                })
    return {
        "items": items_data,
        "locked": locked_cells
    }

func load_save_data(data: Dictionary) -> void:
    _initialize_grid()
    locked_cells = data.get("locked", [])

    for item_data in data.items:
        var item = _create_item(item_data.item_id)
        place_item(item, Vector2i(item_data.x, item_data.y))
```

### 2. Merge Item

```gdscript
extends Node2D
class_name MergeItem

signal tapped
signal drag_started
signal drag_ended

@export var sprite: Sprite2D

var item_id: String
var item_data: ItemData
var grid_position: Vector2i
var is_dragging: bool = false

func setup(id: String) -> void:
    item_id = id
    item_data = ItemDatabase.get_item(id)
    _update_visuals()

func _update_visuals() -> void:
    if item_data:
        sprite.texture = item_data.texture

func is_max_tier() -> bool:
    return ItemDatabase.get_next_tier(item_id) == ""

func get_tier() -> int:
    return item_data.tier if item_data else 0

func _input_event(viewport: Object, event: InputEvent, shape_idx: int) -> void:
    if event is InputEventMouseButton:
        if event.pressed:
            drag_started.emit()
            is_dragging = true
        else:
            if is_dragging:
                drag_ended.emit()
                is_dragging = false
            else:
                tapped.emit()

func _process(_delta: float) -> void:
    if is_dragging:
        global_position = get_global_mouse_position()
```

### 3. Generator

```gdscript
extends Node2D
class_name Generator

signal item_produced(item_id: String)
signal depleted

@export var produces_item: String
@export var max_charges: int = 5
@export var recharge_time: float = 60.0
@export var is_infinite: bool = false

var current_charges: int = 0
var recharge_timer: float = 0.0
var grid_position: Vector2i

func _ready() -> void:
    current_charges = max_charges

func _process(delta: float) -> void:
    if current_charges < max_charges or is_infinite:
        recharge_timer += delta
        if recharge_timer >= recharge_time:
            recharge_timer = 0.0
            if not is_infinite:
                current_charges += 1

func tap() -> String:
    if can_produce():
        if not is_infinite:
            current_charges -= 1

        if current_charges <= 0 and not is_infinite:
            depleted.emit()

        item_produced.emit(produces_item)
        return produces_item

    return ""

func can_produce() -> bool:
    return current_charges > 0 or is_infinite

func get_charge_progress() -> float:
    return recharge_timer / recharge_time

func get_save_data() -> Dictionary:
    return {
        "item_id": produces_item,
        "charges": current_charges,
        "timer": recharge_timer,
        "position": {"x": grid_position.x, "y": grid_position.y}
    }

func load_save_data(data: Dictionary) -> void:
    current_charges = data.get("charges", max_charges)
    recharge_timer = data.get("timer", 0.0)
```

### 4. Item Database

```gdscript
extends Node

var items: Dictionary = {}  # item_id -> ItemData
var chains: Dictionary = {}  # chain_id -> Array of item_ids

func _ready() -> void:
    _load_items()
    _load_chains()

func _load_items() -> void:
    var file = FileAccess.open("res://resources/items/items.json", FileAccess.READ)
    if file:
        var data = JSON.parse_string(file.get_as_text())
        for item_data in data.items:
            var item = ItemData.new()
            item.id = item_data.id
            item.name = item_data.name
            item.tier = item_data.tier
            item.chain_id = item_data.chain_id
            item.texture = load(item_data.texture_path)
            items[item.id] = item

func _load_chains() -> void:
    var file = FileAccess.open("res://resources/items/chains.json", FileAccess.READ)
    if file:
        var data = JSON.parse_string(file.get_as_text())
        chains = data.chains

func get_item(item_id: String) -> ItemData:
    return items.get(item_id)

func get_next_tier(item_id: String) -> String:
    var item = items.get(item_id)
    if not item:
        return ""

    var chain = chains.get(item.chain_id, [])
    var current_index = chain.find(item_id)

    if current_index >= 0 and current_index < chain.size() - 1:
        return chain[current_index + 1]

    return ""

func get_chain(chain_id: String) -> Array:
    return chains.get(chain_id, [])

func get_chain_for_item(item_id: String) -> Array:
    var item = items.get(item_id)
    if item:
        return get_chain(item.chain_id)
    return []
```

### 5. Item Data Resource

```gdscript
extends Resource
class_name ItemData

@export var id: String
@export var name: String
@export var tier: int
@export var chain_id: String
@export var texture: Texture2D
@export var value: int = 0
@export var is_generator: bool = false
```

---

## Scene Structure

```
MergeGrid
├── GridBackground
├── Items
└── Generators
```

---

## Data Formats

### Items JSON

```json
{
    "items": [
        {
            "id": "flower_t1",
            "name": "Seed",
            "tier": 1,
            "chain_id": "flower",
            "texture_path": "res://assets/items/flower_t1.png"
        }
    ]
}
```

### Chains JSON

```json
{
    "chains": {
        "flower": ["flower_t1", "flower_t2", "flower_t3", "flower_t4", "flower_t5"]
    }
}
```

---

## Testing Checklist

- [ ] Merge detection works correctly
- [ ] 5-merge gives bonus
- [ ] Generators produce items
- [ ] Grid saves/loads properly
- [ ] Space management clear
- [ ] Performance acceptable

---

*This document provides core gameplay implementation patterns for merge games in Godot 4.6 / 4.7.*
