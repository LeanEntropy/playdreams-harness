# Hyper-Casual Steer Games - Technical Design (Godot 4.6 / 4.7)

## Overview

This document provides technical specifications for implementing hyper-casual **steer** games in Godot 4.6 / 4.7, including helix-style and lane runner mechanics.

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
@export var game_type: String = "steer"

# Difficulty
@export var base_speed: float = 1.0
@export var max_speed: float = 2.5
@export var ramp_time: float = 120.0

# Steer games
@export var rotation_speed: float = 5.0
@export var forward_speed: float = 10.0
```

---

## Testing Checklist

### Universal
- [ ] Game starts in < 1 second
- [ ] Restart takes < 0.5 seconds
- [ ] Touch input responds < 50ms
- [ ] 60 FPS on target devices
- [ ] Score saves/loads correctly

### Steer Games
- [ ] Steering feels 1:1
- [ ] Auto-forward is smooth
- [ ] Obstacle collision is fair
- [ ] Speed scaling works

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

*This document provides implementation patterns for hyper-casual steer games in Godot 4.6 / 4.7. Keep implementations simple and iterate quickly based on player feedback.*
