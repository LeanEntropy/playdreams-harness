# Action Puzzle Technical Design (Godot 4.6 / 4.7)

## Overview

Technical specification for implementing action puzzle games (falling block puzzles) in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
action_puzzle/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── ScoreManager.gd
│   │   └── InputBuffer.gd
│   ├── core/
│   │   ├── Playfield.gd
│   │   ├── Piece.gd
│   │   ├── PieceFactory.gd
│   │   └── GarbageSystem.gd
│   └── ui/
│       ├── GameUI.gd
│       ├── NextPieceDisplay.gd
│       └── ScoreDisplay.gd
├── scenes/
│   ├── main/
│   │   └── Game.tscn
│   ├── pieces/
│   │   └── Piece.tscn
│   └── ui/
│       └── GameHUD.tscn
├── resources/
│   └── piece_data/
│       └── tetrominos.tres
└── assets/
    ├── sprites/
    └── audio/
```

---

## Core Systems

### 1. Playfield

```gdscript
extends Node2D
class_name Playfield

signal line_cleared(lines: Array, combo: int)
signal piece_locked(piece: Piece)
signal game_over

@export var width: int = 10
@export var height: int = 20
@export var spawn_height: int = 2
@export var cell_size: int = 32

var grid: Array = []  # 2D array of cell states
var current_piece: Piece = null
var held_piece: PieceData = null
var can_hold: bool = true

var lock_delay: float = 0.5
var lock_timer: float = 0.0
var lock_moves_remaining: int = 15

var gravity_timer: float = 0.0
var current_gravity: float = 1.0  # cells per second

func _ready() -> void:
    _initialize_grid()

func _initialize_grid() -> void:
    grid.clear()
    for y in range(height + spawn_height):
        var row = []
        for x in range(width):
            row.append(null)
        grid.append(row)

func _process(delta: float) -> void:
    if not current_piece:
        return

    # Handle gravity
    gravity_timer += delta
    var cells_to_drop = int(gravity_timer * current_gravity)
    if cells_to_drop > 0:
        gravity_timer -= cells_to_drop / current_gravity
        for i in range(cells_to_drop):
            if not _try_move_piece(Vector2i(0, 1)):
                break

    # Handle lock delay
    if _is_piece_grounded():
        lock_timer += delta
        if lock_timer >= lock_delay:
            _lock_piece()
    else:
        lock_timer = 0.0
        lock_moves_remaining = 15

func _try_move_piece(offset: Vector2i) -> bool:
    if not current_piece:
        return false

    var new_pos = current_piece.grid_position + offset
    if _is_valid_position(current_piece.cells, new_pos):
        current_piece.grid_position = new_pos
        current_piece.position = Vector2(new_pos) * cell_size

        if offset != Vector2i(0, 1):  # Not gravity
            _reset_lock_delay()
        return true
    return false

func _try_rotate_piece(clockwise: bool) -> bool:
    if not current_piece:
        return false

    var old_rotation = current_piece.rotation_state
    var new_rotation = (old_rotation + (1 if clockwise else -1)) % 4
    if new_rotation < 0:
        new_rotation += 4

    var new_cells = current_piece.get_rotated_cells(new_rotation)

    # Try wall kicks
    var kicks = current_piece.get_wall_kicks(old_rotation, new_rotation)
    for kick in kicks:
        var test_pos = current_piece.grid_position + kick
        if _is_valid_position(new_cells, test_pos):
            current_piece.rotation_state = new_rotation
            current_piece.cells = new_cells
            current_piece.grid_position = test_pos
            current_piece.position = Vector2(test_pos) * cell_size
            _reset_lock_delay()
            return true

    return false

func _is_valid_position(cells: Array, pos: Vector2i) -> bool:
    for cell in cells:
        var check_pos = pos + cell
        if check_pos.x < 0 or check_pos.x >= width:
            return false
        if check_pos.y >= height + spawn_height:
            return false
        if check_pos.y >= 0 and grid[check_pos.y][check_pos.x] != null:
            return false
    return false

func _is_piece_grounded() -> bool:
    if not current_piece:
        return false
    return not _is_valid_position(current_piece.cells,
                                   current_piece.grid_position + Vector2i(0, 1))

func _reset_lock_delay() -> void:
    if lock_moves_remaining > 0:
        lock_timer = 0.0
        lock_moves_remaining -= 1

func _lock_piece() -> void:
    if not current_piece:
        return

    # Place cells in grid
    for cell in current_piece.cells:
        var pos = current_piece.grid_position + cell
        if pos.y >= 0 and pos.y < height + spawn_height:
            grid[pos.y][pos.x] = current_piece.color

    piece_locked.emit(current_piece)

    # Check for line clears
    _check_line_clears()

    # Check for game over
    if _check_game_over():
        game_over.emit()
        return

    # Reset for next piece
    can_hold = true
    current_piece.queue_free()
    current_piece = null

func _check_line_clears() -> void:
    var cleared_lines = []

    for y in range(height + spawn_height - 1, -1, -1):
        var line_full = true
        for x in range(width):
            if grid[y][x] == null:
                line_full = false
                break

        if line_full:
            cleared_lines.append(y)

    if cleared_lines.is_empty():
        return

    # Remove lines and shift down
    for line_y in cleared_lines:
        for y in range(line_y, 0, -1):
            grid[y] = grid[y - 1].duplicate()
        grid[0] = []
        for x in range(width):
            grid[0].append(null)

    line_cleared.emit(cleared_lines, len(cleared_lines))

func _check_game_over() -> bool:
    # Check if any cells above visible area
    for y in range(spawn_height):
        for x in range(width):
            if grid[y][x] != null:
                return true
    return false

func spawn_piece(piece_data: PieceData) -> void:
    current_piece = preload("res://scenes/pieces/Piece.tscn").instantiate()
    current_piece.initialize(piece_data)
    current_piece.grid_position = Vector2i(width / 2 - 1, 0)
    current_piece.position = Vector2(current_piece.grid_position) * cell_size
    add_child(current_piece)

    lock_timer = 0.0
    lock_moves_remaining = 15
    gravity_timer = 0.0

func hold_piece() -> PieceData:
    if not can_hold or not current_piece:
        return null

    var current_data = current_piece.piece_data
    current_piece.queue_free()
    current_piece = null
    can_hold = false

    var to_spawn = held_piece
    held_piece = current_data

    return to_spawn

func hard_drop() -> int:
    if not current_piece:
        return 0

    var cells_dropped = 0
    while _try_move_piece(Vector2i(0, 1)):
        cells_dropped += 1

    _lock_piece()
    return cells_dropped

func get_ghost_position() -> Vector2i:
    if not current_piece:
        return Vector2i.ZERO

    var ghost_pos = current_piece.grid_position
    while _is_valid_position(current_piece.cells, ghost_pos + Vector2i(0, 1)):
        ghost_pos.y += 1

    return ghost_pos

func add_garbage(lines: int, gap_column: int) -> void:
    # Shift everything up
    for i in range(lines):
        grid.pop_front()
        var garbage_row = []
        for x in range(width):
            if x == gap_column:
                garbage_row.append(null)
            else:
                garbage_row.append(Color.GRAY)
        grid.append(garbage_row)

func set_gravity(cells_per_second: float) -> void:
    current_gravity = cells_per_second
```

### 2. Piece System

```gdscript
extends Node2D
class_name Piece

var piece_data: PieceData
var cells: Array = []  # Array of Vector2i offsets
var grid_position: Vector2i
var rotation_state: int = 0
var color: Color

func initialize(data: PieceData) -> void:
    piece_data = data
    cells = data.cells[0].duplicate()
    color = data.color
    rotation_state = 0
    _update_visuals()

func get_rotated_cells(rotation: int) -> Array:
    return piece_data.cells[rotation].duplicate()

func get_wall_kicks(from_rotation: int, to_rotation: int) -> Array:
    if piece_data.wall_kicks.has(str(from_rotation) + "-" + str(to_rotation)):
        return piece_data.wall_kicks[str(from_rotation) + "-" + str(to_rotation)]
    return [Vector2i.ZERO]

func _update_visuals() -> void:
    # Clear existing cell sprites
    for child in get_children():
        child.queue_free()

    # Create cell sprites
    for cell in cells:
        var sprite = Sprite2D.new()
        sprite.texture = piece_data.cell_texture
        sprite.modulate = color
        sprite.position = Vector2(cell) * 32  # cell_size
        add_child(sprite)
```

### 3. Piece Data Resource

```gdscript
extends Resource
class_name PieceData

@export var piece_type: String
@export var color: Color
@export var cell_texture: Texture2D

# Cells for each rotation state (0, 90, 180, 270)
@export var cells: Array[Array] = []

# Wall kick data: "from-to" -> Array of Vector2i offsets to try
@export var wall_kicks: Dictionary = {}

static func create_tetromino(type: String) -> PieceData:
    var data = PieceData.new()
    data.piece_type = type

    match type:
        "I":
            data.color = Color.CYAN
            data.cells = [
                [Vector2i(-1, 0), Vector2i(0, 0), Vector2i(1, 0), Vector2i(2, 0)],
                [Vector2i(0, -1), Vector2i(0, 0), Vector2i(0, 1), Vector2i(0, 2)],
                [Vector2i(-1, 1), Vector2i(0, 1), Vector2i(1, 1), Vector2i(2, 1)],
                [Vector2i(1, -1), Vector2i(1, 0), Vector2i(1, 1), Vector2i(1, 2)]
            ]
        "O":
            data.color = Color.YELLOW
            data.cells = [
                [Vector2i(0, 0), Vector2i(1, 0), Vector2i(0, 1), Vector2i(1, 1)],
                [Vector2i(0, 0), Vector2i(1, 0), Vector2i(0, 1), Vector2i(1, 1)],
                [Vector2i(0, 0), Vector2i(1, 0), Vector2i(0, 1), Vector2i(1, 1)],
                [Vector2i(0, 0), Vector2i(1, 0), Vector2i(0, 1), Vector2i(1, 1)]
            ]
        "T":
            data.color = Color.PURPLE
            data.cells = [
                [Vector2i(-1, 0), Vector2i(0, 0), Vector2i(1, 0), Vector2i(0, -1)],
                [Vector2i(0, -1), Vector2i(0, 0), Vector2i(0, 1), Vector2i(1, 0)],
                [Vector2i(-1, 0), Vector2i(0, 0), Vector2i(1, 0), Vector2i(0, 1)],
                [Vector2i(0, -1), Vector2i(0, 0), Vector2i(0, 1), Vector2i(-1, 0)]
            ]
        "S":
            data.color = Color.GREEN
            data.cells = [
                [Vector2i(0, 0), Vector2i(1, 0), Vector2i(-1, 1), Vector2i(0, 1)],
                [Vector2i(0, -1), Vector2i(0, 0), Vector2i(1, 0), Vector2i(1, 1)],
                [Vector2i(0, 0), Vector2i(1, 0), Vector2i(-1, 1), Vector2i(0, 1)],
                [Vector2i(0, -1), Vector2i(0, 0), Vector2i(1, 0), Vector2i(1, 1)]
            ]
        "Z":
            data.color = Color.RED
            data.cells = [
                [Vector2i(-1, 0), Vector2i(0, 0), Vector2i(0, 1), Vector2i(1, 1)],
                [Vector2i(1, -1), Vector2i(1, 0), Vector2i(0, 0), Vector2i(0, 1)],
                [Vector2i(-1, 0), Vector2i(0, 0), Vector2i(0, 1), Vector2i(1, 1)],
                [Vector2i(1, -1), Vector2i(1, 0), Vector2i(0, 0), Vector2i(0, 1)]
            ]
        "J":
            data.color = Color.BLUE
            data.cells = [
                [Vector2i(-1, -1), Vector2i(-1, 0), Vector2i(0, 0), Vector2i(1, 0)],
                [Vector2i(0, -1), Vector2i(1, -1), Vector2i(0, 0), Vector2i(0, 1)],
                [Vector2i(-1, 0), Vector2i(0, 0), Vector2i(1, 0), Vector2i(1, 1)],
                [Vector2i(0, -1), Vector2i(0, 0), Vector2i(-1, 1), Vector2i(0, 1)]
            ]
        "L":
            data.color = Color.ORANGE
            data.cells = [
                [Vector2i(1, -1), Vector2i(-1, 0), Vector2i(0, 0), Vector2i(1, 0)],
                [Vector2i(0, -1), Vector2i(0, 0), Vector2i(0, 1), Vector2i(1, 1)],
                [Vector2i(-1, 0), Vector2i(0, 0), Vector2i(1, 0), Vector2i(-1, 1)],
                [Vector2i(-1, -1), Vector2i(0, -1), Vector2i(0, 0), Vector2i(0, 1)]
            ]

    data._setup_wall_kicks(type)
    return data

func _setup_wall_kicks(type: String) -> void:
    if type == "I":
        # I-piece has special wall kicks
        wall_kicks = {
            "0-1": [Vector2i(0, 0), Vector2i(-2, 0), Vector2i(1, 0), Vector2i(-2, -1), Vector2i(1, 2)],
            "1-0": [Vector2i(0, 0), Vector2i(2, 0), Vector2i(-1, 0), Vector2i(2, 1), Vector2i(-1, -2)],
            "1-2": [Vector2i(0, 0), Vector2i(-1, 0), Vector2i(2, 0), Vector2i(-1, 2), Vector2i(2, -1)],
            "2-1": [Vector2i(0, 0), Vector2i(1, 0), Vector2i(-2, 0), Vector2i(1, -2), Vector2i(-2, 1)],
            "2-3": [Vector2i(0, 0), Vector2i(2, 0), Vector2i(-1, 0), Vector2i(2, 1), Vector2i(-1, -2)],
            "3-2": [Vector2i(0, 0), Vector2i(-2, 0), Vector2i(1, 0), Vector2i(-2, -1), Vector2i(1, 2)],
            "3-0": [Vector2i(0, 0), Vector2i(1, 0), Vector2i(-2, 0), Vector2i(1, -2), Vector2i(-2, 1)],
            "0-3": [Vector2i(0, 0), Vector2i(-1, 0), Vector2i(2, 0), Vector2i(-1, 2), Vector2i(2, -1)]
        }
    elif type != "O":
        # Standard SRS wall kicks
        wall_kicks = {
            "0-1": [Vector2i(0, 0), Vector2i(-1, 0), Vector2i(-1, -1), Vector2i(0, 2), Vector2i(-1, 2)],
            "1-0": [Vector2i(0, 0), Vector2i(1, 0), Vector2i(1, 1), Vector2i(0, -2), Vector2i(1, -2)],
            "1-2": [Vector2i(0, 0), Vector2i(1, 0), Vector2i(1, 1), Vector2i(0, -2), Vector2i(1, -2)],
            "2-1": [Vector2i(0, 0), Vector2i(-1, 0), Vector2i(-1, -1), Vector2i(0, 2), Vector2i(-1, 2)],
            "2-3": [Vector2i(0, 0), Vector2i(1, 0), Vector2i(1, -1), Vector2i(0, 2), Vector2i(1, 2)],
            "3-2": [Vector2i(0, 0), Vector2i(-1, 0), Vector2i(-1, 1), Vector2i(0, -2), Vector2i(-1, -2)],
            "3-0": [Vector2i(0, 0), Vector2i(-1, 0), Vector2i(-1, 1), Vector2i(0, -2), Vector2i(-1, -2)],
            "0-3": [Vector2i(0, 0), Vector2i(1, 0), Vector2i(1, -1), Vector2i(0, 2), Vector2i(1, 2)]
        }
```

### 4. Piece Factory (Bag System)

```gdscript
extends Node
class_name PieceFactory

var piece_bag: Array = []
var next_queue: Array = []
var queue_size: int = 5

const PIECE_TYPES = ["I", "O", "T", "S", "Z", "J", "L"]

func _ready() -> void:
    _refill_bag()
    _fill_queue()

func _refill_bag() -> void:
    piece_bag = PIECE_TYPES.duplicate()
    piece_bag.shuffle()

func _fill_queue() -> void:
    while next_queue.size() < queue_size:
        if piece_bag.is_empty():
            _refill_bag()
        next_queue.append(piece_bag.pop_front())

func get_next_piece() -> PieceData:
    var piece_type = next_queue.pop_front()
    _fill_queue()
    return PieceData.create_tetromino(piece_type)

func peek_queue() -> Array:
    return next_queue.duplicate()

func reset() -> void:
    piece_bag.clear()
    next_queue.clear()
    _refill_bag()
    _fill_queue()
```

### 5. Input Handler

```gdscript
extends Node
class_name InputHandler

signal move_left
signal move_right
signal rotate_cw
signal rotate_ccw
signal soft_drop
signal hard_drop
signal hold

@export var das_delay: float = 0.167  # Delayed Auto Shift
@export var arr_delay: float = 0.033  # Auto Repeat Rate

var das_timer: float = 0.0
var arr_timer: float = 0.0
var das_direction: int = 0
var das_active: bool = false

func _process(delta: float) -> void:
    _handle_movement(delta)
    _handle_rotation()
    _handle_drops()
    _handle_hold()

func _handle_movement(delta: float) -> void:
    var direction = 0
    if Input.is_action_pressed("move_left"):
        direction = -1
    elif Input.is_action_pressed("move_right"):
        direction = 1

    if direction != 0:
        if direction != das_direction:
            # New direction - emit immediately
            das_direction = direction
            das_timer = 0.0
            das_active = false
            _emit_move(direction)
        else:
            # Same direction - handle DAS/ARR
            das_timer += delta
            if not das_active and das_timer >= das_delay:
                das_active = true
                arr_timer = 0.0
                _emit_move(direction)
            elif das_active:
                arr_timer += delta
                while arr_timer >= arr_delay:
                    arr_timer -= arr_delay
                    _emit_move(direction)
    else:
        das_direction = 0
        das_timer = 0.0
        das_active = false

func _emit_move(direction: int) -> void:
    if direction < 0:
        move_left.emit()
    else:
        move_right.emit()

func _handle_rotation() -> void:
    if Input.is_action_just_pressed("rotate_cw"):
        rotate_cw.emit()
    if Input.is_action_just_pressed("rotate_ccw"):
        rotate_ccw.emit()

func _handle_drops() -> void:
    if Input.is_action_pressed("soft_drop"):
        soft_drop.emit()
    if Input.is_action_just_pressed("hard_drop"):
        hard_drop.emit()

func _handle_hold() -> void:
    if Input.is_action_just_pressed("hold"):
        hold.emit()
```

### 6. Score Manager

```gdscript
extends Node

signal score_changed(score: int)
signal level_changed(level: int)
signal lines_changed(lines: int)

var score: int = 0
var level: int = 1
var lines_cleared: int = 0
var combo_count: int = 0
var back_to_back: bool = false

const LINE_SCORES = {
    1: 100,
    2: 300,
    3: 500,
    4: 800
}

const T_SPIN_SCORES = {
    0: 400,   # T-Spin no lines
    1: 800,   # T-Spin Single
    2: 1200,  # T-Spin Double
    3: 1600   # T-Spin Triple
}

func add_line_clear(lines: int, t_spin: bool = false) -> int:
    var points = 0

    if t_spin:
        points = T_SPIN_SCORES.get(lines, 0)
    else:
        points = LINE_SCORES.get(lines, 0)

    # Back-to-back bonus
    var is_difficult = t_spin or lines == 4
    if is_difficult and back_to_back:
        points = int(points * 1.5)
    back_to_back = is_difficult

    # Combo bonus
    if combo_count > 0:
        points += 50 * combo_count * level

    # Level multiplier
    points *= level

    score += points
    lines_cleared += lines
    combo_count += 1

    _check_level_up()

    score_changed.emit(score)
    lines_changed.emit(lines_cleared)

    return points

func add_drop_score(cells: int, hard: bool) -> void:
    var points = cells * (2 if hard else 1)
    score += points
    score_changed.emit(score)

func reset_combo() -> void:
    combo_count = 0

func _check_level_up() -> void:
    var target_level = (lines_cleared / 10) + 1
    if target_level > level:
        level = target_level
        level_changed.emit(level)

func get_gravity_for_level(lvl: int) -> float:
    # Gravity in cells per second
    match lvl:
        1: return 1.0
        2: return 1.2
        3: return 1.5
        4: return 2.0
        5: return 2.5
        6: return 3.0
        7: return 4.0
        8: return 5.0
        9: return 7.0
        10: return 10.0
        _: return 10.0 + (lvl - 10) * 2.0

func reset() -> void:
    score = 0
    level = 1
    lines_cleared = 0
    combo_count = 0
    back_to_back = false
    score_changed.emit(score)
    level_changed.emit(level)
    lines_changed.emit(lines_cleared)
```

---

## Scene Structure

```
Game
├── Playfield
│   ├── Grid (TileMap or Sprite2D grid)
│   ├── CurrentPiece
│   ├── GhostPiece
│   └── EffectsContainer
├── UI (CanvasLayer)
│   ├── NextPieceDisplay
│   ├── HoldPieceDisplay
│   ├── ScoreDisplay
│   ├── LevelDisplay
│   ├── LinesDisplay
│   └── GameOverScreen
├── InputHandler
└── AudioManager
```

---

## Configuration

### Input Actions

```
# project.godot input map
move_left: A, Left Arrow
move_right: D, Right Arrow
soft_drop: S, Down Arrow
hard_drop: W, Up Arrow, Space
rotate_cw: E, X
rotate_ccw: Q, Z
hold: C, Shift
pause: Escape
```

### Game Settings Resource

```gdscript
extends Resource
class_name GameSettings

@export var das_delay: float = 0.167
@export var arr_delay: float = 0.033
@export var lock_delay: float = 0.5
@export var lock_moves: int = 15
@export var preview_count: int = 5
@export var ghost_enabled: bool = true
@export var hold_enabled: bool = true
```

---

## Testing Checklist

- [ ] All 7 pieces spawn correctly
- [ ] Rotation works with wall kicks
- [ ] Lock delay resets on movement
- [ ] Line clears calculate correctly
- [ ] Scoring matches specification
- [ ] Level progression increases gravity
- [ ] Hold piece works (once per piece)
- [ ] Ghost piece displays correctly
- [ ] Game over triggers properly
- [ ] DAS/ARR feels responsive

---

*This document provides implementation patterns for action puzzle games in Godot 4.6 / 4.7.*
