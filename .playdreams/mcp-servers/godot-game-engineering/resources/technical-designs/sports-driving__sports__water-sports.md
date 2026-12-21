# Water Sports Game Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document provides a complete technical specification for implementing a water sports / water racing game in Godot 4.6 / 4.7. It covers:

- Dynamic water surface with spring-mass wave simulation
- Buoyancy physics for watercraft
- Wave interaction and splash effects
- Checkpoint racing system
- Trick scoring with combo multipliers
- Parallax scrolling background (2D) or 3D water mesh
- AI racers (optional) with path following

---

## Architecture

### Design Principles

1. **Spring-Mass Water**: Water surface is an array of spring columns; disturbing one propagates waves
2. **Buoyancy from Depth**: Vertical force applied proportional to how far below the surface the craft sits
3. **Physics Feel Over Realism**: Arcade-style handling with satisfying responsiveness
4. **Juice Everywhere**: Score popups, screen shake, particle splashes, camera zoom on tricks
5. **Data-Driven Tracks**: Track layouts, checkpoint positions, and wave parameters in Resources

### Recommended Directory Structure

```
your_water_racer/
+-- config/
|   +-- game_config.tres
|   +-- tracks/
|   |   +-- track_01_calm.tres
|   |   +-- track_02_choppy.tres
|   |   +-- track_03_storm.tres
|   +-- crafts/
|   |   +-- jet_ski.tres
|   |   +-- speedboat.tres
|   |   +-- hovercraft.tres
|   +-- tricks/
|       +-- barrel_roll.tres
|       +-- backflip.tres
|       +-- spin.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- SfxManager.gd
|   +-- water/
|   |   +-- WaterSurface.gd
|   |   +-- WaterRenderer.gd
|   |   +-- WaveGenerator.gd
|   +-- craft/
|   |   +-- WaterCraft.gd
|   |   +-- CraftPhysics.gd
|   |   +-- TrickSystem.gd
|   +-- race/
|   |   +-- RaceManager.gd
|   |   +-- CheckpointSystem.gd
|   |   +-- LapTracker.gd
|   +-- presentation/
|   |   +-- SplashEffect.gd
|   |   +-- ScorePopup.gd
|   |   +-- CameraFollow.gd
|   +-- ui/
|       +-- RaceHUD.gd
|       +-- ResultScreen.gd
|       +-- TrickDisplay.gd
+-- scenes/
|   +-- Main.tscn
|   +-- tracks/
|   |   +-- Track01.tscn
|   +-- craft/
|   |   +-- JetSki.tscn
|   +-- effects/
|   |   +-- Splash.tscn
|   |   +-- ScorePopup.tscn
|   +-- ui/
+-- shaders/
|   +-- water_surface.gdshader
+-- assets/
```

### Autoload Order

```gdscript
SfxManager = "res://scripts/autoload/SfxManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
```

### Signal Flow

```
WaterCraft.splash(position, force)
  --> WaterSurface.create_splash(x, force)
  --> SplashEffect (particles)
  --> SfxManager.play("splash")

TrickSystem.trick_completed(trick_name, base_points)
  --> RaceManager (add score with combo)
  --> ScorePopup (display points)
  --> CameraFollow (brief zoom)

CheckpointSystem.checkpoint_passed(index)
  --> RaceManager (validate order)
  --> RaceHUD (update progress)
  --> WaterCraft (speed boost if correct buoy side)

RaceManager.race_finished(results)
  --> ResultScreen (show standings)
  --> GameManager (save best times)
```

---

## Core Systems

### 1. Water Surface (Spring-Mass Simulation)

The water surface is an array of spring columns. Each column has a height offset and velocity. Disturbing a column creates waves that propagate left and right.

```gdscript
# WaterSurface.gd
extends Node2D

signal splash_created(x_pos: float, force: float)

@export var column_count: int = 200
@export var column_spacing: float = 10.0
@export var spring_constant: float = 0.025
@export var damping: float = 0.04
@export var wave_spread: float = 0.25
@export var base_y: float = 400.0

var _heights: Array[float] = []
var _velocities: Array[float] = []
var _target_heights: Array[float] = []

@onready var water_polygon: Polygon2D = $WaterPolygon
@onready var surface_line: Line2D = $SurfaceLine

func _ready() -> void:
	_heights.resize(column_count)
	_velocities.resize(column_count)
	_target_heights.resize(column_count)
	_heights.fill(0.0)
	_velocities.fill(0.0)
	_target_heights.fill(0.0)

func _physics_process(delta: float) -> void:
	# Spring physics per column
	for i: int in column_count:
		var displacement: float = _heights[i] - _target_heights[i]
		var acceleration: float = -spring_constant * displacement - damping * _velocities[i]
		_velocities[i] += acceleration
		_heights[i] += _velocities[i]

	# Wave propagation (multiple passes for stability)
	var left_deltas: Array[float] = []
	var right_deltas: Array[float] = []
	left_deltas.resize(column_count)
	right_deltas.resize(column_count)
	left_deltas.fill(0.0)
	right_deltas.fill(0.0)

	for _pass: int in 4:
		for i: int in column_count:
			if i > 0:
				left_deltas[i] = wave_spread * (_heights[i] - _heights[i - 1])
				_velocities[i - 1] += left_deltas[i]
			if i < column_count - 1:
				right_deltas[i] = wave_spread * (_heights[i] - _heights[i + 1])
				_velocities[i + 1] += right_deltas[i]

		for i: int in column_count:
			if i > 0:
				_heights[i - 1] += left_deltas[i]
			if i < column_count - 1:
				_heights[i + 1] += right_deltas[i]

	_update_render()

func create_splash(world_x: float, force: float) -> void:
	var col_index: int = _world_x_to_column(world_x)
	if col_index < 0 or col_index >= column_count:
		return

	_velocities[col_index] += force
	splash_created.emit(world_x, force)

func get_height_at(world_x: float) -> float:
	var col: float = (world_x - global_position.x) / column_spacing
	var index: int = int(col)

	if index < 0:
		return base_y + global_position.y
	if index >= column_count - 1:
		return base_y + _heights[column_count - 1] + global_position.y

	# Linear interpolation between columns
	var t: float = col - float(index)
	var h: float = lerpf(_heights[index], _heights[index + 1], t)
	return base_y + h + global_position.y

func get_surface_normal_at(world_x: float) -> Vector2:
	var col: float = (world_x - global_position.x) / column_spacing
	var index: int = clampi(int(col), 1, column_count - 2)
	var left_h: float = _heights[index - 1]
	var right_h: float = _heights[index + 1]
	var slope: float = (right_h - left_h) / (2.0 * column_spacing)
	return Vector2(-slope, -1.0).normalized()

func _world_x_to_column(world_x: float) -> int:
	return int((world_x - global_position.x) / column_spacing)

func _update_render() -> void:
	var points: PackedVector2Array = PackedVector2Array()
	var poly_points: PackedVector2Array = PackedVector2Array()

	# Bottom-left corner
	poly_points.append(Vector2(0, base_y + 200))

	for i: int in column_count:
		var x: float = float(i) * column_spacing
		var y: float = base_y + _heights[i]
		points.append(Vector2(x, y))
		poly_points.append(Vector2(x, y))

	# Bottom-right corner
	poly_points.append(Vector2(float(column_count - 1) * column_spacing, base_y + 200))

	surface_line.points = points
	water_polygon.polygon = poly_points
```

### 2. Watercraft Physics

Arcade buoyancy with responsive controls.

```gdscript
# WaterCraft.gd
extends CharacterBody2D

signal splash(pos: Vector2, force: float)
signal trick_input(direction: String)
signal boost_activated

@export var max_speed: float = 600.0
@export var acceleration: float = 800.0
@export var deceleration: float = 400.0
@export var turn_speed: float = 4.0
@export var buoyancy_force: float = 800.0
@export var water_drag: float = 0.95
@export var air_drag: float = 0.99
@export var gravity: float = 980.0
@export var jump_force: float = 400.0

var _is_in_water: bool = true
var _water_surface: Node2D
var _boost_timer: float = 0.0
var _boost_multiplier: float = 1.0

func _ready() -> void:
	_water_surface = get_parent().get_node("WaterSurface")

func _physics_process(delta: float) -> void:
	var water_height: float = _water_surface.get_height_at(global_position.x)
	_is_in_water = global_position.y >= water_height

	if _is_in_water:
		_process_water_physics(delta, water_height)
	else:
		_process_air_physics(delta)

	# Boost decay
	if _boost_timer > 0.0:
		_boost_timer -= delta
		if _boost_timer <= 0.0:
			_boost_multiplier = 1.0

	move_and_slide()

func _process_water_physics(delta: float, water_height: float) -> void:
	var depth: float = global_position.y - water_height
	var buoyancy: float = -buoyancy_force * clampf(depth / 30.0, 0.0, 2.0)
	velocity.y += buoyancy * delta

	# Horizontal input
	var input_x: float = Input.get_axis("move_left", "move_right")
	var target_speed: float = input_x * max_speed * _boost_multiplier

	if absf(input_x) > 0.1:
		velocity.x = move_toward(velocity.x, target_speed, acceleration * delta)
	else:
		velocity.x = move_toward(velocity.x, 0.0, deceleration * delta)

	# Water drag
	velocity *= water_drag

	# Surface alignment (tilt craft with waves)
	var normal: Vector2 = _water_surface.get_surface_normal_at(global_position.x)
	var target_rotation: float = normal.angle() + PI / 2.0
	rotation = lerp_angle(rotation, target_rotation, delta * turn_speed)

	# Splash when entering water
	if velocity.y > 50.0:
		var splash_force: float = velocity.y * 0.05
		splash.emit(global_position, splash_force)

	# Jump / launch off waves
	if Input.is_action_pressed("move_up"):
		velocity.y -= jump_force * delta

	# Dive
	if Input.is_action_pressed("dive"):
		velocity.y += jump_force * 0.5 * delta

func _process_air_physics(delta: float) -> void:
	# Gravity
	velocity.y += gravity * delta

	# Air control (reduced)
	var input_x: float = Input.get_axis("move_left", "move_right")
	velocity.x += input_x * acceleration * 0.3 * delta

	# Air drag
	velocity *= air_drag

	# Rotation for tricks
	if Input.is_action_pressed("trick"):
		var trick_dir: float = Input.get_axis("move_left", "move_right")
		if absf(trick_dir) > 0.1:
			rotation += trick_dir * 8.0 * delta
			trick_input.emit("spin" if trick_dir > 0 else "reverse_spin")
		else:
			rotation += 8.0 * delta
			trick_input.emit("flip")

func apply_boost(duration: float, multiplier: float) -> void:
	_boost_timer = duration
	_boost_multiplier = multiplier
	boost_activated.emit()

func get_speed_ratio() -> float:
	return absf(velocity.x) / max_speed
```

### 3. Trick System

```gdscript
# TrickSystem.gd
extends Node

signal trick_completed(trick_name: String, base_points: int)
signal combo_updated(combo: int, multiplier: float)
signal combo_dropped

@export var combo_window: float = 2.5

var _current_rotation: float = 0.0
var _trick_active: bool = false
var _last_grounded: bool = true
var _combo: int = 0
var _combo_timer: float = 0.0
var _tricks_this_jump: Array[String] = []

# Trick thresholds (rotation in radians)
const SPIN_THRESHOLD: float = TAU * 0.9  # ~324 degrees
const FLIP_THRESHOLD: float = TAU * 0.9

func _process(delta: float) -> void:
	var craft: CharacterBody2D = get_parent() as CharacterBody2D
	var is_grounded: bool = craft.get("_is_in_water")

	if not is_grounded:
		if _last_grounded:
			# Just left water
			_trick_active = true
			_current_rotation = 0.0
			_tricks_this_jump.clear()

		# Track rotation
		_current_rotation += absf(craft.get("velocity").y) * delta * 0.01

	elif not _last_grounded and is_grounded:
		# Just landed
		if _trick_active:
			_evaluate_landing()
			_trick_active = false

	_last_grounded = is_grounded

	# Combo timer
	if _combo > 0:
		_combo_timer -= delta
		if _combo_timer <= 0.0:
			_combo = 0
			combo_dropped.emit()

func register_trick_input(direction: String) -> void:
	if not _trick_active:
		return
	if direction not in _tricks_this_jump:
		_tricks_this_jump.append(direction)

func _evaluate_landing() -> void:
	# Check rotation amount
	if _current_rotation >= SPIN_THRESHOLD:
		var trick_name: String = "Spin"
		var rotations: int = int(_current_rotation / TAU)
		if rotations >= 2:
			trick_name = "%dx Spin" % rotations

		var points: int = 100 * rotations
		_register_trick(trick_name, points)

	if "flip" in _tricks_this_jump:
		_register_trick("Backflip", 150)

	if _tricks_this_jump.size() >= 2:
		_register_trick("Combo Trick", 200)

func _register_trick(trick_name: String, base_points: int) -> void:
	_combo += 1
	_combo_timer = combo_window

	var multiplier: float = 1.0 + (_combo - 1) * 0.5
	var total_points: int = int(float(base_points) * multiplier)

	trick_completed.emit(trick_name, total_points)
	combo_updated.emit(_combo, multiplier)

func get_combo() -> int:
	return _combo

func get_multiplier() -> float:
	return 1.0 + (_combo - 1) * 0.5
```

### 4. Checkpoint System

```gdscript
# CheckpointSystem.gd
extends Node

signal checkpoint_passed(index: int, correct_side: bool)
signal all_checkpoints_cleared
signal wrong_side_penalty

var _checkpoints: Array[Area2D] = []
var _next_checkpoint: int = 0
var _passed_count: int = 0
var _penalties: int = 0

func register_checkpoints(nodes: Array[Area2D]) -> void:
	_checkpoints = nodes
	_next_checkpoint = 0
	_passed_count = 0
	_penalties = 0

	for i: int in _checkpoints.size():
		var cp: Area2D = _checkpoints[i]
		cp.body_entered.connect(_on_checkpoint_entered.bind(i))

func _on_checkpoint_entered(body: Node2D, checkpoint_index: int) -> void:
	if checkpoint_index != _next_checkpoint:
		return

	var cp: Area2D = _checkpoints[checkpoint_index]
	var correct_side: bool = _check_pass_side(body, cp)

	_passed_count += 1
	_next_checkpoint += 1

	if not correct_side:
		_penalties += 1
		wrong_side_penalty.emit()
	else:
		# Speed boost for correct side
		if body.has_method("apply_boost"):
			body.apply_boost(1.0, 1.3)

	checkpoint_passed.emit(checkpoint_index, correct_side)

	if _next_checkpoint >= _checkpoints.size():
		all_checkpoints_cleared.emit()

func _check_pass_side(body: Node2D, checkpoint: Area2D) -> bool:
	# Checkpoints have a "pass_side" metadata: "left" or "right"
	var required_side: String = checkpoint.get_meta("pass_side", "right")
	var relative_x: float = body.global_position.x - checkpoint.global_position.x

	if required_side == "right":
		return relative_x > 0
	else:
		return relative_x < 0

func get_progress() -> float:
	if _checkpoints.is_empty():
		return 0.0
	return float(_passed_count) / float(_checkpoints.size())

func get_penalty_count() -> int:
	return _penalties
```

### 5. Race Manager

```gdscript
# RaceManager.gd
extends Node

signal race_started
signal race_finished(time: float, score: int, penalties: int)
signal lap_completed(lap: int, lap_time: float)
signal score_changed(score: int)

var _race_time: float = 0.0
var _score: int = 0
var _is_racing: bool = false
var _current_lap: int = 0
var _total_laps: int = 3
var _lap_start_time: float = 0.0

func _ready() -> void:
	CheckpointSystem.all_checkpoints_cleared.connect(_on_lap_complete)
	TrickSystem.trick_completed.connect(_on_trick)

func _process(delta: float) -> void:
	if _is_racing:
		_race_time += delta

func start_race(laps: int = 3) -> void:
	_total_laps = laps
	_current_lap = 0
	_race_time = 0.0
	_score = 0
	_lap_start_time = 0.0
	_is_racing = true
	race_started.emit()

func _on_lap_complete() -> void:
	_current_lap += 1
	var lap_time: float = _race_time - _lap_start_time
	_lap_start_time = _race_time
	lap_completed.emit(_current_lap, lap_time)

	if _current_lap >= _total_laps:
		_finish_race()
	else:
		# Reset checkpoints for next lap
		CheckpointSystem._next_checkpoint = 0
		CheckpointSystem._passed_count = 0

func _finish_race() -> void:
	_is_racing = false
	var penalties: int = CheckpointSystem.get_penalty_count()
	race_finished.emit(_race_time, _score, penalties)

func _on_trick(trick_name: String, points: int) -> void:
	_score += points
	score_changed.emit(_score)

func get_race_time() -> float:
	return _race_time

func get_formatted_time() -> String:
	var minutes: int = int(_race_time) / 60
	var seconds: int = int(_race_time) % 60
	var millis: int = int(fmod(_race_time, 1.0) * 100)
	return "%d:%02d.%02d" % [minutes, seconds, millis]
```

### 6. Camera Follow

```gdscript
# CameraFollow.gd
extends Camera2D

@export var follow_speed: float = 5.0
@export var look_ahead: float = 150.0
@export var vertical_offset: float = -100.0

var _target: Node2D
var _shake_intensity: float = 0.0
var _shake_timer: float = 0.0
var _zoom_target: Vector2 = Vector2.ONE

func _ready() -> void:
	_target = get_parent()

func _process(delta: float) -> void:
	if not _target:
		return

	# Target position with look-ahead
	var target_pos: Vector2 = _target.global_position
	target_pos.x += _target.velocity.x * 0.15  # Look ahead based on speed
	target_pos.y += vertical_offset

	global_position = global_position.lerp(target_pos, follow_speed * delta)

	# Screen shake
	if _shake_timer > 0.0:
		_shake_timer -= delta
		var offset: Vector2 = Vector2(
			randf_range(-_shake_intensity, _shake_intensity),
			randf_range(-_shake_intensity, _shake_intensity)
		)
		global_position += offset

	# Smooth zoom
	zoom = zoom.lerp(_zoom_target, delta * 3.0)

func shake(intensity: float, duration: float) -> void:
	_shake_intensity = intensity
	_shake_timer = duration

func zoom_in(amount: float, duration: float) -> void:
	_zoom_target = Vector2(1.0 + amount, 1.0 + amount)
	await get_tree().create_timer(duration).timeout
	_zoom_target = Vector2.ONE
```

### 7. Splash Effect

```gdscript
# SplashEffect.gd
extends Node2D

@onready var particles: GPUParticles2D = $Particles
@onready var splash_audio: AudioStreamPlayer2D = $SplashAudio

var _base_amount: int = 20

func trigger(force: float) -> void:
	var intensity: float = clampf(force / 20.0, 0.2, 1.0)
	particles.amount = int(float(_base_amount) * intensity)

	# Scale particle speed with force
	var mat: ParticleProcessMaterial = particles.process_material as ParticleProcessMaterial
	mat.initial_velocity_min = force * 2.0
	mat.initial_velocity_max = force * 4.0

	particles.emitting = true
	splash_audio.pitch_scale = randf_range(0.9, 1.1)
	splash_audio.volume_db = lerpf(-20.0, -5.0, intensity)
	splash_audio.play()

	# Self-cleanup
	await get_tree().create_timer(1.5).timeout
	queue_free()
```

### 8. Main Scene

```gdscript
# Main.gd
extends Node2D

@onready var water: Node2D = $WaterSurface
@onready var craft: CharacterBody2D = $WaterCraft
@onready var camera: Camera2D = $WaterCraft/Camera
@onready var hud: CanvasLayer = $HUD
@onready var time_label: Label = $HUD/TimeLabel
@onready var score_label: Label = $HUD/ScoreLabel
@onready var speed_bar: ProgressBar = $HUD/SpeedBar
@onready var combo_label: Label = $HUD/ComboLabel
@onready var lap_label: Label = $HUD/LapLabel

var splash_scene: PackedScene = preload("res://scenes/effects/Splash.tscn")
var popup_scene: PackedScene = preload("res://scenes/effects/ScorePopup.tscn")

func _ready() -> void:
	craft.splash.connect(_on_craft_splash)
	TrickSystem.trick_completed.connect(_on_trick_completed)
	TrickSystem.combo_updated.connect(_on_combo_updated)
	TrickSystem.combo_dropped.connect(_on_combo_dropped)
	RaceManager.score_changed.connect(_on_score_changed)
	RaceManager.lap_completed.connect(_on_lap_completed)
	RaceManager.race_finished.connect(_on_race_finished)
	CheckpointSystem.checkpoint_passed.connect(_on_checkpoint)
	CheckpointSystem.wrong_side_penalty.connect(_on_wrong_side)

	# Register checkpoints from scene
	var cps: Array[Area2D] = []
	for child: Node in $Checkpoints.get_children():
		if child is Area2D:
			cps.append(child as Area2D)
	CheckpointSystem.register_checkpoints(cps)

	RaceManager.start_race(3)

func _process(_delta: float) -> void:
	time_label.text = RaceManager.get_formatted_time()
	speed_bar.value = craft.get_speed_ratio() * 100.0

func _on_craft_splash(pos: Vector2, force: float) -> void:
	water.create_splash(pos.x, force)
	var splash_inst: Node2D = splash_scene.instantiate()
	add_child(splash_inst)
	splash_inst.global_position = pos
	splash_inst.trigger(force)

func _on_trick_completed(trick_name: String, points: int) -> void:
	var popup: Node2D = popup_scene.instantiate()
	add_child(popup)
	popup.global_position = craft.global_position + Vector2(0, -60)
	popup.setup(trick_name, points)
	camera.shake(3.0, 0.2)
	camera.zoom_in(0.05, 0.3)

func _on_combo_updated(combo: int, multiplier: float) -> void:
	combo_label.text = "x%d (%.1fx)" % [combo, multiplier]
	combo_label.visible = combo >= 2

func _on_combo_dropped() -> void:
	combo_label.visible = false

func _on_score_changed(score: int) -> void:
	score_label.text = str(score)

func _on_checkpoint(index: int, correct: bool) -> void:
	if correct:
		SfxManager.play("checkpoint_ok")
	else:
		SfxManager.play("checkpoint_miss")

func _on_wrong_side() -> void:
	# Flash penalty indicator
	$HUD/PenaltyFlash.visible = true
	await get_tree().create_timer(0.5).timeout
	$HUD/PenaltyFlash.visible = false

func _on_lap_completed(lap: int, lap_time: float) -> void:
	lap_label.text = "Lap %d" % (lap + 1)

func _on_race_finished(time: float, score: int, penalties: int) -> void:
	$HUD/ResultScreen.show_results(time, score, penalties)
```

---

## Scene Tree Reference

```
Main (Node2D)
+-- ParallaxBackground
|   +-- SkyLayer (ParallaxLayer)
|   +-- CloudLayer (ParallaxLayer)
|   +-- MountainLayer (ParallaxLayer)
+-- WaterSurface (Node2D)
|   +-- WaterPolygon (Polygon2D, blue gradient)
|   +-- SurfaceLine (Line2D, white wave caps)
+-- WaterCraft (CharacterBody2D)
|   +-- Sprite2D (craft visual)
|   +-- CollisionShape2D
|   +-- Camera (Camera2D)
|   +-- TrickSystem (Node)
|   +-- WakeParticles (GPUParticles2D)
+-- Checkpoints (Node2D)
|   +-- CP_01 (Area2D, meta pass_side="right")
|   +-- CP_02 (Area2D, meta pass_side="left")
|   +-- ... (alternating buoy sides)
+-- Obstacles (Node2D)
|   +-- Buoy instances (StaticBody2D)
|   +-- Rock instances (StaticBody2D)
+-- Ramps (Node2D)
|   +-- Ramp instances (StaticBody2D, angled for jumps)
+-- HUD (CanvasLayer)
|   +-- TimeLabel, ScoreLabel, SpeedBar
|   +-- ComboLabel, LapLabel
|   +-- PenaltyFlash (ColorRect, red)
|   +-- ResultScreen (Control)
```

---

## Input Actions

| Action | Key | Context |
|--------|-----|---------|
| move_left | A / Left Arrow | Steer left |
| move_right | D / Right Arrow | Steer right |
| move_up | W / Up Arrow | Jump / launch from water |
| dive | S / Down Arrow | Dive into water |
| trick | Space | Perform trick while airborne |
| pause | Escape | Pause menu |

---

## Testing Checklist

- [ ] Water surface waves propagate left and right from splash point
- [ ] Waves dampen over time (not infinite oscillation)
- [ ] Craft floats at surface level with buoyancy
- [ ] Craft sinks when diving, launches when jumping
- [ ] Splash particles trigger on water entry with force-proportional intensity
- [ ] Tricks register correctly: spin (rotation), flip (vertical)
- [ ] Combo counter increments and timer resets on each trick
- [ ] Checkpoints must be passed in order; wrong order ignored
- [ ] Correct buoy side grants speed boost; wrong side gives penalty
- [ ] Laps count correctly; race ends after configured lap count
- [ ] Camera follows with look-ahead; screen shakes on tricks
- [ ] Score popups display and float upward
- [ ] Race timer formats correctly (MM:SS.ms)

---

## Common Mistakes

- **Spring constant too high** (>0.05): Water oscillates wildly. Keep 0.01-0.03
- **No wave damping**: Causes infinite energy. Always apply damping (0.02-0.06) per frame
- **Player oscillating at surface**: Buoyancy transition at surface boundary needs smoothing; use depth-proportional force clamped to max
- **Score popups never cleaned up**: Always `queue_free()` after tween completes
- **Checkpoint triggers too small**: Make Area2D wide enough that the craft can't skip through at max speed
- **Camera too tight**: Set look-ahead to at least 10-15% of screen width based on velocity
- **No splash on re-entry**: Track water enter/exit transitions explicitly; splash on enter only
- **Wave spread without multiple passes**: Single pass creates asymmetric waves; use 4-8 passes
