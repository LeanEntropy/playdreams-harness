# Hyper-Casual Tap Games - Technical Design (Godot 4.6 / 4.7)

## Overview

This document provides technical specifications for implementing hyper-casual **tap** games in Godot 4.6 / 4.7, including flappy-style and stack-style mechanics.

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
@export var game_type: String = "tap"

# Difficulty
@export var base_speed: float = 1.0
@export var max_speed: float = 2.5
@export var ramp_time: float = 120.0

# Tap games
@export var tap_force: float = 400.0
@export var gravity: float = 1200.0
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

*This document provides implementation patterns for hyper-casual tap games in Godot 4.6 / 4.7. Keep implementations simple and iterate quickly based on player feedback.*
