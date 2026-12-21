# Platformer Technical Design Document - Gameplay Systems (Godot 4.6 / 4.7)

> **Related:** See [casual__arcade__platformer_metagame.md](casual__arcade__platformer_metagame.md) for UI, scoring, level progression, and configuration systems.

## Overview

This document provides a complete technical specification for implementing a 2D platformer game in Godot 4.6 / 4.7. It serves as a reference for building platformer games with the following features:

- Responsive character movement with variable jump heights
- Coyote time and jump buffering for forgiving controls
- Multiple platform types (static, moving, falling, one-way)
- Enemy AI patterns (patrol, chase, projectile)
- Collectibles and power-up system
- Checkpoint and respawn system
- Camera follow with look-ahead
- Configurable theming system

---

## Architecture

### Design Principles

1. **Separation of Concerns**: Movement physics separate from animation and input
2. **Configuration-Driven**: All gameplay parameters externalized to resource files
3. **Signal-Based Communication**: Loose coupling between components via Godot signals
4. **State Machine Pattern**: Character states managed through explicit state machine

### Recommended Directory Structure

```
your_platformer_project/
+-- config/
|   +-- game_config.tres        # Gameplay settings resource
|   +-- player_config.tres      # Player movement parameters
|   +-- theme_default.tres      # Visual theme resource
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd      # Core game state singleton
|   |   +-- ConfigManager.gd    # Configuration access singleton
|   |   +-- LevelManager.gd     # Level loading/transitions
|   +-- player/
|   |   +-- Player.gd           # Main player controller
|   |   +-- PlayerStateMachine.gd   # State machine
|   |   +-- states/
|   |   |   +-- PlayerState.gd      # Base state class
|   |   |   +-- IdleState.gd
|   |   |   +-- RunState.gd
|   |   |   +-- JumpState.gd
|   |   |   +-- FallState.gd
|   |   |   +-- WallSlideState.gd
|   +-- enemies/
|   |   +-- BaseEnemy.gd        # Base enemy class
|   |   +-- PatrolEnemy.gd
|   |   +-- ChaserEnemy.gd
|   |   +-- ShooterEnemy.gd
|   +-- platforms/
|   |   +-- MovingPlatform.gd
|   |   +-- FallingPlatform.gd
|   |   +-- OneWayPlatform.gd
|   +-- objects/
|   |   +-- Collectible.gd
|   |   +-- Checkpoint.gd
|   |   +-- Hazard.gd
|   +-- camera/
|   |   +-- GameCamera.gd       # Camera controller
|   +-- config/
|       +-- GameConfig.gd       # Game settings resource class
|       +-- PlayerConfig.gd     # Player settings resource class
+-- scenes/
|   +-- Main.tscn               # Main game scene
|   +-- Player.tscn             # Player prefab
|   +-- levels/
|   |   +-- Level1.tscn
|   |   +-- Level2.tscn
|   +-- enemies/
|   |   +-- PatrolEnemy.tscn
|   +-- objects/
|       +-- Checkpoint.tscn
|       +-- Collectible.tscn
+-- assets/
    +-- sprites/
    +-- audio/
    +-- tilesets/
```

### Autoload Order (project.godot)

```gdscript
ConfigManager = "res://scripts/autoload/ConfigManager.gd"   # First
GameManager = "res://scripts/autoload/GameManager.gd"
LevelManager = "res://scripts/autoload/LevelManager.gd"
```

---

## Data Structures

### Enums (scripts/Enums.gd)

```gdscript
class_name Enums

enum PlayerState {
    IDLE,
    RUN,
    JUMP,
    FALL,
    WALL_SLIDE,
    WALL_JUMP,
    DASH,
    HURT,
    DEAD
}

enum EnemyType {
    PATROL,
    CHASER,
    SHOOTER,
    FLYER,
    BOSS
}

enum CollectibleType {
    COIN,
    GEM,
    HEALTH,
    POWERUP,
    KEY
}

enum PowerUpType {
    NONE,
    DOUBLE_JUMP,
    WALL_JUMP,
    DASH,
    INVINCIBILITY,
    SPEED_BOOST
}

enum HazardType {
    SPIKES,
    LAVA,
    SAW,
    PROJECTILE,
    CRUSHER
}
```

### Player Data Structure

```gdscript
# Player state tracking
var velocity: Vector2 = Vector2.ZERO
var is_grounded: bool = false
var is_on_wall: bool = false
var wall_direction: int = 0  # -1 left, 1 right
var coyote_timer: float = 0.0
var jump_buffer_timer: float = 0.0
var current_jumps: int = 0
var max_jumps: int = 1
var facing_direction: int = 1
var current_health: int = 3
var max_health: int = 3
var is_invincible: bool = false
var active_powerups: Array[Enums.PowerUpType] = []
```

### Level Data Structure

```gdscript
# Level configuration
{
    "level_id": String,
    "level_name": String,
    "time_limit": float,  # 0 for no limit
    "collectibles_total": int,
    "par_time": float,
    "star_thresholds": {
        "one_star": int,    # Score for 1 star
        "two_stars": int,   # Score for 2 stars
        "three_stars": int  # Score for 3 stars
    },
    "spawn_point": Vector2,
    "checkpoints": Array[Vector2]
}
```

---

## Core Systems

### 1. Player Movement (Player.gd)

#### CharacterBody2D Setup

```gdscript
extends CharacterBody2D
class_name Player

# References
@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var collision_shape: CollisionShape2D = $CollisionShape2D
@onready var coyote_timer: Timer = $CoyoteTimer
@onready var jump_buffer_timer: Timer = $JumpBufferTimer
@onready var invincibility_timer: Timer = $InvincibilityTimer

# State
var velocity_component: Vector2 = Vector2.ZERO
var is_grounded: bool = false
var was_grounded: bool = false
var can_coyote_jump: bool = false
var jump_buffered: bool = false
var current_jumps: int = 0
var facing: int = 1

# Configuration (loaded from PlayerConfig)
var move_speed: float
var jump_force: float
var gravity: float
var max_fall_speed: float
var coyote_time: float
var jump_buffer_time: float
var acceleration: float
var friction: float
var air_resistance: float

func _ready() -> void:
    _load_config()

func _load_config() -> void:
    var config = ConfigManager.get_player_config()
    move_speed = config.move_speed
    jump_force = config.jump_force
    gravity = config.gravity
    max_fall_speed = config.max_fall_speed
    coyote_time = config.coyote_time
    jump_buffer_time = config.jump_buffer_time
    acceleration = config.acceleration
    friction = config.friction
    air_resistance = config.air_resistance
```

#### Physics Process

```gdscript
func _physics_process(delta: float) -> void:
    was_grounded = is_grounded
    is_grounded = is_on_floor()

    # Handle coyote time
    if was_grounded and not is_grounded and velocity.y >= 0:
        can_coyote_jump = true
        coyote_timer.start(coyote_time)

    if is_grounded:
        current_jumps = 0
        can_coyote_jump = false

    # Handle input
    var input_direction = _get_input_direction()

    # Apply horizontal movement
    _apply_horizontal_movement(input_direction, delta)

    # Apply gravity
    _apply_gravity(delta)

    # Handle jump input
    if Input.is_action_just_pressed("jump"):
        if is_grounded or can_coyote_jump:
            _perform_jump()
        elif _can_double_jump():
            _perform_double_jump()
        else:
            # Buffer the jump
            jump_buffered = true
            jump_buffer_timer.start(jump_buffer_time)

    # Handle buffered jump
    if jump_buffered and is_grounded:
        _perform_jump()
        jump_buffered = false

    # Variable jump height
    if Input.is_action_just_released("jump") and velocity.y < 0:
        velocity.y *= 0.5  # Cut jump short

    # Move and slide
    move_and_slide()

    # Update facing direction
    if input_direction != 0:
        facing = sign(input_direction)
        sprite.flip_h = facing < 0

func _get_input_direction() -> float:
    return Input.get_axis("move_left", "move_right")

func _apply_horizontal_movement(direction: float, delta: float) -> void:
    if direction != 0:
        if is_grounded:
            velocity.x = move_toward(velocity.x, direction * move_speed, acceleration * delta)
        else:
            velocity.x = move_toward(velocity.x, direction * move_speed, air_resistance * delta)
    else:
        if is_grounded:
            velocity.x = move_toward(velocity.x, 0, friction * delta)
        else:
            velocity.x = move_toward(velocity.x, 0, air_resistance * 0.5 * delta)

func _apply_gravity(delta: float) -> void:
    if not is_grounded:
        velocity.y = min(velocity.y + gravity * delta, max_fall_speed)

func _perform_jump() -> void:
    velocity.y = -jump_force
    current_jumps += 1
    can_coyote_jump = false
    jump_performed.emit()

func _perform_double_jump() -> void:
    velocity.y = -jump_force * 0.85  # Slightly weaker
    current_jumps += 1
    double_jump_performed.emit()

func _can_double_jump() -> bool:
    return has_powerup(Enums.PowerUpType.DOUBLE_JUMP) and current_jumps < 2
```

### 2. State Machine Pattern

#### Base State (PlayerState.gd)

```gdscript
extends Node
class_name PlayerState

var player: Player
var state_machine: PlayerStateMachine

func _ready() -> void:
    await owner.ready
    player = owner as Player
    state_machine = get_parent() as PlayerStateMachine

func enter() -> void:
    pass

func exit() -> void:
    pass

func update(_delta: float) -> void:
    pass

func physics_update(_delta: float) -> void:
    pass

func handle_input(_event: InputEvent) -> void:
    pass
```

#### State Machine (PlayerStateMachine.gd)

```gdscript
extends Node
class_name PlayerStateMachine

@export var initial_state: PlayerState

var current_state: PlayerState
var states: Dictionary = {}

func _ready() -> void:
    for child in get_children():
        if child is PlayerState:
            states[child.name.to_lower()] = child
            child.state_machine = self

    if initial_state:
        current_state = initial_state
        current_state.enter()

func _process(delta: float) -> void:
    if current_state:
        current_state.update(delta)

func _physics_process(delta: float) -> void:
    if current_state:
        current_state.physics_update(delta)

func _unhandled_input(event: InputEvent) -> void:
    if current_state:
        current_state.handle_input(event)

func transition_to(state_name: String) -> void:
    if not states.has(state_name):
        push_error("State not found: " + state_name)
        return

    if current_state:
        current_state.exit()

    current_state = states[state_name]
    current_state.enter()
```

#### Example States

```gdscript
# IdleState.gd
extends PlayerState

func enter() -> void:
    player.animation_player.play("idle")

func physics_update(delta: float) -> void:
    player._apply_gravity(delta)
    player._apply_horizontal_movement(0, delta)
    player.move_and_slide()

    # Transitions
    if not player.is_on_floor():
        state_machine.transition_to("fall")
    elif abs(player._get_input_direction()) > 0.1:
        state_machine.transition_to("run")

func handle_input(event: InputEvent) -> void:
    if event.is_action_pressed("jump"):
        state_machine.transition_to("jump")
```

```gdscript
# JumpState.gd
extends PlayerState

func enter() -> void:
    player.animation_player.play("jump")
    player._perform_jump()

func physics_update(delta: float) -> void:
    var direction = player._get_input_direction()
    player._apply_horizontal_movement(direction, delta)
    player._apply_gravity(delta)
    player.move_and_slide()

    # Transitions
    if player.velocity.y >= 0:
        state_machine.transition_to("fall")

func handle_input(event: InputEvent) -> void:
    # Variable jump height
    if event.is_action_released("jump") and player.velocity.y < 0:
        player.velocity.y *= 0.5

    # Double jump
    if event.is_action_pressed("jump") and player._can_double_jump():
        player._perform_double_jump()
```

### 3. Platform Types

#### Moving Platform (MovingPlatform.gd)

```gdscript
extends AnimatableBody2D
class_name MovingPlatform

@export var speed: float = 100.0
@export var wait_time: float = 1.0
@export var points: Array[Vector2] = []

var current_point_index: int = 0
var waiting: bool = false
var wait_timer: float = 0.0

func _ready() -> void:
    if points.is_empty():
        points = [global_position]

func _physics_process(delta: float) -> void:
    if waiting:
        wait_timer -= delta
        if wait_timer <= 0:
            waiting = false
            current_point_index = (current_point_index + 1) % points.size()
        return

    var target = points[current_point_index]
    var direction = (target - global_position).normalized()
    var distance = global_position.distance_to(target)

    if distance < speed * delta:
        global_position = target
        waiting = true
        wait_timer = wait_time
    else:
        global_position += direction * speed * delta
```

#### Falling Platform (FallingPlatform.gd)

```gdscript
extends StaticBody2D
class_name FallingPlatform

@export var fall_delay: float = 0.5
@export var respawn_time: float = 3.0
@export var shake_intensity: float = 2.0

var original_position: Vector2
var is_falling: bool = false
var is_triggered: bool = false

@onready var collision_shape: CollisionShape2D = $CollisionShape2D
@onready var sprite: Sprite2D = $Sprite2D

func _ready() -> void:
    original_position = global_position

func _on_body_entered(body: Node2D) -> void:
    if body is Player and not is_triggered:
        is_triggered = true
        _start_fall_sequence()

func _start_fall_sequence() -> void:
    # Shake before falling
    var tween = create_tween()
    for i in range(int(fall_delay / 0.05)):
        tween.tween_property(sprite, "position:x", randf_range(-shake_intensity, shake_intensity), 0.025)
        tween.tween_property(sprite, "position:x", 0.0, 0.025)

    tween.tween_callback(_fall)

func _fall() -> void:
    is_falling = true
    collision_shape.set_deferred("disabled", true)

    var tween = create_tween()
    tween.tween_property(self, "global_position:y", global_position.y + 1000, 1.0)
    tween.tween_callback(_respawn)

func _respawn() -> void:
    await get_tree().create_timer(respawn_time).timeout
    global_position = original_position
    collision_shape.set_deferred("disabled", false)
    is_triggered = false
    is_falling = false
    modulate.a = 0.0

    var tween = create_tween()
    tween.tween_property(self, "modulate:a", 1.0, 0.5)
```

#### One-Way Platform

```gdscript
# Use StaticBody2D with one-way collision enabled
# In the CollisionShape2D, set:
# - one_way_collision = true
# - one_way_collision_margin = 4.0
```

### 4. Enemy AI System

#### Base Enemy (BaseEnemy.gd)

```gdscript
extends CharacterBody2D
class_name BaseEnemy

signal died

@export var max_health: int = 1
@export var damage: int = 1
@export var move_speed: float = 50.0
@export var gravity: float = 980.0

var current_health: int
var is_dead: bool = false
var facing_direction: int = 1

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var hitbox: Area2D = $Hitbox

func _ready() -> void:
    current_health = max_health
    hitbox.body_entered.connect(_on_hitbox_body_entered)

func _physics_process(delta: float) -> void:
    if is_dead:
        return

    _apply_gravity(delta)
    _update_behavior(delta)
    move_and_slide()

func _apply_gravity(delta: float) -> void:
    if not is_on_floor():
        velocity.y += gravity * delta

func _update_behavior(_delta: float) -> void:
    # Override in subclasses
    pass

func take_damage(amount: int) -> void:
    current_health -= amount
    if current_health <= 0:
        die()
    else:
        _play_hurt_effect()

func die() -> void:
    is_dead = true
    hitbox.set_deferred("monitoring", false)
    animation_player.play("death")
    died.emit()
    await animation_player.animation_finished
    queue_free()

func _on_hitbox_body_entered(body: Node2D) -> void:
    if body is Player:
        body.take_damage(damage)

func _play_hurt_effect() -> void:
    var tween = create_tween()
    tween.tween_property(sprite, "modulate", Color.RED, 0.1)
    tween.tween_property(sprite, "modulate", Color.WHITE, 0.1)
```

#### Patrol Enemy (PatrolEnemy.gd)

```gdscript
extends BaseEnemy
class_name PatrolEnemy

@export var patrol_distance: float = 100.0
@export var detect_ledges: bool = true

var start_position: Vector2
var patrol_direction: int = 1

@onready var ledge_detector: RayCast2D = $LedgeDetector
@onready var wall_detector: RayCast2D = $WallDetector

func _ready() -> void:
    super._ready()
    start_position = global_position

func _update_behavior(_delta: float) -> void:
    # Check for walls or ledges
    if wall_detector.is_colliding():
        _reverse_direction()
    elif detect_ledges and not ledge_detector.is_colliding():
        _reverse_direction()

    # Check patrol bounds
    var distance_from_start = global_position.x - start_position.x
    if abs(distance_from_start) > patrol_distance:
        _reverse_direction()

    # Move
    velocity.x = patrol_direction * move_speed

func _reverse_direction() -> void:
    patrol_direction *= -1
    facing_direction = patrol_direction
    sprite.flip_h = patrol_direction < 0

    # Flip raycasts
    ledge_detector.position.x = abs(ledge_detector.position.x) * patrol_direction
    wall_detector.target_position.x = abs(wall_detector.target_position.x) * patrol_direction
```

#### Chaser Enemy (ChaserEnemy.gd)

```gdscript
extends BaseEnemy
class_name ChaserEnemy

@export var detection_range: float = 200.0
@export var chase_speed: float = 80.0
@export var lose_range: float = 300.0

var target: Player = null
var is_chasing: bool = false

func _update_behavior(_delta: float) -> void:
    if target == null:
        target = _find_player()

    if target == null:
        _patrol()
        return

    var distance = global_position.distance_to(target.global_position)

    if distance < detection_range:
        is_chasing = true
    elif distance > lose_range:
        is_chasing = false
        target = null

    if is_chasing:
        _chase_target()
    else:
        _patrol()

func _find_player() -> Player:
    var players = get_tree().get_nodes_in_group("player")
    if players.size() > 0:
        return players[0]
    return null

func _chase_target() -> void:
    var direction = sign(target.global_position.x - global_position.x)
    velocity.x = direction * chase_speed
    facing_direction = direction
    sprite.flip_h = direction < 0

func _patrol() -> void:
    velocity.x = 0
```

### 5. Collectible System

#### Collectible (Collectible.gd)

```gdscript
extends Area2D
class_name Collectible

signal collected(type: Enums.CollectibleType, value: int)

@export var type: Enums.CollectibleType = Enums.CollectibleType.COIN
@export var value: int = 1
@export var bob_height: float = 5.0
@export var bob_speed: float = 2.0

var start_y: float
var time: float = 0.0

@onready var sprite: Sprite2D = $Sprite2D
@onready var collision_shape: CollisionShape2D = $CollisionShape2D

func _ready() -> void:
    start_y = position.y
    body_entered.connect(_on_body_entered)

func _process(delta: float) -> void:
    time += delta
    position.y = start_y + sin(time * bob_speed) * bob_height
    sprite.rotation += delta  # Spin effect

func _on_body_entered(body: Node2D) -> void:
    if body is Player:
        _collect()

func _collect() -> void:
    collected.emit(type, value)
    GameManager.add_collectible(type, value)

    # Collect animation
    collision_shape.set_deferred("disabled", true)
    var tween = create_tween()
    tween.set_parallel(true)
    tween.tween_property(self, "scale", Vector2.ZERO, 0.2)
    tween.tween_property(self, "position:y", position.y - 30, 0.2)
    tween.chain().tween_callback(queue_free)
```

### 6. Checkpoint System

#### Checkpoint (Checkpoint.gd)

```gdscript
extends Area2D
class_name Checkpoint

signal activated

@export var checkpoint_id: int = 0
var is_active: bool = false

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer

func _ready() -> void:
    body_entered.connect(_on_body_entered)

func _on_body_entered(body: Node2D) -> void:
    if body is Player and not is_active:
        activate()

func activate() -> void:
    is_active = true
    animation_player.play("activate")
    GameManager.set_checkpoint(checkpoint_id, global_position)
    activated.emit()
```

### 7. Camera System

#### GameCamera (GameCamera.gd)

```gdscript
extends Camera2D
class_name GameCamera

@export var target: Node2D
@export var look_ahead_distance: float = 50.0
@export var look_ahead_speed: float = 5.0
@export var smoothing_speed: float = 10.0

var look_ahead_offset: Vector2 = Vector2.ZERO
var target_position: Vector2

func _ready() -> void:
    if target == null:
        var players = get_tree().get_nodes_in_group("player")
        if players.size() > 0:
            target = players[0]

func _process(delta: float) -> void:
    if target == null:
        return

    # Calculate look-ahead based on player velocity
    var target_look_ahead = Vector2.ZERO
    if target is CharacterBody2D:
        target_look_ahead.x = sign(target.velocity.x) * look_ahead_distance

    look_ahead_offset = look_ahead_offset.lerp(target_look_ahead, look_ahead_speed * delta)

    # Smooth follow
    target_position = target.global_position + look_ahead_offset
    global_position = global_position.lerp(target_position, smoothing_speed * delta)

func shake(intensity: float, duration: float) -> void:
    var tween = create_tween()
    for i in range(int(duration / 0.05)):
        var offset = Vector2(
            randf_range(-intensity, intensity),
            randf_range(-intensity, intensity)
        )
        tween.tween_property(self, "offset", offset, 0.025)
    tween.tween_property(self, "offset", Vector2.ZERO, 0.025)
```

---

## Configuration System

### PlayerConfig Resource

```gdscript
extends Resource
class_name PlayerConfig

# Movement
@export var move_speed: float = 300.0
@export var acceleration: float = 2000.0
@export var friction: float = 2500.0
@export var air_resistance: float = 1000.0

# Jumping
@export var jump_force: float = 400.0
@export var gravity: float = 980.0
@export var max_fall_speed: float = 600.0
@export var coyote_time: float = 0.1
@export var jump_buffer_time: float = 0.1

# Combat
@export var max_health: int = 3
@export var invincibility_duration: float = 1.5
@export var knockback_force: float = 200.0

# Wall mechanics
@export var wall_slide_speed: float = 100.0
@export var wall_jump_force: Vector2 = Vector2(300, 400)

# Dash
@export var dash_speed: float = 500.0
@export var dash_duration: float = 0.2
@export var dash_cooldown: float = 0.5
```

---

## Signal Flow

### Player Signals

```gdscript
signal jump_performed
signal double_jump_performed
signal damaged(amount: int)
signal died
signal powerup_acquired(type: Enums.PowerUpType)
signal powerup_lost(type: Enums.PowerUpType)
```

### GameManager Signals

```gdscript
signal score_changed(new_score: int)
signal lives_changed(lives: int)
signal health_changed(health: int, max_health: int)
signal collectible_collected(type: Enums.CollectibleType, total: int)
signal checkpoint_reached(checkpoint_id: int)
signal player_died
signal level_completed
signal game_over
```

### LevelManager Signals

```gdscript
signal level_loading(level_id: String)
signal level_loaded(level_id: String)
signal level_started
signal level_ended(success: bool)
```

---

## Game Flow State Machine

```
+------------------------------------------------------------------+
|                         MENU STATE                                |
|  - Main menu display                                              |
|  - Settings, level select                                         |
+---------------------------+--------------------------------------+
                            | Start Game
                            v
+------------------------------------------------------------------+
|                       LOADING STATE                               |
|  - Load level assets                                              |
|  - Initialize player, enemies                                     |
+---------------------------+--------------------------------------+
                            | Loading complete
                            v
+------------------------------------------------------------------+
|                       PLAYING STATE                               |
|  - Game running                                                   |
|  - Player input enabled                                           |
+----------+--------------------+-------------------+--------------+
           | Player died        | Goal reached      | Pause
           v                    v                   v
+------------------+   +------------------+   +------------------+
|   DEATH STATE    |   | COMPLETE STATE   |   |   PAUSE STATE    |
| - Death anim     |   | - Victory anim   |   | - Game paused    |
| - Lives check    |   | - Score tally    |   | - Menu shown     |
+--------+---------+   +--------+---------+   +--------+---------+
         |                      |                      |
         v                      v                      v
+------------------+   +------------------+   Resume: PLAYING
| Lives > 0:       |   |  Next Level or   |
|  -> Respawn      |   |  -> MENU         |
| Lives = 0:       |   +------------------+
|  -> GAME_OVER    |
+------------------+
```

---

## Scene Structure

### Player Scene (Player.tscn)

```
Player (CharacterBody2D)
+-- Sprite2D
+-- AnimationPlayer
+-- CollisionShape2D
+-- StateMachine (Node)
|   +-- Idle (IdleState)
|   +-- Run (RunState)
|   +-- Jump (JumpState)
|   +-- Fall (FallState)
|   +-- WallSlide (WallSlideState)
+-- Hitbox (Area2D)
|   +-- CollisionShape2D
+-- Hurtbox (Area2D)
|   +-- CollisionShape2D
+-- CoyoteTimer (Timer)
+-- JumpBufferTimer (Timer)
+-- InvincibilityTimer (Timer)
+-- AudioStreamPlayer2D (for SFX)
```

### Enemy Scene (PatrolEnemy.tscn)

```
PatrolEnemy (CharacterBody2D)
+-- Sprite2D
+-- AnimationPlayer
+-- CollisionShape2D
+-- Hitbox (Area2D)
|   +-- CollisionShape2D
+-- Hurtbox (Area2D)
|   +-- CollisionShape2D
+-- LedgeDetector (RayCast2D)
+-- WallDetector (RayCast2D)
```

### Level Scene Structure

```
Level (Node2D)
+-- TileMap
+-- Parallax (ParallaxBackground)
|   +-- ParallaxLayer
+-- Entities (Node2D)
|   +-- Player
|   +-- Enemies (Node2D)
|   +-- Collectibles (Node2D)
|   +-- Checkpoints (Node2D)
+-- Platforms (Node2D)
|   +-- MovingPlatforms
|   +-- FallingPlatforms
+-- Hazards (Node2D)
+-- Camera2D
+-- CanvasLayer (UI)
    +-- HUD
```

---

## Performance Considerations

1. **Object Pooling**: Reuse collectibles and projectiles instead of instantiating
2. **Culling**: Disable processing for off-screen enemies
3. **Tilemap Optimization**: Use autotiling and minimize layers
4. **Physics Layers**: Properly separate collision layers for efficiency
5. **Signal Cleanup**: Disconnect signals when nodes are freed

---

## Testing Checklist

### Movement
- [ ] Walk left/right works smoothly
- [ ] Jump has variable height (hold vs tap)
- [ ] Coyote time allows late jumps
- [ ] Jump buffering works
- [ ] Air control feels responsive
- [ ] Landing animation plays

### Platforms
- [ ] Static platforms work
- [ ] Moving platforms carry player
- [ ] Falling platforms trigger and respawn
- [ ] One-way platforms pass-through from below

### Enemies
- [ ] Patrol enemies reverse at edges
- [ ] Chasers detect and follow player
- [ ] Enemies can be defeated
- [ ] Enemy death animations play

### Collectibles
- [ ] Coins increment score
- [ ] Power-ups apply effects
- [ ] Collection feedback is clear

### Checkpoints
- [ ] Checkpoints activate on touch
- [ ] Respawn at last checkpoint
- [ ] Checkpoint state persists

### Camera
- [ ] Camera follows player smoothly
- [ ] Look-ahead works
- [ ] Screen shake triggers on events

---

## Common Pitfalls

1. **Input Lag**: Ensure input is processed in `_unhandled_input` or `_physics_process`
2. **Collision Layers**: Set up layers properly (player, enemies, platforms, hazards)
3. **Animation Sync**: Use `call_method` tracks or signals for animation events
4. **One-Way Platforms**: Ensure collision margin is set correctly
5. **Moving Platform Jitter**: Use `sync_to_physics` on AnimatableBody2D
6. **State Machine Transitions**: Always check current state before transitioning

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |
| 1.1 | Split | Separated metagame systems to dedicated document |

---

*This document provides patterns and algorithms for building 2D platformer games in Godot 4.6 / 4.7. Adapt class names, file organization, and specific implementations to your project's needs.*
