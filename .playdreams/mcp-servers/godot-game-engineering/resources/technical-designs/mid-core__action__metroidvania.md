# Metroidvania Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__action__metroidvania_metagame.md](mid-core__action__metroidvania_metagame.md) for UI, save/load, charm system, map screen, and HUD systems.

## Overview

This document provides a complete technical specification for implementing a 2D Metroidvania game in Godot 4.6 / 4.7. It covers:

- Responsive player movement with multiple traversal abilities
- Ability-gating system for interconnected world progression
- Combat system with melee, ranged, and spell attacks
- Boss encounter framework with phase-based patterns
- Map reveal and navigation system
- Camera with room transitions and dynamic boundaries

---

## Architecture

### Design Principles

1. **Ability-Driven Design**: Every system supports ability acquisition and gating
2. **Signal-Based Communication**: Loose coupling via Godot signals between all systems
3. **Resource Configuration**: All gameplay parameters externalized to .tres resources
4. **State Machine Pattern**: Player, enemies, and bosses use explicit state machines
5. **Room-Based World**: Individual room scenes composed into a connected world

### Recommended Directory Structure

```
metroidvania_project/
+-- config/
|   +-- player_config.tres         # Player movement parameters
|   +-- game_config.tres           # Global game settings
|   +-- ability_configs/           # Per-ability configuration resources
|       +-- wall_jump.tres
|       +-- dash.tres
|       +-- double_jump.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd         # Core game state singleton
|   |   +-- AbilityManager.gd      # Ability unlock tracking
|   |   +-- MapManager.gd          # Map reveal and room tracking
|   |   +-- SaveManager.gd         # Save/load system
|   |   +-- TransitionManager.gd   # Room transition handler
|   +-- player/
|   |   +-- Player.gd              # Main player controller
|   |   +-- PlayerStateMachine.gd  # State machine
|   |   +-- states/
|   |   |   +-- PlayerState.gd     # Base state class
|   |   |   +-- IdleState.gd
|   |   |   +-- RunState.gd
|   |   |   +-- JumpState.gd
|   |   |   +-- FallState.gd
|   |   |   +-- WallSlideState.gd
|   |   |   +-- WallJumpState.gd
|   |   |   +-- DashState.gd
|   |   |   +-- AttackState.gd
|   |   |   +-- HurtState.gd
|   |   +-- abilities/
|   |       +-- AbilityBase.gd     # Base ability class
|   |       +-- WallJump.gd
|   |       +-- Dash.gd
|   |       +-- DoubleJump.gd
|   |       +-- Swim.gd
|   +-- enemies/
|   |   +-- BaseEnemy.gd           # Base enemy class
|   |   +-- PatrolEnemy.gd
|   |   +-- FlyingEnemy.gd
|   |   +-- ShooterEnemy.gd
|   |   +-- BossBase.gd            # Base boss class
|   |   +-- boss_states/
|   |       +-- BossState.gd       # Base boss state
|   |       +-- BossIdleState.gd
|   |       +-- BossAttackState.gd
|   |       +-- BossPhaseTransition.gd
|   +-- world/
|   |   +-- Room.gd                # Room controller
|   |   +-- RoomTransition.gd      # Transition trigger area
|   |   +-- AbilityGate.gd         # Ability-gated barrier
|   |   +-- BreakableWall.gd       # Destructible walls
|   |   +-- SavePoint.gd           # Save/rest point
|   |   +-- FastTravel.gd          # Fast travel station
|   +-- objects/
|   |   +-- Collectible.gd         # Health/energy upgrades
|   |   +-- CurrencyDrop.gd        # Currency from enemies
|   |   +-- Hazard.gd              # Environmental hazards
|   |   +-- Chest.gd               # Treasure chests
|   +-- ui/
|   |   +-- HUD.gd                 # Health, energy, currency
|   |   +-- MapScreen.gd           # Fullscreen map display
|   |   +-- PauseMenu.gd           # Pause with tabs
|   |   +-- CharmEquip.gd          # Charm loadout screen
|   |   +-- DialogueBox.gd         # NPC dialogue
|   +-- camera/
|   |   +-- GameCamera.gd          # Camera with room bounds
|   +-- resources/
|       +-- PlayerConfig.gd        # Player config resource class
|       +-- AbilityConfig.gd       # Ability config resource class
|       +-- CharmData.gd           # Charm definition resource
|       +-- RoomData.gd            # Room metadata resource
+-- scenes/
|   +-- Main.tscn                  # Root scene with managers
|   +-- Player.tscn                # Player scene
|   +-- rooms/
|   |   +-- zone_01/
|   |   |   +-- Room_01_01.tscn
|   |   |   +-- Room_01_02.tscn
|   |   +-- zone_02/
|   |       +-- Room_02_01.tscn
|   +-- enemies/
|   |   +-- PatrolEnemy.tscn
|   |   +-- FlyingEnemy.tscn
|   |   +-- bosses/
|   |       +-- WallGuardian.tscn
|   +-- objects/
|   |   +-- SavePoint.tscn
|   |   +-- Collectible.tscn
|   |   +-- AbilityGate.tscn
|   +-- ui/
|       +-- HUD.tscn
|       +-- MapScreen.tscn
|       +-- PauseMenu.tscn
+-- assets/
    +-- sprites/
    +-- audio/
    +-- tilesets/
    +-- shaders/
```

### Autoload Order (project.godot)

```gdscript
GameManager = "res://scripts/autoload/GameManager.gd"          # First
AbilityManager = "res://scripts/autoload/AbilityManager.gd"
MapManager = "res://scripts/autoload/MapManager.gd"
SaveManager = "res://scripts/autoload/SaveManager.gd"
TransitionManager = "res://scripts/autoload/TransitionManager.gd"
```

---

## Data Structures

### Enums (scripts/Enums.gd)

```gdscript
class_name Enums

enum AbilityType {
	WALL_JUMP,
	DASH,
	DOUBLE_JUMP,
	SWIM,
	GRAPPLE,
	GROUND_POUND,
}

enum PlayerState {
	IDLE,
	RUN,
	JUMP,
	FALL,
	WALL_SLIDE,
	WALL_JUMP,
	DASH,
	ATTACK,
	HURT,
	DEAD,
	SWIM,
}

enum AttackType {
	MELEE_SIDE,
	MELEE_UP,
	MELEE_DOWN,
	SPELL,
}

enum EnemyType {
	PATROL,
	FLYING,
	SHOOTER,
	CHARGER,
	BOSS,
}

enum CharmSlotCost {
	ONE = 1,
	TWO = 2,
	THREE = 3,
}

enum Zone {
	STARTING_CAVES,
	ANCIENT_TEMPLE,
	CRYSTAL_CAVERNS,
	SUNKEN_RUINS,
	ASHEN_WASTES,
	SHADOW_SPIRE,
	FINAL_SANCTUM,
}
```

---

## Core Systems

### 1. Player Controller (Player.gd)

```gdscript
extends CharacterBody2D
class_name Player

# Signals
signal health_changed(current: int, maximum: int)
signal energy_changed(current: int, maximum: int)
signal currency_changed(amount: int)
signal died
signal ability_used(ability: Enums.AbilityType)
signal attack_performed(attack_type: Enums.AttackType)

# Node References
@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var collision_shape: CollisionShape2D = $CollisionShape2D
@onready var state_machine: PlayerStateMachine = $StateMachine
@onready var hitbox: Area2D = $Hitbox
@onready var hurtbox: Area2D = $Hurtbox
@onready var wall_detector_right: RayCast2D = $WallDetectorRight
@onready var wall_detector_left: RayCast2D = $WallDetectorLeft
@onready var coyote_timer: Timer = $CoyoteTimer
@onready var jump_buffer_timer: Timer = $JumpBufferTimer
@onready var invincibility_timer: Timer = $InvincibilityTimer
@onready var dash_cooldown_timer: Timer = $DashCooldownTimer

# Configuration
@export var config: PlayerConfig

# State
var facing: int = 1  # 1 = right, -1 = left
var is_grounded: bool = false
var was_grounded: bool = false
var can_coyote_jump: bool = false
var jump_buffered: bool = false
var current_jumps: int = 0
var is_invincible: bool = false
var is_wall_touching: bool = false
var wall_direction: int = 0
var can_dash: bool = true

# Stats
var max_health: int = 5
var current_health: int = 5
var max_energy: int = 3
var current_energy: int = 3
var currency: int = 0

func _ready() -> void:
	current_health = max_health
	current_energy = max_energy
	hurtbox.area_entered.connect(_on_hurtbox_area_entered)
	coyote_timer.timeout.connect(_on_coyote_timeout)
	jump_buffer_timer.timeout.connect(_on_jump_buffer_timeout)
	invincibility_timer.timeout.connect(_on_invincibility_timeout)

func _physics_process(delta: float) -> void:
	was_grounded = is_grounded
	is_grounded = is_on_floor()
	_update_wall_detection()

	if was_grounded and not is_grounded and velocity.y >= 0:
		can_coyote_jump = true
		coyote_timer.start(config.coyote_time)

	if is_grounded:
		current_jumps = 0
		can_coyote_jump = false
		can_dash = true

func _update_wall_detection() -> void:
	if wall_detector_right.is_colliding():
		is_wall_touching = true
		wall_direction = 1
	elif wall_detector_left.is_colliding():
		is_wall_touching = true
		wall_direction = -1
	else:
		is_wall_touching = false
		wall_direction = 0

func get_input_direction() -> float:
	return Input.get_axis("move_left", "move_right")

func apply_gravity(delta: float) -> void:
	if not is_on_floor():
		velocity.y = min(velocity.y + config.gravity * delta, config.max_fall_speed)

func apply_horizontal_movement(direction: float, delta: float) -> void:
	if direction != 0.0:
		if is_grounded:
			velocity.x = move_toward(velocity.x, direction * config.move_speed, config.acceleration * delta)
		else:
			velocity.x = move_toward(velocity.x, direction * config.move_speed, config.air_control * delta)
	else:
		if is_grounded:
			velocity.x = move_toward(velocity.x, 0.0, config.friction * delta)
		else:
			velocity.x = move_toward(velocity.x, 0.0, config.air_control * 0.5 * delta)

func perform_jump() -> void:
	velocity.y = -config.jump_force
	current_jumps += 1
	can_coyote_jump = false
	jump_buffered = false

func perform_wall_jump() -> void:
	velocity.y = -config.wall_jump_force.y
	velocity.x = -wall_direction * config.wall_jump_force.x
	current_jumps = 0
	facing = -wall_direction
	sprite.flip_h = facing < 0

func perform_dash() -> void:
	can_dash = false
	velocity = Vector2(facing * config.dash_speed, 0.0)
	dash_cooldown_timer.start(config.dash_cooldown)
	ability_used.emit(Enums.AbilityType.DASH)

func can_wall_jump() -> bool:
	return is_wall_touching and AbilityManager.has_ability(Enums.AbilityType.WALL_JUMP)

func can_double_jump() -> bool:
	return current_jumps < 2 and AbilityManager.has_ability(Enums.AbilityType.DOUBLE_JUMP)

func can_perform_dash() -> bool:
	return can_dash and AbilityManager.has_ability(Enums.AbilityType.DASH) and dash_cooldown_timer.is_stopped()

func take_damage(amount: int, knockback_dir: Vector2 = Vector2.ZERO) -> void:
	if is_invincible:
		return
	current_health -= amount
	health_changed.emit(current_health, max_health)
	is_invincible = true
	invincibility_timer.start(config.invincibility_duration)

	if knockback_dir != Vector2.ZERO:
		velocity = knockback_dir * config.knockback_force

	if current_health <= 0:
		_die()
	else:
		state_machine.transition_to("hurt")

func heal(amount: int) -> void:
	current_health = mini(current_health + amount, max_health)
	health_changed.emit(current_health, max_health)

func spend_energy(amount: int) -> bool:
	if current_energy >= amount:
		current_energy -= amount
		energy_changed.emit(current_energy, max_energy)
		return true
	return false

func add_currency(amount: int) -> void:
	currency += amount
	currency_changed.emit(currency)

func _die() -> void:
	died.emit()
	state_machine.transition_to("dead")
	GameManager.on_player_death()

func update_facing(direction: float) -> void:
	if direction != 0.0:
		facing = 1 if direction > 0.0 else -1
		sprite.flip_h = facing < 0

func _on_coyote_timeout() -> void:
	can_coyote_jump = false

func _on_jump_buffer_timeout() -> void:
	jump_buffered = false

func _on_invincibility_timeout() -> void:
	is_invincible = false

func _on_hurtbox_area_entered(area: Area2D) -> void:
	if area.is_in_group("enemy_hitbox"):
		var damage: int = area.get_meta("damage", 1)
		var kb_dir: Vector2 = (global_position - area.global_position).normalized()
		take_damage(damage, kb_dir)
```

### 2. Player State Machine (PlayerStateMachine.gd)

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
			child.player = owner as Player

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
	var lower_name: String = state_name.to_lower()
	if not states.has(lower_name):
		push_error("PlayerStateMachine: State not found: " + state_name)
		return
	if current_state:
		current_state.exit()
	current_state = states[lower_name]
	current_state.enter()
```

### 3. Player States

#### Base State (PlayerState.gd)

```gdscript
extends Node
class_name PlayerState

var player: Player
var state_machine: PlayerStateMachine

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

#### Idle State (IdleState.gd)

```gdscript
extends PlayerState

func enter() -> void:
	player.animation_player.play("idle")

func physics_update(delta: float) -> void:
	player.apply_gravity(delta)
	player.apply_horizontal_movement(0.0, delta)
	player.move_and_slide()

	if not player.is_on_floor():
		state_machine.transition_to("fall")
	elif abs(player.get_input_direction()) > 0.1:
		state_machine.transition_to("run")

func handle_input(event: InputEvent) -> void:
	if event.is_action_pressed("jump"):
		state_machine.transition_to("jump")
	elif event.is_action_pressed("attack"):
		state_machine.transition_to("attack")
	elif event.is_action_pressed("dash") and player.can_perform_dash():
		state_machine.transition_to("dash")
```

#### Wall Slide State (WallSlideState.gd)

```gdscript
extends PlayerState

func enter() -> void:
	player.animation_player.play("wall_slide")
	player.velocity.y = 0.0

func physics_update(delta: float) -> void:
	player.velocity.y = min(
		player.velocity.y + player.config.gravity * 0.4 * delta,
		player.config.wall_slide_speed
	)
	player.move_and_slide()

	if player.is_on_floor():
		state_machine.transition_to("idle")
	elif not player.is_wall_touching:
		state_machine.transition_to("fall")

func handle_input(event: InputEvent) -> void:
	if event.is_action_pressed("jump") and player.can_wall_jump():
		state_machine.transition_to("wall_jump")
	elif event.is_action_pressed("dash") and player.can_perform_dash():
		state_machine.transition_to("dash")
```

#### Dash State (DashState.gd)

```gdscript
extends PlayerState

var dash_timer: float = 0.0

func enter() -> void:
	player.animation_player.play("dash")
	player.perform_dash()
	dash_timer = player.config.dash_duration
	player.is_invincible = true

func exit() -> void:
	player.is_invincible = false

func physics_update(delta: float) -> void:
	dash_timer -= delta
	player.move_and_slide()

	if dash_timer <= 0.0:
		if player.is_on_floor():
			state_machine.transition_to("idle")
		else:
			state_machine.transition_to("fall")
```

#### Attack State (AttackState.gd)

```gdscript
extends PlayerState

var attack_type: Enums.AttackType = Enums.AttackType.MELEE_SIDE
var attack_finished: bool = false

func enter() -> void:
	attack_finished = false
	_determine_attack_type()
	_perform_attack()

func _determine_attack_type() -> void:
	if Input.is_action_pressed("look_up"):
		attack_type = Enums.AttackType.MELEE_UP
	elif Input.is_action_pressed("look_down") and not player.is_on_floor():
		attack_type = Enums.AttackType.MELEE_DOWN
	else:
		attack_type = Enums.AttackType.MELEE_SIDE

func _perform_attack() -> void:
	match attack_type:
		Enums.AttackType.MELEE_SIDE:
			player.animation_player.play("attack_side")
		Enums.AttackType.MELEE_UP:
			player.animation_player.play("attack_up")
		Enums.AttackType.MELEE_DOWN:
			player.animation_player.play("attack_down")

	player.animation_player.animation_finished.connect(_on_attack_finished, CONNECT_ONE_SHOT)
	player.attack_performed.emit(attack_type)

func physics_update(delta: float) -> void:
	player.apply_gravity(delta)
	player.apply_horizontal_movement(player.get_input_direction() * 0.3, delta)
	player.move_and_slide()

	if attack_finished:
		if player.is_on_floor():
			state_machine.transition_to("idle")
		else:
			state_machine.transition_to("fall")

func _on_attack_finished(_anim_name: String) -> void:
	attack_finished = true
```

### 4. Ability Manager (AbilityManager.gd)

```gdscript
extends Node

signal ability_unlocked(ability: Enums.AbilityType)
signal ability_list_changed

var unlocked_abilities: Array[Enums.AbilityType] = []

func has_ability(ability: Enums.AbilityType) -> bool:
	return ability in unlocked_abilities

func unlock_ability(ability: Enums.AbilityType) -> void:
	if ability not in unlocked_abilities:
		unlocked_abilities.append(ability)
		ability_unlocked.emit(ability)
		ability_list_changed.emit()

func get_unlocked_abilities() -> Array[Enums.AbilityType]:
	return unlocked_abilities.duplicate()

func reset() -> void:
	unlocked_abilities.clear()
	ability_list_changed.emit()

func serialize() -> Array:
	var result: Array = []
	for ability in unlocked_abilities:
		result.append(ability)
	return result

func deserialize(data: Array) -> void:
	unlocked_abilities.clear()
	for ability_value in data:
		unlocked_abilities.append(ability_value as Enums.AbilityType)
	ability_list_changed.emit()
```

### 5. Room Transition System (TransitionManager.gd)

```gdscript
extends Node

signal transition_started(from_room: String, to_room: String)
signal transition_completed(room_id: String)

var current_room: Node2D = null
var current_room_id: String = ""
var is_transitioning: bool = false

@onready var transition_overlay: ColorRect = $TransitionOverlay

func transition_to_room(room_path: String, spawn_point: String = "default") -> void:
	if is_transitioning:
		return
	is_transitioning = true
	var from_room: String = current_room_id

	transition_started.emit(from_room, room_path)

	# Fade out
	var tween: Tween = create_tween()
	tween.tween_property(transition_overlay, "color:a", 1.0, 0.2)
	await tween.finished

	# Unload current room
	if current_room:
		current_room.queue_free()
		await current_room.tree_exited

	# Load new room
	var room_scene: PackedScene = load(room_path)
	current_room = room_scene.instantiate()
	get_tree().current_scene.add_child(current_room)
	current_room_id = room_path.get_file().get_basename()

	# Position player at spawn point
	var spawn: Marker2D = current_room.get_node_or_null("SpawnPoints/" + spawn_point)
	if spawn:
		var player: Player = _get_player()
		if player:
			player.global_position = spawn.global_position

	# Register room visit
	MapManager.visit_room(current_room_id)

	# Fade in
	var fade_in: Tween = create_tween()
	fade_in.tween_property(transition_overlay, "color:a", 0.0, 0.2)
	await fade_in.finished

	is_transitioning = false
	transition_completed.emit(current_room_id)

func _get_player() -> Player:
	var players: Array[Node] = get_tree().get_nodes_in_group("player")
	if players.size() > 0:
		return players[0] as Player
	return null
```

### 6. Room Transition Trigger (RoomTransition.gd)

```gdscript
extends Area2D
class_name RoomTransition

@export var target_room_path: String = ""
@export var spawn_point_name: String = "default"
@export var required_ability: Enums.AbilityType = -1

func _ready() -> void:
	body_entered.connect(_on_body_entered)

func _on_body_entered(body: Node2D) -> void:
	if body is Player:
		if required_ability >= 0 and not AbilityManager.has_ability(required_ability):
			return
		TransitionManager.transition_to_room(target_room_path, spawn_point_name)
```

### 7. Ability Gate (AbilityGate.gd)

```gdscript
extends StaticBody2D
class_name AbilityGate

@export var required_ability: Enums.AbilityType
@export var gate_type: String = "wall"  # "wall", "floor", "ceiling"
@export var destroy_animation: String = "destroy"

@onready var sprite: Sprite2D = $Sprite2D
@onready var collision_shape: CollisionShape2D = $CollisionShape2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var indicator: Sprite2D = $AbilityIndicator

var is_destroyed: bool = false

func _ready() -> void:
	_update_indicator()
	AbilityManager.ability_unlocked.connect(_on_ability_unlocked)

func _update_indicator() -> void:
	if indicator:
		indicator.visible = not AbilityManager.has_ability(required_ability)

func interact() -> void:
	if is_destroyed:
		return
	if not AbilityManager.has_ability(required_ability):
		return
	destroy()

func destroy() -> void:
	is_destroyed = true
	collision_shape.set_deferred("disabled", true)
	animation_player.play(destroy_animation)
	await animation_player.animation_finished
	queue_free()

func _on_ability_unlocked(_ability: Enums.AbilityType) -> void:
	_update_indicator()
```

### 8. Map Manager (MapManager.gd)

```gdscript
extends Node

signal room_visited(room_id: String)
signal room_revealed(room_id: String)
signal map_updated

var visited_rooms: Array[String] = []
var revealed_rooms: Array[String] = []

# Room adjacency data loaded from resource
var room_graph: Dictionary = {}  # room_id -> { connections: [], zone: String, position: Vector2i }

func visit_room(room_id: String) -> void:
	if room_id not in visited_rooms:
		visited_rooms.append(room_id)
		room_visited.emit(room_id)
		_reveal_adjacent_rooms(room_id)
		map_updated.emit()

func reveal_room(room_id: String) -> void:
	if room_id not in revealed_rooms and room_id not in visited_rooms:
		revealed_rooms.append(room_id)
		room_revealed.emit(room_id)
		map_updated.emit()

func is_room_visited(room_id: String) -> bool:
	return room_id in visited_rooms

func is_room_revealed(room_id: String) -> bool:
	return room_id in revealed_rooms or room_id in visited_rooms

func _reveal_adjacent_rooms(room_id: String) -> void:
	if room_graph.has(room_id):
		var room_data: Dictionary = room_graph[room_id]
		for connection in room_data.get("connections", []):
			reveal_room(connection)

func get_completion_percentage() -> float:
	var total_rooms: int = room_graph.size()
	if total_rooms == 0:
		return 0.0
	return float(visited_rooms.size()) / float(total_rooms) * 100.0

func serialize() -> Dictionary:
	return {
		"visited_rooms": visited_rooms.duplicate(),
		"revealed_rooms": revealed_rooms.duplicate(),
	}

func deserialize(data: Dictionary) -> void:
	visited_rooms = data.get("visited_rooms", [])
	revealed_rooms = data.get("revealed_rooms", [])
	map_updated.emit()
```

### 9. Boss Base Class (BossBase.gd)

```gdscript
extends CharacterBody2D
class_name BossBase

signal phase_changed(new_phase: int)
signal boss_defeated
signal health_changed(current: int, maximum: int)

@export var max_health: int = 500
@export var damage: int = 2
@export var phase_thresholds: Array[float] = [0.6, 0.3]  # HP % for phase transitions
@export var granted_ability: Enums.AbilityType = -1

var current_health: int
var current_phase: int = 0
var is_dead: bool = false
var is_transitioning_phase: bool = false

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var hitbox: Area2D = $Hitbox
@onready var hurtbox: Area2D = $Hurtbox
@onready var state_machine: Node = $StateMachine

func _ready() -> void:
	current_health = max_health
	hurtbox.area_entered.connect(_on_hurtbox_hit)
	add_to_group("boss")

func take_damage(amount: int) -> void:
	if is_dead or is_transitioning_phase:
		return
	current_health -= amount
	health_changed.emit(current_health, max_health)
	_flash_white()
	_check_phase_transition()

	if current_health <= 0:
		_defeat()

func _check_phase_transition() -> void:
	var health_percent: float = float(current_health) / float(max_health)
	if current_phase < phase_thresholds.size():
		if health_percent <= phase_thresholds[current_phase]:
			_transition_phase()

func _transition_phase() -> void:
	current_phase += 1
	is_transitioning_phase = true
	animation_player.play("phase_transition")
	phase_changed.emit(current_phase)
	await animation_player.animation_finished
	is_transitioning_phase = false

func _defeat() -> void:
	is_dead = true
	hitbox.set_deferred("monitoring", false)
	animation_player.play("death")
	boss_defeated.emit()

	if granted_ability >= 0:
		AbilityManager.unlock_ability(granted_ability)

	await animation_player.animation_finished
	queue_free()

func _flash_white() -> void:
	var tween: Tween = create_tween()
	tween.tween_property(sprite, "modulate", Color.WHITE * 2.0, 0.05)
	tween.tween_property(sprite, "modulate", Color.WHITE, 0.05)

func _on_hurtbox_hit(area: Area2D) -> void:
	if area.is_in_group("player_hitbox"):
		var dmg: int = area.get_meta("damage", 1)
		take_damage(dmg)
```

### 10. Camera System (GameCamera.gd)

```gdscript
extends Camera2D
class_name GameCamera

@export var follow_speed: float = 8.0
@export var look_ahead_distance: float = 40.0
@export var look_ahead_speed: float = 5.0

var target: Node2D
var room_bounds: Rect2 = Rect2()
var look_ahead_offset: Vector2 = Vector2.ZERO
var has_room_bounds: bool = false

func _ready() -> void:
	var players: Array[Node] = get_tree().get_nodes_in_group("player")
	if players.size() > 0:
		target = players[0]
	TransitionManager.transition_completed.connect(_on_room_loaded)

func _process(delta: float) -> void:
	if target == null:
		return

	var target_look_ahead: Vector2 = Vector2.ZERO
	if target is CharacterBody2D:
		target_look_ahead.x = sign(target.velocity.x) * look_ahead_distance
	look_ahead_offset = look_ahead_offset.lerp(target_look_ahead, look_ahead_speed * delta)

	var desired_position: Vector2 = target.global_position + look_ahead_offset

	if has_room_bounds:
		desired_position = _clamp_to_bounds(desired_position)

	global_position = global_position.lerp(desired_position, follow_speed * delta)

func set_room_bounds(bounds: Rect2) -> void:
	room_bounds = bounds
	has_room_bounds = true

func clear_room_bounds() -> void:
	has_room_bounds = false

func _clamp_to_bounds(pos: Vector2) -> Vector2:
	var viewport_size: Vector2 = get_viewport_rect().size / zoom
	var half_vp: Vector2 = viewport_size * 0.5
	pos.x = clampf(pos.x, room_bounds.position.x + half_vp.x, room_bounds.end.x - half_vp.x)
	pos.y = clampf(pos.y, room_bounds.position.y + half_vp.y, room_bounds.end.y - half_vp.y)
	return pos

func shake(intensity: float, duration: float) -> void:
	var tween: Tween = create_tween()
	var steps: int = int(duration / 0.04)
	for i in range(steps):
		var rand_offset: Vector2 = Vector2(
			randf_range(-intensity, intensity),
			randf_range(-intensity, intensity)
		)
		tween.tween_property(self, "offset", rand_offset, 0.02)
	tween.tween_property(self, "offset", Vector2.ZERO, 0.02)

func _on_room_loaded(_room_id: String) -> void:
	var room: Node2D = TransitionManager.current_room
	if room and room.has_node("CameraBounds"):
		var bounds_node: Node2D = room.get_node("CameraBounds")
		if bounds_node is CollisionShape2D:
			var shape: RectangleShape2D = bounds_node.shape as RectangleShape2D
			if shape:
				set_room_bounds(Rect2(
					bounds_node.global_position - shape.size * 0.5,
					shape.size
				))
```

### 11. Enemy Base (BaseEnemy.gd)

```gdscript
extends CharacterBody2D
class_name BaseEnemy

signal died
signal health_changed(current: int, maximum: int)

@export var max_health: int = 3
@export var damage: int = 1
@export var move_speed: float = 60.0
@export var gravity: float = 980.0
@export var currency_drop: int = 5

var current_health: int
var is_dead: bool = false
var facing_direction: int = 1

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var hitbox: Area2D = $Hitbox
@onready var hurtbox: Area2D = $Hurtbox

func _ready() -> void:
	current_health = max_health
	add_to_group("enemy")
	hitbox.set_meta("damage", damage)
	hitbox.add_to_group("enemy_hitbox")
	hurtbox.area_entered.connect(_on_hurtbox_hit)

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
	pass  # Override in subclasses

func take_damage(amount: int) -> void:
	current_health -= amount
	health_changed.emit(current_health, max_health)
	if current_health <= 0:
		die()
	else:
		_flash_hurt()

func die() -> void:
	is_dead = true
	hitbox.set_deferred("monitoring", false)
	_drop_currency()
	animation_player.play("death")
	died.emit()
	await animation_player.animation_finished
	queue_free()

func _drop_currency() -> void:
	if currency_drop > 0:
		GameManager.spawn_currency(global_position, currency_drop)

func _flash_hurt() -> void:
	var tween: Tween = create_tween()
	tween.tween_property(sprite, "modulate", Color.RED, 0.08)
	tween.tween_property(sprite, "modulate", Color.WHITE, 0.08)

func _on_hurtbox_hit(area: Area2D) -> void:
	if area.is_in_group("player_hitbox"):
		var dmg: int = area.get_meta("damage", 1)
		take_damage(dmg)
```

---

## Configuration System

### PlayerConfig Resource

```gdscript
extends Resource
class_name PlayerConfig

# Movement
@export var move_speed: float = 280.0
@export var acceleration: float = 2000.0
@export var friction: float = 2500.0
@export var air_control: float = 1200.0

# Jumping
@export var jump_force: float = 420.0
@export var gravity: float = 1100.0
@export var max_fall_speed: float = 600.0
@export var coyote_time: float = 0.1
@export var jump_buffer_time: float = 0.1

# Wall Mechanics
@export var wall_slide_speed: float = 80.0
@export var wall_jump_force: Vector2 = Vector2(320.0, 400.0)

# Dash
@export var dash_speed: float = 550.0
@export var dash_duration: float = 0.18
@export var dash_cooldown: float = 0.5

# Combat
@export var melee_damage: int = 1
@export var spell_damage: int = 2
@export var spell_cost: int = 1
@export var knockback_force: float = 250.0
@export var invincibility_duration: float = 1.2
```

---

## Signal Flow

### GameManager Signals

```gdscript
signal game_started
signal game_paused(is_paused: bool)
signal player_died
signal currency_collected(amount: int, total: int)
signal boss_defeated(boss_id: String)
signal game_completed(completion_percent: float)
```

### Player Signals

```gdscript
signal health_changed(current: int, maximum: int)
signal energy_changed(current: int, maximum: int)
signal currency_changed(amount: int)
signal died
signal ability_used(ability: Enums.AbilityType)
signal attack_performed(attack_type: Enums.AttackType)
```

### AbilityManager Signals

```gdscript
signal ability_unlocked(ability: Enums.AbilityType)
signal ability_list_changed
```

### MapManager Signals

```gdscript
signal room_visited(room_id: String)
signal room_revealed(room_id: String)
signal map_updated
```

### TransitionManager Signals

```gdscript
signal transition_started(from_room: String, to_room: String)
signal transition_completed(room_id: String)
```

---

## Scene Structures

### Player Scene (Player.tscn)

```
Player (CharacterBody2D) [groups: "player"]
+-- Sprite2D
+-- AnimationPlayer
+-- CollisionShape2D
+-- StateMachine (Node)
|   +-- Idle (IdleState)
|   +-- Run (RunState)
|   +-- Jump (JumpState)
|   +-- Fall (FallState)
|   +-- WallSlide (WallSlideState)
|   +-- WallJump (WallJumpState)
|   +-- Dash (DashState)
|   +-- Attack (AttackState)
|   +-- Hurt (HurtState)
|   +-- Dead (DeadState)
+-- Hitbox (Area2D) [groups: "player_hitbox"]
|   +-- CollisionShape2D
+-- Hurtbox (Area2D)
|   +-- CollisionShape2D
+-- WallDetectorRight (RayCast2D)
+-- WallDetectorLeft (RayCast2D)
+-- CoyoteTimer (Timer) [one_shot: true]
+-- JumpBufferTimer (Timer) [one_shot: true]
+-- InvincibilityTimer (Timer) [one_shot: true]
+-- DashCooldownTimer (Timer) [one_shot: true]
+-- AudioStreamPlayer2D
```

### Room Scene Structure

```
Room (Node2D)
+-- TileMapLayer (TileMapLayer)
+-- CameraBounds (CollisionShape2D) [RectangleShape2D]
+-- SpawnPoints (Node2D)
|   +-- default (Marker2D)
|   +-- from_left (Marker2D)
|   +-- from_right (Marker2D)
|   +-- from_above (Marker2D)
|   +-- from_below (Marker2D)
+-- Transitions (Node2D)
|   +-- RoomTransition (Area2D)
+-- Enemies (Node2D)
|   +-- PatrolEnemy
+-- Objects (Node2D)
|   +-- SavePoint
|   +-- Collectible
|   +-- Chest
+-- Gates (Node2D)
|   +-- AbilityGate
+-- Hazards (Node2D)
|   +-- Spikes (Area2D)
+-- Parallax (ParallaxBackground)
|   +-- ParallaxLayer
+-- CanvasLayer
    +-- HUD
```

### Boss Arena Scene

```
BossArena (Node2D)
+-- TileMapLayer
+-- BossEntity (BossBase)
|   +-- Sprite2D
|   +-- AnimationPlayer
|   +-- CollisionShape2D
|   +-- Hitbox (Area2D)
|   +-- Hurtbox (Area2D)
|   +-- StateMachine (Node)
|       +-- Idle (BossIdleState)
|       +-- Attack1 (BossAttackState)
|       +-- Attack2 (BossAttackState)
|       +-- PhaseTransition (BossPhaseTransition)
+-- ArenaBarriers (Node2D)
|   +-- LeftWall (StaticBody2D)
|   +-- RightWall (StaticBody2D)
+-- SpawnPoints (Node2D)
|   +-- player_spawn (Marker2D)
|   +-- boss_spawn (Marker2D)
+-- CameraBounds (CollisionShape2D)
+-- BossHealthBar (CanvasLayer)
```

---

## Game Flow State Machine

```
+------------------------------------------------------------------+
|                        TITLE STATE                                |
|  - Title screen, save select                                      |
+---------------------------+--------------------------------------+
                            | Load Save / New Game
                            v
+------------------------------------------------------------------+
|                       GAMEPLAY STATE                              |
|  - Exploration, combat, room transitions                          |
+----------+--------------------+-------------------+--------------+
           | Player Died        | Boss Defeated     | Pause
           v                    v                   v
+------------------+   +------------------+   +------------------+
|   DEATH STATE    |   | ABILITY ACQUIRE  |   |   PAUSE STATE    |
| - Death anim     |   | - Cutscene       |   | - Map/Equipment  |
| - Drop currency  |   | - Unlock ability |   | - Settings       |
+--------+---------+   +--------+---------+   +--------+---------+
         |                      |                      |
         v                      v                      v
+------------------+   +------------------+   Resume: GAMEPLAY
| Respawn at last  |   | Continue with    |
| save point       |   | new ability      |
+------------------+   +------------------+
```

---

## Performance Considerations

1. **Room Loading**: Load rooms asynchronously during transitions. Pre-load adjacent rooms.
2. **Enemy Culling**: Disable `_physics_process` for enemies more than 2 screens away.
3. **Tilemap Optimization**: Use single TileMapLayer where possible. Minimize collision polygons.
4. **Object Pooling**: Reuse projectiles, particles, and currency drops.
5. **Signal Cleanup**: Disconnect signals when nodes exit the tree.
6. **Shader Caching**: Pre-compile shaders during loading screens to prevent first-use stutters.

---

## Testing Checklist

### Movement
- [ ] Walk left/right is smooth and responsive
- [ ] Jump has variable height (hold vs. tap)
- [ ] Coyote time allows late jumps
- [ ] Jump buffering works on landing
- [ ] Wall slide activates when touching wall while falling
- [ ] Wall jump launches away from wall correctly
- [ ] Dash covers correct distance with i-frames
- [ ] Double jump works at any point during first jump

### Abilities and Gating
- [ ] Ability gates block passage without correct ability
- [ ] Ability gates open immediately after ability acquired
- [ ] Ability unlock cutscene plays correctly
- [ ] All abilities function as documented
- [ ] Ability combinations work (dash + wall jump chain)

### Combat
- [ ] Melee attacks deal correct damage with hit feedback
- [ ] Up and down attacks function in correct directions
- [ ] Enemy contact damage works with knockback
- [ ] Invincibility frames prevent rapid damage stacking
- [ ] Boss phase transitions trigger at correct HP thresholds

### World
- [ ] Room transitions are smooth with correct spawn points
- [ ] Map reveals visited rooms and adjacent rooms
- [ ] Save points save all game state correctly
- [ ] Fast travel stations work between discovered points
- [ ] Breakable walls respond to correct abilities

### Camera
- [ ] Camera follows player smoothly
- [ ] Camera respects room boundaries
- [ ] Camera shake triggers on impact events
- [ ] Camera transition during room change is clean

---

## Common Pitfalls

1. **Wall Jump Infinite**: Ensure wall jump has cooldown or pushback to prevent climbing single walls infinitely (unless intended)
2. **Dash Through Walls**: Use raycasting or continuous collision detection to prevent dashing through thin walls
3. **Softlock Prevention**: Every room must be exitable with the abilities required to enter it
4. **Save Corruption**: Validate save data on load; use backup save files
5. **Boss Re-Fight**: Track defeated bosses so they don't respawn after save/load
6. **Ability Gate Memory**: Track destroyed gates per save file so they stay open
7. **Camera Jitter**: Use `_process` (not `_physics_process`) for camera updates to avoid jitter

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides patterns and algorithms for building Metroidvania games in Godot 4.6 / 4.7. Adapt class names, file organization, and specific implementations to your project's needs.*
