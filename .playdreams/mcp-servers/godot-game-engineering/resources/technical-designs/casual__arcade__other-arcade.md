# Other Arcade Games Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document provides technical specifications for implementing various arcade game types in Godot 4.6 / 4.7, including:

- Brick-breaker (Breakout-style)
- Endless runner
- Arcade mini-games (timing, reaction, collection)

Each section is modular and can be used independently or combined.

---

## Architecture

### Design Principles

1. **Simple Input Handling**: Single-input optimized
2. **Object Pooling**: Reuse for performance
3. **Score-Centric**: Scoring as core system
4. **Quick Restart**: Minimal delay on retry
5. **Procedural Options**: Generated content support

### Recommended Directory Structure

```
your_arcade_project/
+-- config/
|   +-- game_config.tres
|   +-- difficulty_curve.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- ScoreManager.gd
|   |   +-- PoolManager.gd
|   +-- core/
|   |   +-- InputHandler.gd
|   |   +-- DifficultyScaler.gd
|   +-- breakout/
|   |   +-- Ball.gd
|   |   +-- Paddle.gd
|   |   +-- Brick.gd
|   |   +-- PowerUp.gd
|   +-- runner/
|   |   +-- Player.gd
|   |   +-- Obstacle.gd
|   |   +-- ChunkGenerator.gd
|   +-- minigames/
|   |   +-- TimingGame.gd
|   |   +-- ReactionGame.gd
|   +-- ui/
+-- scenes/
+-- assets/
```

### Autoload Order

```gdscript
PoolManager = "res://scripts/autoload/PoolManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
ScoreManager = "res://scripts/autoload/ScoreManager.gd"
```

---

## Shared Systems

### 1. Game Manager

```gdscript
extends Node

signal game_started
signal game_over(final_score: int)
signal game_paused(is_paused: bool)
signal life_lost(lives_remaining: int)

enum GameState { MENU, PLAYING, PAUSED, GAME_OVER }

var current_state: GameState = GameState.MENU
var lives: int = 3
var is_game_active: bool = false

func start_game() -> void:
    lives = ConfigManager.get_starting_lives()
    current_state = GameState.PLAYING
    is_game_active = true
    ScoreManager.reset()
    game_started.emit()

func lose_life() -> void:
    lives -= 1
    life_lost.emit(lives)

    if lives <= 0:
        end_game()

func end_game() -> void:
    current_state = GameState.GAME_OVER
    is_game_active = false
    game_over.emit(ScoreManager.get_score())

func pause_game() -> void:
    if current_state == GameState.PLAYING:
        current_state = GameState.PAUSED
        get_tree().paused = true
        game_paused.emit(true)

func resume_game() -> void:
    if current_state == GameState.PAUSED:
        current_state = GameState.PLAYING
        get_tree().paused = false
        game_paused.emit(false)

func restart_game() -> void:
    get_tree().paused = false
    get_tree().reload_current_scene()
    call_deferred("start_game")
```

### 2. Score Manager

```gdscript
extends Node

signal score_changed(new_score: int)
signal high_score_beaten(new_high: int)
signal combo_changed(combo: int, multiplier: float)

var score: int = 0
var high_score: int = 0
var combo_count: int = 0
var combo_multiplier: float = 1.0
var combo_timer: float = 0.0

const COMBO_TIMEOUT: float = 2.0
const COMBO_MULTIPLIER_INCREMENT: float = 0.1
const MAX_COMBO_MULTIPLIER: float = 5.0

func _ready() -> void:
    high_score = _load_high_score()

func _process(delta: float) -> void:
    if combo_count > 0:
        combo_timer -= delta
        if combo_timer <= 0:
            reset_combo()

func add_score(base_points: int) -> void:
    var points = int(base_points * combo_multiplier)
    score += points
    score_changed.emit(score)

    # Increment combo
    combo_count += 1
    combo_timer = COMBO_TIMEOUT
    combo_multiplier = min(1.0 + combo_count * COMBO_MULTIPLIER_INCREMENT, MAX_COMBO_MULTIPLIER)
    combo_changed.emit(combo_count, combo_multiplier)

    # Check high score
    if score > high_score:
        high_score = score
        _save_high_score(high_score)
        high_score_beaten.emit(high_score)

func reset_combo() -> void:
    combo_count = 0
    combo_multiplier = 1.0
    combo_timer = 0.0
    combo_changed.emit(combo_count, combo_multiplier)

func reset() -> void:
    score = 0
    reset_combo()
    score_changed.emit(score)

func get_score() -> int:
    return score

func get_high_score() -> int:
    return high_score

func _load_high_score() -> int:
    var file = FileAccess.open("user://highscore.dat", FileAccess.READ)
    if file:
        return file.get_32()
    return 0

func _save_high_score(value: int) -> void:
    var file = FileAccess.open("user://highscore.dat", FileAccess.WRITE)
    if file:
        file.store_32(value)
```

### 3. Difficulty Scaler

```gdscript
extends Node
class_name DifficultyScaler

signal difficulty_changed(level: float)

@export var base_speed: float = 1.0
@export var max_speed: float = 2.5
@export var ramp_time: float = 300.0  # Seconds to reach max

var current_difficulty: float = 0.0
var play_time: float = 0.0

func _process(delta: float) -> void:
    if GameManager.is_game_active:
        play_time += delta
        _update_difficulty()

func _update_difficulty() -> void:
    # Logarithmic curve for smooth feel
    var progress = min(play_time / ramp_time, 1.0)
    current_difficulty = log(1 + progress * 9) / log(10)  # 0 to 1 logarithmic

    difficulty_changed.emit(current_difficulty)

func get_speed_multiplier() -> float:
    return lerp(base_speed, max_speed, current_difficulty)

func get_spawn_rate_multiplier() -> float:
    return lerp(1.0, 2.0, current_difficulty)

func get_obstacle_density() -> float:
    return lerp(0.3, 0.8, current_difficulty)

func reset() -> void:
    play_time = 0.0
    current_difficulty = 0.0
```

---

## Brick-Breaker Implementation

### 1. Ball

```gdscript
extends CharacterBody2D
class_name BreakoutBall

signal lost
signal brick_hit(brick: Brick)

@export var base_speed: float = 400.0
@export var max_speed: float = 800.0
@export var speed_increase_per_hit: float = 5.0

var current_speed: float
var direction: Vector2 = Vector2(1, -1).normalized()
var is_active: bool = false

func _ready() -> void:
    current_speed = base_speed

func launch(launch_direction: Vector2 = Vector2(0, -1)) -> void:
    direction = launch_direction.normalized()

    # Add slight random angle to prevent boring patterns
    var angle_variance = randf_range(-0.2, 0.2)
    direction = direction.rotated(angle_variance)

    is_active = true

func _physics_process(delta: float) -> void:
    if not is_active:
        return

    velocity = direction * current_speed
    var collision = move_and_collide(velocity * delta)

    if collision:
        _handle_collision(collision)

    # Check if ball went below screen
    if global_position.y > get_viewport_rect().size.y + 50:
        lost.emit()
        is_active = false

func _handle_collision(collision: KinematicCollision2D) -> void:
    var collider = collision.get_collider()
    var normal = collision.get_normal()

    # Reflect direction
    direction = direction.bounce(normal)

    if collider is Paddle:
        _handle_paddle_bounce(collider)
    elif collider is Brick:
        _handle_brick_hit(collider)
    elif collider.is_in_group("walls"):
        # Simple wall bounce, direction already reflected
        pass

    # Ensure direction is normalized
    direction = direction.normalized()

func _handle_paddle_bounce(paddle: Paddle) -> void:
    # Calculate bounce angle based on hit position
    var paddle_center = paddle.global_position.x
    var hit_offset = global_position.x - paddle_center
    var paddle_half_width = paddle.get_width() / 2.0

    # Normalize offset to -1 to 1
    var normalized_offset = clamp(hit_offset / paddle_half_width, -1.0, 1.0)

    # Calculate new angle (max 60 degrees from vertical)
    var max_angle = deg_to_rad(60)
    var angle = normalized_offset * max_angle

    direction = Vector2(sin(angle), -cos(angle)).normalized()

func _handle_brick_hit(brick: Brick) -> void:
    brick_hit.emit(brick)
    current_speed = min(current_speed + speed_increase_per_hit, max_speed)

func reset_to_paddle(paddle: Paddle) -> void:
    is_active = false
    global_position = paddle.global_position + Vector2(0, -20)
    current_speed = base_speed
```

### 2. Paddle

```gdscript
extends CharacterBody2D
class_name Paddle

@export var move_speed: float = 600.0
@export var width: float = 80.0

var target_position: float

@onready var collision_shape: CollisionShape2D = $CollisionShape2D
@onready var sprite: Sprite2D = $Sprite2D

func _ready() -> void:
    _update_size()

func _physics_process(_delta: float) -> void:
    # Mouse/touch control
    var mouse_x = get_global_mouse_position().x
    target_position = mouse_x

    # Clamp to screen bounds
    var half_width = width / 2.0
    var screen_width = get_viewport_rect().size.x
    target_position = clamp(target_position, half_width, screen_width - half_width)

    # Move paddle
    global_position.x = target_position

func get_width() -> float:
    return width

func set_width(new_width: float) -> void:
    width = new_width
    _update_size()

func _update_size() -> void:
    if collision_shape and collision_shape.shape is RectangleShape2D:
        collision_shape.shape.size.x = width
    if sprite:
        sprite.scale.x = width / sprite.texture.get_width()

func expand(amount: float, duration: float) -> void:
    var original_width = width
    set_width(width + amount)

    await get_tree().create_timer(duration).timeout
    set_width(original_width)

func shrink(amount: float, duration: float) -> void:
    var original_width = width
    set_width(max(40, width - amount))

    await get_tree().create_timer(duration).timeout
    set_width(original_width)
```

### 3. Brick

```gdscript
extends StaticBody2D
class_name Brick

signal destroyed(brick: Brick, points: int)

@export var hits_to_destroy: int = 1
@export var points: int = 10
@export var powerup_chance: float = 0.1
@export var powerup_types: Array[PackedScene] = []

var current_hits: int = 0

@onready var sprite: Sprite2D = $Sprite2D
@onready var collision_shape: CollisionShape2D = $CollisionShape2D

func hit() -> void:
    current_hits += 1

    if current_hits >= hits_to_destroy:
        _destroy()
    else:
        _show_damage()

func _show_damage() -> void:
    # Visual feedback for damage
    var damage_percent = float(current_hits) / float(hits_to_destroy)
    sprite.modulate = Color(1, 1 - damage_percent * 0.5, 1 - damage_percent * 0.5)

    # Shake effect
    var tween = create_tween()
    tween.tween_property(self, "position:x", position.x + 5, 0.05)
    tween.tween_property(self, "position:x", position.x - 5, 0.05)
    tween.tween_property(self, "position:x", position.x, 0.05)

func _destroy() -> void:
    destroyed.emit(self, points)

    # Spawn powerup chance
    if randf() < powerup_chance and powerup_types.size() > 0:
        _spawn_powerup()

    # Destruction effect
    _play_destroy_effect()
    queue_free()

func _spawn_powerup() -> void:
    var powerup_scene = powerup_types.pick_random()
    var powerup = powerup_scene.instantiate()
    powerup.global_position = global_position
    get_parent().add_child(powerup)

func _play_destroy_effect() -> void:
    var particles = PoolManager.get_instance("brick_particles")
    particles.global_position = global_position
    particles.modulate = sprite.modulate
    particles.emitting = true
```

### 4. Breakout Power-up

```gdscript
extends Area2D
class_name BreakoutPowerUp

enum PowerUpType {
    EXPAND_PADDLE,
    SHRINK_PADDLE,
    MULTI_BALL,
    SLOW_BALL,
    EXTRA_LIFE,
    LASER
}

@export var power_type: PowerUpType = PowerUpType.EXPAND_PADDLE
@export var fall_speed: float = 150.0
@export var duration: float = 10.0

func _physics_process(delta: float) -> void:
    position.y += fall_speed * delta

    # Remove if off screen
    if position.y > get_viewport_rect().size.y + 50:
        queue_free()

func _on_body_entered(body: Node2D) -> void:
    if body is Paddle:
        _apply_effect(body)
        queue_free()

func _apply_effect(paddle: Paddle) -> void:
    match power_type:
        PowerUpType.EXPAND_PADDLE:
            paddle.expand(40, duration)
        PowerUpType.SHRINK_PADDLE:
            paddle.shrink(30, duration)
        PowerUpType.MULTI_BALL:
            _spawn_extra_balls()
        PowerUpType.SLOW_BALL:
            _slow_all_balls()
        PowerUpType.EXTRA_LIFE:
            GameManager.lives += 1
        PowerUpType.LASER:
            paddle.enable_laser(duration)

func _spawn_extra_balls() -> void:
    var balls = get_tree().get_nodes_in_group("balls")
    for ball in balls:
        for i in range(2):
            var new_ball = ball.duplicate()
            new_ball.direction = ball.direction.rotated(deg_to_rad(30 * (i * 2 - 1)))
            ball.get_parent().add_child(new_ball)
        break  # Only duplicate from one ball

func _slow_all_balls() -> void:
    var balls = get_tree().get_nodes_in_group("balls")
    for ball in balls:
        var original_speed = ball.current_speed
        ball.current_speed *= 0.5
        await get_tree().create_timer(duration).timeout
        if is_instance_valid(ball):
            ball.current_speed = original_speed
```

---

## Endless Runner Implementation

### 1. Runner Player

```gdscript
extends CharacterBody2D
class_name RunnerPlayer

signal died

@export var jump_force: float = 400.0
@export var gravity: float = 980.0
@export var double_jump_enabled: bool = false

var is_alive: bool = true
var can_double_jump: bool = false
var has_double_jumped: bool = false

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var collision_shape: CollisionShape2D = $CollisionShape2D

func _physics_process(delta: float) -> void:
    if not is_alive:
        return

    # Apply gravity
    velocity.y += gravity * delta

    # Check for jump input
    if Input.is_action_just_pressed("jump"):
        if is_on_floor():
            _jump()
        elif double_jump_enabled and not has_double_jumped:
            _double_jump()

    move_and_slide()

    # Update animation
    if is_on_floor():
        has_double_jumped = false
        animation_player.play("run")
    else:
        animation_player.play("jump" if velocity.y < 0 else "fall")

func _jump() -> void:
    velocity.y = -jump_force

func _double_jump() -> void:
    velocity.y = -jump_force * 0.8
    has_double_jumped = true
    # Visual feedback
    _spawn_double_jump_effect()

func die() -> void:
    if not is_alive:
        return

    is_alive = false
    animation_player.play("death")
    died.emit()

func _on_hitbox_area_entered(area: Area2D) -> void:
    if area.is_in_group("obstacles"):
        die()
    elif area.is_in_group("collectibles"):
        area.collect()

func _spawn_double_jump_effect() -> void:
    var effect = PoolManager.get_instance("jump_effect")
    effect.global_position = global_position
    effect.play()
```

### 2. Chunk-Based Level Generator

```gdscript
extends Node2D
class_name ChunkGenerator

@export var chunk_scenes: Array[PackedScene] = []
@export var chunk_width: float = 640.0
@export var chunks_ahead: int = 3
@export var difficulty_scaler: DifficultyScaler

var active_chunks: Array[Node2D] = []
var next_chunk_x: float = 0.0
var player: Node2D

func _ready() -> void:
    player = get_tree().get_first_node_in_group("player")
    _spawn_initial_chunks()

func _process(_delta: float) -> void:
    if player == null:
        return

    _check_spawn_chunk()
    _check_despawn_chunks()

func _spawn_initial_chunks() -> void:
    for i in range(chunks_ahead):
        _spawn_chunk()

func _check_spawn_chunk() -> void:
    var spawn_threshold = player.global_position.x + chunk_width * chunks_ahead

    while next_chunk_x < spawn_threshold:
        _spawn_chunk()

func _spawn_chunk() -> void:
    var chunk_scene = _select_chunk_for_difficulty()
    var chunk = chunk_scene.instantiate()

    chunk.global_position.x = next_chunk_x
    add_child(chunk)
    active_chunks.append(chunk)

    next_chunk_x += chunk_width

func _select_chunk_for_difficulty() -> PackedScene:
    # Filter chunks by difficulty tag
    var difficulty_level = difficulty_scaler.current_difficulty

    # Simple random for now, can be enhanced with difficulty tags
    return chunk_scenes.pick_random()

func _check_despawn_chunks() -> void:
    var despawn_threshold = player.global_position.x - chunk_width

    for chunk in active_chunks.duplicate():
        if chunk.global_position.x + chunk_width < despawn_threshold:
            active_chunks.erase(chunk)
            chunk.queue_free()
```

### 3. Scrolling Handler

```gdscript
extends Node2D
class_name ScrollingHandler

@export var base_speed: float = 200.0
@export var difficulty_scaler: DifficultyScaler

var current_speed: float
var distance_traveled: float = 0.0

signal distance_changed(distance: float)

func _ready() -> void:
    current_speed = base_speed

func _process(delta: float) -> void:
    if not GameManager.is_game_active:
        return

    current_speed = base_speed * difficulty_scaler.get_speed_multiplier()

    # Move all scrollable objects
    for child in get_children():
        child.position.x -= current_speed * delta

    distance_traveled += current_speed * delta
    distance_changed.emit(distance_traveled)

    # Add score based on distance
    ScoreManager.add_score(int(current_speed * delta * 0.1))
```

### 4. Obstacle

```gdscript
extends Area2D
class_name RunnerObstacle

@export var obstacle_type: String = "spike"

func _ready() -> void:
    add_to_group("obstacles")

func _on_body_entered(body: Node2D) -> void:
    if body is RunnerPlayer:
        body.die()
```

### 5. Collectible

```gdscript
extends Area2D
class_name RunnerCollectible

@export var points: int = 100
@export var collect_sound: AudioStream

var is_collected: bool = false

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer

func _ready() -> void:
    add_to_group("collectibles")
    animation_player.play("idle")

func collect() -> void:
    if is_collected:
        return

    is_collected = true
    ScoreManager.add_score(points)

    # Play collect animation
    var tween = create_tween()
    tween.set_parallel(true)
    tween.tween_property(sprite, "scale", Vector2.ZERO, 0.2)
    tween.tween_property(sprite, "position:y", sprite.position.y - 30, 0.2)
    tween.chain().tween_callback(queue_free)

    if collect_sound:
        SoundManager.play_sfx(collect_sound)
```

---

## Mini-Game Implementations

### 1. Timing Game (Stack-style)

```gdscript
extends Node2D
class_name TimingGame

signal block_placed(perfect: bool)
signal game_over

@export var block_scene: PackedScene
@export var block_speed: float = 200.0
@export var speed_increase: float = 10.0
@export var perfect_threshold: float = 5.0

var current_block: Node2D
var blocks_placed: Array[Node2D] = []
var current_y: float
var moving_right: bool = true

func _ready() -> void:
    current_y = get_viewport_rect().size.y - 50
    _spawn_first_block()

func _spawn_first_block() -> void:
    var block = block_scene.instantiate()
    block.position = Vector2(get_viewport_rect().size.x / 2, current_y)
    add_child(block)
    blocks_placed.append(block)
    current_y -= block.get_height()
    _spawn_moving_block()

func _spawn_moving_block() -> void:
    current_block = block_scene.instantiate()
    current_block.position = Vector2(0, current_y)
    add_child(current_block)

func _process(delta: float) -> void:
    if current_block == null:
        return

    # Move block
    var move_amount = block_speed * delta * (1 if moving_right else -1)
    current_block.position.x += move_amount

    # Bounce off edges
    if current_block.position.x > get_viewport_rect().size.x - current_block.get_width() / 2:
        moving_right = false
    elif current_block.position.x < current_block.get_width() / 2:
        moving_right = true

func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("tap") and current_block:
        _place_block()

func _place_block() -> void:
    var last_block = blocks_placed[-1]
    var offset = current_block.position.x - last_block.position.x

    var is_perfect = abs(offset) < perfect_threshold

    if is_perfect:
        # Perfect placement
        current_block.position.x = last_block.position.x
        ScoreManager.add_score(100)
    else:
        # Calculate overlap
        var overlap = current_block.get_width() - abs(offset)

        if overlap <= 0:
            # Missed completely
            current_block.fall()
            game_over.emit()
            return

        # Trim block
        current_block.trim(offset)
        ScoreManager.add_score(50)

    blocks_placed.append(current_block)
    block_placed.emit(is_perfect)

    # Prepare next block
    current_y -= current_block.get_height()
    block_speed += speed_increase
    current_block = null

    _spawn_moving_block()
```

### 2. Reaction Game

```gdscript
extends Node2D
class_name ReactionGame

signal target_hit(reaction_time: float)
signal target_missed

@export var target_scene: PackedScene
@export var spawn_area: Rect2
@export var target_duration: float = 2.0
@export var min_spawn_delay: float = 0.5
@export var max_spawn_delay: float = 2.0

var current_target: Node2D
var target_spawn_time: float

func _ready() -> void:
    _schedule_next_target()

func _schedule_next_target() -> void:
    var delay = randf_range(min_spawn_delay, max_spawn_delay)
    await get_tree().create_timer(delay).timeout

    if GameManager.is_game_active:
        _spawn_target()

func _spawn_target() -> void:
    current_target = target_scene.instantiate()

    var spawn_pos = Vector2(
        randf_range(spawn_area.position.x, spawn_area.end.x),
        randf_range(spawn_area.position.y, spawn_area.end.y)
    )

    current_target.position = spawn_pos
    current_target.clicked.connect(_on_target_clicked)
    add_child(current_target)

    target_spawn_time = Time.get_ticks_msec()

    # Auto-remove after duration
    await get_tree().create_timer(target_duration).timeout

    if is_instance_valid(current_target):
        target_missed.emit()
        current_target.queue_free()
        _schedule_next_target()

func _on_target_clicked() -> void:
    var reaction_time = (Time.get_ticks_msec() - target_spawn_time) / 1000.0
    target_hit.emit(reaction_time)

    # Score based on reaction time
    var score = int(max(0, (target_duration - reaction_time) * 100))
    ScoreManager.add_score(score)

    current_target.queue_free()
    current_target = null

    _schedule_next_target()
```

### 3. Reaction Target

```gdscript
extends Area2D
class_name ReactionTarget

signal clicked

@onready var sprite: Sprite2D = $Sprite2D

func _ready() -> void:
    input_pickable = true

    # Spawn animation
    scale = Vector2.ZERO
    var tween = create_tween()
    tween.tween_property(self, "scale", Vector2.ONE, 0.1).set_ease(Tween.EASE_OUT)

func _input_event(_viewport: Viewport, event: InputEvent, _shape_idx: int) -> void:
    if event is InputEventMouseButton and event.pressed:
        clicked.emit()
```

---

## Configuration Resources

### GameConfig

```gdscript
extends Resource
class_name GameConfig

@export var starting_lives: int = 3
@export var game_type: String = "breakout"  # breakout, runner, timing, reaction

# Breakout specific
@export var ball_speed: float = 400.0
@export var paddle_width: float = 80.0
@export var bricks_per_row: int = 10

# Runner specific
@export var run_speed: float = 200.0
@export var jump_force: float = 400.0

# Timing specific
@export var block_speed: float = 200.0

# Reaction specific
@export var target_duration: float = 2.0
```

### DifficultyConfig

```gdscript
extends Resource
class_name DifficultyConfig

@export var base_speed: float = 1.0
@export var max_speed: float = 2.5
@export var ramp_time: float = 300.0
@export var curve_type: String = "logarithmic"  # linear, logarithmic, exponential
```

---

## Signal Flow

```
GameManager
  +-- game_started
  +-- game_over
  +-- game_paused
  +-- life_lost

ScoreManager
  +-- score_changed
  +-- high_score_beaten
  +-- combo_changed

DifficultyScaler
  +-- difficulty_changed

RunnerPlayer
  +-- died

ChunkGenerator
  (internal chunk management)

TimingGame
  +-- block_placed
  +-- game_over

ReactionGame
  +-- target_hit
  +-- target_missed
```

---

## Testing Checklist

### Brick-Breaker
- [ ] Ball bounces correctly off walls
- [ ] Paddle angle affects ball direction
- [ ] Bricks break after correct hits
- [ ] Power-ups spawn and apply effects
- [ ] Ball loss triggers life loss
- [ ] Speed increases over time

### Endless Runner
- [ ] Player jumps correctly
- [ ] Chunks spawn ahead of player
- [ ] Obstacles cause death
- [ ] Collectibles give score
- [ ] Speed increases over time
- [ ] Double jump works (if enabled)

### Timing Game
- [ ] Block moves correctly
- [ ] Perfect placement detected
- [ ] Block trimming works
- [ ] Speed increases per block
- [ ] Game over on miss

### Reaction Game
- [ ] Targets spawn randomly
- [ ] Click detection works
- [ ] Reaction time calculated
- [ ] Score based on speed
- [ ] Missed targets penalize

---

## Common Pitfalls

1. **Ball Stuck**: Add slight random angle on paddle bounce
2. **Chunk Gaps**: Ensure chunk_width matches actual chunk size
3. **Input Lag**: Process input in _unhandled_input for responsiveness
4. **Memory Leaks**: Pool and recycle objects properly
5. **Frame Rate Dependency**: Use delta time for all movement

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides patterns for building arcade games in Godot 4.6 / 4.7. Adapt to your specific project needs.*
