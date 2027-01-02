# Launch-Flight Game Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document specifies a launch/flight distance game in Godot 4.6 / 4.7, inspired by Learn to Fly, Burrito Bison, Toss the Turtle, and similar "launcher" games. Core systems:

- Ballistic physics with drag and gravity
- Angle/power launch mechanic
- Mid-air controls (boost, slam, glide)
- Procedurally placed obstacles and collectibles
- Persistent upgrade shop (run currency -> permanent improvements)
- Distance-based progression with breakable barriers
- Prestige/reset system for meta-progression

---

## Architecture

### Design Principles

1. **Physics-First**: Launch trajectory governed by real physics (gravity, drag, thrust) -- not canned animations
2. **Upgrade-Driven Progression**: Each run earns currency for permanent stat upgrades
3. **Session Loop**: Short runs (30-90 seconds) with upgrade shop between
4. **Signal Bus**: All events (launch, bounce, collect, barrier_hit) routed through global signals
5. **Data-Driven Upgrades**: All upgrades defined as Resources for easy balancing

### Directory Structure

```
your_launch_game/
+-- config/
|   +-- upgrades/
|   |   +-- launch_power.tres
|   |   +-- aerodynamics.tres
|   |   +-- fuel_capacity.tres
|   |   +-- slam_power.tres
|   +-- obstacles/
|   |   +-- bounce_pad.tres
|   |   +-- wall.tres
|   |   +-- boost_ring.tres
|   +-- barriers/
|   |   +-- barrier_1.tres
|   |   +-- barrier_2.tres
|   +-- game_config.tres
+-- scripts/
|   +-- autoload/
|   |   +-- SignalBus.gd
|   |   +-- GameManager.gd
|   |   +-- UpgradeManager.gd
|   |   +-- SaveManager.gd
|   +-- launch/
|   |   +-- LaunchSystem.gd
|   |   +-- Projectile.gd
|   |   +-- LaunchUI.gd
|   +-- flight/
|   |   +-- FlightPhysics.gd
|   |   +-- AirControls.gd
|   |   +-- TrailEffect.gd
|   +-- world/
|   |   +-- WorldGenerator.gd
|   |   +-- ObstacleSpawner.gd
|   |   +-- Barrier.gd
|   |   +-- Collectible.gd
|   |   +-- Ground.gd
|   +-- economy/
|   |   +-- RunRewards.gd
|   |   +-- ShopSystem.gd
|   |   +-- PrestigeSystem.gd
|   +-- ui/
|       +-- LaunchHUD.gd
|       +-- FlightHUD.gd
|       +-- ShopScreen.gd
|       +-- ResultsScreen.gd
|       +-- PrestigeScreen.gd
+-- scenes/
|   +-- Main.tscn
|   +-- launch/
|   |   +-- LaunchPad.tscn
|   +-- flight/
|   |   +-- Projectile.tscn
|   +-- world/
|   |   +-- Ground.tscn
|   |   +-- BouncePad.tscn
|   |   +-- BoostRing.tscn
|   |   +-- Wall.tscn
|   |   +-- Barrier.tscn
|   |   +-- Coin.tscn
|   +-- ui/
+-- assets/
```

### Autoload Order

```gdscript
SignalBus = "res://scripts/autoload/SignalBus.gd"
UpgradeManager = "res://scripts/autoload/UpgradeManager.gd"
SaveManager = "res://scripts/autoload/SaveManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
```

### Physics Layers

```
Layer 1: Ground / terrain
Layer 2: Projectile (player character)
Layer 3: Obstacles (bounce pads, walls)
Layer 4: Collectibles (coins, power-ups)
Layer 5: Barriers (breakable distance gates)
```

---

## Data Structures

### Enums

```gdscript
class_name LaunchEnums

enum GamePhase {
    AIMING,
    LAUNCHING,
    FLYING,
    SLIDING,
    STOPPED,
    RESULTS,
    SHOP
}

enum ObstacleType {
    BOUNCE_PAD,
    BOOST_RING,
    WALL,
    RAMP,
    FAN_UPDRAFT
}

enum CollectibleType {
    COIN,
    FUEL_PICKUP,
    MAGNET,
    SHIELD,
    MULTIPLIER
}

enum UpgradeCategory {
    LAUNCH,
    FLIGHT,
    DEFENSE,
    ECONOMY,
    SPECIAL
}

enum BarrierTier {
    WOOD,
    STONE,
    IRON,
    STEEL,
    DIAMOND
}
```

### Upgrade Data Resource

```gdscript
extends Resource
class_name UpgradeData

@export var upgrade_id: String = ""
@export var display_name: String = ""
@export var description: String = ""
@export var icon: Texture2D
@export var category: LaunchEnums.UpgradeCategory = LaunchEnums.UpgradeCategory.LAUNCH

@export var max_level: int = 10
@export var base_cost: int = 50
@export var cost_scaling: float = 1.5       # cost = base_cost * (cost_scaling ^ level)
@export var base_value: float = 0.0         # stat at level 0
@export var value_per_level: float = 10.0   # stat increase per level
@export var value_scaling: float = 1.0      # multiplicative scaling
```

### Obstacle Config Resource

```gdscript
extends Resource
class_name ObstacleConfig

@export var obstacle_type: LaunchEnums.ObstacleType = LaunchEnums.ObstacleType.BOUNCE_PAD
@export var scene: PackedScene
@export var spawn_weight: float = 1.0       # relative spawn probability
@export var min_distance: float = 200.0     # earliest this can appear
@export var max_distance: float = -1.0      # -1 = no limit

# Bounce pad specific
@export var bounce_force: float = 500.0
@export var bounce_angle: float = 60.0      # degrees from horizontal

# Boost ring specific
@export var boost_impulse: float = 300.0

# Wall specific
@export var break_speed: float = 200.0      # min speed to break through
@export var speed_loss_percent: float = 0.5 # speed retained on break
```

### Barrier Data Resource

```gdscript
extends Resource
class_name BarrierData

@export var barrier_id: String = ""
@export var tier: LaunchEnums.BarrierTier = LaunchEnums.BarrierTier.WOOD
@export var distance: float = 1000.0
@export var hp: int = 100
@export var break_speed_threshold: float = 300.0
@export var reward_coins: int = 500
```

---

## Core Systems

### Signal Bus

```gdscript
extends Node

# Launch
signal aim_changed(angle: float, power: float)
signal launched(angle: float, power: float)

# Flight
signal distance_changed(distance: float)
signal altitude_changed(altitude: float)
signal speed_changed(speed: float)
signal boost_used(fuel_remaining: float)
signal slam_performed()

# Obstacles
signal bounce(force: float, angle: float)
signal boost_ring_hit(impulse: float)
signal wall_hit(speed_lost: float)
signal ramp_hit(launch_angle: float)

# Collectibles
signal coin_collected(value: int)
signal powerup_collected(type: LaunchEnums.CollectibleType)
signal fuel_collected(amount: float)

# Barriers
signal barrier_hit(barrier_id: String, damage: int)
signal barrier_broken(barrier_id: String, reward: int)

# Run
signal run_started()
signal run_ended(distance: float, coins: int)
signal phase_changed(phase: LaunchEnums.GamePhase)

# Economy
signal coins_changed(total: int)
signal upgrade_purchased(upgrade_id: String, new_level: int)

# Prestige
signal prestige_available(multiplier: float)
signal prestige_reset()
```

### Flight Physics

```gdscript
extends CharacterBody2D
class_name Projectile

## Core projectile with gravity, drag, and player-controlled thrust.

signal stopped()

@onready var _sprite: Sprite2D = $Sprite2D
@onready var _trail: GPUParticles2D = $Trail
@onready var _collision: CollisionShape2D = $CollisionShape2D

# Physics state
var _velocity: Vector2 = Vector2.ZERO
var _is_flying: bool = false
var _is_sliding: bool = false
var _on_ground: bool = false
var _distance: float = 0.0
var _max_altitude: float = 0.0

# Stats (modified by upgrades)
var gravity: float = 980.0
var drag_coefficient: float = 0.001      # air resistance
var ground_friction: float = 0.95        # sliding friction multiplier
var bounce_retention: float = 0.4        # energy kept on ground bounce
var min_speed_threshold: float = 10.0    # below this = stopped

# Boost
var fuel: float = 0.0
var max_fuel: float = 100.0
var fuel_burn_rate: float = 30.0         # fuel/second
var boost_force: float = 400.0

# Slam
var slam_force: float = 800.0
var slam_cooldown: float = 0.0
var slam_cooldown_max: float = 1.0
var _can_slam: bool = true

func launch(angle_deg: float, power: float) -> void:
    var angle_rad: float = deg_to_rad(angle_deg)
    _velocity = Vector2(cos(angle_rad), -sin(angle_rad)) * power
    _is_flying = true
    _is_sliding = false
    _on_ground = false
    _distance = 0.0
    _max_altitude = 0.0
    SignalBus.run_started.emit()
    SignalBus.phase_changed.emit(LaunchEnums.GamePhase.FLYING)

func _physics_process(delta: float) -> void:
    if not _is_flying and not _is_sliding:
        return

    # Gravity
    _velocity.y += gravity * delta

    # Air drag (proportional to speed squared)
    if _is_flying:
        var speed: float = _velocity.length()
        var drag: float = drag_coefficient * speed * speed
        var drag_dir: Vector2 = -_velocity.normalized()
        _velocity += drag_dir * drag * delta

    # Boost (player holding boost button)
    if _is_flying and fuel > 0.0 and Input.is_action_pressed("boost"):
        var boost_dir: Vector2 = _velocity.normalized()
        _velocity += boost_dir * boost_force * delta
        fuel -= fuel_burn_rate * delta
        fuel = maxf(fuel, 0.0)
        SignalBus.boost_used.emit(fuel)

    # Slam cooldown
    if slam_cooldown > 0.0:
        slam_cooldown -= delta

    # Apply velocity
    velocity = _velocity
    var collided: bool = move_and_slide()

    # Track distance (horizontal only)
    _distance += absf(_velocity.x) * delta
    _max_altitude = maxf(_max_altitude, -position.y)  # y is inverted
    SignalBus.distance_changed.emit(_distance)
    SignalBus.speed_changed.emit(_velocity.length())

    # Ground collision
    if collided and is_on_floor():
        _handle_ground_hit()

    # Rotation to face velocity direction
    if _velocity.length() > 5.0:
        _sprite.rotation = _velocity.angle()

    # Stop check
    if _is_sliding and absf(_velocity.x) < min_speed_threshold:
        _stop()

func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("slam") and _is_flying and _can_slam and slam_cooldown <= 0.0:
        perform_slam()

func perform_slam() -> void:
    _velocity = Vector2(_velocity.x * 0.3, slam_force)  # downward slam
    slam_cooldown = slam_cooldown_max
    SignalBus.slam_performed.emit()

func _handle_ground_hit() -> void:
    var impact_speed: float = absf(_velocity.y)
    if impact_speed > 100.0 and absf(_velocity.x) > min_speed_threshold * 5.0:
        # Bounce
        _velocity.y = -impact_speed * bounce_retention
        _velocity.x *= 0.95
        SignalBus.bounce.emit(impact_speed * bounce_retention, 0.0)
    else:
        # Slide
        _is_flying = false
        _is_sliding = true
        _velocity.y = 0.0
        _velocity.x *= ground_friction
        SignalBus.phase_changed.emit(LaunchEnums.GamePhase.SLIDING)

func apply_bounce(force: float, angle_deg: float) -> void:
    var angle_rad: float = deg_to_rad(angle_deg)
    _velocity = Vector2(cos(angle_rad), -sin(angle_rad)) * force
    _is_flying = true
    _is_sliding = false
    SignalBus.bounce.emit(force, angle_deg)
    SignalBus.phase_changed.emit(LaunchEnums.GamePhase.FLYING)

func apply_boost_impulse(impulse: float) -> void:
    _velocity += _velocity.normalized() * impulse
    SignalBus.boost_ring_hit.emit(impulse)

func collect_fuel(amount: float) -> void:
    fuel = minf(fuel + amount, max_fuel)
    SignalBus.fuel_collected.emit(amount)

func _stop() -> void:
    _is_flying = false
    _is_sliding = false
    _velocity = Vector2.ZERO
    stopped.emit()
    SignalBus.run_ended.emit(_distance, 0)  # coins calculated by RunRewards
    SignalBus.phase_changed.emit(LaunchEnums.GamePhase.RESULTS)

func get_distance() -> float:
    return _distance

func get_speed() -> float:
    return _velocity.length()

func get_altitude() -> float:
    return maxf(0.0, -position.y)
```

### Launch System

```gdscript
extends Node2D
class_name LaunchSystem

## Handles angle/power aiming and launch execution.

signal launch_ready(angle: float, power: float)

@export var min_angle: float = 15.0
@export var max_angle: float = 85.0
@export var min_power: float = 200.0
@export var max_power: float = 800.0

var _current_angle: float = 45.0
var _current_power: float = 400.0
var _angle_oscillating: bool = true
var _power_oscillating: bool = false
var _oscillation_speed: float = 60.0      # degrees or units per second
var _oscillation_dir: float = 1.0
var _phase: int = 0  # 0 = angle, 1 = power, 2 = ready

@onready var _angle_indicator: Line2D = $AngleIndicator
@onready var _power_bar: ProgressBar = $PowerBar

func start_aiming() -> void:
    _phase = 0
    _angle_oscillating = true
    _power_oscillating = false
    _current_angle = (min_angle + max_angle) / 2.0
    _oscillation_dir = 1.0

func _process(delta: float) -> void:
    if _phase == 0:
        _current_angle += _oscillation_speed * _oscillation_dir * delta
        if _current_angle >= max_angle or _current_angle <= min_angle:
            _oscillation_dir *= -1.0
            _current_angle = clampf(_current_angle, min_angle, max_angle)
        _update_angle_display()
        SignalBus.aim_changed.emit(_current_angle, _current_power)

    elif _phase == 1:
        _current_power += _oscillation_speed * 5.0 * _oscillation_dir * delta
        if _current_power >= max_power or _current_power <= min_power:
            _oscillation_dir *= -1.0
            _current_power = clampf(_current_power, min_power, max_power)
        _power_bar.value = (_current_power - min_power) / (max_power - min_power)
        SignalBus.aim_changed.emit(_current_angle, _current_power)

func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("launch"):
        if _phase == 0:
            _phase = 1
            _angle_oscillating = false
            _power_oscillating = true
            _oscillation_dir = 1.0
        elif _phase == 1:
            _phase = 2
            _power_oscillating = false
            launch_ready.emit(_current_angle, _current_power)

func get_launch_params() -> Dictionary:
    return {"angle": _current_angle, "power": _current_power}

func _update_angle_display() -> void:
    var rad: float = deg_to_rad(_current_angle)
    var end: Vector2 = Vector2(cos(rad), -sin(rad)) * 100.0
    _angle_indicator.set_point_position(1, end)
```

### World Generator

```gdscript
extends Node2D
class_name WorldGenerator

## Procedurally places obstacles, collectibles, and barriers.

@export var obstacle_configs: Array[ObstacleConfig] = []
@export var barrier_configs: Array[BarrierData] = []
@export var coin_scene: PackedScene
@export var fuel_scene: PackedScene

var _generated_distance: float = 0.0
var _chunk_size: float = 500.0
var _obstacles: Array[Node2D] = []
var _collectibles: Array[Node2D] = []
var _barriers: Array[Node2D] = []

@onready var _ground: StaticBody2D = $Ground

func _ready() -> void:
    SignalBus.distance_changed.connect(_on_distance_changed)
    _generate_barriers()

func _on_distance_changed(distance: float) -> void:
    # Generate ahead of the projectile
    while _generated_distance < distance + 2000.0:
        _generate_chunk(_generated_distance, _generated_distance + _chunk_size)
        _generated_distance += _chunk_size
    _cleanup_behind(distance - 500.0)

func _generate_chunk(start_x: float, end_x: float) -> void:
    # Obstacles
    var obstacle_count: int = randi_range(1, 3)
    for _i: int in range(obstacle_count):
        var config: ObstacleConfig = _pick_weighted_obstacle(start_x)
        if config == null:
            continue
        var pos_x: float = randf_range(start_x + 50.0, end_x - 50.0)
        _spawn_obstacle(config, pos_x)

    # Coins
    var coin_count: int = randi_range(2, 6)
    for _i: int in range(coin_count):
        var pos_x: float = randf_range(start_x, end_x)
        var pos_y: float = randf_range(-200.0, -50.0)  # above ground
        _spawn_collectible(coin_scene, Vector2(pos_x, pos_y), LaunchEnums.CollectibleType.COIN)

    # Occasional fuel pickup
    if randf() < 0.2:
        var pos_x: float = randf_range(start_x, end_x)
        _spawn_collectible(fuel_scene, Vector2(pos_x, -150.0), LaunchEnums.CollectibleType.FUEL_PICKUP)

func _pick_weighted_obstacle(distance: float) -> ObstacleConfig:
    var valid: Array[ObstacleConfig] = []
    var total_weight: float = 0.0
    for config: ObstacleConfig in obstacle_configs:
        if distance >= config.min_distance:
            if config.max_distance < 0.0 or distance <= config.max_distance:
                valid.append(config)
                total_weight += config.spawn_weight
    if valid.is_empty():
        return null
    var roll: float = randf() * total_weight
    var cumulative: float = 0.0
    for config: ObstacleConfig in valid:
        cumulative += config.spawn_weight
        if roll <= cumulative:
            return config
    return valid[-1]

func _spawn_obstacle(config: ObstacleConfig, pos_x: float) -> void:
    var instance: Node2D = config.scene.instantiate()
    instance.position = Vector2(pos_x, 0.0)  # ground level
    add_child(instance)
    _obstacles.append(instance)

func _spawn_collectible(scene: PackedScene, pos: Vector2, type: LaunchEnums.CollectibleType) -> void:
    var instance: Node2D = scene.instantiate()
    instance.position = pos
    add_child(instance)
    _collectibles.append(instance)

func _generate_barriers() -> void:
    for data: BarrierData in barrier_configs:
        var barrier: Node2D = preload("res://scenes/world/Barrier.tscn").instantiate()
        barrier.position = Vector2(data.distance, 0.0)
        barrier.set_meta("barrier_data", data)
        add_child(barrier)
        _barriers.append(barrier)

func _cleanup_behind(min_x: float) -> void:
    var to_remove: Array[Node2D] = []
    for obs: Node2D in _obstacles:
        if obs.position.x < min_x:
            to_remove.append(obs)
    for node: Node2D in to_remove:
        _obstacles.erase(node)
        node.queue_free()
    to_remove.clear()
    for col: Node2D in _collectibles:
        if col.position.x < min_x:
            to_remove.append(col)
    for node: Node2D in to_remove:
        _collectibles.erase(node)
        node.queue_free()
```

### Obstacle Interactions

```gdscript
extends StaticBody2D
class_name BouncePad

## Launches projectile upward on contact.

@export var bounce_force: float = 600.0
@export var bounce_angle: float = 70.0  # degrees

@onready var _anim: AnimatedSprite2D = $AnimatedSprite2D

func _on_body_entered(body: Node2D) -> void:
    var projectile: Projectile = body as Projectile
    if projectile:
        projectile.apply_bounce(bounce_force, bounce_angle)
        _anim.play("bounce")
```

```gdscript
extends Area2D
class_name BoostRing

## Gives speed impulse when projectile passes through.

@export var impulse: float = 300.0

func _on_body_entered(body: Node2D) -> void:
    var projectile: Projectile = body as Projectile
    if projectile:
        projectile.apply_boost_impulse(impulse)
        queue_free()
```

```gdscript
extends StaticBody2D
class_name BreakableWall

## Slows or stops projectile. Breakable if moving fast enough.

@export var break_speed: float = 300.0
@export var speed_loss: float = 0.5  # multiplier on pass-through

func _on_body_entered(body: Node2D) -> void:
    var projectile: Projectile = body as Projectile
    if not projectile:
        return
    if projectile.get_speed() >= break_speed:
        # Break through
        projectile._velocity *= speed_loss
        SignalBus.wall_hit.emit(projectile.get_speed() * (1.0 - speed_loss))
        queue_free()
    else:
        # Full stop
        projectile._velocity = Vector2.ZERO
```

```gdscript
extends Area2D
class_name Collectible

## Coin, fuel, or power-up pickup.

@export var collectible_type: LaunchEnums.CollectibleType = LaunchEnums.CollectibleType.COIN
@export var value: int = 1
@export var fuel_amount: float = 20.0

func _on_body_entered(body: Node2D) -> void:
    var projectile: Projectile = body as Projectile
    if not projectile:
        return
    match collectible_type:
        LaunchEnums.CollectibleType.COIN:
            SignalBus.coin_collected.emit(value)
        LaunchEnums.CollectibleType.FUEL_PICKUP:
            projectile.collect_fuel(fuel_amount)
        LaunchEnums.CollectibleType.MAGNET:
            SignalBus.powerup_collected.emit(collectible_type)
    queue_free()
```

### Barrier System

```gdscript
extends StaticBody2D
class_name Barrier

## Distance gate. Must build up enough speed/damage to break through.

@export var barrier_data: BarrierData

var _hp: int = 100

@onready var _sprite: Sprite2D = $Sprite2D
@onready var _hp_bar: ProgressBar = $HPBar

func _ready() -> void:
    if barrier_data:
        _hp = barrier_data.hp
        _hp_bar.max_value = _hp
        _hp_bar.value = _hp

func _on_body_entered(body: Node2D) -> void:
    var projectile: Projectile = body as Projectile
    if not projectile:
        return
    var speed: float = projectile.get_speed()
    if speed < barrier_data.break_speed_threshold:
        # Bounce back
        projectile._velocity.x *= -0.3
        projectile._velocity.y = -200.0
        return

    var damage: int = int(speed * 0.5)
    _hp -= damage
    _hp_bar.value = _hp
    SignalBus.barrier_hit.emit(barrier_data.barrier_id, damage)

    if _hp <= 0:
        SignalBus.barrier_broken.emit(barrier_data.barrier_id, barrier_data.reward_coins)
        # Let projectile pass through with reduced speed
        projectile._velocity *= 0.7
        queue_free()
    else:
        # Bounce back
        projectile._velocity.x *= -0.3
        projectile._velocity.y = -150.0
```

### Upgrade Manager

```gdscript
extends Node

## Manages persistent upgrades between runs.

var _upgrades: Dictionary = {}   # upgrade_id -> current_level
var _upgrade_configs: Dictionary = {}  # upgrade_id -> UpgradeData

func _ready() -> void:
    _load_upgrade_configs()

func _load_upgrade_configs() -> void:
    var dir: DirAccess = DirAccess.open("res://config/upgrades/")
    if not dir:
        return
    dir.list_dir_begin()
    var file_name: String = dir.get_next()
    while file_name != "":
        if file_name.ends_with(".tres"):
            var data: UpgradeData = load("res://config/upgrades/" + file_name)
            if data:
                _upgrade_configs[data.upgrade_id] = data
                _upgrades[data.upgrade_id] = 0
        file_name = dir.get_next()

func get_upgrade_level(upgrade_id: String) -> int:
    return _upgrades.get(upgrade_id, 0)

func get_upgrade_value(upgrade_id: String) -> float:
    var data: UpgradeData = _upgrade_configs.get(upgrade_id)
    if not data:
        return 0.0
    var level: int = _upgrades.get(upgrade_id, 0)
    return data.base_value + data.value_per_level * float(level) * pow(data.value_scaling, float(level))

func get_upgrade_cost(upgrade_id: String) -> int:
    var data: UpgradeData = _upgrade_configs.get(upgrade_id)
    if not data:
        return 999999
    var level: int = _upgrades.get(upgrade_id, 0)
    if level >= data.max_level:
        return -1  # maxed
    return int(float(data.base_cost) * pow(data.cost_scaling, float(level)))

func purchase_upgrade(upgrade_id: String) -> bool:
    var cost: int = get_upgrade_cost(upgrade_id)
    if cost < 0:
        return false  # maxed
    if not GameManager.spend_coins(cost):
        return false
    _upgrades[upgrade_id] += 1
    SignalBus.upgrade_purchased.emit(upgrade_id, _upgrades[upgrade_id])
    return true

func get_all_upgrades() -> Dictionary:
    return _upgrade_configs

func is_maxed(upgrade_id: String) -> bool:
    var data: UpgradeData = _upgrade_configs.get(upgrade_id)
    if not data:
        return true
    return _upgrades.get(upgrade_id, 0) >= data.max_level

func apply_to_projectile(projectile: Projectile) -> void:
    ## Apply all upgrade effects to the projectile before launch.
    projectile.max_fuel = get_upgrade_value("fuel_capacity")
    projectile.fuel = projectile.max_fuel
    projectile.boost_force = get_upgrade_value("boost_power")
    projectile.slam_force = get_upgrade_value("slam_power")
    projectile.drag_coefficient = maxf(0.0001, 0.002 - get_upgrade_value("aerodynamics") * 0.0001)
    projectile.bounce_retention = minf(0.8, 0.3 + get_upgrade_value("bounce_elasticity") * 0.02)
    projectile.gravity = maxf(500.0, 980.0 - get_upgrade_value("weight_reduction") * 20.0)

func save_data() -> Dictionary:
    return _upgrades.duplicate()

func load_data(data: Dictionary) -> void:
    for key: String in data:
        if _upgrades.has(key):
            _upgrades[key] = data[key]
```

### Run Rewards

```gdscript
extends Node
class_name RunRewards

## Calculates coins earned from a run based on distance and collectibles.

var _coins_collected: int = 0
var _multiplier: float = 1.0

func _ready() -> void:
    SignalBus.coin_collected.connect(_on_coin_collected)
    SignalBus.barrier_broken.connect(_on_barrier_broken)
    SignalBus.powerup_collected.connect(_on_powerup)

func reset() -> void:
    _coins_collected = 0
    _multiplier = 1.0

func _on_coin_collected(value: int) -> void:
    _coins_collected += value

func _on_barrier_broken(_barrier_id: String, reward: int) -> void:
    _coins_collected += reward

func _on_powerup(type: LaunchEnums.CollectibleType) -> void:
    if type == LaunchEnums.CollectibleType.MULTIPLIER:
        _multiplier += 0.5

func calculate_total(distance: float) -> int:
    var distance_coins: int = int(distance / 10.0)  # 1 coin per 10m
    var total: int = int(float(_coins_collected + distance_coins) * _multiplier)
    # Apply economy upgrades
    var econ_bonus: float = UpgradeManager.get_upgrade_value("coin_bonus")
    total = int(float(total) * (1.0 + econ_bonus * 0.01))
    return total

func get_coins_collected() -> int:
    return _coins_collected
```

### Prestige System

```gdscript
extends Node
class_name PrestigeSystem

## Reset upgrades for a permanent multiplier. Classic idle/incremental mechanic.

var _prestige_level: int = 0
var _prestige_multiplier: float = 1.0
var _lifetime_distance: float = 0.0

const PRESTIGE_DISTANCE_THRESHOLD: float = 50000.0  # distance needed to prestige
const MULTIPLIER_PER_PRESTIGE: float = 0.25

func _ready() -> void:
    SignalBus.run_ended.connect(_on_run_ended)

func _on_run_ended(distance: float, _coins: int) -> void:
    _lifetime_distance += distance

func can_prestige() -> bool:
    return _lifetime_distance >= PRESTIGE_DISTANCE_THRESHOLD * float(_prestige_level + 1)

func get_prestige_multiplier() -> float:
    return _prestige_multiplier

func get_next_multiplier() -> float:
    return _prestige_multiplier + MULTIPLIER_PER_PRESTIGE

func prestige() -> void:
    if not can_prestige():
        return
    _prestige_level += 1
    _prestige_multiplier += MULTIPLIER_PER_PRESTIGE
    # Reset all upgrades
    for upgrade_id: String in UpgradeManager._upgrades:
        UpgradeManager._upgrades[upgrade_id] = 0
    GameManager.set_coins(0)
    _lifetime_distance = 0.0
    SignalBus.prestige_reset.emit()

func save_data() -> Dictionary:
    return {
        "prestige_level": _prestige_level,
        "prestige_multiplier": _prestige_multiplier,
        "lifetime_distance": _lifetime_distance
    }
```

### Game Manager

```gdscript
extends Node

var _coins: int = 0
var _total_runs: int = 0
var _best_distance: float = 0.0
var _projectile: Projectile
var _run_rewards: RunRewards

func start_run(projectile: Projectile, run_rewards: RunRewards) -> void:
    _projectile = projectile
    _run_rewards = run_rewards
    _run_rewards.reset()
    UpgradeManager.apply_to_projectile(_projectile)
    _total_runs += 1
    SignalBus.phase_changed.emit(LaunchEnums.GamePhase.AIMING)

func end_run(distance: float) -> int:
    if distance > _best_distance:
        _best_distance = distance
    var earned: int = _run_rewards.calculate_total(distance)
    # Apply prestige multiplier
    earned = int(float(earned) * PrestigeSystem.get_prestige_multiplier())
    _coins += earned
    SignalBus.coins_changed.emit(_coins)
    return earned

func get_coins() -> int:
    return _coins

func spend_coins(amount: int) -> bool:
    if _coins < amount:
        return false
    _coins -= amount
    SignalBus.coins_changed.emit(_coins)
    return true

func set_coins(amount: int) -> void:
    _coins = amount
    SignalBus.coins_changed.emit(_coins)

func get_best_distance() -> float:
    return _best_distance
```

---

## Scene Tree Structure

```
Main (Node2D)
+-- Camera2D (follows projectile horizontally)
+-- World (Node2D)
|   +-- Background (ParallaxBackground)
|   |   +-- Sky (ParallaxLayer)
|   |   +-- Clouds (ParallaxLayer)
|   |   +-- Mountains (ParallaxLayer)
|   +-- Ground (StaticBody2D)
|   +-- WorldGenerator (Node2D)
|   |   +-- (dynamically spawned obstacles, collectibles, barriers)
|   +-- LaunchPad (Node2D)
|       +-- LaunchSystem
|       +-- AngleIndicator (Line2D)
|       +-- PowerBar (ProgressBar)
+-- Projectile (CharacterBody2D)
|   +-- Sprite2D
|   +-- CollisionShape2D
|   +-- Trail (GPUParticles2D)
+-- UI (CanvasLayer)
|   +-- FlightHUD (Control)
|   |   +-- DistanceLabel
|   |   +-- SpeedLabel
|   |   +-- AltitudeLabel
|   |   +-- FuelBar
|   |   +-- CoinCounter
|   +-- ResultsScreen (Panel)
|   |   +-- DistanceResult, CoinsEarned, BestDistance
|   |   +-- RetryButton, ShopButton
|   +-- ShopScreen (Panel)
|   |   +-- UpgradeList (VBoxContainer) -> UpgradeRow instances
|   |   +-- CoinDisplay, PlayButton
|   +-- PrestigeScreen (Panel)
+-- Systems (Node)
    +-- RunRewards
    +-- PrestigeSystem
```

---

## Signal Flow

```
AIMING PHASE:
  LaunchSystem oscillates angle/power
  -> Player taps to lock angle, taps again to lock power
  -> LaunchSystem.launch_ready signal
  -> GameManager.start_run()
  -> UpgradeManager.apply_to_projectile()
  -> Projectile.launch(angle, power)

FLIGHT PHASE:
  Projectile._physics_process every frame
  -> gravity + drag applied
  -> Player holds boost button -> fuel consumed, thrust applied
  -> Player taps slam -> downward slam
  -> SignalBus.distance_changed -> UI updates
  -> On obstacle hit:
    BouncePad -> Projectile.apply_bounce()
    BoostRing -> Projectile.apply_boost_impulse()
    Wall (fast enough) -> break, speed reduced
    Wall (too slow) -> full stop
  -> On collectible hit:
    Coin -> SignalBus.coin_collected -> RunRewards tracks
    Fuel -> Projectile.collect_fuel()
  -> On barrier hit:
    Fast enough -> damage barrier HP -> break if HP=0
    Too slow -> bounce back

STOP:
  Projectile speed < threshold
  -> Projectile.stopped signal
  -> SignalBus.run_ended(distance, 0)
  -> GameManager.end_run() -> calculate coins, apply prestige mult
  -> ResultsScreen shows distance + coins earned

SHOP:
  Player opens shop
  -> UpgradeManager.get_all_upgrades() -> display with costs
  -> Player purchases -> UpgradeManager.purchase_upgrade()
  -> SignalBus.upgrade_purchased
  -> Player hits Play -> next run starts
```

---

## Upgrade Design

### Standard Upgrades

| Upgrade | Category | Effect | Levels | Base Cost | Scaling |
|---------|----------|--------|--------|-----------|---------|
| Launch Power | LAUNCH | +50 max launch power | 10 | 50 | 1.5x |
| Launch Angle | LAUNCH | +5 max angle range | 5 | 75 | 1.5x |
| Aerodynamics | FLIGHT | -0.0001 drag coefficient | 10 | 60 | 1.6x |
| Fuel Capacity | FLIGHT | +20 max fuel | 10 | 80 | 1.5x |
| Boost Power | FLIGHT | +50 boost force | 10 | 100 | 1.6x |
| Slam Power | FLIGHT | +100 slam force | 8 | 75 | 1.5x |
| Bounce Elasticity | DEFENSE | +0.02 bounce retention | 10 | 70 | 1.4x |
| Weight Reduction | FLIGHT | -20 gravity | 8 | 120 | 1.7x |
| Coin Bonus | ECONOMY | +5% coin multiplier | 10 | 100 | 1.5x |
| Luck | ECONOMY | +10% spawn rate of boosters | 5 | 200 | 2.0x |

### Upgrade Pacing

Early game (runs 1-10): Player can afford 1-2 upgrades per run
Mid game (runs 10-30): 1 upgrade every 2-3 runs
Late game (runs 30+): Several runs to afford highest tiers

This creates a satisfying "just one more run" loop where each upgrade produces noticeable improvement.

---

## Testing Checklist

- [ ] Launch angle/power: oscillation smooth, tapping locks values
- [ ] Gravity: projectile follows parabolic arc
- [ ] Drag: higher speed = more drag, terminal velocity reachable
- [ ] Boost: fuel consumed, thrust applied in velocity direction
- [ ] Slam: downward force applied, cooldown prevents spam
- [ ] Ground bounce: speed above threshold bounces, below threshold slides
- [ ] Sliding: friction decelerates, stops when below threshold
- [ ] Bounce pad: launches at correct angle and force
- [ ] Boost ring: adds impulse in flight direction
- [ ] Breakable wall: breaks if fast enough, blocks if slow
- [ ] Barrier: HP-based, multiple hits possible, reward on break
- [ ] Coins: collected on contact, counted in run total
- [ ] Fuel pickup: restores fuel, capped at max
- [ ] Distance tracking: horizontal distance accumulated correctly
- [ ] Upgrade purchase: coins deducted, stat applied to next run
- [ ] Upgrade scaling: costs increase, values increase per level
- [ ] Prestige: resets upgrades + coins, increases permanent multiplier
- [ ] Save/load: upgrades, coins, prestige level persist
- [ ] Camera: follows projectile smoothly, shows landing zone

---

## Common Mistakes

1. **Drag too high at launch**: Projectile barely moves. Drag should be negligible at low speeds and scale quadratically.
2. **No ground bounce**: Without bounce, runs end on first ground contact. Early bouncing is critical for the "can I go further?" feeling.
3. **Upgrades not noticeable**: Each upgrade level must produce a visible difference. If +50 power doesn't change distance meaningfully, the game loop breaks.
4. **Coins too scarce early**: Player needs to buy at least one upgrade after run 1 to feel progression. Seed first run with enough coins.
5. **Barriers too early**: First barrier should be reachable only after several upgrades. Hitting an impassable wall on run 1 is frustrating.
6. **No speed display**: Players need to know their current speed to understand why they stopped. Always show speed HUD.
7. **Slam with no cooldown**: Infinite slams trivialize the game. Cooldown or fuel cost required.
8. **Prestige too early or too late**: Prestige should be available when upgrades start feeling expensive (~70% maxed). Too early = haven't experienced full power. Too late = already bored.
