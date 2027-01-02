# Hyper-Casual Games - Technical Design (Godot 4.6 / 4.7)

> **Note:** This is the generic hyper-casual template containing all input mechanic variants. Use this when the game's primary mechanic doesn't cleanly fit into tap, swipe/drag, steer, puzzle, or .io categories. For mechanic-specific documents, see the dedicated files (hc-tap.md, hc-swipe-drag.md, hc-steer.md, hc-puzzle.md, hc-io.md).

## Overview

This document provides technical specifications for implementing hyper-casual games in Godot 4.6 / 4.7, covering all major sub-genres:

- **Tap**: Single-tap action games (Flappy, Stack, etc.)
- **Swipe/Drag**: Gesture-based movement (Snake, Drawing)
- **Steer**: Continuous steering control (Helix Jump, Lane runners)
- **Puzzle**: Simple puzzle interactions (Fill, Connect)
- **.io**: Multiplayer arena growth games

All implementations prioritize simplicity, performance, and fast iteration.

---

## Architecture

### Design Principles

1. **Minimal Abstraction**: Keep code simple and readable
2. **Fast Restart**: Scene reload in < 100ms
3. **Performance First**: 60 FPS on low-end devices
4. **Single Scene**: Minimize scene switching
5. **Configuration Driven**: Easy tweaking without code changes

### Universal Directory Structure

```
hyper_casual_project/
+-- config/
|   +-- game_config.tres        # All game parameters
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd      # State and score
|   |   +-- AudioManager.gd     # Sound effects
|   |   +-- AdManager.gd        # Ad integration stub
|   +-- core/
|   |   +-- InputHandler.gd     # Unified input
|   |   +-- DifficultyScaler.gd
|   +-- player/
|   |   +-- Player.gd           # Game-specific player
|   +-- obstacles/
|   |   +-- Obstacle.gd
|   +-- ui/
|       +-- HUD.gd
|       +-- GameOver.gd
+-- scenes/
|   +-- Main.tscn               # Single main scene
+-- assets/
    +-- sprites/
    +-- audio/
```

### Autoload Setup

```gdscript
# Minimal autoloads for HC games
GameManager = "res://scripts/autoload/GameManager.gd"
AudioManager = "res://scripts/autoload/AudioManager.gd"
```

---

## Shared Core Systems

### 1. Game Manager (Universal)

```gdscript
extends Node

signal game_started
signal game_over(score: int, is_high_score: bool)
signal score_changed(score: int)
signal state_changed(new_state: GameState)

enum GameState { READY, PLAYING, GAME_OVER }

var state: GameState = GameState.READY
var score: int = 0
var high_score: int = 0
var play_time: float = 0.0

func _ready() -> void:
    high_score = _load_high_score()

func _process(delta: float) -> void:
    if state == GameState.PLAYING:
        play_time += delta

func start_game() -> void:
    score = 0
    play_time = 0.0
    state = GameState.PLAYING
    score_changed.emit(score)
    state_changed.emit(state)
    game_started.emit()

func add_score(points: int) -> void:
    score += points
    score_changed.emit(score)

func end_game() -> void:
    state = GameState.GAME_OVER
    var is_high = score > high_score

    if is_high:
        high_score = score
        _save_high_score(high_score)

    state_changed.emit(state)
    game_over.emit(score, is_high)

func restart() -> void:
    # Ultra-fast restart - just reset state
    get_tree().reload_current_scene()
    call_deferred("start_game")

func is_playing() -> bool:
    return state == GameState.PLAYING

func _load_high_score() -> int:
    if FileAccess.file_exists("user://hs.dat"):
        var file = FileAccess.open("user://hs.dat", FileAccess.READ)
        return file.get_32()
    return 0

func _save_high_score(value: int) -> void:
    var file = FileAccess.open("user://hs.dat", FileAccess.WRITE)
    file.store_32(value)
```

### 2. Unified Input Handler

```gdscript
extends Node
class_name InputHandler

signal tapped(position: Vector2)
signal drag_started(position: Vector2)
signal dragging(position: Vector2, delta: Vector2)
signal drag_ended(position: Vector2)
signal swiped(direction: Vector2)

var is_dragging: bool = false
var drag_start: Vector2
var last_position: Vector2
var swipe_threshold: float = 50.0

func _input(event: InputEvent) -> void:
    if event is InputEventScreenTouch:
        _handle_touch(event)
    elif event is InputEventScreenDrag:
        _handle_drag(event)
    elif event is InputEventMouseButton:
        _handle_mouse_button(event)
    elif event is InputEventMouseMotion and is_dragging:
        _handle_mouse_motion(event)

func _handle_touch(event: InputEventScreenTouch) -> void:
    if event.pressed:
        is_dragging = true
        drag_start = event.position
        last_position = event.position
        drag_started.emit(event.position)
    else:
        is_dragging = false
        _check_swipe(event.position)
        drag_ended.emit(event.position)

        # If no significant drag, count as tap
        if drag_start.distance_to(event.position) < 20:
            tapped.emit(event.position)

func _handle_drag(event: InputEventScreenDrag) -> void:
    var delta = event.position - last_position
    last_position = event.position
    dragging.emit(event.position, delta)

func _handle_mouse_button(event: InputEventMouseButton) -> void:
    if event.button_index == MOUSE_BUTTON_LEFT:
        if event.pressed:
            is_dragging = true
            drag_start = event.position
            last_position = event.position
            drag_started.emit(event.position)
        else:
            is_dragging = false
            _check_swipe(event.position)
            drag_ended.emit(event.position)

            if drag_start.distance_to(event.position) < 20:
                tapped.emit(event.position)

func _handle_mouse_motion(event: InputEventMouseMotion) -> void:
    var delta = event.position - last_position
    last_position = event.position
    dragging.emit(event.position, delta)

func _check_swipe(end_pos: Vector2) -> void:
    var swipe_vector = end_pos - drag_start
    if swipe_vector.length() > swipe_threshold:
        swiped.emit(swipe_vector.normalized())
```

### 3. Difficulty Scaler

```gdscript
extends Node
class_name DifficultyScaler

@export var base_value: float = 1.0
@export var max_value: float = 2.5
@export var ramp_duration: float = 120.0  # Seconds to max

var current_multiplier: float = 1.0

func _process(delta: float) -> void:
    if GameManager.is_playing():
        var progress = min(GameManager.play_time / ramp_duration, 1.0)
        # Logarithmic curve for natural feel
        current_multiplier = base_value + (max_value - base_value) * (log(1 + progress * 9) / log(10))

func get_speed() -> float:
    return current_multiplier

func get_spawn_rate() -> float:
    return current_multiplier

func reset() -> void:
    current_multiplier = base_value
```

### 4. Audio Manager (Minimal)

```gdscript
extends Node

@export var tap_sound: AudioStream
@export var score_sound: AudioStream
@export var death_sound: AudioStream
@export var high_score_sound: AudioStream

var audio_player: AudioStreamPlayer

func _ready() -> void:
    audio_player = AudioStreamPlayer.new()
    add_child(audio_player)

func play_tap() -> void:
    _play(tap_sound)

func play_score() -> void:
    _play(score_sound)

func play_death() -> void:
    _play(death_sound)

func play_high_score() -> void:
    _play(high_score_sound)

func _play(sound: AudioStream) -> void:
    if sound:
        audio_player.stream = sound
        audio_player.play()
```

---

## TAP Game Implementation

### Flappy-Style Player

```gdscript
extends CharacterBody2D
class_name TapPlayer

signal died

@export var gravity: float = 1200.0
@export var tap_force: float = 400.0
@export var max_fall_speed: float = 600.0
@export var rotation_speed: float = 3.0

var is_alive: bool = true

@onready var sprite: Sprite2D = $Sprite2D
@onready var input_handler: InputHandler = $InputHandler

func _ready() -> void:
    input_handler.tapped.connect(_on_tap)

func _physics_process(delta: float) -> void:
    if not GameManager.is_playing():
        return

    if not is_alive:
        return

    # Apply gravity
    velocity.y = min(velocity.y + gravity * delta, max_fall_speed)

    # Rotate based on velocity
    var target_rotation = clamp(velocity.y / 500.0, -0.5, 1.0)
    rotation = lerp(rotation, target_rotation, rotation_speed * delta)

    move_and_slide()

    # Score based on survival
    GameManager.add_score(1)

func _on_tap(_position: Vector2) -> void:
    if not is_alive or not GameManager.is_playing():
        return

    velocity.y = -tap_force
    AudioManager.play_tap()

    # Small visual feedback
    var tween = create_tween()
    tween.tween_property(sprite, "scale", Vector2(1.1, 0.9), 0.05)
    tween.tween_property(sprite, "scale", Vector2.ONE, 0.1)

func die() -> void:
    if not is_alive:
        return

    is_alive = false
    AudioManager.play_death()
    died.emit()

    # Death animation
    var tween = create_tween()
    tween.tween_property(self, "rotation", PI, 0.3)
    tween.parallel().tween_property(self, "modulate:a", 0.0, 0.5)

    await tween.finished
    GameManager.end_game()
```

### Stack-Style Game

```gdscript
extends Node2D
class_name StackGame

@export var block_scene: PackedScene
@export var block_speed: float = 300.0
@export var speed_increase: float = 10.0
@export var perfect_threshold: float = 3.0

var current_block: Node2D
var placed_blocks: Array[Node2D] = []
var current_y: float
var moving_right: bool = true
var current_width: float = 100.0

@onready var input_handler: InputHandler = $InputHandler

func _ready() -> void:
    input_handler.tapped.connect(_on_tap)
    _setup_first_block()

func _setup_first_block() -> void:
    current_y = get_viewport_rect().size.y - 100
    var block = _create_block(current_width)
    block.position = Vector2(get_viewport_rect().size.x / 2, current_y)
    placed_blocks.append(block)
    _spawn_moving_block()

func _spawn_moving_block() -> void:
    current_y -= 30
    current_block = _create_block(current_width)
    current_block.position = Vector2(0, current_y)

func _create_block(width: float) -> Node2D:
    var block = block_scene.instantiate()
    block.set_width(width)
    add_child(block)
    return block

func _process(delta: float) -> void:
    if current_block == null or not GameManager.is_playing():
        return

    # Move block
    var speed = block_speed + placed_blocks.size() * speed_increase
    current_block.position.x += speed * delta * (1 if moving_right else -1)

    # Bounce
    var half_width = current_width / 2
    var screen_width = get_viewport_rect().size.x

    if current_block.position.x + half_width > screen_width:
        moving_right = false
    elif current_block.position.x - half_width < 0:
        moving_right = true

func _on_tap(_pos: Vector2) -> void:
    if current_block == null or not GameManager.is_playing():
        return

    var last_block = placed_blocks[-1]
    var offset = current_block.position.x - last_block.position.x

    if abs(offset) < perfect_threshold:
        # Perfect!
        current_block.position.x = last_block.position.x
        GameManager.add_score(10)
        AudioManager.play_score()
        _show_perfect_effect()
    else:
        var overlap = current_width - abs(offset)

        if overlap <= 0:
            # Missed!
            _drop_block(current_block)
            GameManager.end_game()
            return

        # Trim block
        current_width = overlap
        current_block.set_width(overlap)
        current_block.position.x = last_block.position.x + offset / 2

        GameManager.add_score(5)
        AudioManager.play_tap()

    placed_blocks.append(current_block)
    current_block = null
    _spawn_moving_block()

func _drop_block(block: Node2D) -> void:
    var tween = create_tween()
    tween.tween_property(block, "position:y", block.position.y + 500, 0.5)
    tween.parallel().tween_property(block, "rotation", 1.0, 0.5)

func _show_perfect_effect() -> void:
    # Visual feedback for perfect placement
    var label = Label.new()
    label.text = "PERFECT!"
    label.position = current_block.position + Vector2(-40, -30)
    add_child(label)

    var tween = create_tween()
    tween.tween_property(label, "position:y", label.position.y - 50, 0.5)
    tween.parallel().tween_property(label, "modulate:a", 0.0, 0.5)
    tween.tween_callback(label.queue_free)
```

---

## SWIPE/DRAG Game Implementation

### Snake-Style Player

```gdscript
extends Node2D
class_name SnakePlayer

signal died
signal grew(new_length: int)

@export var move_speed: float = 200.0
@export var turn_speed: float = 5.0
@export var segment_spacing: float = 15.0

var segments: Array[Node2D] = []
var direction: float = 0.0  # Radians
var target_direction: float = 0.0
var is_alive: bool = true

@onready var head: Area2D = $Head
@onready var input_handler: InputHandler = $InputHandler

func _ready() -> void:
    input_handler.dragging.connect(_on_drag)
    _initialize_segments(5)

func _initialize_segments(count: int) -> void:
    for i in range(count):
        var segment = _create_segment()
        segment.position = position - Vector2(i * segment_spacing, 0)
        segments.append(segment)

func _create_segment() -> Node2D:
    var segment = preload("res://scenes/Segment.tscn").instantiate()
    get_parent().add_child(segment)
    return segment

func _physics_process(delta: float) -> void:
    if not is_alive or not GameManager.is_playing():
        return

    # Smooth turning
    direction = lerp_angle(direction, target_direction, turn_speed * delta)

    # Move head
    var velocity = Vector2.from_angle(direction) * move_speed
    position += velocity * delta

    # Move segments to follow
    var prev_pos = position
    for segment in segments:
        var dir_to_prev = prev_pos - segment.position
        if dir_to_prev.length() > segment_spacing:
            segment.position = prev_pos - dir_to_prev.normalized() * segment_spacing
        prev_pos = segment.position

    # Scoring
    GameManager.add_score(1)

func _on_drag(pos: Vector2, _delta: Vector2) -> void:
    target_direction = (pos - position).angle()

func grow(amount: int = 1) -> void:
    for i in range(amount):
        var last_segment = segments[-1]
        var new_segment = _create_segment()
        new_segment.position = last_segment.position
        segments.append(new_segment)

    grew.emit(segments.size())

func die() -> void:
    if not is_alive:
        return

    is_alive = false
    AudioManager.play_death()
    died.emit()
    GameManager.end_game()
```

### Drawing Game Player

```gdscript
extends Node2D
class_name DrawingPlayer

signal drawing_complete

@export var line_width: float = 10.0
@export var line_color: Color = Color.WHITE

var current_line: Line2D
var is_drawing: bool = false
var points: Array[Vector2] = []

@onready var input_handler: InputHandler = $InputHandler

func _ready() -> void:
    input_handler.drag_started.connect(_on_drag_start)
    input_handler.dragging.connect(_on_dragging)
    input_handler.drag_ended.connect(_on_drag_end)

func _on_drag_start(pos: Vector2) -> void:
    if not GameManager.is_playing():
        return

    is_drawing = true
    points.clear()
    points.append(pos)

    current_line = Line2D.new()
    current_line.width = line_width
    current_line.default_color = line_color
    current_line.add_point(pos)
    add_child(current_line)

func _on_dragging(pos: Vector2, _delta: Vector2) -> void:
    if not is_drawing:
        return

    # Only add point if distance from last point is significant
    if points[-1].distance_to(pos) > 5:
        points.append(pos)
        current_line.add_point(pos)

func _on_drag_end(_pos: Vector2) -> void:
    if not is_drawing:
        return

    is_drawing = false
    drawing_complete.emit()
    _evaluate_drawing()

func _evaluate_drawing() -> void:
    # Game-specific drawing evaluation
    # Could check for closed shapes, coverage, etc.
    var score = points.size()
    GameManager.add_score(score)
```

---

## STEER Game Implementation

### Helix-Style Controller

```gdscript
extends Node3D  # Note: 3D for Helix-style
class_name HelixController

signal ball_fell
signal passed_platform

@export var rotation_speed: float = 5.0
@export var ball_scene: PackedScene
@export var platform_scene: PackedScene
@export var platform_spacing: float = 2.0

var ball: RigidBody3D
var platforms: Array[Node3D] = []
var target_rotation: float = 0.0

@onready var input_handler: InputHandler = $InputHandler

func _ready() -> void:
    input_handler.dragging.connect(_on_drag)
    _setup_game()

func _setup_game() -> void:
    _spawn_ball()
    _generate_platforms(20)

func _spawn_ball() -> void:
    ball = ball_scene.instantiate()
    ball.position = Vector3(0, 10, 0)
    add_child(ball)

    ball.body_entered.connect(_on_ball_collision)

func _generate_platforms(count: int) -> void:
    for i in range(count):
        var platform = platform_scene.instantiate()
        platform.position.y = -i * platform_spacing
        platform.rotation.y = randf() * TAU
        platform.setup_gap(randf_range(0.3, 0.5))  # Gap size
        platforms.append(platform)
        add_child(platform)

func _physics_process(delta: float) -> void:
    if not GameManager.is_playing():
        return

    # Rotate all platforms
    for platform in platforms:
        platform.rotation.y = lerp_angle(platform.rotation.y,
            platform.rotation.y + target_rotation, rotation_speed * delta)

    # Check if ball fell below platforms
    if ball.position.y < platforms[-1].position.y - 5:
        _ball_fell()

func _on_drag(_pos: Vector2, delta: Vector2) -> void:
    target_rotation = delta.x * 0.01

func _on_ball_collision(body: Node) -> void:
    if body.is_in_group("safe"):
        # Hit safe platform surface
        AudioManager.play_tap()
        GameManager.add_score(1)
    elif body.is_in_group("danger"):
        # Hit dangerous surface
        GameManager.end_game()

func _ball_fell() -> void:
    ball_fell.emit()
```

### Lane Runner Controller

```gdscript
extends CharacterBody3D
class_name LaneRunner

signal died
signal lane_changed(lane: int)

@export var lanes: Array[float] = [-2.0, 0.0, 2.0]
@export var lane_change_speed: float = 10.0
@export var forward_speed: float = 10.0

var current_lane: int = 1  # Middle lane
var target_x: float = 0.0
var is_alive: bool = true

@onready var input_handler: InputHandler = $InputHandler

func _ready() -> void:
    input_handler.swiped.connect(_on_swipe)
    target_x = lanes[current_lane]

func _physics_process(delta: float) -> void:
    if not is_alive or not GameManager.is_playing():
        return

    # Move forward
    position.z -= forward_speed * delta

    # Move to target lane
    position.x = lerp(position.x, target_x, lane_change_speed * delta)

    # Score based on distance
    GameManager.add_score(1)

func _on_swipe(direction: Vector2) -> void:
    if abs(direction.x) > abs(direction.y):
        # Horizontal swipe
        if direction.x > 0 and current_lane < lanes.size() - 1:
            current_lane += 1
        elif direction.x < 0 and current_lane > 0:
            current_lane -= 1

        target_x = lanes[current_lane]
        lane_changed.emit(current_lane)
        AudioManager.play_tap()

func hit_obstacle() -> void:
    if not is_alive:
        return

    is_alive = false
    AudioManager.play_death()
    died.emit()
    GameManager.end_game()
```

---

## PUZZLE Game Implementation

### Fill Puzzle

```gdscript
extends Node2D
class_name FillPuzzle

signal level_complete
signal cell_filled(remaining: int)

@export var grid_size: Vector2i = Vector2i(5, 5)
@export var cell_size: float = 60.0

var grid: Array[Array] = []  # true = filled
var total_cells: int
var filled_cells: int = 0

@onready var input_handler: InputHandler = $InputHandler

func _ready() -> void:
    input_handler.tapped.connect(_on_tap)
    input_handler.dragging.connect(_on_drag)
    _initialize_grid()

func _initialize_grid() -> void:
    grid.clear()
    total_cells = grid_size.x * grid_size.y
    filled_cells = 0

    for x in range(grid_size.x):
        var column: Array[bool] = []
        for y in range(grid_size.y):
            column.append(false)
        grid.append(column)

    _draw_grid()

func _draw_grid() -> void:
    queue_redraw()

func _draw() -> void:
    var offset = Vector2(
        (get_viewport_rect().size.x - grid_size.x * cell_size) / 2,
        (get_viewport_rect().size.y - grid_size.y * cell_size) / 2
    )

    for x in range(grid_size.x):
        for y in range(grid_size.y):
            var rect = Rect2(
                offset + Vector2(x * cell_size, y * cell_size),
                Vector2(cell_size - 2, cell_size - 2)
            )

            if grid[x][y]:
                draw_rect(rect, Color.CYAN)
            else:
                draw_rect(rect, Color.GRAY)

func _on_tap(pos: Vector2) -> void:
    _try_fill_at(pos)

func _on_drag(pos: Vector2, _delta: Vector2) -> void:
    _try_fill_at(pos)

func _try_fill_at(pos: Vector2) -> void:
    var cell = _pos_to_cell(pos)

    if cell.x < 0 or cell.x >= grid_size.x:
        return
    if cell.y < 0 or cell.y >= grid_size.y:
        return

    if not grid[cell.x][cell.y]:
        grid[cell.x][cell.y] = true
        filled_cells += 1
        queue_redraw()

        AudioManager.play_tap()
        GameManager.add_score(10)
        cell_filled.emit(total_cells - filled_cells)

        if filled_cells >= total_cells:
            _complete_level()

func _pos_to_cell(pos: Vector2) -> Vector2i:
    var offset = Vector2(
        (get_viewport_rect().size.x - grid_size.x * cell_size) / 2,
        (get_viewport_rect().size.y - grid_size.y * cell_size) / 2
    )

    var local_pos = pos - offset
    return Vector2i(
        int(local_pos.x / cell_size),
        int(local_pos.y / cell_size)
    )

func _complete_level() -> void:
    AudioManager.play_score()
    level_complete.emit()
```

---

## .io Game Implementation

### Agar-Style Player

```gdscript
extends CharacterBody2D
class_name IoPlayer

signal died
signal grew(new_size: float)
signal ate_player(victim: IoPlayer)

@export var base_size: float = 20.0
@export var max_size: float = 200.0
@export var move_speed: float = 200.0
@export var size_speed_penalty: float = 0.5  # Larger = slower

var current_size: float = 20.0
var target_position: Vector2
var is_player_controlled: bool = false

@onready var sprite: Sprite2D = $Sprite2D
@onready var collision: CollisionShape2D = $CollisionShape2D
@onready var area: Area2D = $Area2D
@onready var input_handler: InputHandler

func _ready() -> void:
    if is_player_controlled:
        input_handler = InputHandler.new()
        add_child(input_handler)
        input_handler.dragging.connect(_on_drag)

    target_position = position
    area.area_entered.connect(_on_area_entered)
    _update_size()

func _physics_process(delta: float) -> void:
    if not GameManager.is_playing():
        return

    # Move toward target
    var direction = (target_position - position).normalized()
    var speed = move_speed * (1.0 - (current_size / max_size) * size_speed_penalty)

    velocity = direction * speed
    move_and_slide()

func _on_drag(pos: Vector2, _delta: Vector2) -> void:
    target_position = pos

func _on_area_entered(other_area: Area2D) -> void:
    var other = other_area.get_parent()

    if other is IoPlayer:
        _try_eat(other)
    elif other.is_in_group("food"):
        _eat_food(other)

func _try_eat(other: IoPlayer) -> void:
    if current_size > other.current_size * 1.1:  # 10% bigger to eat
        var size_gain = other.current_size * 0.5
        grow(size_gain)
        other.die()
        ate_player.emit(other)

func _eat_food(food: Node2D) -> void:
    grow(food.value if "value" in food else 1.0)
    food.queue_free()
    AudioManager.play_tap()
    GameManager.add_score(1)

func grow(amount: float) -> void:
    current_size = min(current_size + amount, max_size)
    _update_size()
    grew.emit(current_size)

func _update_size() -> void:
    var scale_factor = current_size / base_size
    sprite.scale = Vector2.ONE * scale_factor
    collision.shape.radius = current_size / 2

func die() -> void:
    AudioManager.play_death()
    died.emit()

    if is_player_controlled:
        GameManager.end_game()
    else:
        queue_free()
```

### Food Spawner

```gdscript
extends Node2D
class_name FoodSpawner

@export var food_scene: PackedScene
@export var spawn_area: Rect2
@export var max_food: int = 100
@export var spawn_interval: float = 0.5

var food_count: int = 0
var spawn_timer: float = 0.0

func _process(delta: float) -> void:
    if not GameManager.is_playing():
        return

    spawn_timer += delta

    if spawn_timer >= spawn_interval and food_count < max_food:
        spawn_timer = 0.0
        _spawn_food()

func _spawn_food() -> void:
    var food = food_scene.instantiate()
    food.position = Vector2(
        randf_range(spawn_area.position.x, spawn_area.end.x),
        randf_range(spawn_area.position.y, spawn_area.end.y)
    )
    food.tree_exited.connect(_on_food_removed)
    add_child(food)
    food_count += 1

func _on_food_removed() -> void:
    food_count -= 1
```

---

## UI Implementation

### Minimal HUD

```gdscript
extends CanvasLayer
class_name HUD

@onready var score_label: Label = $ScoreLabel
@onready var high_score_label: Label = $HighScoreLabel

func _ready() -> void:
    GameManager.score_changed.connect(_on_score_changed)
    _update_high_score()

func _on_score_changed(score: int) -> void:
    score_label.text = str(score)

    # Scale animation
    var tween = create_tween()
    tween.tween_property(score_label, "scale", Vector2(1.2, 1.2), 0.05)
    tween.tween_property(score_label, "scale", Vector2.ONE, 0.1)

func _update_high_score() -> void:
    high_score_label.text = "BEST: " + str(GameManager.high_score)
```

### Game Over Screen

```gdscript
extends CanvasLayer
class_name GameOverScreen

signal restart_pressed
signal ad_continue_pressed

@onready var score_label: Label = $Panel/ScoreLabel
@onready var high_score_label: Label = $Panel/HighScoreLabel
@onready var new_best_label: Label = $Panel/NewBestLabel
@onready var restart_button: Button = $Panel/RestartButton
@onready var ad_button: Button = $Panel/AdContinueButton

func _ready() -> void:
    GameManager.game_over.connect(_on_game_over)
    restart_button.pressed.connect(_on_restart)
    ad_button.pressed.connect(_on_ad_continue)
    visible = false

func _on_game_over(score: int, is_high_score: bool) -> void:
    score_label.text = str(score)
    high_score_label.text = "BEST: " + str(GameManager.high_score)
    new_best_label.visible = is_high_score

    visible = true

    # Animate in
    modulate.a = 0
    var tween = create_tween()
    tween.tween_property(self, "modulate:a", 1.0, 0.3)

func _on_restart() -> void:
    visible = false
    restart_pressed.emit()
    GameManager.restart()

func _on_ad_continue() -> void:
    ad_continue_pressed.emit()
    # Integrate with ad SDK
```

---

## Configuration

### GameConfig Resource

```gdscript
extends Resource
class_name GameConfig

# Game type
@export var game_type: String = "tap"  # tap, swipe, steer, puzzle, io

# Difficulty
@export var base_speed: float = 1.0
@export var max_speed: float = 2.5
@export var ramp_time: float = 120.0

# Tap games
@export var tap_force: float = 400.0
@export var gravity: float = 1200.0

# Swipe games
@export var move_speed: float = 200.0
@export var turn_speed: float = 5.0

# Steer games
@export var rotation_speed: float = 5.0
@export var forward_speed: float = 10.0

# Puzzle games
@export var grid_size: Vector2i = Vector2i(5, 5)

# IO games
@export var player_base_size: float = 20.0
@export var food_spawn_rate: float = 0.5
```

---

## Testing Checklist

### Universal
- [ ] Game starts in < 1 second
- [ ] Restart takes < 0.5 seconds
- [ ] Touch input responds < 50ms
- [ ] 60 FPS on target devices
- [ ] Score saves/loads correctly

### Tap Games
- [ ] Single tap registers every time
- [ ] Visual feedback on tap
- [ ] Audio feedback on tap
- [ ] Death feels fair

### Swipe/Drag Games
- [ ] Drag tracking is smooth
- [ ] Movement matches finger
- [ ] No input lag during drag
- [ ] Release detection works

### Steer Games
- [ ] Steering feels 1:1
- [ ] Auto-forward is smooth
- [ ] Obstacle collision is fair
- [ ] Speed scaling works

### Puzzle Games
- [ ] All puzzles are solvable
- [ ] Input detection is accurate
- [ ] Completion is satisfying
- [ ] Levels progress correctly

### .io Games
- [ ] Size comparison is clear
- [ ] Growth is visible
- [ ] AI behaves reasonably
- [ ] Leaderboard updates

---

## Common Pitfalls

1. **Input Delay**: Process input in _input(), not _physics_process()
2. **Restart Lag**: Keep scenes minimal for fast reload
3. **Memory Leaks**: Clear references on game restart
4. **Physics Jank**: Use consistent delta time
5. **Touch Detection**: Use large hitboxes for mobile

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides implementation patterns for hyper-casual games in Godot 4.6 / 4.7. Keep implementations simple and iterate quickly based on player feedback.*
