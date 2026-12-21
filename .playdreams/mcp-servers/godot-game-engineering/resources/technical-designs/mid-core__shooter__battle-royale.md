# Battle Royale Technical Design Document

> **Related:** See [mid-core__shooter__battle-royale_metagame.md](mid-core__shooter__battle-royale_metagame.md) for UI, progression, economy, and metagame systems.

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing a battle royale game in Godot 4.6 / 4.7 using GDScript.

---

## Directory Structure

```
res://
├── project.godot
├── scenes/
│   ├── main/
│   │   ├── game_manager.tscn
│   │   ├── match_controller.tscn
│   │   └── lobby.tscn
│   ├── player/
│   │   ├── player.tscn
│   │   ├── player_camera.tscn
│   │   └── parachute.tscn
│   ├── world/
│   │   ├── battle_map.tscn
│   │   ├── zone_visualizer.tscn
│   │   └── aircraft.tscn
│   ├── loot/
│   │   ├── loot_spawner.tscn
│   │   ├── item_pickup.tscn
│   │   └── supply_drop.tscn
│   ├── vehicles/
│   │   ├── vehicle_base.tscn
│   │   ├── car.tscn
│   │   └── motorcycle.tscn
│   └── ui/
│       ├── hud.tscn
│       ├── inventory_ui.tscn
│       ├── minimap.tscn
│       └── death_screen.tscn
├── scripts/
│   ├── core/
│   │   ├── game_manager.gd
│   │   ├── match_controller.gd
│   │   └── zone_manager.gd
│   ├── player/
│   │   ├── player_controller.gd
│   │   ├── inventory_system.gd
│   │   └── drop_controller.gd
│   ├── loot/
│   │   ├── loot_spawner.gd
│   │   ├── item_pickup.gd
│   │   └── loot_table.gd
│   ├── combat/
│   │   ├── weapon_system.gd
│   │   ├── damage_system.gd
│   │   └── armor_system.gd
│   ├── vehicles/
│   │   └── vehicle_controller.gd
│   └── ui/
│       ├── hud_controller.gd
│       └── inventory_ui.gd
├── resources/
│   ├── items/
│   │   ├── weapons/
│   │   ├── armor/
│   │   └── consumables/
│   └── loot_tables/
└── data/
    ├── weapons.json
    ├── items.json
    ├── loot_tables.json
    └── zone_config.json
```

---

## Core Systems

### Zone Manager

```gdscript
# scripts/core/zone_manager.gd
class_name ZoneManager
extends Node

signal zone_phase_changed(phase: int)
signal zone_shrinking_started()
signal zone_shrinking_completed()
signal player_outside_zone(player: Node3D)

@export var zone_visualizer: Node3D
@export var damage_tick_rate: float = 1.0

var current_phase: int = 0
var zone_center: Vector3 = Vector3.ZERO
var zone_radius: float = 2000.0
var target_center: Vector3 = Vector3.ZERO
var target_radius: float = 2000.0
var is_shrinking: bool = false
var shrink_progress: float = 0.0

var phase_config: Array[Dictionary] = []
var damage_timer: float = 0.0
var wait_timer: float = 0.0
var shrink_timer: float = 0.0

func _ready() -> void:
    _load_zone_config()

func _load_zone_config() -> void:
    var file = FileAccess.open("res://data/zone_config.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        json.parse(file.get_as_text())
        phase_config = json.data.get("phases", [])
        file.close()

func _process(delta: float) -> void:
    if current_phase >= phase_config.size():
        return

    var phase = phase_config[current_phase]

    if not is_shrinking:
        wait_timer += delta
        if wait_timer >= phase.wait_time:
            _start_shrinking()
    else:
        _update_shrinking(delta, phase)

    _apply_zone_damage(delta)

func _start_shrinking() -> void:
    is_shrinking = true
    shrink_timer = 0.0
    shrink_progress = 0.0

    var phase = phase_config[current_phase]
    target_radius = zone_radius * phase.radius_multiplier
    target_center = _calculate_next_center()

    zone_shrinking_started.emit()

func _update_shrinking(delta: float, phase: Dictionary) -> void:
    shrink_timer += delta
    shrink_progress = shrink_timer / phase.shrink_time

    if shrink_progress >= 1.0:
        shrink_progress = 1.0
        zone_center = target_center
        zone_radius = target_radius
        is_shrinking = false
        wait_timer = 0.0
        current_phase += 1
        zone_phase_changed.emit(current_phase)
        zone_shrinking_completed.emit()
    else:
        var start_center = zone_center
        var start_radius = zone_radius
        zone_center = start_center.lerp(target_center, shrink_progress)
        zone_radius = lerpf(start_radius, target_radius, shrink_progress)

    _update_zone_visual()

func _calculate_next_center() -> Vector3:
    var offset_range = zone_radius * 0.3
    var offset = Vector3(
        randf_range(-offset_range, offset_range),
        0,
        randf_range(-offset_range, offset_range)
    )
    return zone_center + offset

func _apply_zone_damage(delta: float) -> void:
    damage_timer += delta
    if damage_timer < damage_tick_rate:
        return

    damage_timer = 0.0
    var damage = _get_current_damage()

    for player in get_tree().get_nodes_in_group("players"):
        if not is_inside_zone(player.global_position):
            player_outside_zone.emit(player)
            if player.has_method("take_damage"):
                player.take_damage(damage, "zone")

func is_inside_zone(position: Vector3) -> bool:
    var distance = Vector2(position.x, position.z).distance_to(
        Vector2(zone_center.x, zone_center.z)
    )
    return distance <= zone_radius

func _get_current_damage() -> float:
    if current_phase < phase_config.size():
        return phase_config[current_phase].damage
    return 20.0

func _update_zone_visual() -> void:
    if zone_visualizer:
        zone_visualizer.update_zone(zone_center, zone_radius, target_center, target_radius)

func get_time_until_shrink() -> float:
    if current_phase >= phase_config.size():
        return 0.0

    var phase = phase_config[current_phase]
    if is_shrinking:
        return 0.0
    return phase.wait_time - wait_timer

func get_shrink_progress() -> float:
    return shrink_progress if is_shrinking else 0.0
```

### Loot Spawner

```gdscript
# scripts/loot/loot_spawner.gd
class_name LootSpawner
extends Node3D

signal loot_spawned(item: Node3D)
signal loot_collected(item: Node3D, player: Node3D)

@export var item_pickup_scene: PackedScene
@export var spawn_points: Array[Node3D] = []
@export var spawn_on_ready: bool = true

var loot_tables: Dictionary = {}
var spawned_items: Array[Node3D] = []

func _ready() -> void:
    _load_loot_tables()
    if spawn_on_ready:
        spawn_all_loot()

func _load_loot_tables() -> void:
    var file = FileAccess.open("res://data/loot_tables.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        json.parse(file.get_as_text())
        loot_tables = json.data
        file.close()

func spawn_all_loot() -> void:
    for spawn_point in spawn_points:
        if randf() < _get_spawn_chance(spawn_point):
            spawn_loot_at(spawn_point)

func spawn_loot_at(spawn_point: Node3D) -> void:
    var tier = spawn_point.get_meta("loot_tier", "common")
    var item_data = _roll_item(tier)

    if item_data.is_empty():
        return

    var item = item_pickup_scene.instantiate()
    item.global_position = spawn_point.global_position
    item.setup(item_data)
    item.collected.connect(_on_item_collected.bind(item))

    add_child(item)
    spawned_items.append(item)
    loot_spawned.emit(item)

func _roll_item(tier: String) -> Dictionary:
    var table = loot_tables.get(tier, {})
    var items = table.get("items", [])

    if items.is_empty():
        return {}

    var total_weight = 0.0
    for item in items:
        total_weight += item.weight

    var roll = randf() * total_weight
    var cumulative = 0.0

    for item in items:
        cumulative += item.weight
        if roll <= cumulative:
            return item.data.duplicate()

    return items[-1].data.duplicate()

func _get_spawn_chance(spawn_point: Node3D) -> float:
    return spawn_point.get_meta("spawn_chance", 0.8)

func _on_item_collected(player: Node3D, item: Node3D) -> void:
    spawned_items.erase(item)
    loot_collected.emit(item, player)
```

### Player Controller

```gdscript
# scripts/player/player_controller.gd
class_name PlayerController
extends CharacterBody3D

signal health_changed(current: float, maximum: float)
signal shield_changed(current: float, maximum: float)
signal died()
signal knocked()
signal revived()

@export var move_speed: float = 6.0
@export var sprint_speed: float = 9.0
@export var crouch_speed: float = 3.0
@export var jump_velocity: float = 5.0
@export var mouse_sensitivity: float = 0.002

@onready var camera: Camera3D = $Camera3D
@onready var weapon_holder: Node3D = $Camera3D/WeaponHolder
@onready var inventory: InventorySystem = $InventorySystem
@onready var interaction_ray: RayCast3D = $Camera3D/InteractionRay

var max_health: float = 100.0
var current_health: float = 100.0
var max_shield: float = 100.0
var current_shield: float = 0.0

var is_sprinting: bool = false
var is_crouching: bool = false
var is_knocked: bool = false
var is_aiming: bool = false

var gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity")

func _ready() -> void:
    Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
    add_to_group("players")

func _unhandled_input(event: InputEvent) -> void:
    if event is InputEventMouseMotion and not is_knocked:
        rotate_y(-event.relative.x * mouse_sensitivity)
        camera.rotate_x(-event.relative.y * mouse_sensitivity)
        camera.rotation.x = clamp(camera.rotation.x, -PI/2, PI/2)

func _physics_process(delta: float) -> void:
    if is_knocked:
        _process_knocked_movement(delta)
        return

    _apply_gravity(delta)
    _process_movement()
    _process_actions()
    move_and_slide()

func _apply_gravity(delta: float) -> void:
    if not is_on_floor():
        velocity.y -= gravity * delta

func _process_movement() -> void:
    var input_dir = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
    var direction = (transform.basis * Vector3(input_dir.x, 0, input_dir.y)).normalized()

    is_sprinting = Input.is_action_pressed("sprint") and not is_crouching and not is_aiming
    is_crouching = Input.is_action_pressed("crouch")

    var speed = move_speed
    if is_sprinting:
        speed = sprint_speed
    elif is_crouching:
        speed = crouch_speed

    if direction:
        velocity.x = direction.x * speed
        velocity.z = direction.z * speed
    else:
        velocity.x = move_toward(velocity.x, 0, speed)
        velocity.z = move_toward(velocity.z, 0, speed)

    if Input.is_action_just_pressed("jump") and is_on_floor() and not is_crouching:
        velocity.y = jump_velocity

func _process_actions() -> void:
    if Input.is_action_just_pressed("interact"):
        _try_interact()

    if Input.is_action_just_pressed("fire"):
        _fire_weapon()

    if Input.is_action_pressed("aim"):
        is_aiming = true
    else:
        is_aiming = false

    if Input.is_action_just_pressed("reload"):
        _reload_weapon()

    for i in range(1, 3):
        if Input.is_action_just_pressed("weapon_%d" % i):
            inventory.switch_weapon(i - 1)

func _try_interact() -> void:
    if interaction_ray.is_colliding():
        var collider = interaction_ray.get_collider()
        if collider.has_method("interact"):
            collider.interact(self)

func _fire_weapon() -> void:
    var weapon = inventory.get_current_weapon()
    if weapon.is_empty():
        return

    var weapon_node = weapon_holder.get_child(0)
    if weapon_node and weapon_node.has_method("fire"):
        weapon_node.fire()

func _reload_weapon() -> void:
    var weapon_node = weapon_holder.get_child(0)
    if weapon_node and weapon_node.has_method("reload"):
        weapon_node.reload()

func _process_knocked_movement(delta: float) -> void:
    _apply_gravity(delta)
    var input_dir = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
    var direction = (transform.basis * Vector3(input_dir.x, 0, input_dir.y)).normalized()

    if direction:
        velocity.x = direction.x * 1.0
        velocity.z = direction.z * 1.0
    else:
        velocity.x = 0
        velocity.z = 0

    move_and_slide()

func take_damage(amount: float, source: String = "") -> void:
    if is_knocked:
        current_health -= amount
        if current_health <= 0:
            _die()
        return

    var damage_reduction = inventory.get_damage_reduction()
    var actual_damage = amount * (1.0 - damage_reduction)

    if current_shield > 0:
        var shield_damage = min(current_shield, actual_damage)
        current_shield -= shield_damage
        actual_damage -= shield_damage
        shield_changed.emit(current_shield, max_shield)

    current_health -= actual_damage
    health_changed.emit(current_health, max_health)

    if current_health <= 0:
        _get_knocked()

func _get_knocked() -> void:
    is_knocked = true
    current_health = 100.0
    knocked.emit()

func _die() -> void:
    died.emit()
    queue_free()

func heal(amount: float) -> void:
    current_health = min(current_health + amount, max_health)
    health_changed.emit(current_health, max_health)

func add_shield(amount: float) -> void:
    current_shield = min(current_shield + amount, max_shield)
    shield_changed.emit(current_shield, max_shield)

func revive_player() -> void:
    if is_knocked:
        is_knocked = false
        current_health = 30.0
        health_changed.emit(current_health, max_health)
        revived.emit()
```

### Drop System (Aircraft/Parachute)

```gdscript
# scripts/player/drop_controller.gd
class_name DropController
extends Node3D

signal drop_started()
signal player_jumped()
signal parachute_deployed()
signal landed()

@export var aircraft_speed: float = 100.0
@export var drop_speed: float = 50.0
@export var parachute_speed: float = 15.0
@export var parachute_deploy_height: float = 100.0
@export var auto_deploy_height: float = 50.0

enum DropState { IN_AIRCRAFT, FREEFALL, PARACHUTE, LANDED }

var current_state: DropState = DropState.IN_AIRCRAFT
var aircraft_path: Path3D
var path_follow: PathFollow3D
var player: CharacterBody3D

var drop_velocity: Vector3 = Vector3.ZERO
var horizontal_control: float = 0.3

func _ready() -> void:
    set_process(false)

func start_drop_sequence(path: Path3D, player_node: CharacterBody3D) -> void:
    aircraft_path = path
    player = player_node

    path_follow = PathFollow3D.new()
    aircraft_path.add_child(path_follow)
    player.reparent(path_follow)
    player.position = Vector3.ZERO

    current_state = DropState.IN_AIRCRAFT
    set_process(true)
    drop_started.emit()

func _process(delta: float) -> void:
    match current_state:
        DropState.IN_AIRCRAFT:
            _process_aircraft(delta)
        DropState.FREEFALL:
            _process_freefall(delta)
        DropState.PARACHUTE:
            _process_parachute(delta)

func _process_aircraft(delta: float) -> void:
    path_follow.progress += aircraft_speed * delta

    if Input.is_action_just_pressed("jump"):
        _jump_from_aircraft()

func _jump_from_aircraft() -> void:
    current_state = DropState.FREEFALL

    var world_pos = player.global_position
    player.reparent(get_tree().current_scene)
    player.global_position = world_pos

    drop_velocity = Vector3(0, -drop_speed, 0)
    player_jumped.emit()

func _process_freefall(delta: float) -> void:
    var input = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
    drop_velocity.x = input.x * drop_speed * horizontal_control
    drop_velocity.z = input.y * drop_speed * horizontal_control

    player.global_position += drop_velocity * delta

    var height = _get_ground_height()

    if Input.is_action_just_pressed("jump") and height > parachute_deploy_height:
        _deploy_parachute()
    elif height <= auto_deploy_height:
        _deploy_parachute()

func _deploy_parachute() -> void:
    current_state = DropState.PARACHUTE
    drop_velocity.y = -parachute_speed
    parachute_deployed.emit()

func _process_parachute(delta: float) -> void:
    var input = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
    drop_velocity.x = input.x * parachute_speed * 2.0
    drop_velocity.z = input.y * parachute_speed * 2.0
    drop_velocity.y = -parachute_speed

    player.global_position += drop_velocity * delta

    var height = _get_ground_height()
    if height <= 2.0:
        _land()

func _get_ground_height() -> float:
    var space_state = player.get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(
        player.global_position,
        player.global_position + Vector3.DOWN * 1000
    )
    var result = space_state.intersect_ray(query)

    if result:
        return player.global_position.y - result.position.y
    return 1000.0

func _land() -> void:
    current_state = DropState.LANDED
    set_process(false)
    player.set_physics_process(true)
    landed.emit()
```

### Vehicle Controller

```gdscript
# scripts/vehicles/vehicle_controller.gd
class_name VehicleController
extends VehicleBody3D

signal passenger_entered(player: Node3D, seat: int)
signal passenger_exited(player: Node3D, seat: int)
signal fuel_changed(current: float, maximum: float)
signal vehicle_destroyed()

@export var max_speed: float = 30.0
@export var acceleration: float = 20.0
@export var steering_speed: float = 2.0
@export var max_fuel: float = 100.0
@export var fuel_consumption: float = 0.5

@export var seat_positions: Array[Node3D] = []
@export var exit_position: Node3D

var passengers: Array[Node3D] = []
var driver: Node3D = null
var current_fuel: float = 100.0
var max_health: float = 500.0
var current_health: float = 500.0

var engine_force_value: float = 0.0
var steering_value: float = 0.0

func _ready() -> void:
    passengers.resize(seat_positions.size())
    add_to_group("vehicles")

func _physics_process(delta: float) -> void:
    if driver == null:
        engine_force = 0
        return

    _process_driver_input(delta)
    _consume_fuel(delta)

func _process_driver_input(delta: float) -> void:
    var throttle = Input.get_axis("move_back", "move_forward")
    var steer = Input.get_axis("move_right", "move_left")

    engine_force_value = throttle * acceleration * 100
    steering_value = move_toward(steering_value, steer * 0.4, steering_speed * delta)

    engine_force = engine_force_value
    steering = steering_value

    if Input.is_action_just_pressed("interact"):
        exit_vehicle(driver)

func _consume_fuel(delta: float) -> void:
    if abs(engine_force_value) > 0:
        current_fuel -= fuel_consumption * delta
        fuel_changed.emit(current_fuel, max_fuel)

        if current_fuel <= 0:
            current_fuel = 0
            engine_force = 0

func enter_vehicle(player: Node3D) -> bool:
    var seat = _find_empty_seat()
    if seat == -1:
        return false

    passengers[seat] = player
    player.set_physics_process(false)
    player.visible = false
    player.global_position = seat_positions[seat].global_position
    player.get_parent().remove_child(player)
    seat_positions[seat].add_child(player)

    if seat == 0:
        driver = player

    passenger_entered.emit(player, seat)
    return true

func exit_vehicle(player: Node3D) -> void:
    var seat = passengers.find(player)
    if seat == -1:
        return

    passengers[seat] = null
    if seat == 0:
        driver = null

    seat_positions[seat].remove_child(player)
    get_tree().current_scene.add_child(player)
    player.global_position = exit_position.global_position
    player.visible = true
    player.set_physics_process(true)

    passenger_exited.emit(player, seat)

func _find_empty_seat() -> int:
    for i in passengers.size():
        if passengers[i] == null:
            return i
    return -1

func take_damage(amount: float) -> void:
    current_health -= amount

    if current_health <= 0:
        _destroy_vehicle()

func _destroy_vehicle() -> void:
    for i in passengers.size():
        if passengers[i]:
            var player = passengers[i]
            exit_vehicle(player)
            player.take_damage(100, "vehicle_explosion")

    vehicle_destroyed.emit()
    queue_free()

func refuel(amount: float) -> void:
    current_fuel = min(current_fuel + amount, max_fuel)
    fuel_changed.emit(current_fuel, max_fuel)
```

---

## Scene Structure

### Player Scene

```
Player (CharacterBody3D)
├── CollisionShape3D
├── MeshInstance3D (PlayerModel)
├── Camera3D
│   ├── WeaponHolder (Node3D)
│   └── InteractionRay (RayCast3D)
├── InventorySystem (Node)
├── AudioStreamPlayer3D (Footsteps)
└── AnimationTree
```

### Loot Pickup Scene

```
ItemPickup (Area3D)
├── CollisionShape3D
├── MeshInstance3D (ItemModel)
├── Sprite3D (RarityGlow)
├── Label3D (ItemName)
└── AudioStreamPlayer3D (PickupSound)
```

---

## Data Formats

### Zone Configuration (zone_config.json)

```json
{
  "phases": [
    {
      "phase": 1,
      "wait_time": 120,
      "shrink_time": 180,
      "radius_multiplier": 0.75,
      "damage": 1
    },
    {
      "phase": 2,
      "wait_time": 90,
      "shrink_time": 120,
      "radius_multiplier": 0.5,
      "damage": 2
    },
    {
      "phase": 3,
      "wait_time": 60,
      "shrink_time": 90,
      "radius_multiplier": 0.35,
      "damage": 5
    },
    {
      "phase": 4,
      "wait_time": 45,
      "shrink_time": 60,
      "radius_multiplier": 0.2,
      "damage": 10
    },
    {
      "phase": 5,
      "wait_time": 30,
      "shrink_time": 45,
      "radius_multiplier": 0.1,
      "damage": 15
    }
  ],
  "initial_radius": 2000,
  "center_offset_range": 0.3
}
```

### Loot Tables (loot_tables.json)

```json
{
  "common": {
    "items": [
      {
        "weight": 30,
        "data": {
          "id": "pistol_basic",
          "type": "weapon",
          "name": "P92 Pistol",
          "rarity": "common",
          "damage": 20,
          "fire_rate": 0.2,
          "ammo_type": "light",
          "magazine_size": 15
        }
      },
      {
        "weight": 25,
        "data": {
          "id": "armor_1",
          "type": "armor",
          "name": "Police Vest",
          "rarity": "common",
          "level": 1,
          "damage_reduction": 0.3,
          "durability": 200
        }
      },
      {
        "weight": 45,
        "data": {
          "id": "bandage",
          "type": "consumable",
          "name": "Bandage",
          "rarity": "common",
          "heal_amount": 15,
          "use_time": 3.0,
          "stackable": true,
          "max_stack": 10
        }
      }
    ]
  },
  "rare": {
    "items": [
      {
        "weight": 40,
        "data": {
          "id": "ar_standard",
          "type": "weapon",
          "name": "M416",
          "rarity": "rare",
          "damage": 40,
          "fire_rate": 0.1,
          "ammo_type": "medium",
          "magazine_size": 30
        }
      },
      {
        "weight": 30,
        "data": {
          "id": "armor_2",
          "type": "armor",
          "name": "Military Vest",
          "rarity": "rare",
          "level": 2,
          "damage_reduction": 0.4,
          "durability": 250
        }
      }
    ]
  },
  "legendary": {
    "items": [
      {
        "weight": 50,
        "data": {
          "id": "awm",
          "type": "weapon",
          "name": "AWM",
          "rarity": "legendary",
          "damage": 150,
          "fire_rate": 1.5,
          "ammo_type": "sniper",
          "magazine_size": 5
        }
      },
      {
        "weight": 50,
        "data": {
          "id": "armor_3",
          "type": "armor",
          "name": "Spetsnaz Vest",
          "rarity": "legendary",
          "level": 3,
          "damage_reduction": 0.55,
          "durability": 300
        }
      }
    ]
  }
}
```

---

## Testing Checklist

### Zone System
- [ ] Zone shrinks correctly through all phases
- [ ] Damage applies correctly outside zone
- [ ] Zone visual updates match actual zone
- [ ] Phase transitions occur at correct times
- [ ] Zone center shifts appropriately

### Loot System
- [ ] Items spawn at designated points
- [ ] Rarity distribution matches configuration
- [ ] Items can be picked up by players

### Player Controller
- [ ] Movement feels responsive
- [ ] Sprinting and crouching work
- [ ] Jump mechanics are correct
- [ ] Damage and health system works
- [ ] Knockdown and revive function

### Drop System
- [ ] Aircraft follows path correctly
- [ ] Player can jump at any point
- [ ] Freefall physics feel good
- [ ] Parachute deploys correctly
- [ ] Auto-deploy at minimum height

### Vehicles
- [ ] Entry and exit work smoothly
- [ ] Driving controls are responsive
- [ ] Fuel consumption is balanced
- [ ] Vehicle damage and destruction work
- [ ] Multiple passengers supported

---

*This technical design provides implementation patterns for battle royale games in Godot 4.6 / 4.7. Adapt networking, map design, and balance values to your specific requirements.*
