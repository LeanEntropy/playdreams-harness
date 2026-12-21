# Snipers Technical Design Document

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing a sniper shooter game in Godot 4.6 / 4.7 using GDScript.

---

## Directory Structure

```
res://
├── project.godot
├── scenes/
│   ├── main/
│   │   ├── game_manager.tscn
│   │   ├── mission_controller.tscn
│   │   └── main_menu.tscn
│   ├── player/
│   │   ├── sniper_player.tscn
│   │   ├── scope_camera.tscn
│   │   └── ghillie_suit.tscn
│   ├── weapons/
│   │   ├── sniper_rifle.tscn
│   │   ├── pistol.tscn
│   │   └── binoculars.tscn
│   ├── ballistics/
│   │   ├── bullet.tscn
│   │   └── tracer.tscn
│   ├── targets/
│   │   ├── target_base.tscn
│   │   ├── enemy_soldier.tscn
│   │   └── target_dummy.tscn
│   ├── environment/
│   │   ├── wind_zone.tscn
│   │   └── sound_mask.tscn
│   ├── killcam/
│   │   └── killcam_controller.tscn
│   └── ui/
│       ├── scope_overlay.tscn
│       ├── wind_indicator.tscn
│       └── mission_hud.tscn
├── scripts/
│   ├── core/
│   │   ├── mission_manager.gd
│   │   └── stealth_manager.gd
│   ├── ballistics/
│   │   ├── ballistics_system.gd
│   │   └── wind_system.gd
│   ├── player/
│   │   ├── sniper_controller.gd
│   │   └── scope_controller.gd
│   ├── killcam/
│   │   └── killcam_controller.gd
│   └── ai/
│       ├── enemy_ai.gd
│       └── detection_system.gd
├── resources/
│   ├── rifles/
│   └── missions/
└── data/
    ├── rifles.json
    ├── missions.json
    └── ballistics.json
```

---

## Core Systems

### Ballistics System

```gdscript
# scripts/ballistics/ballistics_system.gd
class_name BallisticsSystem
extends Node

signal bullet_fired(bullet: Node3D)
signal bullet_hit(bullet: Node3D, target: Node3D, position: Vector3)

const GRAVITY: float = 9.81

@export var wind_system: WindSystem
@export var air_resistance: float = 0.01

func calculate_trajectory(muzzle_pos: Vector3, aim_direction: Vector3,
                          muzzle_velocity: float, target_distance: float) -> Dictionary:
    var wind = wind_system.get_wind_at_position(muzzle_pos) if wind_system else Vector3.ZERO

    var time_of_flight = target_distance / muzzle_velocity

    var bullet_drop = 0.5 * GRAVITY * time_of_flight * time_of_flight

    var wind_drift = wind * time_of_flight

    var impact_offset = Vector3(wind_drift.x, -bullet_drop, wind_drift.z)

    return {
        "time_of_flight": time_of_flight,
        "bullet_drop": bullet_drop,
        "wind_drift": wind_drift,
        "impact_offset": impact_offset,
        "corrected_aim": _calculate_aim_correction(aim_direction, impact_offset, target_distance)
    }

func _calculate_aim_correction(aim_direction: Vector3, impact_offset: Vector3,
                               distance: float) -> Vector3:
    var correction = -impact_offset / distance
    return (aim_direction + correction).normalized()

func simulate_bullet(start_pos: Vector3, direction: Vector3, velocity: float,
                     mass: float, caliber: float) -> Array[Dictionary]:
    var trajectory: Array[Dictionary] = []
    var position = start_pos
    var vel = direction * velocity
    var time_step = 0.01
    var max_time = 10.0
    var time = 0.0

    while time < max_time:
        var wind = wind_system.get_wind_at_position(position) if wind_system else Vector3.ZERO

        var drag = _calculate_drag(vel, caliber)
        var gravity_force = Vector3(0, -GRAVITY * mass, 0)
        var wind_force = wind * 0.1

        var acceleration = (gravity_force + wind_force - drag) / mass

        vel += acceleration * time_step
        position += vel * time_step
        time += time_step

        trajectory.append({
            "position": position,
            "velocity": vel,
            "time": time
        })

        if position.y < -100:
            break

    return trajectory

func _calculate_drag(velocity: Vector3, caliber: float) -> Vector3:
    var speed = velocity.length()
    var drag_coefficient = 0.3
    var area = PI * (caliber / 2000.0) ** 2
    var air_density = 1.225

    var drag_magnitude = 0.5 * air_density * speed * speed * drag_coefficient * area

    return velocity.normalized() * drag_magnitude

func get_bullet_drop_mils(distance: float, muzzle_velocity: float) -> float:
    var time = distance / muzzle_velocity
    var drop = 0.5 * GRAVITY * time * time
    var mils = (drop / distance) * 1000.0
    return mils

func get_windage_mils(distance: float, wind_speed: float, muzzle_velocity: float) -> float:
    var time = distance / muzzle_velocity
    var drift = wind_speed * time
    var mils = (drift / distance) * 1000.0
    return mils
```

### Scope Controller

```gdscript
# scripts/player/scope_controller.gd
class_name ScopeController
extends Node3D

signal scope_entered()
signal scope_exited()
signal zoom_changed(level: float)

@export_group("Zoom Settings")
@export var zoom_levels: Array[float] = [4.0, 8.0, 12.0]
@export var zoom_transition_speed: float = 10.0

@export_group("Sway Settings")
@export var base_sway_amount: float = 0.02
@export var breath_sway_frequency: float = 0.5
@export var movement_sway_mult: float = 2.0
@export var hold_breath_sway_mult: float = 0.1

@export_group("Breath Settings")
@export var max_breath_hold: float = 8.0
@export var breath_recovery_rate: float = 2.0
@export var breath_drain_rate: float = 1.0

@onready var scope_camera: Camera3D = $ScopeCamera
@onready var scope_overlay: Control = $ScopeOverlay
@onready var reticle: TextureRect = $ScopeOverlay/Reticle

var is_scoped: bool = false
var current_zoom_index: int = 0
var current_zoom: float = 1.0
var target_zoom: float = 1.0

var current_sway: Vector2 = Vector2.ZERO
var sway_time: float = 0.0
var breath_hold_amount: float = 1.0
var is_holding_breath: bool = false

var player: CharacterBody3D

func _ready() -> void:
    scope_overlay.visible = false
    player = get_parent()

func _process(delta: float) -> void:
    if is_scoped:
        _update_sway(delta)
        _update_breath(delta)
        _update_zoom(delta)
        _apply_sway()

    if Input.is_action_just_pressed("scope_zoom_in"):
        _change_zoom(1)
    elif Input.is_action_just_pressed("scope_zoom_out"):
        _change_zoom(-1)

    is_holding_breath = Input.is_action_pressed("hold_breath") and is_scoped

func enter_scope() -> void:
    if is_scoped:
        return

    is_scoped = true
    scope_overlay.visible = true
    target_zoom = zoom_levels[current_zoom_index]
    scope_entered.emit()

func exit_scope() -> void:
    if not is_scoped:
        return

    is_scoped = false
    scope_overlay.visible = false
    target_zoom = 1.0
    scope_exited.emit()

func toggle_scope() -> void:
    if is_scoped:
        exit_scope()
    else:
        enter_scope()

func _update_sway(delta: float) -> void:
    sway_time += delta

    var breath_frequency = breath_sway_frequency
    if is_holding_breath and breath_hold_amount > 0:
        breath_frequency *= 0.3

    var base_sway = Vector2(
        sin(sway_time * breath_frequency * TAU) * base_sway_amount,
        cos(sway_time * breath_frequency * 0.7 * TAU) * base_sway_amount * 0.6
    )

    var sway_mult = 1.0
    if is_holding_breath and breath_hold_amount > 0:
        sway_mult = hold_breath_sway_mult

    if player:
        var velocity = Vector2(player.velocity.x, player.velocity.z).length()
        if velocity > 0.5:
            sway_mult *= movement_sway_mult

    current_sway = base_sway * sway_mult

func _update_breath(delta: float) -> void:
    if is_holding_breath:
        breath_hold_amount -= breath_drain_rate * delta
        breath_hold_amount = max(0, breath_hold_amount)
    else:
        breath_hold_amount += breath_recovery_rate * delta
        breath_hold_amount = min(max_breath_hold, breath_hold_amount)

func _update_zoom(delta: float) -> void:
    current_zoom = move_toward(current_zoom, target_zoom, zoom_transition_speed * delta)
    scope_camera.fov = 70.0 / current_zoom

func _apply_sway() -> void:
    reticle.position = Vector2(
        reticle.get_parent().size.x / 2 + current_sway.x * 500,
        reticle.get_parent().size.y / 2 + current_sway.y * 500
    )

func _change_zoom(direction: int) -> void:
    current_zoom_index = clamp(current_zoom_index + direction, 0, zoom_levels.size() - 1)
    target_zoom = zoom_levels[current_zoom_index]
    zoom_changed.emit(target_zoom)

func get_aim_offset() -> Vector2:
    return current_sway

func get_breath_percentage() -> float:
    return breath_hold_amount / max_breath_hold

func get_current_zoom() -> float:
    return current_zoom
```

### Stealth Manager

```gdscript
# scripts/core/stealth_manager.gd
class_name StealthManager
extends Node

signal detection_changed(level: float)
signal fully_detected()
signal alert_triggered()
signal bodies_discovered(count: int)

enum AlertLevel { UNAWARE, SUSPICIOUS, ALERTED, COMBAT }

@export var detection_decay_rate: float = 0.1
@export var full_detection_threshold: float = 1.0
@export var alert_propagation_range: float = 50.0

var player: Node3D
var current_detection: float = 0.0
var alert_level: AlertLevel = AlertLevel.UNAWARE
var discovered_bodies: Array[Node3D] = []
var alerted_enemies: Array[Node3D] = []

func _ready() -> void:
    player = get_tree().get_first_node_in_group("player")

func _process(delta: float) -> void:
    if current_detection > 0 and alert_level != AlertLevel.COMBAT:
        current_detection -= detection_decay_rate * delta
        current_detection = max(0, current_detection)
        detection_changed.emit(current_detection)

func add_detection(amount: float, source: Node3D = null) -> void:
    current_detection += amount
    detection_changed.emit(current_detection)

    if current_detection >= full_detection_threshold:
        current_detection = full_detection_threshold
        _trigger_full_detection(source)

func _trigger_full_detection(source: Node3D) -> void:
    if alert_level == AlertLevel.COMBAT:
        return

    alert_level = AlertLevel.COMBAT
    fully_detected.emit()

    if source:
        _propagate_alert(source.global_position)

func _propagate_alert(position: Vector3) -> void:
    var enemies = get_tree().get_nodes_in_group("enemies")

    for enemy in enemies:
        if enemy in alerted_enemies:
            continue

        var distance = enemy.global_position.distance_to(position)
        if distance <= alert_propagation_range:
            alerted_enemies.append(enemy)
            if enemy.has_method("receive_alert"):
                enemy.receive_alert(player.global_position if player else position)

    alert_triggered.emit()

func report_body_found(body: Node3D, finder: Node3D) -> void:
    if body in discovered_bodies:
        return

    discovered_bodies.append(body)
    bodies_discovered.emit(discovered_bodies.size())

    _propagate_alert(body.global_position)

func get_alert_level() -> AlertLevel:
    return alert_level

func is_player_detected() -> bool:
    return alert_level == AlertLevel.COMBAT

func reset_detection() -> void:
    current_detection = 0.0
    alert_level = AlertLevel.UNAWARE
    alerted_enemies.clear()
    detection_changed.emit(current_detection)
```

### Kill Cam Controller

```gdscript
# scripts/killcam/killcam_controller.gd
class_name KillCamController
extends Node

signal killcam_started()
signal killcam_ended()

@export var follow_distance: float = 2.0
@export var camera_speed: float = 0.8
@export var slow_motion_scale: float = 0.1
@export var impact_slow_duration: float = 1.0

@onready var killcam_camera: Camera3D = $KillCamCamera

var is_active: bool = false
var bullet: Node3D = null
var target: Node3D = null
var bullet_positions: Array[Vector3] = []
var current_position_index: int = 0
var playback_time: float = 0.0

var original_camera: Camera3D
var original_time_scale: float = 1.0

func _ready() -> void:
    killcam_camera.current = false

func _process(delta: float) -> void:
    if not is_active:
        return

    _update_camera_position(delta)

func start_killcam(bullet_trajectory: Array[Dictionary], hit_target: Node3D) -> void:
    if is_active:
        return

    target = hit_target
    bullet_positions.clear()

    for point in bullet_trajectory:
        bullet_positions.append(point.position)

    if bullet_positions.is_empty():
        return

    is_active = true
    current_position_index = 0
    playback_time = 0.0

    original_camera = get_viewport().get_camera_3d()
    original_time_scale = Engine.time_scale

    killcam_camera.current = true
    Engine.time_scale = slow_motion_scale

    killcam_started.emit()

func _update_camera_position(delta: float) -> void:
    playback_time += delta / slow_motion_scale

    var total_positions = bullet_positions.size()
    if total_positions < 2:
        _end_killcam()
        return

    var progress = playback_time * camera_speed * total_positions
    current_position_index = int(progress)

    if current_position_index >= total_positions - 1:
        _show_impact()
        return

    var t = fmod(progress, 1.0)
    var current_pos = bullet_positions[current_position_index]
    var next_pos = bullet_positions[min(current_position_index + 1, total_positions - 1)]

    var bullet_pos = current_pos.lerp(next_pos, t)
    var direction = (next_pos - current_pos).normalized()

    var camera_offset = -direction * follow_distance + Vector3.UP * 0.5
    killcam_camera.global_position = bullet_pos + camera_offset
    killcam_camera.look_at(bullet_pos + direction * 2.0)

func _show_impact() -> void:
    if not target:
        _end_killcam()
        return

    killcam_camera.global_position = target.global_position + Vector3(-2, 1, 2)
    killcam_camera.look_at(target.global_position + Vector3.UP)

    await get_tree().create_timer(impact_slow_duration * slow_motion_scale).timeout

    _end_killcam()

func _end_killcam() -> void:
    is_active = false
    Engine.time_scale = original_time_scale

    if original_camera:
        original_camera.current = true

    killcam_ended.emit()

func skip_killcam() -> void:
    if is_active:
        _end_killcam()
```

### Mission Manager

```gdscript
# scripts/core/mission_manager.gd
class_name MissionManager
extends Node

signal mission_started(mission: Dictionary)
signal objective_completed(objective: Dictionary)
signal objective_failed(objective: Dictionary)
signal mission_completed(success: bool, stats: Dictionary)
signal extraction_available()

@export var extraction_point: Node3D

var current_mission: Dictionary = {}
var objectives: Array[Dictionary] = []
var completed_objectives: Array[String] = []
var failed_objectives: Array[String] = []

var mission_stats: Dictionary = {
    "kills": 0,
    "headshots": 0,
    "longest_shot": 0.0,
    "time_taken": 0.0,
    "detected": false,
    "bodies_found": 0
}

var mission_start_time: float = 0.0
var is_mission_active: bool = false

func _ready() -> void:
    var stealth_manager = get_tree().get_first_node_in_group("stealth_manager")
    if stealth_manager:
        stealth_manager.fully_detected.connect(_on_detected)
        stealth_manager.bodies_discovered.connect(_on_bodies_discovered)

func start_mission(mission_data: Dictionary) -> void:
    current_mission = mission_data
    objectives = mission_data.get("objectives", []).duplicate(true)
    completed_objectives.clear()
    failed_objectives.clear()

    mission_stats = {
        "kills": 0,
        "headshots": 0,
        "longest_shot": 0.0,
        "time_taken": 0.0,
        "detected": false,
        "bodies_found": 0
    }

    mission_start_time = Time.get_ticks_msec() / 1000.0
    is_mission_active = true

    mission_started.emit(current_mission)

func _process(delta: float) -> void:
    if is_mission_active:
        mission_stats.time_taken = (Time.get_ticks_msec() / 1000.0) - mission_start_time

func complete_objective(objective_id: String) -> void:
    if objective_id in completed_objectives:
        return

    for objective in objectives:
        if objective.id == objective_id:
            completed_objectives.append(objective_id)
            objective_completed.emit(objective)

            _check_mission_status()
            break

func fail_objective(objective_id: String) -> void:
    if objective_id in failed_objectives:
        return

    for objective in objectives:
        if objective.id == objective_id:
            failed_objectives.append(objective_id)
            objective_failed.emit(objective)

            if objective.get("critical", false):
                _end_mission(false)
            break

func _check_mission_status() -> void:
    var required_completed = true

    for objective in objectives:
        if objective.get("required", true):
            if objective.id not in completed_objectives:
                required_completed = false
                break

    if required_completed:
        extraction_available.emit()

func register_kill(target: Node3D, distance: float, is_headshot: bool) -> void:
    mission_stats.kills += 1

    if is_headshot:
        mission_stats.headshots += 1

    if distance > mission_stats.longest_shot:
        mission_stats.longest_shot = distance

    for objective in objectives:
        if objective.type == "eliminate" and objective.target == target.name:
            complete_objective(objective.id)

func _on_detected() -> void:
    mission_stats.detected = true

    for objective in objectives:
        if objective.type == "stealth" and objective.get("fail_on_detection", false):
            fail_objective(objective.id)

func _on_bodies_discovered(count: int) -> void:
    mission_stats.bodies_found = count

func trigger_extraction() -> void:
    var required_completed = true

    for objective in objectives:
        if objective.get("required", true):
            if objective.id not in completed_objectives:
                required_completed = false
                break

    if required_completed:
        _end_mission(true)

func _end_mission(success: bool) -> void:
    is_mission_active = false
    mission_completed.emit(success, mission_stats)

func get_objective_status(objective_id: String) -> String:
    if objective_id in completed_objectives:
        return "completed"
    elif objective_id in failed_objectives:
        return "failed"
    return "active"
```

### Environment Masking

```gdscript
# scripts/environment/sound_mask.gd
class_name SoundMask
extends Node3D

signal mask_activated()
signal mask_deactivated()

@export var mask_radius: float = 50.0
@export var mask_duration: float = 2.0
@export var mask_interval: float = 10.0
@export var mask_type: String = "thunder"

var is_active: bool = false
var next_mask_time: float = 0.0
var mask_end_time: float = 0.0

func _ready() -> void:
    _schedule_next_mask()

func _process(delta: float) -> void:
    var current_time = Time.get_ticks_msec() / 1000.0

    if not is_active and current_time >= next_mask_time:
        _activate_mask()
    elif is_active and current_time >= mask_end_time:
        _deactivate_mask()

func _activate_mask() -> void:
    is_active = true
    mask_end_time = (Time.get_ticks_msec() / 1000.0) + mask_duration
    mask_activated.emit()

func _deactivate_mask() -> void:
    is_active = false
    _schedule_next_mask()
    mask_deactivated.emit()

func _schedule_next_mask() -> void:
    next_mask_time = (Time.get_ticks_msec() / 1000.0) + mask_interval + randf_range(-2.0, 2.0)

func is_position_masked(position: Vector3) -> bool:
    if not is_active:
        return false

    return position.distance_to(global_position) <= mask_radius

func get_time_until_mask() -> float:
    if is_active:
        return 0.0
    return next_mask_time - (Time.get_ticks_msec() / 1000.0)

func get_mask_remaining() -> float:
    if not is_active:
        return 0.0
    return mask_end_time - (Time.get_ticks_msec() / 1000.0)
```

### Wind System

```gdscript
# scripts/ballistics/wind_system.gd
class_name WindSystem
extends Node

signal wind_changed(direction: Vector3, speed: float)

@export var base_wind_speed: float = 5.0
@export var wind_variation: float = 2.0
@export var direction_change_rate: float = 0.1
@export var gust_chance: float = 0.05
@export var gust_strength: float = 3.0
@export var gust_duration: float = 2.0

var current_wind_direction: Vector3 = Vector3.RIGHT
var current_wind_speed: float = 5.0
var target_wind_direction: Vector3 = Vector3.RIGHT
var target_wind_speed: float = 5.0

var gust_active: bool = false
var gust_timer: float = 0.0
var gust_vector: Vector3 = Vector3.ZERO

func _ready() -> void:
    _randomize_wind()

func _process(delta: float) -> void:
    _update_wind(delta)
    _update_gusts(delta)

func _update_wind(delta: float) -> void:
    current_wind_direction = current_wind_direction.lerp(target_wind_direction, delta * direction_change_rate)
    current_wind_direction = current_wind_direction.normalized()

    current_wind_speed = move_toward(current_wind_speed, target_wind_speed, delta * wind_variation)

    if randf() < 0.01:
        _randomize_wind()

func _randomize_wind() -> void:
    var angle = randf() * TAU
    target_wind_direction = Vector3(cos(angle), 0, sin(angle))
    target_wind_speed = base_wind_speed + randf_range(-wind_variation, wind_variation)
    wind_changed.emit(current_wind_direction, current_wind_speed)

func _update_gusts(delta: float) -> void:
    if gust_active:
        gust_timer -= delta
        if gust_timer <= 0:
            gust_active = false
            gust_vector = Vector3.ZERO
    else:
        if randf() < gust_chance * delta:
            _trigger_gust()

func _trigger_gust() -> void:
    gust_active = true
    gust_timer = gust_duration

    var angle = randf() * TAU
    gust_vector = Vector3(cos(angle), 0, sin(angle)) * gust_strength

func get_wind_at_position(position: Vector3) -> Vector3:
    var wind = current_wind_direction * current_wind_speed

    if gust_active:
        wind += gust_vector

    return wind

func get_wind_speed() -> float:
    var total = current_wind_speed
    if gust_active:
        total += gust_vector.length()
    return total

func get_wind_direction() -> Vector3:
    var total = current_wind_direction * current_wind_speed
    if gust_active:
        total += gust_vector
    return total.normalized() if total.length() > 0 else Vector3.RIGHT

func get_wind_angle() -> float:
    var dir = get_wind_direction()
    return atan2(dir.z, dir.x)
```

---

## Scene Structure

### Sniper Player Scene

```
SniperPlayer (CharacterBody3D)
├── CollisionShape3D
├── MeshInstance3D (PlayerModel)
├── Head (Node3D)
│   ├── Camera3D (Normal View)
│   └── ScopeController
│       ├── ScopeCamera (Camera3D)
│       └── ScopeOverlay (CanvasLayer)
│           ├── ScopeTexture
│           ├── Reticle
│           ├── WindIndicator
│           └── RangeFinder
├── WeaponHolder (Node3D)
│   └── SniperRifle
├── BreathIndicator (Node)
└── AudioListener3D
```

### Bullet Scene (Ballistic)

```
Bullet (Node3D)
├── MeshInstance3D (BulletModel)
├── TrailRenderer (GPUParticles3D)
├── AudioStreamPlayer3D (Flyby)
└── BallisticsComponent (Node)
```

---

## Data Formats

### Rifles Configuration (rifles.json)

```json
{
  "rifles": [
    {
      "id": "m40a5",
      "name": "M40A5",
      "caliber": "7.62x51mm",
      "muzzle_velocity": 850,
      "damage": 120,
      "magazine_size": 5,
      "reload_time": 3.5,
      "bolt_time": 1.2,
      "zoom_levels": [4, 8, 12],
      "sway": {
        "base": 0.02,
        "breath_hold": 0.005,
        "movement": 0.08
      },
      "ballistics": {
        "bullet_mass": 0.0098,
        "drag_coefficient": 0.295,
        "bc": 0.462
      }
    },
    {
      "id": "awm",
      "name": "AWM",
      "caliber": ".338 Lapua Magnum",
      "muzzle_velocity": 936,
      "damage": 180,
      "magazine_size": 5,
      "reload_time": 4.0,
      "bolt_time": 1.5,
      "zoom_levels": [6, 10, 16],
      "sway": {
        "base": 0.025,
        "breath_hold": 0.006,
        "movement": 0.1
      },
      "ballistics": {
        "bullet_mass": 0.0162,
        "drag_coefficient": 0.28,
        "bc": 0.768
      }
    }
  ]
}
```

### Missions Configuration (missions.json)

```json
{
  "missions": [
    {
      "id": "mission_01",
      "name": "Silent Thunder",
      "description": "Eliminate the target during the storm",
      "map": "res://scenes/levels/harbor.tscn",
      "objectives": [
        {
          "id": "obj_primary",
          "type": "eliminate",
          "target": "TargetCommander",
          "description": "Eliminate Commander Petrov",
          "required": true
        },
        {
          "id": "obj_stealth",
          "type": "stealth",
          "description": "Remain undetected",
          "required": false,
          "fail_on_detection": true
        },
        {
          "id": "obj_extract",
          "type": "extraction",
          "description": "Extract from the area",
          "required": true
        }
      ],
      "environment": {
        "weather": "storm",
        "time": "night",
        "wind_speed_range": [5, 15],
        "sound_masks": [
          {
            "type": "thunder",
            "interval": [8, 15],
            "duration": 2.0
          }
        ]
      },
      "scoring": {
        "base_xp": 1000,
        "stealth_bonus": 500,
        "headshot_bonus": 100,
        "distance_bonus_per_meter": 2,
        "time_bonus_threshold": 300
      }
    }
  ]
}
```

---

## Testing Checklist

### Ballistics System
- [ ] Bullet drop calculates correctly at various distances
- [ ] Wind drift affects trajectory appropriately
- [ ] Kill cam follows bullet path smoothly
- [ ] Trajectory prediction matches actual impact

### Scope System
- [ ] Scope zoom levels work correctly
- [ ] Sway is present and controllable
- [ ] Hold breath reduces sway significantly
- [ ] Breath meter depletes and recovers

### Stealth System
- [ ] Detection meter increases when spotted
- [ ] Detection decays over time
- [ ] Alerts propagate to nearby enemies
- [ ] Sound masking affects detection

### Mission System
- [ ] Objectives track correctly
- [ ] Mission completes on all required objectives
- [ ] Stats record accurately (kills, distance, headshots)
- [ ] Extraction triggers mission end

### Environment
- [ ] Wind direction and speed vary
- [ ] Gusts trigger randomly
- [ ] Sound masks activate at intervals
- [ ] Weather affects gameplay

---

*This technical design provides implementation patterns for sniper shooter games in Godot 4.6 / 4.7. Adapt ballistics complexity, stealth mechanics, and mission structure to your specific requirements.*
