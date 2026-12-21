# Arcade Driving Technical Design Document

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing arcade racing games in Godot 4.6 / 4.7 using GDScript.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Core Systems](#2-core-systems)
3. [Vehicle Physics](#3-vehicle-physics)
4. [Track System](#4-track-system)
5. [Item System](#5-item-system)
6. [Race Management](#6-race-management)
7. [AI Opponents](#7-ai-opponents)
8. [UI Implementation](#8-ui-implementation)

---

## 1. Architecture Overview

### Project Structure

```
res://
├── scenes/
│   ├── main_menu.tscn
│   ├── vehicle_select.tscn
│   ├── race.tscn
│   └── components/
│       ├── vehicle.tscn
│       ├── item_box.tscn
│       ├── boost_pad.tscn
│       └── checkpoint.tscn
├── scripts/
│   ├── autoload/
│   │   ├── game_manager.gd
│   │   ├── race_manager.gd
│   │   └── input_manager.gd
│   ├── vehicle/
│   │   ├── vehicle_controller.gd
│   │   ├── drift_system.gd
│   │   └── boost_system.gd
│   ├── track/
│   │   ├── track_manager.gd
│   │   ├── checkpoint.gd
│   │   └── hazard.gd
│   ├── items/
│   │   ├── item_manager.gd
│   │   └── items/
│   └── ai/
│       ├── ai_controller.gd
│       └── racing_line.gd
├── resources/
│   ├── vehicles/
│   └── tracks/
└── data/
    ├── vehicles.json
    └── tracks.json
```

### Scene Tree

```
Race
├── Track
│   ├── Road
│   ├── Checkpoints
│   ├── ItemBoxes
│   └── Hazards
├── Vehicles
│   ├── Player
│   └── Opponents
├── Camera
├── RaceManager
└── UI
    ├── HUD
    └── MiniMap
```

### Autoload Singletons

```gdscript
# project.godot autoloads
GameManager = "*res://scripts/autoload/game_manager.gd"
RaceManager = "*res://scripts/autoload/race_manager.gd"
InputManager = "*res://scripts/autoload/input_manager.gd"
```

---

## 2. Core Systems

### Game Manager

```gdscript
# game_manager.gd
extends Node

signal race_started
signal race_finished(results: Array)
signal lap_completed(vehicle: Vehicle, lap: int)

enum GameState { MENU, VEHICLE_SELECT, COUNTDOWN, RACING, PAUSED, RESULTS }

var current_state: GameState = GameState.MENU
var current_track: TrackData
var selected_vehicle: VehicleData
var player_coins: int = 0

func start_race(track: TrackData, vehicles: Array[VehicleData]) -> void:
    current_track = track
    current_state = GameState.COUNTDOWN
    RaceManager.initialize_race(track, vehicles)

func finish_race(results: Array) -> void:
    current_state = GameState.RESULTS
    _award_rewards(results)
    race_finished.emit(results)

func _award_rewards(results: Array) -> void:
    var position = results.find(RaceManager.player_vehicle)
    var coins = [500, 300, 200, 100, 50, 25, 10, 5][mini(position, 7)]
    player_coins += coins
```

### Race Manager

```gdscript
# race_manager.gd
extends Node

signal countdown_tick(count: int)
signal race_begin
signal position_changed(vehicle: Vehicle, position: int)
signal lap_completed(vehicle: Vehicle, lap: int)
signal race_complete

var vehicles: Array[Vehicle] = []
var player_vehicle: Vehicle
var track: TrackData
var total_laps: int = 3
var race_active: bool = false
var race_time: float = 0.0

var positions: Array[Vehicle] = []

func initialize_race(track_data: TrackData, vehicle_data: Array[VehicleData]) -> void:
    track = track_data
    total_laps = track_data.laps
    _spawn_vehicles(vehicle_data)
    _start_countdown()

func _spawn_vehicles(vehicle_data: Array[VehicleData]) -> void:
    vehicles.clear()
    var spawn_points = track.get_spawn_points()

    for i in range(vehicle_data.size()):
        var vehicle = preload("res://scenes/components/vehicle.tscn").instantiate()
        vehicle.initialize(vehicle_data[i])
        vehicle.global_position = spawn_points[i].position
        vehicle.rotation = spawn_points[i].rotation

        if i == 0:  # Player
            player_vehicle = vehicle
            vehicle.set_player_controlled(true)
        else:
            vehicle.set_ai_controlled(true)

        vehicles.append(vehicle)
        add_child(vehicle)

func _start_countdown() -> void:
    for i in range(3, 0, -1):
        countdown_tick.emit(i)
        await get_tree().create_timer(1.0).timeout

    race_active = true
    race_begin.emit()

    for vehicle in vehicles:
        vehicle.enable_controls()

func _process(delta: float) -> void:
    if not race_active:
        return

    race_time += delta
    _update_positions()

func _update_positions() -> void:
    positions = vehicles.duplicate()
    positions.sort_custom(_compare_race_progress)

    for i in range(positions.size()):
        if positions[i].race_position != i + 1:
            positions[i].race_position = i + 1
            position_changed.emit(positions[i], i + 1)

func _compare_race_progress(a: Vehicle, b: Vehicle) -> bool:
    # Compare by lap, then checkpoint, then distance to next checkpoint
    if a.current_lap != b.current_lap:
        return a.current_lap > b.current_lap
    if a.current_checkpoint != b.current_checkpoint:
        return a.current_checkpoint > b.current_checkpoint
    return a.distance_to_checkpoint < b.distance_to_checkpoint

func on_checkpoint_reached(vehicle: Vehicle, checkpoint: int) -> void:
    vehicle.current_checkpoint = checkpoint

    if checkpoint == 0 and vehicle.current_checkpoint > 0:
        vehicle.current_lap += 1
        lap_completed.emit(vehicle, vehicle.current_lap)

        if vehicle.current_lap > total_laps:
            _on_vehicle_finished(vehicle)

func _on_vehicle_finished(vehicle: Vehicle) -> void:
    vehicle.finished = true
    vehicle.finish_time = race_time

    var all_finished = vehicles.all(func(v): return v.finished)
    if all_finished:
        race_active = false
        race_complete.emit()
        GameManager.finish_race(positions)

func get_player_position() -> int:
    return positions.find(player_vehicle) + 1
```

---

## 3. Vehicle Physics

### Vehicle Controller

```gdscript
# vehicle_controller.gd
class_name Vehicle
extends CharacterBody3D

signal item_collected(item_type: int)
signal boost_activated
signal drift_started
signal drift_ended

# Stats from VehicleData
var max_speed: float = 100.0
var acceleration: float = 30.0
var handling: float = 5.0
var weight: float = 1.0
var boost_power: float = 50.0

# State
var current_speed: float = 0.0
var steering_input: float = 0.0
var throttle_input: float = 0.0
var is_drifting: bool = false
var is_boosting: bool = false
var is_grounded: bool = true
var controls_enabled: bool = false

# Race state
var current_lap: int = 0
var current_checkpoint: int = 0
var race_position: int = 0
var distance_to_checkpoint: float = 0.0
var finished: bool = false
var finish_time: float = 0.0

# Systems
var drift_system: DriftSystem
var boost_system: BoostSystem
var item_system: ItemHolder

@onready var mesh: MeshInstance3D = $Mesh
@onready var collision: CollisionShape3D = $Collision
@onready var ground_ray: RayCast3D = $GroundRay
@onready var wheel_particles: GPUParticles3D = $WheelParticles

func _ready() -> void:
    drift_system = DriftSystem.new(self)
    boost_system = BoostSystem.new(self)
    item_system = ItemHolder.new(self)
    add_child(drift_system)
    add_child(boost_system)
    add_child(item_system)

func initialize(data: VehicleData) -> void:
    max_speed = data.speed * 10.0
    acceleration = data.acceleration * 3.0
    handling = data.handling * 0.5
    weight = data.weight
    boost_power = data.boost * 5.0

func set_player_controlled(enabled: bool) -> void:
    # Connect to input
    pass

func set_ai_controlled(enabled: bool) -> void:
    var ai = AIController.new()
    ai.vehicle = self
    add_child(ai)

func enable_controls() -> void:
    controls_enabled = true

func _physics_process(delta: float) -> void:
    if not controls_enabled:
        return

    _update_ground_check()
    _handle_input()
    _apply_physics(delta)
    _update_visuals()

func _update_ground_check() -> void:
    is_grounded = ground_ray.is_colliding()

func _handle_input() -> void:
    # Override in player controller
    pass

func _apply_physics(delta: float) -> void:
    if not is_grounded:
        velocity.y -= 30.0 * delta  # Gravity
        move_and_slide()
        return

    # Acceleration
    var target_speed = max_speed * throttle_input
    if is_boosting:
        target_speed += boost_power

    current_speed = move_toward(current_speed, target_speed, acceleration * delta)

    # Steering
    var turn_amount = handling * steering_input
    if is_drifting:
        turn_amount *= 1.5
        current_speed *= 0.98  # Slight speed loss

    rotation.y += turn_amount * delta

    # Apply velocity
    var forward = -transform.basis.z
    velocity = forward * current_speed
    velocity.y = 0

    move_and_slide()

func _update_visuals() -> void:
    # Wheel rotation, tilt, etc.
    if is_drifting:
        wheel_particles.emitting = true
    else:
        wheel_particles.emitting = false

func start_drift() -> void:
    if not is_drifting:
        is_drifting = true
        drift_system.start()
        drift_started.emit()

func end_drift() -> void:
    if is_drifting:
        is_drifting = false
        var boost_level = drift_system.stop()
        if boost_level > 0:
            boost_system.add_boost(boost_level)
        drift_ended.emit()

func activate_boost() -> void:
    if boost_system.has_boost():
        is_boosting = true
        boost_system.use_boost()
        boost_activated.emit()

func collect_item(item_type: int) -> void:
    item_system.set_item(item_type)
    item_collected.emit(item_type)

func use_item() -> void:
    item_system.use_item()

func hit_by_item(item: Item) -> void:
    # Spin out, slow down, etc.
    current_speed *= 0.3
    # Play hit animation
```

### Drift System

```gdscript
# drift_system.gd
class_name DriftSystem
extends Node

signal drift_charge_changed(level: int)

var vehicle: Vehicle
var drift_timer: float = 0.0
var drift_charge: int = 0
var max_charge: int = 3

const CHARGE_TIMES: Array[float] = [0.5, 1.5, 3.0]

func _init(v: Vehicle) -> void:
    vehicle = v

func start() -> void:
    drift_timer = 0.0
    drift_charge = 0

func _process(delta: float) -> void:
    if vehicle.is_drifting:
        drift_timer += delta
        _update_charge()

func _update_charge() -> void:
    var new_charge = 0
    for i in range(CHARGE_TIMES.size()):
        if drift_timer >= CHARGE_TIMES[i]:
            new_charge = i + 1

    if new_charge != drift_charge:
        drift_charge = new_charge
        drift_charge_changed.emit(drift_charge)

func stop() -> int:
    var boost_level = drift_charge
    drift_timer = 0.0
    drift_charge = 0
    return boost_level
```

### Boost System

```gdscript
# boost_system.gd
class_name BoostSystem
extends Node

signal boost_changed(current: float, max_val: float)
signal boost_activated
signal boost_depleted

var vehicle: Vehicle
var current_boost: float = 0.0
var max_boost: float = 100.0
var boost_drain_rate: float = 30.0
var is_active: bool = false

func _init(v: Vehicle) -> void:
    vehicle = v

func _process(delta: float) -> void:
    if is_active:
        current_boost -= boost_drain_rate * delta
        if current_boost <= 0:
            current_boost = 0
            is_active = false
            vehicle.is_boosting = false
            boost_depleted.emit()
        boost_changed.emit(current_boost, max_boost)

func add_boost(amount: float) -> void:
    current_boost = minf(current_boost + amount, max_boost)
    boost_changed.emit(current_boost, max_boost)

func has_boost() -> bool:
    return current_boost > 0

func use_boost() -> void:
    if has_boost():
        is_active = true
        vehicle.is_boosting = true
        boost_activated.emit()

func fill_boost() -> void:
    current_boost = max_boost
    boost_changed.emit(current_boost, max_boost)
```

### Player Controller

```gdscript
# player_controller.gd
extends Vehicle

func _handle_input() -> void:
    throttle_input = Input.get_action_strength("accelerate") - Input.get_action_strength("brake")
    steering_input = Input.get_action_strength("steer_right") - Input.get_action_strength("steer_left")

    # Drift
    if Input.is_action_pressed("drift"):
        if not is_drifting and abs(steering_input) > 0.3:
            start_drift()
    else:
        if is_drifting:
            end_drift()

    # Boost
    if Input.is_action_just_pressed("boost"):
        activate_boost()

    # Item
    if Input.is_action_just_pressed("use_item"):
        use_item()
```

---

## 4. Track System

### Track Manager

```gdscript
# track_manager.gd
class_name TrackManager
extends Node3D

signal checkpoint_reached(vehicle: Vehicle, checkpoint: int)

var checkpoints: Array[Checkpoint] = []
var item_boxes: Array[ItemBox] = []
var boost_pads: Array[BoostPad] = []

@onready var checkpoint_container: Node3D = $Checkpoints
@onready var item_box_container: Node3D = $ItemBoxes

func _ready() -> void:
    _initialize_checkpoints()
    _initialize_item_boxes()

func _initialize_checkpoints() -> void:
    for child in checkpoint_container.get_children():
        if child is Checkpoint:
            child.vehicle_passed.connect(_on_checkpoint_passed)
            checkpoints.append(child)

func _initialize_item_boxes() -> void:
    for child in item_box_container.get_children():
        if child is ItemBox:
            item_boxes.append(child)

func _on_checkpoint_passed(vehicle: Vehicle, checkpoint: Checkpoint) -> void:
    var index = checkpoints.find(checkpoint)
    checkpoint_reached.emit(vehicle, index)
    RaceManager.on_checkpoint_reached(vehicle, index)

func get_spawn_points() -> Array:
    var spawns = []
    for child in $SpawnPoints.get_children():
        spawns.append({
            "position": child.global_position,
            "rotation": child.rotation
        })
    return spawns

func get_checkpoint_position(index: int) -> Vector3:
    if index < checkpoints.size():
        return checkpoints[index].global_position
    return Vector3.ZERO
```

### Checkpoint

```gdscript
# checkpoint.gd
class_name Checkpoint
extends Area3D

signal vehicle_passed(vehicle: Vehicle, checkpoint: Checkpoint)

var checkpoint_index: int = 0

func _ready() -> void:
    body_entered.connect(_on_body_entered)

func _on_body_entered(body: Node3D) -> void:
    if body is Vehicle:
        vehicle_passed.emit(body, self)
```

### Item Box

```gdscript
# item_box.gd
class_name ItemBox
extends Area3D

signal collected(vehicle: Vehicle)

var is_active: bool = true
var respawn_time: float = 5.0

@onready var mesh: MeshInstance3D = $Mesh
@onready var collision: CollisionShape3D = $Collision

func _ready() -> void:
    body_entered.connect(_on_body_entered)

func _on_body_entered(body: Node3D) -> void:
    if not is_active:
        return

    if body is Vehicle:
        _collect(body)

func _collect(vehicle: Vehicle) -> void:
    is_active = false
    mesh.visible = false
    collision.disabled = true

    var item = _get_random_item(vehicle.race_position)
    vehicle.collect_item(item)
    collected.emit(vehicle)

    # Respawn timer
    await get_tree().create_timer(respawn_time).timeout
    _respawn()

func _respawn() -> void:
    is_active = true
    mesh.visible = true
    collision.disabled = false

func _get_random_item(position: int) -> int:
    # Better items for lower positions
    var weights: Array[float]
    if position <= 2:
        weights = [0.4, 0.3, 0.2, 0.1, 0.0, 0.0]  # Mostly defensive
    elif position <= 5:
        weights = [0.2, 0.3, 0.25, 0.15, 0.1, 0.0]  # Balanced
    else:
        weights = [0.05, 0.1, 0.2, 0.25, 0.25, 0.15]  # Strong items

    var total = 0.0
    for w in weights:
        total += w

    var roll = randf() * total
    var cumulative = 0.0
    for i in range(weights.size()):
        cumulative += weights[i]
        if roll <= cumulative:
            return i

    return 0
```

### Boost Pad

```gdscript
# boost_pad.gd
class_name BoostPad
extends Area3D

var boost_amount: float = 50.0

func _ready() -> void:
    body_entered.connect(_on_body_entered)

func _on_body_entered(body: Node3D) -> void:
    if body is Vehicle:
        body.boost_system.add_boost(boost_amount)
        body.activate_boost()
```

---

## 5. Item System

### Item Manager

```gdscript
# item_manager.gd
class_name ItemManager
extends Node

enum ItemType {
    SHIELD,
    BOOST_SMALL,
    BOOST_LARGE,
    MISSILE,
    TRAP,
    LIGHTNING
}

static func create_item(type: ItemType, owner: Vehicle) -> Item:
    var item: Item
    match type:
        ItemType.SHIELD:
            item = ShieldItem.new()
        ItemType.BOOST_SMALL:
            item = BoostItem.new(25)
        ItemType.BOOST_LARGE:
            item = BoostItem.new(50)
        ItemType.MISSILE:
            item = MissileItem.new()
        ItemType.TRAP:
            item = TrapItem.new()
        ItemType.LIGHTNING:
            item = LightningItem.new()

    item.owner = owner
    return item
```

### Item Holder

```gdscript
# item_holder.gd
class_name ItemHolder
extends Node

signal item_changed(item_type: int)
signal item_used

var vehicle: Vehicle
var current_item: Item = null

func _init(v: Vehicle) -> void:
    vehicle = v

func set_item(type: int) -> void:
    if current_item != null:
        current_item.queue_free()

    current_item = ItemManager.create_item(type, vehicle)
    add_child(current_item)
    item_changed.emit(type)

func use_item() -> void:
    if current_item != null:
        current_item.use()
        current_item = null
        item_changed.emit(-1)
        item_used.emit()

func has_item() -> bool:
    return current_item != null
```

### Item Base Class

```gdscript
# item.gd
class_name Item
extends Node

var owner: Vehicle

func use() -> void:
    _execute()
    queue_free()

func _execute() -> void:
    # Override in subclasses
    pass
```

### Missile Item

```gdscript
# missile_item.gd
class_name MissileItem
extends Item

func _execute() -> void:
    var missile = preload("res://scenes/items/missile.tscn").instantiate()
    missile.global_position = owner.global_position + owner.transform.basis.z * -2
    missile.rotation = owner.rotation
    missile.owner_vehicle = owner
    owner.get_parent().add_child(missile)

# missile.tscn script
class_name Missile
extends CharacterBody3D

var speed: float = 150.0
var owner_vehicle: Vehicle
var target: Vehicle

func _ready() -> void:
    _find_target()

func _find_target() -> void:
    var vehicles = RaceManager.vehicles
    var owner_pos = RaceManager.positions.find(owner_vehicle)

    for i in range(owner_pos - 1, -1, -1):
        target = RaceManager.positions[i]
        break

func _physics_process(delta: float) -> void:
    if target:
        var direction = (target.global_position - global_position).normalized()
        velocity = direction * speed
    else:
        velocity = -transform.basis.z * speed

    move_and_slide()

    # Check collision
    for i in range(get_slide_collision_count()):
        var collision = get_slide_collision(i)
        if collision.get_collider() is Vehicle:
            _hit_vehicle(collision.get_collider())

func _hit_vehicle(vehicle: Vehicle) -> void:
    if vehicle != owner_vehicle:
        vehicle.hit_by_item(self)
        queue_free()
```

---

## 6. Race Management

### Race Camera

```gdscript
# race_camera.gd
class_name RaceCamera
extends Camera3D

var target: Vehicle
var offset: Vector3 = Vector3(0, 5, 10)
var look_offset: Vector3 = Vector3(0, 1, 0)
var follow_speed: float = 5.0
var look_speed: float = 10.0

func _process(delta: float) -> void:
    if not target:
        return

    # Calculate target position
    var target_pos = target.global_position + target.transform.basis * offset

    # Smooth follow
    global_position = global_position.lerp(target_pos, follow_speed * delta)

    # Look at target
    var look_target = target.global_position + look_offset
    var current_look = global_transform.looking_at(look_target, Vector3.UP)
    global_transform = global_transform.interpolate_with(current_look, look_speed * delta)

func set_target(vehicle: Vehicle) -> void:
    target = vehicle
```

### Race Results

```gdscript
# race_results.gd
class_name RaceResults
extends RefCounted

var positions: Array[VehicleResult] = []
var total_time: float = 0.0
var track_name: String = ""

class VehicleResult:
    var vehicle: Vehicle
    var position: int
    var finish_time: float
    var best_lap: float
    var coins_earned: int

static func from_race(race_manager: RaceManager) -> RaceResults:
    var results = RaceResults.new()
    results.total_time = race_manager.race_time
    results.track_name = race_manager.track.name

    for i in range(race_manager.positions.size()):
        var vehicle = race_manager.positions[i]
        var vr = VehicleResult.new()
        vr.vehicle = vehicle
        vr.position = i + 1
        vr.finish_time = vehicle.finish_time
        results.positions.append(vr)

    return results
```

---

## 7. AI Opponents

### AI Controller

```gdscript
# ai_controller.gd
class_name AIController
extends Node

var vehicle: Vehicle
var racing_line: RacingLine
var target_checkpoint: int = 0
var difficulty: float = 0.8  # 0-1, affects precision

func _ready() -> void:
    racing_line = RacingLine.new()
    racing_line.generate_from_checkpoints(RaceManager.track.checkpoints)

func _process(delta: float) -> void:
    if not vehicle.controls_enabled:
        return

    _update_steering()
    _update_throttle()
    _update_items()

func _update_steering() -> void:
    var target_pos = racing_line.get_target_position(vehicle.global_position)
    var direction = (target_pos - vehicle.global_position).normalized()
    var forward = -vehicle.transform.basis.z

    var angle = forward.signed_angle_to(direction, Vector3.UP)
    vehicle.steering_input = clampf(angle * 2.0, -1.0, 1.0) * difficulty

    # Add some imprecision
    vehicle.steering_input += randf_range(-0.1, 0.1) * (1.0 - difficulty)

func _update_throttle() -> void:
    vehicle.throttle_input = 0.8 + difficulty * 0.2

    # Slow down for sharp turns
    var upcoming_turn = racing_line.get_turn_sharpness(vehicle.global_position)
    if upcoming_turn > 0.5:
        vehicle.throttle_input *= 0.7

func _update_items() -> void:
    if vehicle.item_system.has_item():
        # Simple item usage logic
        if randf() < 0.02:  # 2% chance per frame
            vehicle.use_item()
```

### Racing Line

```gdscript
# racing_line.gd
class_name RacingLine
extends RefCounted

var points: Array[Vector3] = []
var point_spacing: float = 10.0

func generate_from_checkpoints(checkpoints: Array[Checkpoint]) -> void:
    points.clear()

    for i in range(checkpoints.size()):
        var current = checkpoints[i].global_position
        var next = checkpoints[(i + 1) % checkpoints.size()].global_position

        # Interpolate between checkpoints
        var distance = current.distance_to(next)
        var steps = int(distance / point_spacing)

        for j in range(steps):
            var t = float(j) / float(steps)
            points.append(current.lerp(next, t))

func get_target_position(current_pos: Vector3) -> Vector3:
    var closest_index = 0
    var closest_dist = INF

    for i in range(points.size()):
        var dist = current_pos.distance_to(points[i])
        if dist < closest_dist:
            closest_dist = dist
            closest_index = i

    # Look ahead
    var look_ahead = 3
    var target_index = (closest_index + look_ahead) % points.size()
    return points[target_index]

func get_turn_sharpness(current_pos: Vector3) -> float:
    var target = get_target_position(current_pos)
    var ahead = get_target_position(target)

    var dir1 = (target - current_pos).normalized()
    var dir2 = (ahead - target).normalized()

    return 1.0 - dir1.dot(dir2)
```

---

## 8. UI Implementation

### Race HUD

```gdscript
# race_hud.gd
extends Control

@onready var position_label: Label = $Position
@onready var lap_label: Label = $Lap
@onready var speed_label: Label = $Speed
@onready var item_display: TextureRect = $ItemDisplay
@onready var boost_bar: ProgressBar = $BoostBar
@onready var mini_map: Control = $MiniMap

var player: Vehicle

func _ready() -> void:
    RaceManager.position_changed.connect(_on_position_changed)
    RaceManager.lap_completed.connect(_on_lap_completed)

func set_player(vehicle: Vehicle) -> void:
    player = vehicle
    player.item_collected.connect(_on_item_collected)
    player.boost_system.boost_changed.connect(_on_boost_changed)

func _process(delta: float) -> void:
    if player:
        speed_label.text = "%d MPH" % int(player.current_speed)

func _on_position_changed(vehicle: Vehicle, position: int) -> void:
    if vehicle == player:
        position_label.text = _format_position(position)

func _on_lap_completed(vehicle: Vehicle, lap: int) -> void:
    if vehicle == player:
        lap_label.text = "Lap %d/%d" % [lap, RaceManager.total_laps]

func _on_item_collected(item_type: int) -> void:
    item_display.texture = _get_item_texture(item_type)

func _on_boost_changed(current: float, max_val: float) -> void:
    boost_bar.value = current / max_val * 100

func _format_position(pos: int) -> String:
    var suffix = ["st", "nd", "rd", "th", "th", "th", "th", "th"]
    return "%d%s" % [pos, suffix[mini(pos - 1, 7)]]

func _get_item_texture(type: int) -> Texture2D:
    var path = "res://assets/items/item_%d.png" % type
    if ResourceLoader.exists(path):
        return load(path)
    return null
```

### Mini Map

```gdscript
# mini_map.gd
extends Control

var track_texture: Texture2D
var vehicle_icons: Dictionary = {}

@onready var map_display: TextureRect = $MapDisplay
@onready var icon_container: Control = $Icons

func initialize(track: TrackData) -> void:
    track_texture = track.mini_map_texture
    map_display.texture = track_texture

func add_vehicle(vehicle: Vehicle, is_player: bool) -> void:
    var icon = preload("res://scenes/ui/map_icon.tscn").instantiate()
    icon.modulate = Color.BLUE if is_player else Color.RED
    icon_container.add_child(icon)
    vehicle_icons[vehicle] = icon

func _process(delta: float) -> void:
    for vehicle in vehicle_icons:
        var icon = vehicle_icons[vehicle]
        var map_pos = _world_to_map(vehicle.global_position)
        icon.position = map_pos

func _world_to_map(world_pos: Vector3) -> Vector2:
    # Convert world position to mini map position
    # This depends on track bounds
    return Vector2(world_pos.x, world_pos.z) * 0.1 + size / 2
```

---

## Performance Guidelines

### Optimization Targets

| System | Target |
|--------|--------|
| Physics | 60 FPS |
| Vehicle count | 8-12 |
| Draw calls | < 200 |
| Collision checks | < 5ms |

### LOD System

```gdscript
# Vehicle LOD based on camera distance
func _update_lod(camera_pos: Vector3) -> void:
    var distance = global_position.distance_to(camera_pos)

    if distance < 50:
        mesh.set_lod(0)  # High detail
    elif distance < 100:
        mesh.set_lod(1)  # Medium
    else:
        mesh.set_lod(2)  # Low
```

---

*This technical design provides a complete foundation for implementing arcade racing games in Godot 4.6 / 4.7. Expand with multiplayer networking, additional vehicles, and track editor based on your requirements.*
