# Rail Shooter Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document provides a complete technical specification for implementing a rail shooter game in Godot 4.6 / 4.7. It covers:

- Path spline system for automatic camera/player movement
- Crosshair aiming and shooting mechanics
- Cover/dodge system (Time Crisis style)
- Enemy spawn triggers tied to path position
- Boss encounter design with phases
- Scoring and combo system
- Weapon system with reload mechanics

---

## Architecture

### Design Principles

1. **Path-Driven Movement**: Player moves automatically along a Path3D; focus is on aiming and dodging
2. **Trigger Zones**: Enemies, events, and set pieces activate based on player position along the path
3. **Cover Mechanic**: Player toggles between exposed (can shoot) and covered (invulnerable, can reload)
4. **Data-Driven Encounters**: Enemy waves, spawn positions, and boss phases defined in Resources
5. **Scoring Incentivizes Aggression**: Combo system rewards continuous hits without taking cover

### Recommended Directory Structure

```
your_rail_shooter/
+-- config/
|   +-- game_config.tres
|   +-- weapons/
|   |   +-- pistol.tres
|   |   +-- shotgun.tres
|   |   +-- machine_gun.tres
|   +-- enemies/
|   |   +-- grunt.tres
|   |   +-- shield_grunt.tres
|   |   +-- sniper.tres
|   |   +-- boss_01.tres
|   +-- encounters/
|   |   +-- wave_01.tres
|   |   +-- wave_02.tres
|   |   +-- boss_wave.tres
|   +-- paths/
|       +-- stage_01_path.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- ScoreManager.gd
|   |   +-- AudioManager.gd
|   +-- rail/
|   |   +-- RailPathController.gd
|   |   +-- RailCamera.gd
|   |   +-- TriggerZone.gd
|   +-- player/
|   |   +-- PlayerController.gd
|   |   +-- CrosshairController.gd
|   |   +-- CoverSystem.gd
|   |   +-- WeaponManager.gd
|   +-- combat/
|   |   +-- EnemyBase.gd
|   |   +-- EnemyGrunt.gd
|   |   +-- EnemySniper.gd
|   |   +-- EnemyShield.gd
|   |   +-- BossController.gd
|   |   +-- Projectile.gd
|   |   +-- HitDetection.gd
|   +-- encounters/
|   |   +-- EncounterManager.gd
|   |   +-- WaveSpawner.gd
|   +-- ui/
|       +-- GameHUD.gd
|       +-- ScoreDisplay.gd
|       +-- WeaponUI.gd
|       +-- BossHealthBar.gd
+-- scenes/
|   +-- Main.tscn
|   +-- stages/
|   |   +-- Stage01.tscn
|   +-- enemies/
|   |   +-- Grunt.tscn
|   |   +-- ShieldGrunt.tscn
|   |   +-- Sniper.tscn
|   |   +-- Boss01.tscn
|   +-- effects/
|   |   +-- MuzzleFlash.tscn
|   |   +-- HitSpark.tscn
|   |   +-- Explosion.tscn
|   +-- ui/
+-- assets/
```

### Autoload Order

```gdscript
AudioManager = "res://scripts/autoload/AudioManager.gd"
ScoreManager = "res://scripts/autoload/ScoreManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
```

### Collision Layers

| Layer | Name | Purpose |
|-------|------|---------|
| 1 | World | Static level geometry |
| 2 | Player | Player hitbox (for enemy projectiles) |
| 3 | Enemies | Enemy hurtboxes (for player shots) |
| 4 | EnemyProjectiles | Bullets/attacks from enemies |
| 5 | Triggers | Path trigger zones |
| 6 | Destructibles | Breakable environment objects |

### Signal Flow

```
RailPathController.path_position_changed(ratio)
  --> TriggerZone.check_activation(ratio)
  --> EncounterManager.check_encounters(ratio)
  --> RailCamera.update_look_target(ratio)

CrosshairController.shot_fired(world_pos)
  --> HitDetection.raycast_check(world_pos)
  --> EnemyBase.take_damage(amount) or miss
  --> ScoreManager.register_hit(enemy_type, accuracy)

CoverSystem.cover_changed(in_cover)
  --> PlayerController.set_invulnerable(in_cover)
  --> WeaponManager.auto_reload_if_empty() (when entering cover)
  --> CrosshairController.set_enabled(not in_cover)

BossController.phase_changed(phase)
  --> EncounterManager.update_boss_phase(phase)
  --> BossHealthBar.update_phase(phase)
  --> RailPathController.pause_movement() (during boss fights)
```

---

## Core Systems

### 1. Rail Path Controller

Moves the player automatically along a Path3D spline at controlled speed.

```gdscript
# RailPathController.gd
extends PathFollow3D

signal path_position_changed(ratio: float)
signal path_completed
signal movement_paused
signal movement_resumed

@export var base_speed: float = 0.02  # ratio per second (0-1 = full path)
@export var speed_curve: Curve         # optional speed variation along path

var _is_moving: bool = true
var _speed_multiplier: float = 1.0
var _paused_for_encounter: bool = false

func _process(delta: float) -> void:
	if not _is_moving or _paused_for_encounter:
		return

	var speed: float = base_speed * _speed_multiplier
	if speed_curve:
		speed *= speed_curve.sample(progress_ratio)

	progress_ratio += speed * delta
	path_position_changed.emit(progress_ratio)

	if progress_ratio >= 1.0:
		progress_ratio = 1.0
		_is_moving = false
		path_completed.emit()

func pause_movement() -> void:
	_paused_for_encounter = true
	movement_paused.emit()

func resume_movement() -> void:
	_paused_for_encounter = false
	movement_resumed.emit()

func set_speed_multiplier(mult: float) -> void:
	_speed_multiplier = mult

func get_look_direction() -> Vector3:
	return -global_basis.z
```

### 2. Crosshair Controller

Screen-space aiming system. Mouse/gamepad moves crosshair; click fires weapon.

```gdscript
# CrosshairController.gd
extends Node

signal shot_fired(screen_pos: Vector2, world_pos: Vector3)
signal crosshair_moved(screen_pos: Vector2)

@export var sensitivity: float = 1.0
@export var aim_smoothing: float = 10.0

var _screen_pos: Vector2
var _target_screen_pos: Vector2
var _enabled: bool = true
var _camera: Camera3D

func _ready() -> void:
	_screen_pos = get_viewport().get_visible_rect().size * 0.5
	_target_screen_pos = _screen_pos
	Input.set_mouse_mode(Input.MOUSE_MODE_HIDDEN)

func set_camera(cam: Camera3D) -> void:
	_camera = cam

func set_enabled(enabled: bool) -> void:
	_enabled = enabled

func _unhandled_input(event: InputEvent) -> void:
	if not _enabled:
		return

	if event is InputEventMouseMotion:
		var motion: InputEventMouseMotion = event as InputEventMouseMotion
		_target_screen_pos += motion.relative * sensitivity
		# Clamp to screen
		var rect: Rect2 = get_viewport().get_visible_rect()
		_target_screen_pos.x = clampf(_target_screen_pos.x, 0.0, rect.size.x)
		_target_screen_pos.y = clampf(_target_screen_pos.y, 0.0, rect.size.y)

	if event.is_action_pressed("shoot"):
		_fire()

func _process(delta: float) -> void:
	_screen_pos = _screen_pos.lerp(_target_screen_pos, aim_smoothing * delta)
	crosshair_moved.emit(_screen_pos)

func _fire() -> void:
	if not _camera or not _enabled:
		return

	# Raycast from camera through crosshair position
	var from: Vector3 = _camera.project_ray_origin(_screen_pos)
	var to: Vector3 = from + _camera.project_ray_normal(_screen_pos) * 1000.0

	shot_fired.emit(_screen_pos, to)

func get_screen_position() -> Vector2:
	return _screen_pos

func get_world_aim_point() -> Vector3:
	if not _camera:
		return Vector3.ZERO
	var from: Vector3 = _camera.project_ray_origin(_screen_pos)
	var dir: Vector3 = _camera.project_ray_normal(_screen_pos)
	return from + dir * 50.0  # Default aim distance
```

### 3. Cover System

Toggle between exposed (can shoot) and covered (invulnerable, reloads).

```gdscript
# CoverSystem.gd
extends Node

signal cover_entered
signal cover_exited
signal cover_changed(in_cover: bool)

var _in_cover: bool = false
var _cover_cooldown: float = 0.0
const COVER_TRANSITION_TIME: float = 0.3

func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("cover"):
		if not _in_cover:
			enter_cover()
	elif event.is_action_released("cover"):
		if _in_cover:
			exit_cover()

func enter_cover() -> void:
	if _in_cover:
		return
	_in_cover = true
	cover_entered.emit()
	cover_changed.emit(true)

func exit_cover() -> void:
	if not _in_cover:
		return
	_in_cover = false
	cover_exited.emit()
	cover_changed.emit(false)

func is_in_cover() -> bool:
	return _in_cover
```

### 4. Weapon Manager

Handles weapon switching, ammo, and reload.

```gdscript
# WeaponConfig.gd
class_name WeaponConfig
extends Resource

@export var weapon_id: String = ""
@export var display_name: String = ""
@export var damage: int = 1
@export var fire_rate: float = 0.15     # seconds between shots
@export var magazine_size: int = 15
@export var reload_time: float = 1.5
@export var spread: float = 0.0        # radians of aim cone
@export var pellets: int = 1            # >1 for shotgun
@export var auto_fire: bool = false     # hold to fire
```

```gdscript
# WeaponManager.gd
extends Node

signal weapon_fired(weapon_id: String)
signal weapon_reloaded(weapon_id: String)
signal ammo_changed(current: int, max_ammo: int)
signal weapon_switched(weapon_id: String)

var _weapons: Array[WeaponConfig] = []
var _current_index: int = 0
var _current_ammo: int = 0
var _fire_timer: float = 0.0
var _reload_timer: float = 0.0
var _is_reloading: bool = false

func _ready() -> void:
	CoverSystem.cover_entered.connect(_on_cover_entered)

func add_weapon(config: WeaponConfig) -> void:
	_weapons.append(config)
	if _weapons.size() == 1:
		_current_ammo = config.magazine_size
		ammo_changed.emit(_current_ammo, config.magazine_size)

func _process(delta: float) -> void:
	if _fire_timer > 0.0:
		_fire_timer -= delta

	if _is_reloading:
		_reload_timer -= delta
		if _reload_timer <= 0.0:
			_finish_reload()

func try_fire() -> bool:
	if _is_reloading or _fire_timer > 0.0:
		return false
	if _weapons.is_empty():
		return false
	if _current_ammo <= 0:
		start_reload()
		return false

	var weapon: WeaponConfig = _weapons[_current_index]
	_current_ammo -= 1
	_fire_timer = weapon.fire_rate
	ammo_changed.emit(_current_ammo, weapon.magazine_size)
	weapon_fired.emit(weapon.weapon_id)
	return true

func start_reload() -> void:
	if _is_reloading or _weapons.is_empty():
		return
	var weapon: WeaponConfig = _weapons[_current_index]
	if _current_ammo >= weapon.magazine_size:
		return
	_is_reloading = true
	_reload_timer = weapon.reload_time

func _finish_reload() -> void:
	_is_reloading = false
	var weapon: WeaponConfig = _weapons[_current_index]
	_current_ammo = weapon.magazine_size
	ammo_changed.emit(_current_ammo, weapon.magazine_size)
	weapon_reloaded.emit(weapon.weapon_id)

func _on_cover_entered() -> void:
	if _current_ammo <= 0:
		start_reload()

func get_current_weapon() -> WeaponConfig:
	if _weapons.is_empty():
		return null
	return _weapons[_current_index]

func switch_weapon(index: int) -> void:
	if index < 0 or index >= _weapons.size():
		return
	_current_index = index
	_current_ammo = _weapons[_current_index].magazine_size
	_is_reloading = false
	weapon_switched.emit(_weapons[_current_index].weapon_id)
	ammo_changed.emit(_current_ammo, _weapons[_current_index].magazine_size)

func get_ammo() -> int:
	return _current_ammo

func is_reloading() -> bool:
	return _is_reloading
```

### 5. Hit Detection

Raycast-based hit detection from crosshair through world space.

```gdscript
# HitDetection.gd
extends Node

signal hit_registered(target: Node3D, hit_pos: Vector3, damage: int)
signal miss_registered(hit_pos: Vector3)

var _camera: Camera3D
var _space_state: PhysicsDirectSpaceState3D

func set_camera(cam: Camera3D) -> void:
	_camera = cam

func perform_shot(screen_pos: Vector2) -> void:
	if not _camera:
		return

	var weapon: WeaponConfig = WeaponManager.get_current_weapon()
	if weapon == null:
		return

	if not WeaponManager.try_fire():
		return

	_space_state = _camera.get_world_3d().direct_space_state

	for pellet: int in weapon.pellets:
		var spread_offset: Vector2 = Vector2.ZERO
		if weapon.spread > 0.0:
			spread_offset = Vector2(
				randf_range(-weapon.spread, weapon.spread),
				randf_range(-weapon.spread, weapon.spread)
			) * 100.0  # Convert to screen pixels

		var aim_pos: Vector2 = screen_pos + spread_offset
		var from: Vector3 = _camera.project_ray_origin(aim_pos)
		var dir: Vector3 = _camera.project_ray_normal(aim_pos)
		var to: Vector3 = from + dir * 500.0

		var query: PhysicsRayQueryParameters3D = PhysicsRayQueryParameters3D.create(from, to)
		query.collision_mask = 0b00100100  # Layers 3 (enemies) + 6 (destructibles)

		var result: Dictionary = _space_state.intersect_ray(query)
		if not result.is_empty():
			var target: Node3D = result["collider"] as Node3D
			var hit_pos: Vector3 = result["position"]

			if target.has_method("take_damage"):
				target.take_damage(weapon.damage, hit_pos)
				hit_registered.emit(target, hit_pos, weapon.damage)
			else:
				miss_registered.emit(hit_pos)
		else:
			miss_registered.emit(from + dir * 100.0)
```

### 6. Enemy Base

```gdscript
# EnemyConfig.gd
class_name EnemyConfig
extends Resource

@export var enemy_id: String = ""
@export var max_hp: int = 3
@export var score_value: int = 100
@export var fire_rate: float = 2.0
@export var damage: int = 1
@export var reaction_time: float = 1.0  # delay before first shot
@export var accuracy: float = 0.7
@export var can_take_cover: bool = false
```

```gdscript
# EnemyBase.gd
class_name EnemyBase
extends Node3D

signal enemy_died(enemy: EnemyBase)
signal enemy_fired(target_pos: Vector3)
signal enemy_took_damage(remaining_hp: int)

@export var config: EnemyConfig

var _hp: int
var _fire_timer: float = 0.0
var _reaction_timer: float = 0.0
var _is_active: bool = false
var _player_target: Node3D
var _in_cover: bool = false

@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var hurtbox: Area3D = $Hurtbox
@onready var muzzle: Marker3D = $MuzzlePoint

func _ready() -> void:
	if config:
		_hp = config.max_hp
		_reaction_timer = config.reaction_time

func activate(player: Node3D) -> void:
	_is_active = true
	_player_target = player
	_reaction_timer = config.reaction_time
	if animation_player.has_animation("appear"):
		animation_player.play("appear")

func _process(delta: float) -> void:
	if not _is_active or _in_cover:
		return

	# Reaction delay before first shot
	if _reaction_timer > 0.0:
		_reaction_timer -= delta
		return

	# Fire at player
	_fire_timer -= delta
	if _fire_timer <= 0.0:
		_fire_timer = config.fire_rate
		_fire_at_player()

func take_damage(amount: int, hit_pos: Vector3) -> void:
	_hp -= amount
	enemy_took_damage.emit(_hp)

	if animation_player.has_animation("hit"):
		animation_player.play("hit")

	if _hp <= 0:
		_die()

func _fire_at_player() -> void:
	if not _player_target:
		return

	# Accuracy check
	if randf() > config.accuracy:
		return  # Missed

	var target_pos: Vector3 = _player_target.global_position
	enemy_fired.emit(target_pos)

	# Spawn projectile
	if animation_player.has_animation("fire"):
		animation_player.play("fire")

func _die() -> void:
	_is_active = false
	ScoreManager.add_score(config.score_value)

	if animation_player.has_animation("death"):
		animation_player.play("death")
		await animation_player.animation_finished

	enemy_died.emit(self)
	queue_free()

func enter_cover() -> void:
	_in_cover = true
	if animation_player.has_animation("cover"):
		animation_player.play("cover")

func exit_cover() -> void:
	_in_cover = false
	_reaction_timer = config.reaction_time * 0.5
```

### 7. Encounter Manager

Manages enemy waves that trigger based on path position.

```gdscript
# WaveConfig.gd
class_name WaveConfig
extends Resource

@export var wave_id: String = ""
@export var trigger_path_ratio: float = 0.0   # 0-1, where on the path this triggers
@export var enemy_spawns: Array[Dictionary] = []  # [{scene, position, delay}]
@export var pause_rail: bool = true               # stop player movement during wave
@export var resume_on_clear: bool = true          # resume when all enemies dead
@export var time_limit: float = 0.0               # 0 = no limit
```

```gdscript
# EncounterManager.gd
extends Node

signal wave_started(wave_id: String)
signal wave_cleared(wave_id: String)
signal all_encounters_complete

var _waves: Array[WaveConfig] = []
var _triggered_waves: Array[String] = []
var _active_enemies: Array[EnemyBase] = []
var _current_wave: WaveConfig = null

func register_waves(waves: Array[WaveConfig]) -> void:
	_waves = waves

func check_encounters(path_ratio: float) -> void:
	for wave: WaveConfig in _waves:
		if wave.wave_id in _triggered_waves:
			continue
		if path_ratio >= wave.trigger_path_ratio:
			_start_wave(wave)
			break  # One wave at a time

func _start_wave(wave: WaveConfig) -> void:
	_current_wave = wave
	_triggered_waves.append(wave.wave_id)
	_active_enemies.clear()

	if wave.pause_rail:
		RailPathController.pause_movement()

	wave_started.emit(wave.wave_id)

	# Spawn enemies with delays
	for spawn: Dictionary in wave.enemy_spawns:
		var scene: PackedScene = load(spawn["scene"]) as PackedScene
		var delay: float = spawn.get("delay", 0.0)
		if delay > 0.0:
			await get_tree().create_timer(delay).timeout

		var enemy: EnemyBase = scene.instantiate() as EnemyBase
		get_parent().add_child(enemy)
		enemy.global_position = spawn["position"]
		enemy.enemy_died.connect(_on_enemy_died)
		enemy.activate(get_parent().get_node("Player"))
		_active_enemies.append(enemy)

func _on_enemy_died(enemy: EnemyBase) -> void:
	_active_enemies.erase(enemy)

	if _active_enemies.is_empty() and _current_wave:
		var wave_id: String = _current_wave.wave_id
		_current_wave = null

		wave_cleared.emit(wave_id)

		if _current_wave == null or _current_wave.resume_on_clear:
			RailPathController.resume_movement()

		# Check if all waves are done
		if _triggered_waves.size() >= _waves.size():
			all_encounters_complete.emit()

func get_active_enemy_count() -> int:
	return _active_enemies.size()
```

### 8. Boss Controller

Multi-phase boss with pattern-based attacks.

```gdscript
# BossController.gd
extends EnemyBase

signal phase_changed(phase: int)
signal boss_defeated

@export var phase_hp_thresholds: Array[float] = [0.75, 0.5, 0.25]  # ratios
@export var phase_patterns: Array[String] = ["barrage", "shield", "enrage"]

var _current_phase: int = 0
var _max_hp: int
var _pattern_timer: float = 0.0
var _pattern_active: bool = false

@onready var weak_points: Array[Area3D] = []
@onready var shield_mesh: MeshInstance3D = $Shield

func _ready() -> void:
	super._ready()
	_max_hp = _hp

	# Find weak points
	for child: Node in get_children():
		if child.is_in_group("weak_points"):
			weak_points.append(child as Area3D)

func take_damage(amount: int, hit_pos: Vector3) -> void:
	# During shield phase, only weak points take damage
	if _current_phase < phase_patterns.size() and phase_patterns[_current_phase] == "shield":
		var hit_weak_point: bool = false
		for wp: Area3D in weak_points:
			if wp.global_position.distance_to(hit_pos) < 1.0:
				hit_weak_point = true
				break
		if not hit_weak_point:
			return  # Blocked by shield

	super.take_damage(amount, hit_pos)
	_check_phase_transition()

func _check_phase_transition() -> void:
	var hp_ratio: float = float(_hp) / float(_max_hp)
	for i: int in phase_hp_thresholds.size():
		if i > _current_phase and hp_ratio <= phase_hp_thresholds[i]:
			_current_phase = i + 1
			phase_changed.emit(_current_phase)
			_on_phase_change()
			break

func _on_phase_change() -> void:
	if _current_phase - 1 >= phase_patterns.size():
		return

	var pattern: String = phase_patterns[_current_phase - 1]
	match pattern:
		"barrage":
			config.fire_rate *= 0.5  # Double fire rate
		"shield":
			shield_mesh.visible = true
		"enrage":
			config.fire_rate *= 0.3
			config.accuracy = 0.9

func _die() -> void:
	boss_defeated.emit()
	ScoreManager.add_score(config.score_value * 5)

	if animation_player.has_animation("death"):
		animation_player.play("death")
		await animation_player.animation_finished

	enemy_died.emit(self)
	queue_free()
```

### 9. Score Manager

```gdscript
# ScoreManager.gd
extends Node

signal score_changed(score: int)
signal combo_changed(combo: int, multiplier: float)
signal combo_dropped

var _score: int = 0
var _combo: int = 0
var _combo_timer: float = 0.0
var _max_combo: int = 0
const COMBO_WINDOW: float = 1.5
const MAX_MULTIPLIER: float = 8.0

func _process(delta: float) -> void:
	if _combo > 0:
		_combo_timer -= delta
		if _combo_timer <= 0.0:
			_combo = 0
			combo_dropped.emit()

func add_score(base_points: int) -> void:
	_combo += 1
	_combo_timer = COMBO_WINDOW
	_max_combo = maxi(_max_combo, _combo)

	var multiplier: float = minf(1.0 + (_combo - 1) * 0.5, MAX_MULTIPLIER)
	var points: int = int(float(base_points) * multiplier)
	_score += points

	score_changed.emit(_score)
	combo_changed.emit(_combo, multiplier)

func break_combo() -> void:
	_combo = 0
	combo_dropped.emit()

func get_score() -> int:
	return _score

func get_combo() -> int:
	return _combo

func get_multiplier() -> float:
	return minf(1.0 + (_combo - 1) * 0.5, MAX_MULTIPLIER)

func get_max_combo() -> int:
	return _max_combo
```

### 10. Player Controller (Rail Shooter)

```gdscript
# PlayerController.gd
extends Node3D

signal player_hit(damage: int)
signal player_died

@export var max_hp: int = 5

var _hp: int
var _is_invulnerable: bool = false

@onready var cover_system: CoverSystem = $CoverSystem
@onready var crosshair: CrosshairController = $CrosshairController
@onready var weapon_manager: WeaponManager = $WeaponManager
@onready var hit_detection: HitDetection = $HitDetection

func _ready() -> void:
	_hp = max_hp
	cover_system.cover_changed.connect(_on_cover_changed)
	crosshair.shot_fired.connect(_on_shot_fired)

func _on_cover_changed(in_cover: bool) -> void:
	_is_invulnerable = in_cover
	crosshair.set_enabled(not in_cover)

func _on_shot_fired(screen_pos: Vector2, world_pos: Vector3) -> void:
	hit_detection.perform_shot(screen_pos)

func receive_damage(amount: int) -> void:
	if _is_invulnerable:
		return
	_hp -= amount
	player_hit.emit(amount)
	ScoreManager.break_combo()

	if _hp <= 0:
		player_died.emit()

func set_invulnerable(value: bool) -> void:
	_is_invulnerable = value

func get_hp() -> int:
	return _hp
```

### 11. Main Stage Scene

```gdscript
# Stage.gd
extends Node3D

@onready var rail_path: Path3D = $RailPath
@onready var path_follow: RailPathController = $RailPath/PathFollow
@onready var player: PlayerController = $RailPath/PathFollow/Player
@onready var camera: Camera3D = $RailPath/PathFollow/Player/Camera3D
@onready var encounter_mgr: EncounterManager = $EncounterManager
@onready var hud: CanvasLayer = $HUD

func _ready() -> void:
	# Setup camera for crosshair and hit detection
	player.crosshair.set_camera(camera)
	player.hit_detection.set_camera(camera)

	# Connect signals
	path_follow.path_position_changed.connect(_on_path_moved)
	path_follow.path_completed.connect(_on_path_complete)
	encounter_mgr.wave_started.connect(_on_wave_started)
	encounter_mgr.wave_cleared.connect(_on_wave_cleared)
	encounter_mgr.all_encounters_complete.connect(_on_all_clear)
	player.player_hit.connect(_on_player_hit)
	player.player_died.connect(_on_player_died)
	ScoreManager.score_changed.connect(_on_score_changed)
	ScoreManager.combo_changed.connect(_on_combo_changed)
	WeaponManager.ammo_changed.connect(_on_ammo_changed)

	# Load encounters
	var waves: Array[WaveConfig] = _load_stage_waves()
	encounter_mgr.register_waves(waves)

	Input.set_mouse_mode(Input.MOUSE_MODE_HIDDEN)

func _on_path_moved(ratio: float) -> void:
	encounter_mgr.check_encounters(ratio)
	hud.update_progress(ratio)

func _on_wave_started(wave_id: String) -> void:
	hud.show_wave_alert(wave_id)

func _on_wave_cleared(wave_id: String) -> void:
	hud.show_wave_clear()

func _on_path_complete() -> void:
	hud.show_stage_clear()

func _on_all_clear() -> void:
	# Stage complete
	GameManager.stage_complete(ScoreManager.get_score())

func _on_player_hit(damage: int) -> void:
	hud.flash_damage()
	hud.update_hp(player.get_hp())

func _on_player_died() -> void:
	hud.show_game_over()

func _on_score_changed(score: int) -> void:
	hud.update_score(score)

func _on_combo_changed(combo: int, mult: float) -> void:
	hud.update_combo(combo, mult)

func _on_ammo_changed(current: int, max_ammo: int) -> void:
	hud.update_ammo(current, max_ammo)

func _load_stage_waves() -> Array[WaveConfig]:
	# Load from Resource files or define inline
	return []
```

---

## Scene Tree Reference

```
Stage (Node3D)
+-- WorldEnvironment
+-- DirectionalLight3D
+-- LevelGeometry (Node3D)
|   +-- StaticBody3D instances (buildings, terrain, cover)
|   +-- Destructible instances (crates, barrels)
+-- RailPath (Path3D)
|   +-- PathFollow (RailPathController)
|       +-- Player (PlayerController)
|           +-- Camera3D
|           +-- CoverSystem (Node)
|           +-- CrosshairController (Node)
|           +-- WeaponManager (Node)
|           +-- HitDetection (Node)
|           +-- PlayerHitbox (Area3D, layer 2)
|           +-- CoverModel (Node3D, visual cover barrier)
+-- EnemySpawnPoints (Node3D)
|   +-- Marker3D instances (pre-defined spawn positions)
+-- EncounterManager (Node)
+-- HUD (CanvasLayer)
|   +-- Crosshair (TextureRect, follows CrosshairController)
|   +-- ScoreLabel (Label)
|   +-- ComboLabel (Label)
|   +-- AmmoDisplay (HBoxContainer, bullet icons)
|   +-- HPDisplay (HBoxContainer, heart icons)
|   +-- BossHealthBar (ProgressBar, hidden by default)
|   +-- ProgressBar (stage completion)
|   +-- DamageFlash (ColorRect, red, alpha 0)
```

---

## Input Actions

| Action | Key/Input | Context |
|--------|-----------|---------|
| shoot | Left Mouse Button | Fire weapon |
| cover | Right Mouse Button (hold) | Take cover (invulnerable, can't shoot) |
| reload | R | Manual reload |
| weapon_1 | 1 | Switch to weapon 1 |
| weapon_2 | 2 | Switch to weapon 2 |
| pause | Escape | Pause menu |

---

## Testing Checklist

- [ ] Player moves automatically along path at configured speed
- [ ] Path pauses when encounter starts, resumes when cleared
- [ ] Crosshair follows mouse smoothly, clamped to screen
- [ ] Shots raycast from camera through crosshair position
- [ ] Enemies take damage on hit, die at 0 HP, award score
- [ ] Cover makes player invulnerable; entering cover disables crosshair
- [ ] Weapon fires at configured rate, consumes ammo, reloads correctly
- [ ] Auto-reload triggers when entering cover with empty magazine
- [ ] Combo increments on consecutive kills, multiplier affects score
- [ ] Combo breaks when player takes damage
- [ ] Enemy waves spawn at correct path positions
- [ ] Boss phase transitions at HP thresholds with pattern changes
- [ ] Boss weak points only vulnerable during shield phase
- [ ] Score and combo display update in real-time

---

## Common Mistakes

- **Crosshair not aligned with 3D world**: Use `Camera3D.project_ray_origin/normal`, not `screen_to_local`
- **Enemies shooting through cover**: Check `CoverSystem.is_in_cover()` before applying enemy damage
- **Path movement not smooth**: Use `PathFollow3D` with cubic interpolation; avoid teleporting
- **All enemies firing simultaneously**: Stagger `reaction_time` per enemy (0.5-2.0s variation)
- **Boss invulnerable forever**: Ensure weak points have correct collision layer and mask
- **Combo too easy to maintain**: Set combo window tight (1.0-2.0s); break on player damage
- **No visual feedback for missed shots**: Spawn impact particles on walls/floor for misses
- **Enemy projectiles too fast**: Give player 0.5-1.0 seconds to react; show warning indicators
