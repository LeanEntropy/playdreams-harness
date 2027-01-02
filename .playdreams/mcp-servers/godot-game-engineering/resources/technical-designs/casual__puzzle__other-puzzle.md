# Logic & Physics Puzzle Technical Design (Godot 4.6 / 4.7)

## Overview

Technical specification for implementing logic and physics puzzle games in Godot 4.6 / 4.7. Covers Sokoban-style, physics-based, and pattern puzzles.

---

## Architecture

### Directory Structure

```
puzzle_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── LevelManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── PuzzleBoard.gd
│   │   ├── PuzzleObject.gd
│   │   ├── MoveHistory.gd
│   │   └── WinCondition.gd
│   └── ui/
│       ├── PuzzleUI.gd
│       └── LevelSelectUI.gd
├── scenes/
│   ├── main/
│   │   └── Game.tscn
│   ├── objects/
│   │   ├── Player.tscn
│   │   └── Box.tscn
│   └── levels/
│       └── level_01.tscn
└── resources/
    └── levels/
```

---

## Core Systems

### 1. Sokoban-Style Puzzle Board

```gdscript
extends Node2D
class_name PuzzleBoard

signal move_made(from: Vector2i, to: Vector2i)
signal puzzle_solved
signal move_invalid

@export var grid_size: Vector2i = Vector2i(10, 10)
@export var cell_size: int = 64

var grid: Dictionary = {}  # Vector2i -> PuzzleObject
var walls: Array[Vector2i] = []
var goals: Array[Vector2i] = []
var player_pos: Vector2i
var move_count: int = 0

var move_history: MoveHistory

func _ready() -> void:
    move_history = MoveHistory.new()

func load_level(level_data: Dictionary) -> void:
    _clear_board()

    grid_size = Vector2i(level_data.width, level_data.height)
    walls = _parse_positions(level_data.walls)
    goals = _parse_positions(level_data.goals)

    # Place player
    player_pos = Vector2i(level_data.player.x, level_data.player.y)
    var player = _create_object("player", player_pos)
    grid[player_pos] = player

    # Place boxes
    for box_data in level_data.boxes:
        var pos = Vector2i(box_data.x, box_data.y)
        var box = _create_object("box", pos)
        grid[pos] = box

    move_count = 0
    move_history.clear()

func try_move(direction: Vector2i) -> bool:
    var target_pos = player_pos + direction

    if not _is_valid_position(target_pos):
        move_invalid.emit()
        return false

    if _is_wall(target_pos):
        move_invalid.emit()
        return false

    var target_object = grid.get(target_pos)

    if target_object and target_object.object_type == "box":
        # Try to push box
        var box_target = target_pos + direction

        if not _can_push_to(box_target):
            move_invalid.emit()
            return false

        # Push the box
        _move_object(target_pos, box_target)

    # Move player
    _move_object(player_pos, target_pos)
    player_pos = target_pos

    move_count += 1
    move_history.record_move(direction)
    move_made.emit(player_pos - direction, player_pos)

    _check_win_condition()
    return true

func _move_object(from: Vector2i, to: Vector2i) -> void:
    var obj = grid[from]
    grid.erase(from)
    grid[to] = obj
    obj.grid_position = to

    var tween = create_tween()
    tween.tween_property(obj, "position", _grid_to_world(to), 0.15)

func _can_push_to(pos: Vector2i) -> bool:
    if not _is_valid_position(pos):
        return false
    if _is_wall(pos):
        return false
    if grid.has(pos):
        return false
    return true

func _is_valid_position(pos: Vector2i) -> bool:
    return pos.x >= 0 and pos.x < grid_size.x and pos.y >= 0 and pos.y < grid_size.y

func _is_wall(pos: Vector2i) -> bool:
    return pos in walls

func _is_goal(pos: Vector2i) -> bool:
    return pos in goals

func _check_win_condition() -> void:
    var boxes_on_goals = 0

    for goal_pos in goals:
        if grid.has(goal_pos):
            var obj = grid[goal_pos]
            if obj.object_type == "box":
                boxes_on_goals += 1

    if boxes_on_goals >= goals.size():
        puzzle_solved.emit()

func undo() -> bool:
    if move_history.is_empty():
        return false

    var last_move = move_history.pop_last()
    # Implement reverse of move
    # This is complex for Sokoban; needs to track box pushes too
    return true

func reset() -> void:
    # Reload current level
    var level_data = LevelManager.get_current_level_data()
    load_level(level_data)

func _create_object(type: String, pos: Vector2i) -> PuzzleObject:
    var scene_path = "res://scenes/objects/%s.tscn" % type.capitalize()
    var obj = load(scene_path).instantiate()
    obj.object_type = type
    obj.grid_position = pos
    obj.position = _grid_to_world(pos)
    add_child(obj)
    return obj

func _grid_to_world(pos: Vector2i) -> Vector2:
    return Vector2(pos) * cell_size + Vector2.ONE * cell_size / 2

func _parse_positions(data: Array) -> Array[Vector2i]:
    var positions: Array[Vector2i] = []
    for item in data:
        positions.append(Vector2i(item.x, item.y))
    return positions

func _clear_board() -> void:
    for obj in grid.values():
        obj.queue_free()
    grid.clear()
    walls.clear()
    goals.clear()
```

### 2. Physics Puzzle System

```gdscript
extends Node2D
class_name PhysicsPuzzle

signal goal_reached
signal object_destroyed(object: Node2D)

@export var goal_area: Area2D
@export var target_object: RigidBody2D

var cuttable_ropes: Array[CuttableRope] = []
var is_simulating: bool = false

func _ready() -> void:
    goal_area.body_entered.connect(_on_goal_entered)
    _find_cuttable_objects()

func _find_cuttable_objects() -> void:
    for child in get_children():
        if child is CuttableRope:
            cuttable_ropes.append(child)

func _on_goal_entered(body: Node2D) -> void:
    if body == target_object:
        goal_reached.emit()

func cut_at_position(world_pos: Vector2) -> bool:
    for rope in cuttable_ropes:
        if rope.try_cut(world_pos):
            return true
    return false

func start_simulation() -> void:
    is_simulating = true
    # Unfreeze physics objects
    for child in get_children():
        if child is RigidBody2D:
            child.freeze = false

func reset() -> void:
    is_simulating = false
    # Reset all objects to initial state
    queue_free()
    # Reload level
```

### 3. Cuttable Rope

```gdscript
extends Node2D
class_name CuttableRope

signal rope_cut

@export var anchor_a: Node2D
@export var anchor_b: Node2D
@export var segment_count: int = 10
@export var segment_length: float = 20.0

var segments: Array[RigidBody2D] = []
var joints: Array[PinJoint2D] = []
var is_cut: bool = false

func _ready() -> void:
    _create_rope()

func _create_rope() -> void:
    var start_pos = anchor_a.global_position
    var end_pos = anchor_b.global_position
    var direction = (end_pos - start_pos).normalized()

    var prev_body: Node2D = anchor_a

    for i in range(segment_count):
        var segment = RigidBody2D.new()
        segment.position = start_pos + direction * segment_length * i
        segment.mass = 0.1

        var collision = CollisionShape2D.new()
        var shape = CapsuleShape2D.new()
        shape.radius = 3
        shape.height = segment_length
        collision.shape = shape
        segment.add_child(collision)

        add_child(segment)
        segments.append(segment)

        # Create joint
        var joint = PinJoint2D.new()
        joint.node_a = prev_body.get_path()
        joint.node_b = segment.get_path()
        add_child(joint)
        joints.append(joint)

        prev_body = segment

    # Connect last segment to anchor_b
    var final_joint = PinJoint2D.new()
    final_joint.node_a = prev_body.get_path()
    final_joint.node_b = anchor_b.get_path()
    add_child(final_joint)
    joints.append(final_joint)

func try_cut(world_pos: Vector2) -> bool:
    if is_cut:
        return false

    var cut_radius = 20.0

    for i in range(segments.size()):
        if segments[i].global_position.distance_to(world_pos) < cut_radius:
            _cut_at_segment(i)
            return true

    return false

func _cut_at_segment(index: int) -> void:
    is_cut = true

    # Remove joint at cut point
    if index < joints.size():
        joints[index].queue_free()

    rope_cut.emit()
```

### 4. Move History

```gdscript
extends RefCounted
class_name MoveHistory

var history: Array[MoveRecord] = []
var max_history: int = 100

func record_move(move_data: Variant) -> void:
    var record = MoveRecord.new()
    record.data = move_data
    record.timestamp = Time.get_unix_time_from_system()

    history.append(record)

    if history.size() > max_history:
        history.pop_front()

func pop_last() -> MoveRecord:
    if history.is_empty():
        return null
    return history.pop_back()

func is_empty() -> bool:
    return history.is_empty()

func get_move_count() -> int:
    return history.size()

func clear() -> void:
    history.clear()

class MoveRecord:
    var data: Variant
    var timestamp: float
```

### 5. Level Manager

```gdscript
extends Node

signal level_loaded(level_id: String)
signal level_completed(level_id: String, stats: Dictionary)

var current_level_id: String = ""
var level_data: Dictionary = {}
var completed_levels: Dictionary = {}  # level_id -> best stats

func _ready() -> void:
    _load_progress()

func load_level(level_id: String) -> Dictionary:
    var path = "res://resources/levels/%s.json" % level_id
    var file = FileAccess.open(path, FileAccess.READ)

    if file:
        level_data = JSON.parse_string(file.get_as_text())
        current_level_id = level_id
        level_loaded.emit(level_id)
        return level_data

    return {}

func get_current_level_data() -> Dictionary:
    return level_data

func complete_level(stats: Dictionary) -> void:
    var best = completed_levels.get(current_level_id, {})

    # Update best if better
    if best.is_empty() or stats.moves < best.get("moves", INF):
        completed_levels[current_level_id] = stats
        _save_progress()

    level_completed.emit(current_level_id, stats)

func get_next_level() -> String:
    var all_levels = _get_level_list()
    var current_index = all_levels.find(current_level_id)

    if current_index >= 0 and current_index < all_levels.size() - 1:
        return all_levels[current_index + 1]

    return ""

func is_level_unlocked(level_id: String) -> bool:
    var all_levels = _get_level_list()
    var index = all_levels.find(level_id)

    if index == 0:
        return true

    var prev_level = all_levels[index - 1]
    return completed_levels.has(prev_level)

func _get_level_list() -> Array:
    # Return ordered list of level IDs
    return []

func _save_progress() -> void:
    var file = FileAccess.open("user://progress.json", FileAccess.WRITE)
    file.store_string(JSON.stringify(completed_levels))

func _load_progress() -> void:
    if FileAccess.file_exists("user://progress.json"):
        var file = FileAccess.open("user://progress.json", FileAccess.READ)
        completed_levels = JSON.parse_string(file.get_as_text())
```

### 6. Hint System

```gdscript
extends Node
class_name HintSystem

signal hint_shown(hint_type: String)

var hints_remaining: int = 3
var current_level_hints: Array = []
var hint_index: int = 0

func load_hints(level_id: String) -> void:
    var path = "res://resources/hints/%s.json" % level_id
    if FileAccess.file_exists(path):
        var file = FileAccess.open(path, FileAccess.READ)
        var data = JSON.parse_string(file.get_as_text())
        current_level_hints = data.hints
    else:
        current_level_hints = []
    hint_index = 0

func get_next_hint() -> Dictionary:
    if hints_remaining <= 0:
        return {"error": "no_hints"}

    if hint_index >= current_level_hints.size():
        return {"error": "no_more_hints"}

    hints_remaining -= 1
    var hint = current_level_hints[hint_index]
    hint_index += 1

    hint_shown.emit(hint.type)
    return hint

func show_solution() -> Array:
    # Return array of moves for solution
    return current_level_hints.filter(func(h): return h.type == "solution")

func add_hints(count: int) -> void:
    hints_remaining += count

func reset_for_level() -> void:
    hint_index = 0
```

### 7. Input Handler

```gdscript
extends Node
class_name PuzzleInputHandler

signal direction_input(direction: Vector2i)
signal tap_input(position: Vector2)
signal drag_input(from: Vector2, to: Vector2)

var is_dragging: bool = false
var drag_start: Vector2

func _input(event: InputEvent) -> void:
    # Keyboard input
    if event.is_action_pressed("move_up"):
        direction_input.emit(Vector2i(0, -1))
    elif event.is_action_pressed("move_down"):
        direction_input.emit(Vector2i(0, 1))
    elif event.is_action_pressed("move_left"):
        direction_input.emit(Vector2i(-1, 0))
    elif event.is_action_pressed("move_right"):
        direction_input.emit(Vector2i(1, 0))

    # Touch/mouse input
    if event is InputEventMouseButton:
        if event.button_index == MOUSE_BUTTON_LEFT:
            if event.pressed:
                is_dragging = true
                drag_start = event.position
            else:
                if is_dragging:
                    var drag_end = event.position
                    var drag_vector = drag_end - drag_start

                    if drag_vector.length() < 10:
                        tap_input.emit(drag_start)
                    else:
                        drag_input.emit(drag_start, drag_end)
                        _process_swipe(drag_vector)

                is_dragging = false

func _process_swipe(vector: Vector2) -> void:
    if vector.length() < 30:
        return

    var angle = vector.angle()
    var direction = Vector2i.ZERO

    if abs(angle) < PI / 4:
        direction = Vector2i(1, 0)  # Right
    elif abs(angle) > 3 * PI / 4:
        direction = Vector2i(-1, 0)  # Left
    elif angle > 0:
        direction = Vector2i(0, 1)  # Down
    else:
        direction = Vector2i(0, -1)  # Up

    direction_input.emit(direction)
```

---

## Level Data Format

```json
{
    "id": "level_01",
    "name": "First Steps",
    "width": 7,
    "height": 7,
    "player": {"x": 1, "y": 1},
    "boxes": [
        {"x": 3, "y": 3}
    ],
    "walls": [
        {"x": 0, "y": 0}, {"x": 1, "y": 0}
    ],
    "goals": [
        {"x": 5, "y": 5}
    ],
    "par_moves": 10,
    "hints": [
        {"type": "highlight", "position": {"x": 3, "y": 3}},
        {"type": "solution", "moves": ["right", "right", "down"]}
    ]
}
```

---

## Scene Structure

```
Game
├── PuzzleBoard
│   ├── Grid
│   ├── Objects
│   └── Effects
├── InputHandler
├── UI (CanvasLayer)
│   ├── TopBar
│   │   ├── BackButton
│   │   ├── LevelName
│   │   └── MoveCounter
│   ├── ControlButtons
│   │   ├── UndoButton
│   │   ├── ResetButton
│   │   └── HintButton
│   └── CompletionPopup
└── Managers
    ├── LevelManager
    └── HintSystem
```

---

## Testing Checklist

- [ ] All levels solvable
- [ ] Undo works correctly
- [ ] Reset returns to initial state
- [ ] Win detection accurate
- [ ] Movement feels responsive
- [ ] Hints are helpful
- [ ] Progress saves properly
- [ ] Input handles edge cases

---

*This document provides implementation patterns for logic and physics puzzle games in Godot 4.6 / 4.7.*
