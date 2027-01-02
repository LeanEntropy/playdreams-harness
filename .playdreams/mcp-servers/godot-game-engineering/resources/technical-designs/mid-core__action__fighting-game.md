# Fighting Game Technical Design (Godot 4.6 / 4.7)

## Overview

This document provides a complete technical specification for implementing a 2D fighting game in Godot 4.6 / 4.7. It covers:

- Frame-based game loop operating at locked 60 FPS
- Hit/hurtbox collision system with priority resolution
- Frame data driven attack system (startup, active, recovery)
- Combo system with chaining, cancelling, and damage scaling
- Input buffer and motion input recognition
- Character state machine with full move list support
- Meter and super move system
- Defensive mechanics (block, throw tech, reversal)
- Stage boundaries and corner mechanics
- Training mode with frame data display
- Replay system recording inputs per frame

---

## Architecture

### Design Principles

1. **Deterministic Simulation**: Every frame produces identical results given identical inputs
2. **Frame-Perfect Timing**: All game logic runs at fixed 60 FPS with integer frame counts
3. **Data-Driven Moves**: All attacks defined in resources with frame data tables
4. **Hitbox/Hurtbox Separation**: Distinct collision layers for attacks, bodies, and throws
5. **Input Buffer Architecture**: All inputs buffered and processed per-frame for consistency

### Recommended Directory Structure

```
fighting_game_project/
+-- config/
|   +-- game_config.tres           # Global settings (round timer, etc.)
|   +-- input_config.tres          # Input buffer and leniency settings
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd         # Match state, round management
|   |   +-- InputManager.gd        # Input reading and buffering
|   |   +-- FrameManager.gd        # Fixed timestep enforcement
|   |   +-- AudioManager.gd        # Sound management
|   +-- fighter/
|   |   +-- Fighter.gd             # Main fighter controller
|   |   +-- FighterStateMachine.gd # State machine
|   |   +-- FighterAnimator.gd     # Frame-based animation
|   |   +-- InputBuffer.gd         # Per-fighter input buffer
|   |   +-- MotionReader.gd        # Motion input recognition
|   |   +-- HitboxManager.gd       # Hitbox activation per frame
|   |   +-- states/
|   |   |   +-- FighterState.gd    # Base state
|   |   |   +-- StandState.gd
|   |   |   +-- CrouchState.gd
|   |   |   +-- WalkState.gd
|   |   |   +-- JumpState.gd
|   |   |   +-- AttackState.gd
|   |   |   +-- BlockState.gd
|   |   |   +-- HitstunState.gd
|   |   |   +-- BlockstunState.gd
|   |   |   +-- KnockdownState.gd
|   |   |   +-- ThrowState.gd
|   |   |   +-- SuperState.gd
|   +-- combat/
|   |   +-- HitResolver.gd         # Hit detection and resolution
|   |   +-- ComboTracker.gd        # Combo counting and scaling
|   |   +-- DamageCalculator.gd    # Damage with scaling
|   |   +-- ThrowSystem.gd         # Throw/tech logic
|   +-- stage/
|   |   +-- Stage.gd               # Stage controller
|   |   +-- StageBounds.gd         # Wall and floor boundaries
|   +-- ui/
|   |   +-- MatchHUD.gd            # Health bars, timer, meter
|   |   +-- CharacterSelect.gd     # Character selection screen
|   |   +-- TrainingHUD.gd         # Frame data overlay
|   |   +-- ComboCounter.gd        # Combo hit/damage display
|   |   +-- InputDisplay.gd        # Input visualization
|   +-- training/
|   |   +-- TrainingManager.gd     # Training mode controller
|   |   +-- DummyController.gd     # Training dummy AI
|   |   +-- FrameDataDisplay.gd    # Real-time frame data
|   +-- replay/
|   |   +-- ReplayRecorder.gd      # Record inputs per frame
|   |   +-- ReplayPlayer.gd        # Playback recorded inputs
|   +-- resources/
|       +-- FighterData.gd         # Character definition
|       +-- MoveData.gd            # Move frame data resource
|       +-- HitboxData.gd          # Hitbox shape/position data
+-- scenes/
|   +-- Main.tscn                  # Root scene
|   +-- Match.tscn                 # Match scene
|   +-- fighters/
|   |   +-- FighterBase.tscn       # Base fighter scene
|   |   +-- characters/
|   |       +-- Warrior.tscn
|   |       +-- Mage.tscn
|   +-- stages/
|   |   +-- TrainingStage.tscn
|   |   +-- TempleStage.tscn
|   +-- ui/
|       +-- MatchHUD.tscn
|       +-- CharacterSelect.tscn
|       +-- TrainingHUD.tscn
+-- data/
|   +-- characters/
|   |   +-- warrior/
|   |   |   +-- warrior_data.tres
|   |   |   +-- moves/
|   |   |       +-- standing_lp.tres
|   |   |       +-- standing_mp.tres
|   |   |       +-- standing_hp.tres
|   |   |       +-- crouching_lk.tres
|   |   |       +-- special_fireball.tres
|   |   |       +-- super_ultra.tres
|   |   +-- mage/
|   +-- stages/
|       +-- training_stage.tres
+-- assets/
    +-- sprites/
    +-- audio/
    +-- shaders/
```

### Autoload Order (project.godot)

```gdscript
FrameManager = "res://scripts/autoload/FrameManager.gd"      # First
InputManager = "res://scripts/autoload/InputManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
AudioManager = "res://scripts/autoload/AudioManager.gd"
```

---

## Data Structures

### Enums (scripts/Enums.gd)

```gdscript
class_name Enums

enum FighterState {
	STAND,
	CROUCH,
	WALK_FORWARD,
	WALK_BACK,
	JUMP_NEUTRAL,
	JUMP_FORWARD,
	JUMP_BACK,
	ATTACK,
	BLOCK_STAND,
	BLOCK_CROUCH,
	HITSTUN,
	BLOCKSTUN,
	KNOCKDOWN,
	WAKEUP,
	THROW,
	THROWN,
	SUPER,
	DASH_FORWARD,
	DASH_BACK,
	KO,
}

enum AttackHeight {
	HIGH,
	MID,
	LOW,
	OVERHEAD,
	UNBLOCKABLE,
}

enum AttackStrength {
	LIGHT,
	MEDIUM,
	HEAVY,
	SPECIAL,
	SUPER,
}

enum MotionInput {
	NONE,
	QCF,        # 236 (Quarter Circle Forward)
	QCB,        # 214 (Quarter Circle Back)
	DP,         # 623 (Dragon Punch)
	HCF,        # 41236 (Half Circle Forward)
	HCB,        # 63214 (Half Circle Back)
	CHARGE_BF,  # [4]6 (Charge Back-Forward)
	CHARGE_DU,  # [2]8 (Charge Down-Up)
	DOUBLE_QCF, # 236236
}

enum HitType {
	NORMAL,
	COUNTER_HIT,
	PUNISH,
}

enum BlockType {
	NONE,
	STANDING,
	CROUCHING,
}

enum Button {
	LP,  # Light Punch
	MP,  # Medium Punch
	HP,  # Heavy Punch
	LK,  # Light Kick
	MK,  # Medium Kick
	HK,  # Heavy Kick
}

enum Direction {
	NEUTRAL = 5,
	UP = 8,
	DOWN = 2,
	FORWARD = 6,
	BACK = 4,
	UP_FORWARD = 9,
	UP_BACK = 7,
	DOWN_FORWARD = 3,
	DOWN_BACK = 1,
}
```

### Frame Input Record

```gdscript
# Per-frame input snapshot
class_name FrameInput

var direction: Enums.Direction = Enums.Direction.NEUTRAL
var buttons_pressed: Array[Enums.Button] = []
var buttons_held: Array[Enums.Button] = []
var buttons_released: Array[Enums.Button] = []
var frame_number: int = 0
```

---

## Core Systems

### 1. Frame Manager (FrameManager.gd)

```gdscript
extends Node

signal frame_advanced(frame_number: int)

const TARGET_FPS: int = 60
const FRAME_DURATION: float = 1.0 / 60.0

var current_frame: int = 0
var is_frozen: bool = false
var freeze_frames: int = 0
var is_paused: bool = false

func _ready() -> void:
	Engine.max_fps = TARGET_FPS
	Engine.physics_ticks_per_second = TARGET_FPS

func _physics_process(_delta: float) -> void:
	if is_paused:
		return

	if freeze_frames > 0:
		freeze_frames -= 1
		return

	current_frame += 1
	frame_advanced.emit(current_frame)

func apply_hitstop(frames: int) -> void:
	freeze_frames = frames

func pause_game() -> void:
	is_paused = true

func unpause_game() -> void:
	is_paused = false

func reset_frame_count() -> void:
	current_frame = 0
```

### 2. Input Buffer (InputBuffer.gd)

```gdscript
extends Node
class_name InputBuffer

const BUFFER_SIZE: int = 10  # Frames of input history to keep for buffering
const MOTION_WINDOW: int = 15  # Frames to complete a motion input

var input_history: Array[FrameInput] = []
var player_index: int = 0
var facing_right: bool = true

func _init(p_index: int = 0) -> void:
	player_index = p_index

func record_frame(frame_number: int) -> FrameInput:
	var input: FrameInput = FrameInput.new()
	input.frame_number = frame_number
	input.direction = _read_direction()
	input.buttons_pressed = _read_buttons_pressed()
	input.buttons_held = _read_buttons_held()
	input.buttons_released = _read_buttons_released()

	input_history.append(input)
	if input_history.size() > 60:
		input_history.pop_front()

	return input

func has_buffered_button(button: Enums.Button, window: int = BUFFER_SIZE) -> bool:
	var start: int = maxi(0, input_history.size() - window)
	for i in range(start, input_history.size()):
		if button in input_history[i].buttons_pressed:
			return true
	return false

func check_motion(motion: Enums.MotionInput) -> bool:
	var sequence: Array[int] = _get_motion_sequence(motion)
	if sequence.is_empty():
		return false
	return _match_sequence(sequence, MOTION_WINDOW)

func _match_sequence(required: Array[int], window: int) -> bool:
	var start: int = maxi(0, input_history.size() - window)
	var match_index: int = 0

	for i in range(start, input_history.size()):
		var dir: int = _to_numpad(input_history[i].direction)
		if dir == required[match_index]:
			match_index += 1
			if match_index >= required.size():
				return true
	return false

func _get_motion_sequence(motion: Enums.MotionInput) -> Array[int]:
	match motion:
		Enums.MotionInput.QCF:
			return [2, 3, 6] if facing_right else [2, 1, 4]
		Enums.MotionInput.QCB:
			return [2, 1, 4] if facing_right else [2, 3, 6]
		Enums.MotionInput.DP:
			return [6, 2, 3] if facing_right else [4, 2, 1]
		Enums.MotionInput.HCF:
			return [4, 1, 2, 3, 6] if facing_right else [6, 3, 2, 1, 4]
		Enums.MotionInput.HCB:
			return [6, 3, 2, 1, 4] if facing_right else [4, 1, 2, 3, 6]
		Enums.MotionInput.DOUBLE_QCF:
			return [2, 3, 6, 2, 3, 6] if facing_right else [2, 1, 4, 2, 1, 4]
		_:
			return []

func _read_direction() -> Enums.Direction:
	var h: float = Input.get_axis("p%d_left" % player_index, "p%d_right" % player_index)
	var v: float = Input.get_axis("p%d_up" % player_index, "p%d_down" % player_index)

	# Convert to facing-relative direction
	if not facing_right:
		h = -h

	if h > 0.3 and v > 0.3:
		return Enums.Direction.DOWN_FORWARD
	elif h > 0.3 and v < -0.3:
		return Enums.Direction.UP_FORWARD
	elif h < -0.3 and v > 0.3:
		return Enums.Direction.DOWN_BACK
	elif h < -0.3 and v < -0.3:
		return Enums.Direction.UP_BACK
	elif h > 0.3:
		return Enums.Direction.FORWARD
	elif h < -0.3:
		return Enums.Direction.BACK
	elif v > 0.3:
		return Enums.Direction.DOWN
	elif v < -0.3:
		return Enums.Direction.UP
	else:
		return Enums.Direction.NEUTRAL

func _to_numpad(dir: Enums.Direction) -> int:
	return dir as int

func _read_buttons_pressed() -> Array[Enums.Button]:
	var pressed: Array[Enums.Button] = []
	var prefix: String = "p%d_" % player_index
	if Input.is_action_just_pressed(prefix + "lp"):
		pressed.append(Enums.Button.LP)
	if Input.is_action_just_pressed(prefix + "mp"):
		pressed.append(Enums.Button.MP)
	if Input.is_action_just_pressed(prefix + "hp"):
		pressed.append(Enums.Button.HP)
	if Input.is_action_just_pressed(prefix + "lk"):
		pressed.append(Enums.Button.LK)
	if Input.is_action_just_pressed(prefix + "mk"):
		pressed.append(Enums.Button.MK)
	if Input.is_action_just_pressed(prefix + "hk"):
		pressed.append(Enums.Button.HK)
	return pressed

func _read_buttons_held() -> Array[Enums.Button]:
	var held: Array[Enums.Button] = []
	var prefix: String = "p%d_" % player_index
	if Input.is_action_pressed(prefix + "lp"):
		held.append(Enums.Button.LP)
	if Input.is_action_pressed(prefix + "mp"):
		held.append(Enums.Button.MP)
	if Input.is_action_pressed(prefix + "hp"):
		held.append(Enums.Button.HP)
	if Input.is_action_pressed(prefix + "lk"):
		held.append(Enums.Button.LK)
	if Input.is_action_pressed(prefix + "mk"):
		held.append(Enums.Button.MK)
	if Input.is_action_pressed(prefix + "hk"):
		held.append(Enums.Button.HK)
	return held

func _read_buttons_released() -> Array[Enums.Button]:
	var released: Array[Enums.Button] = []
	var prefix: String = "p%d_" % player_index
	if Input.is_action_just_released(prefix + "lp"):
		released.append(Enums.Button.LP)
	if Input.is_action_just_released(prefix + "mp"):
		released.append(Enums.Button.MP)
	if Input.is_action_just_released(prefix + "hp"):
		released.append(Enums.Button.HP)
	if Input.is_action_just_released(prefix + "lk"):
		released.append(Enums.Button.LK)
	if Input.is_action_just_released(prefix + "mk"):
		released.append(Enums.Button.MK)
	if Input.is_action_just_released(prefix + "hk"):
		released.append(Enums.Button.HK)
	return released
```

### 3. Move Data Resource (MoveData.gd)

```gdscript
extends Resource
class_name MoveData

@export var move_name: String = ""
@export var move_id: String = ""

# Input requirements
@export var button: Enums.Button = Enums.Button.LP
@export var motion: Enums.MotionInput = Enums.MotionInput.NONE
@export var requires_crouch: bool = false
@export var requires_air: bool = false
@export var strength: Enums.AttackStrength = Enums.AttackStrength.LIGHT

# Frame data
@export var startup_frames: int = 5
@export var active_frames: int = 3
@export var recovery_frames: int = 10
@export var hitstun_frames: int = 12
@export var blockstun_frames: int = 8
@export var hitstop_frames: int = 4

# Properties
@export var damage: int = 30
@export var chip_damage: int = 0
@export var attack_height: Enums.AttackHeight = Enums.AttackHeight.MID
@export var knockback: Vector2 = Vector2(100.0, 0.0)
@export var air_knockback: Vector2 = Vector2(80.0, -200.0)
@export var causes_knockdown: bool = false
@export var launches: bool = false
@export var launch_velocity: Vector2 = Vector2(50.0, -400.0)

# Meter
@export var meter_gain_on_hit: int = 10
@export var meter_gain_on_block: int = 5
@export var meter_cost: int = 0  # For EX/Super moves

# Cancel properties
@export var cancelable_into_special: bool = true
@export var cancelable_into_super: bool = true
@export var cancelable_into_normal: bool = false
@export var chain_targets: Array[String] = []  # Move IDs this can chain into

# Invincibility
@export var invincible_frames_start: int = -1  # -1 = no invincibility
@export var invincible_frames_end: int = -1
@export var strike_invincible: bool = false
@export var throw_invincible: bool = false
@export var projectile_invincible: bool = false

# Hitbox data
@export var hitbox_frames: Array[Dictionary] = []
# Each entry: { "frame": int, "offset": Vector2, "size": Vector2, "active": bool }

# Animation
@export var animation_name: String = ""

# Sound
@export var hit_sound: AudioStream
@export var whiff_sound: AudioStream

func get_total_frames() -> int:
	return startup_frames + active_frames + recovery_frames

func get_advantage_on_hit() -> int:
	return hitstun_frames - (active_frames + recovery_frames - 1)

func get_advantage_on_block() -> int:
	return blockstun_frames - (active_frames + recovery_frames - 1)

func is_safe_on_block() -> bool:
	return get_advantage_on_block() >= -4  # Minus 4 or better is generally safe

func is_punishable() -> bool:
	return get_advantage_on_block() <= -5
```

### 4. Fighter Controller (Fighter.gd)

```gdscript
extends CharacterBody2D
class_name Fighter

signal health_changed(current: int, maximum: int)
signal meter_changed(current: int, maximum: int)
signal state_changed(new_state: Enums.FighterState)
signal hit_landed(move: MoveData, hit_type: Enums.HitType)
signal got_hit(move: MoveData, hit_type: Enums.HitType)
signal combo_updated(hits: int, damage: int)
signal round_lost

@export var fighter_data: FighterData
@export var player_index: int = 0

# References
@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var state_machine: FighterStateMachine = $StateMachine
@onready var hitbox_manager: HitboxManager = $HitboxManager
@onready var pushbox: CollisionShape2D = $PushBox
@onready var hurtbox_stand: CollisionShape2D = $HurtboxStand
@onready var hurtbox_crouch: CollisionShape2D = $HurtboxCrouch

# Systems
var input_buffer: InputBuffer
var combo_tracker: ComboTracker

# State
var facing_right: bool = true
var max_health: int = 1000
var current_health: int = 1000
var max_meter: int = 100
var current_meter: int = 0
var is_grounded: bool = true
var is_invincible: bool = false
var current_move: MoveData = null
var current_move_frame: int = 0
var hitstun_remaining: int = 0
var blockstun_remaining: int = 0
var opponent: Fighter = null

# Position tracking
var stage_left_bound: float = -400.0
var stage_right_bound: float = 400.0

func _ready() -> void:
	input_buffer = InputBuffer.new(player_index)
	combo_tracker = ComboTracker.new()
	add_child(input_buffer)
	add_child(combo_tracker)
	current_health = max_health
	add_to_group("fighter")
	FrameManager.frame_advanced.connect(_on_frame_advanced)

func _on_frame_advanced(frame_number: int) -> void:
	# Record input
	input_buffer.facing_right = facing_right
	var frame_input: FrameInput = input_buffer.record_frame(frame_number)

	# Update facing (always face opponent)
	if opponent and not _is_in_attack_state():
		facing_right = global_position.x < opponent.global_position.x
		sprite.flip_h = not facing_right

	# Update move frame counter
	if current_move:
		current_move_frame += 1
		_update_hitboxes()
		_check_move_end()

	# Update stun counters
	if hitstun_remaining > 0:
		hitstun_remaining -= 1
	if blockstun_remaining > 0:
		blockstun_remaining -= 1

	# Enforce stage bounds
	_clamp_to_stage()

	# Move
	move_and_slide()

func set_opponent(opp: Fighter) -> void:
	opponent = opp

func start_move(move: MoveData) -> void:
	current_move = move
	current_move_frame = 0
	animation_player.play(move.animation_name)
	hitbox_manager.clear_hitboxes()

	if move.meter_cost > 0:
		current_meter -= move.meter_cost
		meter_changed.emit(current_meter, max_meter)

func take_hit(move: MoveData, hit_type: Enums.HitType) -> void:
	if is_invincible:
		return

	var final_damage: int = move.damage
	if hit_type == Enums.HitType.COUNTER_HIT:
		final_damage = int(final_damage * 1.2)

	# Apply combo scaling from attacker
	if opponent:
		final_damage = opponent.combo_tracker.scale_damage(final_damage)

	current_health = maxi(0, current_health - final_damage)
	health_changed.emit(current_health, max_health)
	got_hit.emit(move, hit_type)

	# Apply hitstun
	hitstun_remaining = move.hitstun_frames

	# Apply knockback
	var kb: Vector2 = move.knockback if is_grounded else move.air_knockback
	if not facing_right:
		kb.x = -kb.x
	velocity = kb

	# Check launch
	if move.launches:
		var launch_vel: Vector2 = move.launch_velocity
		if not facing_right:
			launch_vel.x = -launch_vel.x
		velocity = launch_vel

	# Check KO
	if current_health <= 0:
		state_machine.transition_to("ko")
		round_lost.emit()

func take_block(move: MoveData) -> void:
	blockstun_remaining = move.blockstun_frames

	# Chip damage
	if move.chip_damage > 0:
		current_health = maxi(1, current_health - move.chip_damage)  # Chip cannot kill (usually)
		health_changed.emit(current_health, max_health)

	# Pushback on block
	var pushback: Vector2 = move.knockback * 0.5
	if not facing_right:
		pushback.x = -pushback.x
	velocity = pushback

func add_meter(amount: int) -> void:
	current_meter = mini(current_meter + amount, max_meter)
	meter_changed.emit(current_meter, max_meter)

func can_cancel_into(target_move: MoveData) -> bool:
	if current_move == null:
		return true
	if current_move_frame < current_move.startup_frames + current_move.active_frames:
		# Still in active frames, check cancel window
		if target_move.strength == Enums.AttackStrength.SPECIAL and current_move.cancelable_into_special:
			return true
		if target_move.strength == Enums.AttackStrength.SUPER and current_move.cancelable_into_super:
			return true
		if target_move.move_id in current_move.chain_targets:
			return true
	return false

func is_blocking() -> bool:
	var dir: Enums.Direction = input_buffer.input_history.back().direction if input_buffer.input_history.size() > 0 else Enums.Direction.NEUTRAL
	return dir == Enums.Direction.BACK or dir == Enums.Direction.DOWN_BACK

func get_block_type() -> Enums.BlockType:
	if not is_blocking():
		return Enums.BlockType.NONE
	var dir: Enums.Direction = input_buffer.input_history.back().direction
	if dir == Enums.Direction.DOWN_BACK:
		return Enums.BlockType.CROUCHING
	return Enums.BlockType.STANDING

func _update_hitboxes() -> void:
	if current_move == null:
		return
	hitbox_manager.update_frame(current_move, current_move_frame, facing_right)

func _check_move_end() -> void:
	if current_move and current_move_frame >= current_move.get_total_frames():
		current_move = null
		current_move_frame = 0
		hitbox_manager.clear_hitboxes()

func _is_in_attack_state() -> bool:
	return current_move != null

func _clamp_to_stage() -> void:
	global_position.x = clampf(global_position.x, stage_left_bound, stage_right_bound)

	# Push opponent if overlapping
	if opponent:
		var overlap: float = 40.0  # Minimum distance between fighters
		var dist: float = abs(global_position.x - opponent.global_position.x)
		if dist < overlap:
			var push_dir: float = sign(global_position.x - opponent.global_position.x)
			if push_dir == 0.0:
				push_dir = 1.0 if facing_right else -1.0
			global_position.x += push_dir * (overlap - dist) * 0.5
			opponent.global_position.x -= push_dir * (overlap - dist) * 0.5
```

### 5. Fighter State Machine (FighterStateMachine.gd)

```gdscript
extends Node
class_name FighterStateMachine

@export var initial_state: FighterState

var current_state: FighterState
var states: Dictionary = {}
var fighter: Fighter

func _ready() -> void:
	fighter = owner as Fighter
	for child in get_children():
		if child is FighterState:
			states[child.name.to_lower()] = child
			child.state_machine = self
			child.fighter = fighter

	if initial_state:
		current_state = initial_state
		current_state.enter()

func on_frame() -> void:
	if current_state:
		current_state.frame_update()

func transition_to(state_name: String) -> void:
	var lower_name: String = state_name.to_lower()
	if not states.has(lower_name):
		push_error("FighterStateMachine: State not found: " + state_name)
		return
	if current_state:
		current_state.exit()
	current_state = states[lower_name]
	current_state.enter()
	fighter.state_changed.emit(current_state.state_type)
```

### 6. Fighter States

#### Base State (FighterState.gd)

```gdscript
extends Node
class_name FighterState

var fighter: Fighter
var state_machine: FighterStateMachine
var state_type: Enums.FighterState = Enums.FighterState.STAND

func enter() -> void:
	pass

func exit() -> void:
	pass

func frame_update() -> void:
	pass
```

#### Stand State (StandState.gd)

```gdscript
extends FighterState

func _ready() -> void:
	state_type = Enums.FighterState.STAND

func enter() -> void:
	fighter.animation_player.play("idle")
	fighter.velocity = Vector2.ZERO

func frame_update() -> void:
	if fighter.input_buffer.input_history.is_empty():
		return

	var current_input: FrameInput = fighter.input_buffer.input_history.back()

	# Check for attacks
	_check_attack_inputs()

	# Check for movement
	match current_input.direction:
		Enums.Direction.FORWARD:
			state_machine.transition_to("walk_forward")
		Enums.Direction.BACK:
			state_machine.transition_to("walk_back")
		Enums.Direction.DOWN, Enums.Direction.DOWN_BACK, Enums.Direction.DOWN_FORWARD:
			state_machine.transition_to("crouch")
		Enums.Direction.UP, Enums.Direction.UP_FORWARD, Enums.Direction.UP_BACK:
			state_machine.transition_to("jump")

func _check_attack_inputs() -> void:
	# Check super moves first (highest priority)
	if fighter.current_meter >= 50:
		for move in fighter.fighter_data.super_moves:
			if fighter.input_buffer.check_motion(move.motion):
				if fighter.input_buffer.has_buffered_button(move.button):
					fighter.start_move(move)
					state_machine.transition_to("attack")
					return

	# Check special moves
	for move in fighter.fighter_data.special_moves:
		if fighter.input_buffer.check_motion(move.motion):
			if fighter.input_buffer.has_buffered_button(move.button):
				if move.meter_cost <= fighter.current_meter:
					fighter.start_move(move)
					state_machine.transition_to("attack")
					return

	# Check normal attacks
	var current_input: FrameInput = fighter.input_buffer.input_history.back()
	for button in current_input.buttons_pressed:
		var move: MoveData = fighter.fighter_data.get_standing_normal(button)
		if move:
			fighter.start_move(move)
			state_machine.transition_to("attack")
			return
```

#### Attack State (AttackState.gd)

```gdscript
extends FighterState

func _ready() -> void:
	state_type = Enums.FighterState.ATTACK

func enter() -> void:
	pass  # Move already started by the state that transitioned here

func frame_update() -> void:
	if fighter.current_move == null:
		# Move finished
		if fighter.is_grounded:
			state_machine.transition_to("stand")
		else:
			state_machine.transition_to("jump")
		return

	# Check for cancels
	if _can_cancel():
		_check_cancel_inputs()

func _can_cancel() -> bool:
	if fighter.current_move == null:
		return false
	# Can only cancel during active frames or shortly after
	var frame: int = fighter.current_move_frame
	var startup: int = fighter.current_move.startup_frames
	var active: int = fighter.current_move.active_frames
	return frame >= startup and frame <= startup + active + 2

func _check_cancel_inputs() -> void:
	# Check super cancel
	if fighter.current_move.cancelable_into_super and fighter.current_meter >= 50:
		for move in fighter.fighter_data.super_moves:
			if fighter.input_buffer.check_motion(move.motion):
				if fighter.input_buffer.has_buffered_button(move.button):
					fighter.start_move(move)
					return

	# Check special cancel
	if fighter.current_move.cancelable_into_special:
		for move in fighter.fighter_data.special_moves:
			if fighter.input_buffer.check_motion(move.motion):
				if fighter.input_buffer.has_buffered_button(move.button):
					if move.meter_cost <= fighter.current_meter:
						fighter.start_move(move)
						return

	# Check chain cancel (target combos)
	for target_id in fighter.current_move.chain_targets:
		var target_move: MoveData = fighter.fighter_data.get_move_by_id(target_id)
		if target_move:
			if fighter.input_buffer.has_buffered_button(target_move.button):
				fighter.start_move(target_move)
				return
```

#### Block State (BlockState.gd)

```gdscript
extends FighterState

var is_crouching: bool = false

func _ready() -> void:
	state_type = Enums.FighterState.BLOCK_STAND

func enter() -> void:
	_update_block_animation()

func frame_update() -> void:
	if fighter.blockstun_remaining > 0:
		# In blockstun, cannot act
		return

	# Check if still holding block
	if not fighter.is_blocking():
		if is_crouching:
			state_machine.transition_to("crouch")
		else:
			state_machine.transition_to("stand")
		return

	_update_block_animation()

func _update_block_animation() -> void:
	var block_type: Enums.BlockType = fighter.get_block_type()
	if block_type == Enums.BlockType.CROUCHING:
		is_crouching = true
		fighter.animation_player.play("block_crouch")
		state_type = Enums.FighterState.BLOCK_CROUCH
	else:
		is_crouching = false
		fighter.animation_player.play("block_stand")
		state_type = Enums.FighterState.BLOCK_STAND
```

### 7. Hit Resolver (HitResolver.gd)

```gdscript
extends Node
class_name HitResolver

var fighter_1: Fighter
var fighter_2: Fighter

func _ready() -> void:
	FrameManager.frame_advanced.connect(_on_frame)

func setup(f1: Fighter, f2: Fighter) -> void:
	fighter_1 = f1
	fighter_2 = f2

func _on_frame(_frame: int) -> void:
	_check_hits(fighter_1, fighter_2)
	_check_hits(fighter_2, fighter_1)

func _check_hits(attacker: Fighter, defender: Fighter) -> void:
	if attacker.current_move == null:
		return

	var move: MoveData = attacker.current_move
	var frame: int = attacker.current_move_frame

	# Check if in active frames
	if frame < move.startup_frames or frame >= move.startup_frames + move.active_frames:
		return

	# Check hitbox vs hurtbox overlap
	if not attacker.hitbox_manager.is_overlapping_hurtbox(defender):
		return

	# Determine if blocked
	var block_type: Enums.BlockType = defender.get_block_type()
	var is_blocked: bool = _can_block(move, block_type)

	if is_blocked:
		_resolve_block(attacker, defender, move)
	else:
		var hit_type: Enums.HitType = _determine_hit_type(attacker, defender)
		_resolve_hit(attacker, defender, move, hit_type)

	# Apply hitstop to both
	FrameManager.apply_hitstop(move.hitstop_frames)

func _can_block(move: MoveData, block_type: Enums.BlockType) -> bool:
	if block_type == Enums.BlockType.NONE:
		return false
	if move.attack_height == Enums.AttackHeight.UNBLOCKABLE:
		return false
	if move.attack_height == Enums.AttackHeight.LOW and block_type == Enums.BlockType.STANDING:
		return false
	if move.attack_height == Enums.AttackHeight.OVERHEAD and block_type == Enums.BlockType.CROUCHING:
		return false
	return true

func _determine_hit_type(attacker: Fighter, defender: Fighter) -> Enums.HitType:
	# Counter hit: defender was in startup of their own attack
	if defender.current_move and defender.current_move_frame < defender.current_move.startup_frames:
		return Enums.HitType.COUNTER_HIT
	# Punish: attacker hit during defender's recovery
	if defender.current_move and defender.current_move_frame > defender.current_move.startup_frames + defender.current_move.active_frames:
		return Enums.HitType.PUNISH
	return Enums.HitType.NORMAL

func _resolve_hit(attacker: Fighter, defender: Fighter, move: MoveData, hit_type: Enums.HitType) -> void:
	defender.take_hit(move, hit_type)
	attacker.add_meter(move.meter_gain_on_hit)
	defender.add_meter(int(move.meter_gain_on_hit * 0.5))  # Defender builds meter on getting hit
	attacker.hit_landed.emit(move, hit_type)

	# Update combo tracker
	attacker.combo_tracker.add_hit(move, hit_type)
	attacker.combo_updated.emit(attacker.combo_tracker.hit_count, attacker.combo_tracker.total_damage)

	# Transition defender to hitstun state
	if move.causes_knockdown:
		defender.state_machine.transition_to("knockdown")
	else:
		defender.state_machine.transition_to("hitstun")

func _resolve_block(attacker: Fighter, defender: Fighter, move: MoveData) -> void:
	defender.take_block(move)
	attacker.add_meter(move.meter_gain_on_block)
	defender.add_meter(int(move.meter_gain_on_block * 0.5))

	# Reset combo tracker on block
	attacker.combo_tracker.reset()

	# Transition defender to blockstun
	defender.state_machine.transition_to("block")
```

### 8. Combo Tracker (ComboTracker.gd)

```gdscript
extends Node
class_name ComboTracker

signal combo_started
signal combo_ended(hits: int, total_damage: int)
signal combo_dropped

var hit_count: int = 0
var total_damage: int = 0
var is_in_combo: bool = false
var last_hit_frame: int = 0
var combo_timeout: int = 30  # Frames before combo drops

# Damage scaling table
var scaling_table: Array[float] = [
	1.0,    # Hit 1
	1.0,    # Hit 2
	0.95,   # Hit 3
	0.90,   # Hit 4
	0.85,   # Hit 5
	0.80,   # Hit 6
	0.75,   # Hit 7
	0.70,   # Hit 8+
]

func _ready() -> void:
	FrameManager.frame_advanced.connect(_on_frame)

func add_hit(move: MoveData, _hit_type: Enums.HitType) -> void:
	if not is_in_combo:
		is_in_combo = true
		combo_started.emit()

	hit_count += 1
	var scaled_damage: int = scale_damage(move.damage)
	total_damage += scaled_damage
	last_hit_frame = FrameManager.current_frame

func scale_damage(base_damage: int) -> int:
	var scale_index: int = mini(hit_count, scaling_table.size() - 1)
	return int(base_damage * scaling_table[scale_index])

func reset() -> void:
	if is_in_combo and hit_count > 1:
		combo_ended.emit(hit_count, total_damage)
	hit_count = 0
	total_damage = 0
	is_in_combo = false

func _on_frame(_frame_number: int) -> void:
	if is_in_combo:
		var frames_since_hit: int = FrameManager.current_frame - last_hit_frame
		if frames_since_hit > combo_timeout:
			if hit_count > 1:
				combo_ended.emit(hit_count, total_damage)
			else:
				combo_dropped.emit()
			reset()
```

### 9. Game Manager - Match Logic (GameManager.gd)

```gdscript
extends Node

signal round_started(round_number: int)
signal round_ended(winner: int, round_number: int)
signal match_ended(winner: int)
signal timer_updated(seconds: int)

var fighter_1: Fighter
var fighter_2: Fighter
var hit_resolver: HitResolver

var round_number: int = 0
var rounds_to_win: int = 2
var p1_round_wins: int = 0
var p2_round_wins: int = 0
var round_timer: int = 99  # Seconds
var round_timer_frames: int = 0
var is_round_active: bool = false

func setup_match(f1: Fighter, f2: Fighter) -> void:
	fighter_1 = f1
	fighter_2 = f2
	f1.set_opponent(f2)
	f2.set_opponent(f1)
	f1.player_index = 0
	f2.player_index = 1

	hit_resolver = HitResolver.new()
	add_child(hit_resolver)
	hit_resolver.setup(f1, f2)

	f1.round_lost.connect(_on_p1_lost)
	f2.round_lost.connect(_on_p2_lost)

	p1_round_wins = 0
	p2_round_wins = 0
	round_number = 0

func start_round() -> void:
	round_number += 1
	round_timer = 99
	round_timer_frames = 0
	is_round_active = true

	_reset_fighters()
	round_started.emit(round_number)
	FrameManager.frame_advanced.connect(_on_frame)

func _on_frame(_frame_number: int) -> void:
	if not is_round_active:
		return

	# Update timer
	round_timer_frames += 1
	if round_timer_frames >= 60:
		round_timer_frames = 0
		round_timer -= 1
		timer_updated.emit(round_timer)

		if round_timer <= 0:
			_time_out()

func _on_p1_lost() -> void:
	p2_round_wins += 1
	_end_round(2)

func _on_p2_lost() -> void:
	p1_round_wins += 1
	_end_round(1)

func _time_out() -> void:
	# Higher health wins
	if fighter_1.current_health > fighter_2.current_health:
		p1_round_wins += 1
		_end_round(1)
	elif fighter_2.current_health > fighter_1.current_health:
		p2_round_wins += 1
		_end_round(2)
	else:
		# Draw - both lose a round? Or double KO. Design decision.
		_end_round(0)

func _end_round(winner: int) -> void:
	is_round_active = false
	FrameManager.frame_advanced.disconnect(_on_frame)
	round_ended.emit(winner, round_number)

	if p1_round_wins >= rounds_to_win:
		match_ended.emit(1)
	elif p2_round_wins >= rounds_to_win:
		match_ended.emit(2)
	else:
		# Next round after delay
		await get_tree().create_timer(2.0).timeout
		start_round()

func _reset_fighters() -> void:
	fighter_1.current_health = fighter_1.max_health
	fighter_2.current_health = fighter_2.max_health
	fighter_1.health_changed.emit(fighter_1.current_health, fighter_1.max_health)
	fighter_2.health_changed.emit(fighter_2.current_health, fighter_2.max_health)
	fighter_1.global_position = Vector2(-150.0, 0.0)
	fighter_2.global_position = Vector2(150.0, 0.0)
	fighter_1.facing_right = true
	fighter_2.facing_right = false
	fighter_1.state_machine.transition_to("stand")
	fighter_2.state_machine.transition_to("stand")
	fighter_1.combo_tracker.reset()
	fighter_2.combo_tracker.reset()
```

### 10. Hitbox Manager (HitboxManager.gd)

```gdscript
extends Node2D
class_name HitboxManager

var active_hitbox: Area2D = null
var has_hit_this_move: bool = false

@onready var hitbox_shape: CollisionShape2D

func _ready() -> void:
	active_hitbox = Area2D.new()
	active_hitbox.collision_layer = 0
	active_hitbox.collision_mask = 4  # Hurtbox layer
	active_hitbox.monitoring = false
	active_hitbox.add_to_group("fighter_hitbox")
	hitbox_shape = CollisionShape2D.new()
	hitbox_shape.shape = RectangleShape2D.new()
	hitbox_shape.disabled = true
	active_hitbox.add_child(hitbox_shape)
	add_child(active_hitbox)

func update_frame(move: MoveData, frame: int, facing_right: bool) -> void:
	# Determine if hitbox should be active this frame
	var is_active_frame: bool = frame >= move.startup_frames and frame < move.startup_frames + move.active_frames

	if is_active_frame and not has_hit_this_move:
		# Find hitbox data for this frame
		var hb_data: Dictionary = _get_hitbox_for_frame(move, frame)
		if not hb_data.is_empty():
			var offset: Vector2 = hb_data.get("offset", Vector2.ZERO)
			var size: Vector2 = hb_data.get("size", Vector2(30.0, 30.0))
			if not facing_right:
				offset.x = -offset.x
			hitbox_shape.position = offset
			(hitbox_shape.shape as RectangleShape2D).size = size
			hitbox_shape.disabled = false
			active_hitbox.monitoring = true
			active_hitbox.set_meta("damage", move.damage)
			active_hitbox.set_meta("move_data", move)
	else:
		hitbox_shape.disabled = true
		active_hitbox.monitoring = false

func is_overlapping_hurtbox(defender: Fighter) -> bool:
	if not active_hitbox.monitoring:
		return false
	var overlapping: Array[Area2D] = active_hitbox.get_overlapping_areas()
	for area in overlapping:
		if area.get_parent() == defender:
			has_hit_this_move = true
			return true
	return false

func clear_hitboxes() -> void:
	hitbox_shape.disabled = true
	active_hitbox.monitoring = false
	has_hit_this_move = false

func _get_hitbox_for_frame(move: MoveData, frame: int) -> Dictionary:
	for hb in move.hitbox_frames:
		if hb.get("frame", -1) == frame:
			return hb
	# Default hitbox if no frame-specific data
	if not move.hitbox_frames.is_empty():
		return move.hitbox_frames[0]
	return {"offset": Vector2(40.0, 0.0), "size": Vector2(30.0, 40.0)}
```

### 11. Replay System (ReplayRecorder.gd)

```gdscript
extends Node
class_name ReplayRecorder

var is_recording: bool = false
var recorded_inputs: Dictionary = {
	"p1": [],  # Array of FrameInput per frame
	"p2": [],
	"seed": 0,
	"character_1": "",
	"character_2": "",
	"stage": "",
}

func start_recording(char_1: String, char_2: String, stage: String) -> void:
	recorded_inputs["p1"].clear()
	recorded_inputs["p2"].clear()
	recorded_inputs["character_1"] = char_1
	recorded_inputs["character_2"] = char_2
	recorded_inputs["stage"] = stage
	is_recording = true

func record_frame(p1_input: FrameInput, p2_input: FrameInput) -> void:
	if not is_recording:
		return
	recorded_inputs["p1"].append(_serialize_input(p1_input))
	recorded_inputs["p2"].append(_serialize_input(p2_input))

func stop_recording() -> void:
	is_recording = false

func save_replay(path: String) -> void:
	var file: FileAccess = FileAccess.open(path, FileAccess.WRITE)
	if file:
		file.store_string(JSON.stringify(recorded_inputs))
		file.close()

func load_replay(path: String) -> bool:
	if not FileAccess.file_exists(path):
		return false
	var file: FileAccess = FileAccess.open(path, FileAccess.READ)
	if not file:
		return false
	var json: JSON = JSON.new()
	if json.parse(file.get_as_text()) == OK:
		recorded_inputs = json.data
		return true
	return false

func get_input_at_frame(player: int, frame: int) -> Dictionary:
	var key: String = "p1" if player == 0 else "p2"
	if frame < recorded_inputs[key].size():
		return recorded_inputs[key][frame]
	return {}

func _serialize_input(input: FrameInput) -> Dictionary:
	return {
		"dir": input.direction,
		"pressed": input.buttons_pressed,
		"held": input.buttons_held,
		"released": input.buttons_released,
	}
```

---

## Configuration System

### FighterData Resource

```gdscript
extends Resource
class_name FighterData

@export var character_name: String = ""
@export var character_id: String = ""
@export var health: int = 1000
@export var walk_speed: float = 150.0
@export var back_walk_speed: float = 120.0
@export var jump_velocity: Vector2 = Vector2(0.0, -500.0)
@export var forward_jump_velocity: Vector2 = Vector2(150.0, -500.0)
@export var back_jump_velocity: Vector2 = Vector2(-120.0, -500.0)
@export var gravity: float = 1200.0
@export var dash_speed: float = 350.0
@export var dash_distance: float = 150.0
@export var backdash_distance: float = 120.0
@export var backdash_invincible_frames: int = 5

# Move lists
@export var standing_normals: Array[MoveData] = []
@export var crouching_normals: Array[MoveData] = []
@export var jumping_normals: Array[MoveData] = []
@export var command_normals: Array[MoveData] = []
@export var special_moves: Array[MoveData] = []
@export var super_moves: Array[MoveData] = []
@export var throw_data: MoveData

func get_standing_normal(button: Enums.Button) -> MoveData:
	for move in standing_normals:
		if move.button == button:
			return move
	return null

func get_crouching_normal(button: Enums.Button) -> MoveData:
	for move in crouching_normals:
		if move.button == button:
			return move
	return null

func get_move_by_id(move_id: String) -> MoveData:
	var all_moves: Array[MoveData] = standing_normals + crouching_normals + jumping_normals + command_normals + special_moves + super_moves
	for move in all_moves:
		if move.move_id == move_id:
			return move
	return null
```

---

## Signal Flow

### GameManager Signals

```gdscript
signal round_started(round_number: int)
signal round_ended(winner: int, round_number: int)
signal match_ended(winner: int)
signal timer_updated(seconds: int)
```

### Fighter Signals

```gdscript
signal health_changed(current: int, maximum: int)
signal meter_changed(current: int, maximum: int)
signal state_changed(new_state: Enums.FighterState)
signal hit_landed(move: MoveData, hit_type: Enums.HitType)
signal got_hit(move: MoveData, hit_type: Enums.HitType)
signal combo_updated(hits: int, damage: int)
signal round_lost
```

### ComboTracker Signals

```gdscript
signal combo_started
signal combo_ended(hits: int, total_damage: int)
signal combo_dropped
```

---

## Scene Structures

### Fighter Scene (FighterBase.tscn)

```
Fighter (CharacterBody2D)
+-- Sprite2D
+-- AnimationPlayer
+-- PushBox (CollisionShape2D) [Layer 1]
+-- HurtboxStand (Area2D) [Layer 4]
|   +-- CollisionShape2D
+-- HurtboxCrouch (Area2D) [Layer 4, disabled by default]
|   +-- CollisionShape2D
+-- HitboxManager (Node2D)
+-- StateMachine (FighterStateMachine)
|   +-- Stand (StandState)
|   +-- Crouch (CrouchState)
|   +-- WalkForward (WalkState)
|   +-- WalkBack (WalkState)
|   +-- Jump (JumpState)
|   +-- Attack (AttackState)
|   +-- Block (BlockState)
|   +-- Hitstun (HitstunState)
|   +-- Blockstun (BlockstunState)
|   +-- Knockdown (KnockdownState)
|   +-- Throw (ThrowState)
|   +-- Super (SuperState)
|   +-- KO (KOState)
+-- InputBuffer (InputBuffer)
+-- ComboTracker (ComboTracker)
+-- AudioStreamPlayer2D
```

### Match Scene (Match.tscn)

```
Match (Node2D)
+-- Stage (Node2D)
|   +-- Background (Sprite2D)
|   +-- Floor (StaticBody2D)
|   +-- LeftWall (StaticBody2D)
|   +-- RightWall (StaticBody2D)
+-- Fighters (Node2D)
|   +-- Player1 (Fighter)
|   +-- Player2 (Fighter)
+-- HitResolver (HitResolver)
+-- Camera2D
+-- CanvasLayer
    +-- MatchHUD
    |   +-- P1HealthBar
    |   +-- P2HealthBar
    |   +-- Timer
    |   +-- P1MeterBar
    |   +-- P2MeterBar
    |   +-- RoundIndicators
    +-- ComboCounter
    +-- InputDisplay (optional)
```

### Collision Layer Setup

```
Layer 1: Fighter Push Boxes (physical body collision)
Layer 2: Stage Boundaries (walls, floor)
Layer 3: Fighter Hitboxes (attack collision)
Layer 4: Fighter Hurtboxes (vulnerable areas)
Layer 5: Projectile Hitboxes
Layer 6: Throw Boxes
```

---

## Game Flow State Machine

```
+------------------------------------------------------------------+
|                        TITLE STATE                                |
|  - Title screen, mode select                                      |
+---------------------------+--------------------------------------+
                            | Select Mode
                            v
+------------------------------------------------------------------+
|                  CHARACTER SELECT STATE                            |
|  - Both players choose characters                                 |
+---------------------------+--------------------------------------+
                            | Both selected
                            v
+------------------------------------------------------------------+
|                    STAGE SELECT STATE                              |
|  - Choose or random stage                                         |
+---------------------------+--------------------------------------+
                            | Stage chosen
                            v
+------------------------------------------------------------------+
|                    ROUND INTRO STATE                               |
|  - Character intros, "ROUND 1, FIGHT!"                            |
+---------------------------+--------------------------------------+
                            | Intro complete
                            v
+------------------------------------------------------------------+
|                      ROUND ACTIVE                                 |
|  - Gameplay, timer counting down                                  |
+----------+--------------------+-------------------+--------------+
           | KO / Time Out      |                   | Pause
           v                    |                   v
+------------------+            |           +------------------+
|   ROUND END      |            |           |   PAUSE STATE    |
| - KO animation   |            |           | - Resume/Quit    |
| - Winner display |            |           +--------+---------+
+--------+---------+            |                    |
         |                      |                    v
         v                      |              Resume: ACTIVE
+------------------+            |
| Match over?      |            |
| Yes -> VICTORY   |            |
| No  -> ROUND     |<-----------+
|        INTRO     |
+------------------+
         |
         v (Match over)
+------------------+
|   VICTORY STATE  |
| - Winner screen  |
| - Rematch option |
+------------------+
```

---

## Performance Considerations

1. **Deterministic Frame Loop**: Use `_physics_process` at locked 60 FPS; never use `_process` for gameplay logic
2. **Hitbox Efficiency**: Only check hitbox/hurtbox overlap during active frames, not every frame
3. **Input Polling**: Read inputs once per frame at the start of `_physics_process`
4. **Collision Layers**: Use proper collision layers so hitboxes only check against hurtboxes
5. **Animation Optimization**: Use sprite sheets with frame-based playback, not skeletal animation
6. **No Allocations in Frame Loop**: Pre-allocate all per-frame data structures
7. **Replay File Size**: Store only deltas in input (when input changes) rather than every frame

---

## Testing Checklist

### Frame Data
- [ ] All moves have correct startup, active, and recovery frames
- [ ] Frame advantage on hit and block matches intended values
- [ ] Hitstun and blockstun durations are correct
- [ ] Hitstop applies equally to both fighters
- [ ] Invincibility frames function on intended moves

### Combat
- [ ] Light/Medium/Heavy normals all function standing and crouching
- [ ] Special moves execute from motion inputs
- [ ] Super moves require and consume meter
- [ ] Combos chain and cancel correctly
- [ ] Damage scaling reduces damage at correct rates
- [ ] Throws connect, can be teched, and whiff appropriately

### Defence
- [ ] Standing block stops mid and overhead attacks
- [ ] Crouching block stops mid and low attacks
- [ ] Standing block fails against lows
- [ ] Crouching block fails against overheads
- [ ] Throws beat blocking
- [ ] Reversals have correct invincibility

### Input
- [ ] Input buffer prevents dropped inputs
- [ ] Motion inputs recognized with appropriate leniency
- [ ] Negative edge (button release) triggers where intended
- [ ] Both players can input simultaneously without conflict

### Match Flow
- [ ] Round timer counts down correctly
- [ ] KO triggers round end
- [ ] Time out awards round to higher health
- [ ] Match ends when one player wins required rounds
- [ ] Character positions reset between rounds
- [ ] Health and meter reset between rounds

### Stage
- [ ] Fighters cannot leave stage bounds
- [ ] Corner pushes work correctly
- [ ] Camera follows fighters at appropriate zoom

---

## Common Pitfalls

1. **Non-Deterministic Logic**: NEVER use `randf()` or frame-rate-dependent code in gameplay logic
2. **Input Priority**: Special moves must be checked before normals to prevent accidental normals
3. **Phantom Hitboxes**: Hitboxes lingering after move ends cause invisible hits
4. **Infinite Combos**: Always test combo routes for infinite loops; implement combo limit or scaling floor
5. **Corner Overlap**: Fighters pushing into each other in corners must be handled with pushbox resolution
6. **Negative Frame Advantage Display**: Ensure frame data display accounts for both hit and block values
7. **Super Flash Pause**: During super move cinematic, pause opponent input but not the super animation

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides patterns and algorithms for building 2D fighting games in Godot 4.6 / 4.7. Adapt class names, file organization, and specific implementations to your project's needs.*
