# Psychological Horror Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document provides a complete technical specification for implementing a psychological horror game in Godot 4.6 / 4.7. It covers:

- First-person exploration with tension-aware movement
- Sanity system with progressive visual/audio degradation
- Horror event scheduling with tension curve management
- Resource scarcity (light sources, batteries, matches)
- Environmental storytelling through interactable objects
- Audio layering for atmospheric horror
- Safe room / checkpoint system

---

## Architecture

### Design Principles

1. **Tension Flow**: Horror operates on a tighten-then-release curve; never constant maximum fear
2. **Signal-Driven Events**: Horror triggers propagate through signals, enabling modular scare design
3. **Data-Driven Scares**: Horror events, room configs, and tension parameters in Resource files
4. **No Direct Combat**: Player power comes from flight, hiding, and resource management
5. **Sanity as Lens**: Sanity level modifies perception, not health; low sanity distorts reality

### Recommended Directory Structure

```
your_horror_game/
+-- config/
|   +-- game_config.tres
|   +-- rooms/
|   |   +-- hallway_01.tres
|   |   +-- basement.tres
|   |   +-- attic.tres
|   +-- horror_events/
|   |   +-- whisper.tres
|   |   +-- shadow_figure.tres
|   |   +-- door_slam.tres
|   |   +-- hallucination_01.tres
|   +-- light_sources/
|       +-- lantern.tres
|       +-- match.tres
|       +-- flashlight.tres
+-- scripts/
|   +-- autoload/
|   |   +-- SanityManager.gd
|   |   +-- TensionManager.gd
|   |   +-- HorrorEventManager.gd
|   |   +-- AudioLayerManager.gd
|   |   +-- LightResourceManager.gd
|   +-- player/
|   |   +-- PlayerController.gd
|   |   +-- PlayerCamera.gd
|   |   +-- PlayerInteraction.gd
|   |   +-- PlayerBreathing.gd
|   +-- horror/
|   |   +-- HorrorEvent.gd
|   |   +-- HorrorTrigger.gd
|   |   +-- Hallucination.gd
|   |   +-- ShadowFigure.gd
|   |   +-- EnvironmentalScare.gd
|   +-- environment/
|   |   +-- InteractableObject.gd
|   |   +-- Door.gd
|   |   +-- LightSource.gd
|   |   +-- HidingSpot.gd
|   |   +-- Note.gd
|   |   +-- SafeRoom.gd
|   +-- effects/
|   |   +-- SanityEffects.gd
|   |   +-- ScreenDistortion.gd
|   |   +-- AudioDistortion.gd
|   +-- ui/
|       +-- HorrorHUD.gd
|       +-- NoteViewer.gd
|       +-- InventoryUI.gd
+-- scenes/
|   +-- Main.tscn
|   +-- player/
|   |   +-- Player.tscn
|   +-- rooms/
|   |   +-- Hallway.tscn
|   |   +-- Basement.tscn
|   +-- horror/
|   |   +-- ShadowFigure.tscn
|   |   +-- Hallucination.tscn
|   +-- environment/
|   |   +-- Door.tscn
|   |   +-- LightSource.tscn
|   |   +-- HidingSpot.tscn
|   +-- ui/
+-- shaders/
|   +-- sanity_distortion.gdshader
|   +-- vignette.gdshader
|   +-- chromatic_aberration.gdshader
+-- assets/
```

### Autoload Order

```gdscript
AudioLayerManager = "res://scripts/autoload/AudioLayerManager.gd"
SanityManager = "res://scripts/autoload/SanityManager.gd"
TensionManager = "res://scripts/autoload/TensionManager.gd"
HorrorEventManager = "res://scripts/autoload/HorrorEventManager.gd"
LightResourceManager = "res://scripts/autoload/LightResourceManager.gd"
```

### Collision Layers

| Layer | Name | Purpose |
|-------|------|---------|
| 1 | World | Static geometry, walls, floors |
| 2 | Player | Player character |
| 3 | Interactables | Doors, notes, items |
| 4 | Triggers | Horror event trigger zones |
| 5 | HidingSpots | Areas where player can hide |

### Signal Flow

```
TensionManager.tension_changed(level) --> HorrorEventManager (schedules events)
                                      --> AudioLayerManager (adjusts layers)
                                      --> SanityManager (modifies drain rate)

SanityManager.sanity_changed(value)   --> SanityEffects (visual distortion)
                                      --> PlayerBreathing (breathing intensity)
                                      --> HorrorEventManager (unlocks hallucinations)

HorrorEventManager.event_triggered(event) --> EnvironmentalScare / Hallucination / ShadowFigure
                                           --> AudioLayerManager (stinger)
                                           --> TensionManager (spike)

PlayerInteraction.item_collected(item)    --> LightResourceManager (if light source)
                                          --> TensionManager (brief relief)
```

---

## Core Systems

### 1. Sanity System

The sanity system is the perceptual lens through which the player experiences horror. Low sanity does not kill the player directly but distorts reality, making navigation and puzzle-solving harder.

```gdscript
# SanityManager.gd
extends Node

signal sanity_changed(value: float)
signal sanity_threshold_crossed(threshold: String)
signal sanity_depleted

const MAX_SANITY: float = 100.0
const DRAIN_IN_DARK: float = 2.0       # per second
const DRAIN_NEAR_HORROR: float = 5.0   # per second
const RECOVERY_IN_LIGHT: float = 1.5   # per second
const RECOVERY_IN_SAFE: float = 4.0    # per second

var current_sanity: float = MAX_SANITY
var _drain_multiplier: float = 1.0
var _is_in_dark: bool = false
var _is_near_horror: bool = false
var _is_in_safe_room: bool = false
var _is_in_light: bool = false

# Thresholds trigger specific effect tiers
var _thresholds: Dictionary = {
	"mild": 75.0,
	"moderate": 50.0,
	"severe": 25.0,
	"critical": 10.0
}
var _crossed_thresholds: Array[String] = []

func _process(delta: float) -> void:
	var previous: float = current_sanity

	if _is_in_safe_room:
		current_sanity = minf(current_sanity + RECOVERY_IN_SAFE * delta, MAX_SANITY)
	elif _is_in_light:
		current_sanity = minf(current_sanity + RECOVERY_IN_LIGHT * delta, MAX_SANITY)
	else:
		var drain: float = 0.0
		if _is_in_dark:
			drain += DRAIN_IN_DARK
		if _is_near_horror:
			drain += DRAIN_NEAR_HORROR
		current_sanity = maxf(current_sanity - drain * _drain_multiplier * delta, 0.0)

	if not is_equal_approx(previous, current_sanity):
		sanity_changed.emit(current_sanity)
		_check_thresholds()

	if current_sanity <= 0.0 and previous > 0.0:
		sanity_depleted.emit()

func _check_thresholds() -> void:
	for key: String in _thresholds:
		var val: float = _thresholds[key]
		if current_sanity <= val and key not in _crossed_thresholds:
			_crossed_thresholds.append(key)
			sanity_threshold_crossed.emit(key)
		elif current_sanity > val and key in _crossed_thresholds:
			_crossed_thresholds.erase(key)

func set_in_dark(value: bool) -> void:
	_is_in_dark = value

func set_near_horror(value: bool) -> void:
	_is_near_horror = value

func set_in_safe_room(value: bool) -> void:
	_is_in_safe_room = value

func set_in_light(value: bool) -> void:
	_is_in_light = value

func apply_shock(amount: float) -> void:
	current_sanity = maxf(current_sanity - amount, 0.0)
	sanity_changed.emit(current_sanity)
	_check_thresholds()

func restore(amount: float) -> void:
	current_sanity = minf(current_sanity + amount, MAX_SANITY)
	sanity_changed.emit(current_sanity)

func get_normalized() -> float:
	return current_sanity / MAX_SANITY
```

### 2. Tension Manager

Controls the horror pacing curve: tighten tension gradually, then release partially. Never sustain maximum tension.

```gdscript
# TensionManager.gd
extends Node

signal tension_changed(level: float)
signal tension_peak_reached
signal tension_released

const MAX_TENSION: float = 1.0
const NATURAL_DECAY: float = 0.02      # per second, baseline relaxation
const SAFE_ROOM_DECAY: float = 0.15    # rapid decay in safe rooms

var current_tension: float = 0.0
var _peak_threshold: float = 0.85
var _peak_reached: bool = false
var _decay_rate: float = NATURAL_DECAY
var _locked: bool = false  # lock during scripted sequences

func _process(delta: float) -> void:
	if _locked:
		return

	# Natural decay toward baseline
	if current_tension > 0.0:
		current_tension = maxf(current_tension - _decay_rate * delta, 0.0)
		tension_changed.emit(current_tension)

	if _peak_reached and current_tension < 0.3:
		_peak_reached = false
		tension_released.emit()

func add_tension(amount: float) -> void:
	var previous: float = current_tension
	current_tension = minf(current_tension + amount, MAX_TENSION)
	tension_changed.emit(current_tension)

	if current_tension >= _peak_threshold and not _peak_reached:
		_peak_reached = true
		tension_peak_reached.emit()

func set_tension(value: float) -> void:
	current_tension = clampf(value, 0.0, MAX_TENSION)
	tension_changed.emit(current_tension)

func enter_safe_room() -> void:
	_decay_rate = SAFE_ROOM_DECAY

func exit_safe_room() -> void:
	_decay_rate = NATURAL_DECAY

func lock() -> void:
	_locked = true

func unlock() -> void:
	_locked = false

func get_tension_tier() -> String:
	if current_tension < 0.25:
		return "calm"
	elif current_tension < 0.5:
		return "uneasy"
	elif current_tension < 0.75:
		return "tense"
	else:
		return "terrified"
```

### 3. Horror Event Manager

Schedules and executes horror events based on tension level, room context, and player progression. Events are data-driven via Resource files.

```gdscript
# HorrorEventConfig.gd
class_name HorrorEventConfig
extends Resource

@export var event_id: String = ""
@export var event_type: String = "environmental"  # environmental, hallucination, entity, sound
@export var min_tension: float = 0.3
@export var sanity_cost: float = 5.0
@export var tension_spike: float = 0.15
@export var cooldown: float = 30.0
@export var scene_path: String = ""
@export var audio_stinger: String = ""
@export var one_shot: bool = false  # only triggers once per playthrough
```

```gdscript
# HorrorEventManager.gd
extends Node

signal event_triggered(config: HorrorEventConfig)
signal event_completed(event_id: String)

var _event_pool: Array[HorrorEventConfig] = []
var _cooldowns: Dictionary = {}  # event_id -> time remaining
var _triggered_one_shots: Array[String] = []
var _current_room_events: Array[HorrorEventConfig] = []
var _active_event: HorrorEventConfig = null
var _check_interval: float = 5.0
var _check_timer: float = 0.0

func _ready() -> void:
	TensionManager.tension_peak_reached.connect(_on_tension_peak)

func _process(delta: float) -> void:
	# Update cooldowns
	for key: String in _cooldowns.keys():
		_cooldowns[key] -= delta
		if _cooldowns[key] <= 0.0:
			_cooldowns.erase(key)

	# Periodic event check
	_check_timer -= delta
	if _check_timer <= 0.0 and _active_event == null:
		_check_timer = _check_interval
		_try_trigger_event()

func register_room_events(events: Array[HorrorEventConfig]) -> void:
	_current_room_events = events

func clear_room_events() -> void:
	_current_room_events.clear()

func _try_trigger_event() -> void:
	var tension: float = TensionManager.current_tension
	var sanity: float = SanityManager.get_normalized()

	var candidates: Array[HorrorEventConfig] = []
	for config: HorrorEventConfig in _current_room_events:
		if config.event_id in _cooldowns:
			continue
		if config.one_shot and config.event_id in _triggered_one_shots:
			continue
		if tension < config.min_tension:
			continue
		# Hallucinations only at low sanity
		if config.event_type == "hallucination" and sanity > 0.5:
			continue
		candidates.append(config)

	if candidates.is_empty():
		return

	# Weight toward higher tension events when tension is high
	var selected: HorrorEventConfig = candidates[randi() % candidates.size()]
	_execute_event(selected)

func _execute_event(config: HorrorEventConfig) -> void:
	_active_event = config
	_cooldowns[config.event_id] = config.cooldown

	if config.one_shot:
		_triggered_one_shots.append(config.event_id)

	SanityManager.apply_shock(config.sanity_cost)
	TensionManager.add_tension(config.tension_spike)

	event_triggered.emit(config)

func complete_event() -> void:
	if _active_event:
		event_completed.emit(_active_event.event_id)
		_active_event = null

func _on_tension_peak() -> void:
	# Force a scare at peak tension for maximum impact
	_check_timer = 0.0
```

### 4. Audio Layer Manager

Layered audio system that dynamically mixes ambient, tension, and horror layers based on game state.

```gdscript
# AudioLayerManager.gd
extends Node

signal layer_changed(layer_name: String, volume: float)

# Audio buses: Master -> Ambient, Tension, Horror, SFX, Music
const BUS_AMBIENT: String = "Ambient"
const BUS_TENSION: String = "Tension"
const BUS_HORROR: String = "Horror"
const BUS_SFX: String = "SFX"

var _ambient_player: AudioStreamPlayer
var _tension_player: AudioStreamPlayer
var _drone_player: AudioStreamPlayer
var _stinger_player: AudioStreamPlayer

var _base_ambient_db: float = -10.0
var _current_tension_db: float = -80.0
var _target_tension_db: float = -80.0

func _ready() -> void:
	_ambient_player = AudioStreamPlayer.new()
	_ambient_player.bus = BUS_AMBIENT
	add_child(_ambient_player)

	_tension_player = AudioStreamPlayer.new()
	_tension_player.bus = BUS_TENSION
	_tension_player.volume_db = -80.0
	add_child(_tension_player)

	_drone_player = AudioStreamPlayer.new()
	_drone_player.bus = BUS_TENSION
	_drone_player.volume_db = -80.0
	add_child(_drone_player)

	_stinger_player = AudioStreamPlayer.new()
	_stinger_player.bus = BUS_HORROR
	add_child(_stinger_player)

	TensionManager.tension_changed.connect(_on_tension_changed)
	SanityManager.sanity_changed.connect(_on_sanity_changed)

func _process(delta: float) -> void:
	# Smooth volume transitions
	_current_tension_db = lerpf(_current_tension_db, _target_tension_db, delta * 2.0)
	_tension_player.volume_db = _current_tension_db

func set_ambient(stream: AudioStream) -> void:
	_ambient_player.stream = stream
	_ambient_player.volume_db = _base_ambient_db
	_ambient_player.play()

func set_tension_loop(stream: AudioStream) -> void:
	_tension_player.stream = stream
	_tension_player.play()

func set_drone(stream: AudioStream) -> void:
	_drone_player.stream = stream
	_drone_player.play()

func play_stinger(stream: AudioStream) -> void:
	_stinger_player.stream = stream
	_stinger_player.play()

func _on_tension_changed(level: float) -> void:
	# Map tension 0-1 to volume -80 to -5 dB
	_target_tension_db = lerpf(-80.0, -5.0, level)

	# Reduce ambient clarity at high tension
	var ambient_reduction: float = level * 8.0
	_ambient_player.volume_db = _base_ambient_db - ambient_reduction

func _on_sanity_changed(value: float) -> void:
	var normalized: float = value / SanityManager.MAX_SANITY
	# Low sanity: drone gets louder, ambient gets muffled
	var drone_target: float = lerpf(-5.0, -80.0, normalized)
	_drone_player.volume_db = drone_target
```

### 5. Player Controller (First-Person Horror)

Slow, deliberate movement that enhances vulnerability. No sprinting by default; movement speed decreases with low sanity.

```gdscript
# PlayerController.gd
extends CharacterBody3D

signal entered_hiding_spot(spot: Node3D)
signal exited_hiding_spot
signal interacted_with(object: Node3D)

const BASE_SPEED: float = 2.5
const CROUCH_SPEED: float = 1.2
const MOUSE_SENSITIVITY: float = 0.002
const HEAD_BOB_FREQ: float = 1.4
const HEAD_BOB_AMP: float = 0.02

@export var gravity: float = 9.8

@onready var camera: Camera3D = $Head/Camera3D
@onready var head: Node3D = $Head
@onready var interact_ray: RayCast3D = $Head/Camera3D/InteractRay
@onready var light_detector: Area3D = $LightDetector

var _head_bob_time: float = 0.0
var _is_crouching: bool = false
var _is_hiding: bool = false
var _current_hiding_spot: Node3D = null

func _ready() -> void:
	Input.set_mouse_mode(Input.MOUSE_MODE_CAPTURED)
	SanityManager.sanity_threshold_crossed.connect(_on_sanity_threshold)

func _unhandled_input(event: InputEvent) -> void:
	if _is_hiding:
		if event.is_action_pressed("interact"):
			_exit_hiding()
		return

	if event is InputEventMouseMotion:
		var motion: InputEventMouseMotion = event as InputEventMouseMotion
		rotate_y(-motion.relative.x * MOUSE_SENSITIVITY)
		head.rotate_x(-motion.relative.y * MOUSE_SENSITIVITY)
		head.rotation.x = clampf(head.rotation.x, -PI / 2.0, PI / 2.0)

	if event.is_action_pressed("interact"):
		_try_interact()

	if event.is_action_pressed("crouch"):
		_is_crouching = !_is_crouching

func _physics_process(delta: float) -> void:
	if _is_hiding:
		return

	# Gravity
	if not is_on_floor():
		velocity.y -= gravity * delta

	# Movement
	var speed: float = CROUCH_SPEED if _is_crouching else BASE_SPEED
	# Sanity affects movement speed
	var sanity_factor: float = lerpf(0.6, 1.0, SanityManager.get_normalized())
	speed *= sanity_factor

	var input_dir: Vector2 = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
	var direction: Vector3 = (transform.basis * Vector3(input_dir.x, 0.0, input_dir.y)).normalized()

	if direction != Vector3.ZERO:
		velocity.x = direction.x * speed
		velocity.z = direction.z * speed
		_apply_head_bob(delta)
	else:
		velocity.x = move_toward(velocity.x, 0.0, speed)
		velocity.z = move_toward(velocity.z, 0.0, speed)

	move_and_slide()

	# Light detection
	var in_light: bool = _check_light_exposure()
	SanityManager.set_in_light(in_light)
	SanityManager.set_in_dark(not in_light)

func _apply_head_bob(delta: float) -> void:
	_head_bob_time += delta * HEAD_BOB_FREQ
	var bob_offset: float = sin(_head_bob_time * TAU) * HEAD_BOB_AMP
	camera.position.y = bob_offset

func _try_interact() -> void:
	if not interact_ray.is_colliding():
		return
	var target: Node3D = interact_ray.get_collider() as Node3D
	if target == null:
		return

	if target.has_method("interact"):
		target.interact(self)
		interacted_with.emit(target)

	if target.is_in_group("hiding_spots"):
		_enter_hiding(target)

func _enter_hiding(spot: Node3D) -> void:
	_is_hiding = true
	_current_hiding_spot = spot
	# Smooth camera transition to hiding position
	var tween: Tween = create_tween()
	tween.tween_property(self, "global_position", spot.global_position, 0.5)
	entered_hiding_spot.emit(spot)

func _exit_hiding() -> void:
	_is_hiding = false
	_current_hiding_spot = null
	exited_hiding_spot.emit()

func _check_light_exposure() -> bool:
	# Check overlapping light areas
	return light_detector.get_overlapping_areas().size() > 0

func _on_sanity_threshold(threshold: String) -> void:
	match threshold:
		"severe":
			# Camera starts slight random sway
			HEAD_BOB_AMP = 0.04
		"critical":
			HEAD_BOB_AMP = 0.06
```

### 6. Sanity Visual Effects

Post-processing effects driven by sanity level using screen-space shaders.

```gdscript
# SanityEffects.gd
extends Node

@onready var color_rect: ColorRect = $SanityOverlay
@onready var vignette_rect: ColorRect = $VignetteOverlay

var _distortion_material: ShaderMaterial
var _vignette_material: ShaderMaterial

# Effect intensity curves per threshold
var _chromatic_aberration: float = 0.0
var _noise_intensity: float = 0.0
var _vignette_strength: float = 0.2
var _hallucination_chance: float = 0.0

func _ready() -> void:
	_distortion_material = color_rect.material as ShaderMaterial
	_vignette_material = vignette_rect.material as ShaderMaterial
	SanityManager.sanity_changed.connect(_on_sanity_changed)
	SanityManager.sanity_threshold_crossed.connect(_on_threshold_crossed)

func _on_sanity_changed(value: float) -> void:
	var normalized: float = value / SanityManager.MAX_SANITY
	var insanity: float = 1.0 - normalized  # 0 = sane, 1 = insane

	# Chromatic aberration scales with insanity
	_chromatic_aberration = insanity * 0.008
	_distortion_material.set_shader_parameter("aberration_amount", _chromatic_aberration)

	# Screen noise
	_noise_intensity = insanity * 0.15
	_distortion_material.set_shader_parameter("noise_intensity", _noise_intensity)

	# Vignette tightens
	_vignette_strength = lerpf(0.2, 0.7, insanity)
	_vignette_material.set_shader_parameter("vignette_strength", _vignette_strength)

	# Desaturation at low sanity
	var saturation: float = lerpf(1.0, 0.3, insanity)
	_distortion_material.set_shader_parameter("saturation", saturation)

func _on_threshold_crossed(threshold: String) -> void:
	match threshold:
		"mild":
			# Subtle corner shadows
			_vignette_material.set_shader_parameter("pulse_enabled", true)
		"moderate":
			# Occasional screen flicker
			_start_flicker(0.5, 3)
		"severe":
			# Persistent visual noise, objects may shift
			_distortion_material.set_shader_parameter("warp_enabled", true)
		"critical":
			# Heavy distortion, near-blackout vignette
			_distortion_material.set_shader_parameter("warp_strength", 0.02)

func _start_flicker(duration: float, count: int) -> void:
	var tween: Tween = create_tween()
	for i: int in count:
		tween.tween_property(color_rect, "modulate:a", 0.8, 0.03)
		tween.tween_property(color_rect, "modulate:a", 0.0, 0.03)
	tween.tween_property(color_rect, "modulate:a", 0.0, duration)
```

### 7. Sanity Distortion Shader

```glsl
// sanity_distortion.gdshader
shader_type canvas_item;

uniform float aberration_amount : hint_range(0.0, 0.02) = 0.0;
uniform float noise_intensity : hint_range(0.0, 0.5) = 0.0;
uniform float saturation : hint_range(0.0, 1.0) = 1.0;
uniform bool warp_enabled = false;
uniform float warp_strength : hint_range(0.0, 0.05) = 0.0;
uniform float time_scale : hint_range(0.0, 5.0) = 1.0;

float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void fragment() {
    vec2 uv = UV;

    // Screen warp at severe insanity
    if (warp_enabled) {
        float t = TIME * time_scale;
        uv.x += sin(uv.y * 10.0 + t) * warp_strength;
        uv.y += cos(uv.x * 8.0 + t * 0.7) * warp_strength * 0.5;
    }

    // Chromatic aberration
    float r = texture(TEXTURE, uv + vec2(aberration_amount, 0.0)).r;
    float g = texture(TEXTURE, uv).g;
    float b = texture(TEXTURE, uv - vec2(aberration_amount, 0.0)).b;
    vec3 color = vec3(r, g, b);

    // Film grain noise
    if (noise_intensity > 0.0) {
        float noise = hash(uv * vec2(TIME * 100.0, TIME * 100.0)) * noise_intensity;
        color += vec3(noise) - vec3(noise_intensity * 0.5);
    }

    // Desaturation
    float gray = dot(color, vec3(0.299, 0.587, 0.114));
    color = mix(vec3(gray), color, saturation);

    COLOR = vec4(color, 1.0);
}
```

### 8. Light Resource Manager

Manages finite light sources (lantern fuel, matches, flashlight batteries). Darkness drains sanity, creating resource tension.

```gdscript
# LightResourceManager.gd
extends Node

signal light_source_changed(source_type: String, remaining: float)
signal light_source_depleted(source_type: String)
signal light_toggled(is_on: bool)

var _active_source: String = ""
var _sources: Dictionary = {}  # type -> { remaining: float, max: float, drain_rate: float }
var _light_on: bool = false

func _ready() -> void:
	# Default light sources
	_sources["lantern"] = { "remaining": 120.0, "max": 120.0, "drain_rate": 1.0 }
	_sources["flashlight"] = { "remaining": 300.0, "max": 300.0, "drain_rate": 1.0 }
	_sources["match"] = { "remaining": 5.0, "max": 5.0, "drain_rate": 0.5 }

func _process(delta: float) -> void:
	if not _light_on or _active_source.is_empty():
		return

	if _active_source not in _sources:
		return

	var source: Dictionary = _sources[_active_source]
	source["remaining"] -= source["drain_rate"] * delta

	if source["remaining"] <= 0.0:
		source["remaining"] = 0.0
		_light_on = false
		light_source_depleted.emit(_active_source)
		light_toggled.emit(false)

	light_source_changed.emit(_active_source, source["remaining"])

func toggle_light() -> void:
	if _active_source.is_empty():
		return
	if not _light_on and _sources[_active_source]["remaining"] <= 0.0:
		return
	_light_on = !_light_on
	light_toggled.emit(_light_on)

func set_active_source(source_type: String) -> void:
	if source_type in _sources:
		_active_source = source_type

func add_fuel(source_type: String, amount: float) -> void:
	if source_type in _sources:
		var source: Dictionary = _sources[source_type]
		source["remaining"] = minf(source["remaining"] + amount, source["max"])
		light_source_changed.emit(source_type, source["remaining"])

func get_remaining(source_type: String) -> float:
	if source_type in _sources:
		return _sources[source_type]["remaining"]
	return 0.0

func is_light_on() -> bool:
	return _light_on
```

### 9. Environmental Storytelling - Note System

```gdscript
# Note.gd
extends StaticBody3D

signal note_read(note_id: String, content: String)

@export var note_id: String = ""
@export_multiline var note_content: String = ""
@export var note_title: String = "Note"
@export var sanity_effect: float = 0.0  # negative = drain, positive = restore
@export var tension_effect: float = 0.0

@onready var mesh: MeshInstance3D = $MeshInstance3D
@onready var highlight_area: Area3D = $HighlightArea

var _is_read: bool = false
var _highlight_material: StandardMaterial3D

func _ready() -> void:
	_highlight_material = StandardMaterial3D.new()
	_highlight_material.emission_enabled = true
	_highlight_material.emission = Color(0.8, 0.7, 0.4)
	_highlight_material.emission_energy_multiplier = 0.3

func interact(player: Node3D) -> void:
	if _is_read:
		# Re-read allowed
		note_read.emit(note_id, note_content)
		return

	_is_read = true
	note_read.emit(note_id, note_content)

	if sanity_effect != 0.0:
		if sanity_effect > 0.0:
			SanityManager.restore(sanity_effect)
		else:
			SanityManager.apply_shock(absf(sanity_effect))

	if tension_effect != 0.0:
		TensionManager.add_tension(tension_effect)

func highlight(enabled: bool) -> void:
	if enabled:
		mesh.material_overlay = _highlight_material
	else:
		mesh.material_overlay = null
```

### 10. Safe Room System

Safe rooms provide tension relief, sanity recovery, and save points.

```gdscript
# SafeRoom.gd
extends Area3D

signal player_entered_safe_room
signal player_exited_safe_room

@export var ambient_stream: AudioStream
@export var recovery_multiplier: float = 1.0

var _player_inside: bool = false
var _original_ambient: AudioStream

func _ready() -> void:
	body_entered.connect(_on_body_entered)
	body_exited.connect(_on_body_exited)

func _on_body_entered(body: Node3D) -> void:
	if body.is_in_group("player"):
		_player_inside = true
		SanityManager.set_in_safe_room(true)
		TensionManager.enter_safe_room()
		HorrorEventManager.clear_room_events()

		if ambient_stream:
			_original_ambient = AudioLayerManager._ambient_player.stream
			AudioLayerManager.set_ambient(ambient_stream)

		player_entered_safe_room.emit()

func _on_body_exited(body: Node3D) -> void:
	if body.is_in_group("player"):
		_player_inside = false
		SanityManager.set_in_safe_room(false)
		TensionManager.exit_safe_room()

		if _original_ambient:
			AudioLayerManager.set_ambient(_original_ambient)

		player_exited_safe_room.emit()
```

### 11. Shadow Figure (Horror Entity)

Non-combat horror entity that appears at the edge of vision and disappears when looked at directly.

```gdscript
# ShadowFigure.gd
extends Node3D

signal figure_spotted
signal figure_vanished

@export var appear_duration: float = 3.0
@export var sanity_drain_per_second: float = 3.0
@export var fade_speed: float = 2.0
@export var detection_angle: float = 30.0  # degrees, player looking within this angle = vanish

@onready var mesh: MeshInstance3D = $MeshInstance3D
@onready var vanish_timer: Timer = $VanishTimer

var _is_active: bool = false
var _opacity: float = 0.0
var _material: StandardMaterial3D
var _player: Node3D

func _ready() -> void:
	_material = mesh.get_active_material(0).duplicate() as StandardMaterial3D
	_material.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	mesh.set_surface_override_material(0, _material)
	visible = false

	vanish_timer.timeout.connect(_on_vanish_timeout)

func activate(player: Node3D) -> void:
	_player = player
	_is_active = true
	visible = true
	_opacity = 0.0
	vanish_timer.start(appear_duration)
	figure_spotted.emit()

func _process(delta: float) -> void:
	if not _is_active:
		return

	# Fade in
	if _opacity < 0.7:
		_opacity = minf(_opacity + delta * 0.5, 0.7)
	_material.albedo_color.a = _opacity

	# Always face away from player slightly (unsettling)
	if _player:
		look_at(_player.global_position)
		rotate_y(PI)

		# Check if player is looking directly at figure
		var to_figure: Vector3 = (global_position - _player.global_position).normalized()
		var player_forward: Vector3 = -_player.global_basis.z.normalized()
		var angle: float = rad_to_deg(to_figure.angle_to(player_forward))

		if angle < detection_angle:
			_vanish()
		else:
			# Drain sanity while visible but not looked at
			SanityManager.apply_shock(sanity_drain_per_second * delta)

func _vanish() -> void:
	_is_active = false
	var tween: Tween = create_tween()
	tween.tween_property(_material, "albedo_color:a", 0.0, 0.3)
	tween.tween_callback(func() -> void:
		visible = false
		figure_vanished.emit()
		HorrorEventManager.complete_event()
	)

func _on_vanish_timeout() -> void:
	if _is_active:
		_vanish()
```

### 12. Main Scene Integration

```gdscript
# Main.gd
extends Node3D

@onready var player: CharacterBody3D = $Player
@onready var sanity_effects: Node = $SanityEffects
@onready var note_viewer: Control = $HUD/NoteViewer
@onready var interact_prompt: Label = $HUD/InteractPrompt
@onready var light_indicator: TextureRect = $HUD/LightIndicator
@onready var sanity_vignette: ColorRect = $HUD/SanityVignette

var _current_room_id: String = ""

func _ready() -> void:
	# Connect core systems
	SanityManager.sanity_depleted.connect(_on_sanity_depleted)
	TensionManager.tension_released.connect(_on_tension_released)
	HorrorEventManager.event_triggered.connect(_on_horror_event)
	LightResourceManager.light_toggled.connect(_on_light_toggled)
	LightResourceManager.light_source_depleted.connect(_on_light_depleted)

	# Player signals
	player.interacted_with.connect(_on_player_interacted)
	player.entered_hiding_spot.connect(_on_player_hiding)
	player.exited_hiding_spot.connect(_on_player_unhiding)

	# Start ambient audio
	AudioLayerManager.set_ambient(preload("res://assets/audio/ambient_base.ogg"))
	AudioLayerManager.set_tension_loop(preload("res://assets/audio/tension_loop.ogg"))
	AudioLayerManager.set_drone(preload("res://assets/audio/drone_low.ogg"))

	Input.set_mouse_mode(Input.MOUSE_MODE_CAPTURED)

func _on_horror_event(config: HorrorEventConfig) -> void:
	match config.event_type:
		"environmental":
			# Door slam, light flicker, object movement
			_trigger_environmental(config)
		"hallucination":
			_spawn_hallucination(config)
		"entity":
			_spawn_shadow_figure(config)
		"sound":
			if config.audio_stinger:
				AudioLayerManager.play_stinger(load(config.audio_stinger))
			HorrorEventManager.complete_event()

func _trigger_environmental(config: HorrorEventConfig) -> void:
	AudioLayerManager.play_stinger(load(config.audio_stinger))
	# Specific environmental effects handled by room scripts
	HorrorEventManager.complete_event()

func _spawn_hallucination(config: HorrorEventConfig) -> void:
	if config.scene_path.is_empty():
		return
	var scene: PackedScene = load(config.scene_path) as PackedScene
	var instance: Node3D = scene.instantiate() as Node3D
	add_child(instance)

func _spawn_shadow_figure(config: HorrorEventConfig) -> void:
	var figure_scene: PackedScene = preload("res://scenes/horror/ShadowFigure.tscn")
	var figure: Node3D = figure_scene.instantiate()
	add_child(figure)
	# Position behind/beside player
	var offset: Vector3 = player.global_basis.x * ([-1.0, 1.0].pick_random() * 5.0)
	figure.global_position = player.global_position + offset + Vector3(0, 0, -8)
	figure.call("activate", player)

func _on_sanity_depleted() -> void:
	# Game over or blackout sequence
	var tween: Tween = create_tween()
	tween.tween_property(sanity_vignette, "modulate:a", 1.0, 2.0)
	tween.tween_callback(func() -> void:
		get_tree().change_scene_to_file("res://scenes/ui/GameOver.tscn")
	)

func _on_tension_released() -> void:
	# Brief moment of calm - good place for story beats
	pass

func _on_light_toggled(is_on: bool) -> void:
	light_indicator.visible = is_on

func _on_light_depleted(source: String) -> void:
	AudioLayerManager.play_stinger(preload("res://assets/audio/light_out.ogg"))

func _on_player_interacted(obj: Node3D) -> void:
	if obj is Note:
		var note: Note = obj as Note
		note_viewer.show_note(note.note_title, note.note_content)

func _on_player_hiding(spot: Node3D) -> void:
	interact_prompt.text = "Press E to leave hiding"
	interact_prompt.visible = true

func _on_player_unhiding() -> void:
	interact_prompt.visible = false
```

---

## Scene Tree Reference

```
Main (Node3D)
+-- WorldEnvironment (dark, fog enabled)
+-- DirectionalLight3D (very dim, moonlight)
+-- RoomGeometry (Node3D)
|   +-- Walls, Floor, Ceiling (StaticBody3D + MeshInstance3D)
|   +-- Furniture (StaticBody3D instances)
|   +-- LightSources (OmniLight3D / SpotLight3D, with Area3D for detection)
+-- Player (CharacterBody3D)
|   +-- CollisionShape3D
|   +-- Head (Node3D)
|   |   +-- Camera3D
|   |   |   +-- InteractRay (RayCast3D, 2.5m range)
|   |   +-- LanternLight (SpotLight3D, toggleable)
|   +-- LightDetector (Area3D, collision layer 1)
|   +-- PlayerBreathing (AudioStreamPlayer3D)
+-- Interactables (Node3D)
|   +-- Door instances (StaticBody3D + AnimationPlayer)
|   +-- Note instances (StaticBody3D)
|   +-- Item instances (pickups)
+-- HidingSpots (Node3D)
|   +-- Wardrobe (Area3D, group "hiding_spots")
|   +-- UnderDesk (Area3D, group "hiding_spots")
+-- HorrorTriggers (Node3D)
|   +-- TriggerZone instances (Area3D, one-shot or repeatable)
+-- SafeRoom (Area3D)
+-- SanityEffects (Node)
+-- HUD (CanvasLayer)
|   +-- SanityOverlay (ColorRect, shader)
|   +-- VignetteOverlay (ColorRect, shader)
|   +-- InteractPrompt (Label)
|   +-- LightIndicator (TextureRect)
|   +-- NoteViewer (Control, popup)
|   +-- SanityVignette (ColorRect, fade-to-black)
+-- Ambience (AudioStreamPlayer)
```

---

## Input Actions

| Action | Key | Context |
|--------|-----|---------|
| move_forward | W | Walk forward |
| move_back | S | Walk backward |
| move_left | A | Strafe left |
| move_right | D | Strafe right |
| interact | E | Interact / exit hiding |
| crouch | C | Toggle crouch |
| toggle_light | F | Toggle active light source |
| pause | Escape | Pause menu |

---

## Testing Checklist

- [ ] Sanity drains in darkness, recovers in light and safe rooms
- [ ] Sanity threshold effects appear at 75, 50, 25, 10
- [ ] Tension rises from events and decays naturally
- [ ] Horror events respect cooldowns and tension prerequisites
- [ ] Shadow figure vanishes when player looks directly at it
- [ ] Light sources deplete over time and sanity drains when depleted
- [ ] Notes are readable and affect sanity/tension as configured
- [ ] Safe rooms stop horror events and accelerate recovery
- [ ] Audio layers respond to tension and sanity changes
- [ ] Visual distortion shader scales with insanity level
- [ ] Player can hide and horror entities cannot detect hidden player
- [ ] Game over triggers when sanity reaches zero
- [ ] Head bob frequency and amplitude change with sanity

---

## Common Mistakes

- **Constant max tension**: Players become desensitized. Always allow tension release cycles
- **Too many jump scares**: Rely on dread and atmosphere, not startle reflexes
- **Sanity drain too fast**: Players should have 5-10 minutes before reaching "moderate" without lights
- **Light sources too abundant**: Scarcity creates tension; 2-3 sources per major area maximum
- **Safe rooms too frequent**: One per 15-20 minutes of gameplay
- **Horror events during menus/transitions**: Always check game state before triggering
- **Shadow figure spawning in player's direct view**: Spawn at peripheral angles (>60 degrees from forward)
- **Audio stingers without visual context**: Every sound scare should have a plausible source
