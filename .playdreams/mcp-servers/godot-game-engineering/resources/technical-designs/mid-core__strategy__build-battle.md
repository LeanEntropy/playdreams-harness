# Build & Battle Technical Design Document

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing a build & battle strategy game in Godot 4.6 / 4.7 using GDScript.

---

## Directory Structure

```
res://
├── project.godot
├── scenes/
│   ├── main/
│   │   ├── game_manager.tscn
│   │   ├── base_view.tscn
│   │   └── battle_view.tscn
│   ├── buildings/
│   │   ├── building_base.tscn
│   │   ├── resource/
│   │   ├── defense/
│   │   └── military/
│   ├── troops/
│   │   ├── troop_base.tscn
│   │   ├── ground/
│   │   └── air/
│   ├── spells/
│   │   ├── spell_base.tscn
│   │   └── effects/
│   └── ui/
│       ├── base_hud.tscn
│       ├── battle_hud.tscn
│       ├── shop_menu.tscn
│       └── army_menu.tscn
├── scripts/
│   ├── core/
│   │   ├── game_manager.gd
│   │   └── timer_manager.gd
│   ├── base/
│   │   ├── building_manager.gd
│   │   ├── resource_manager.gd
│   │   └── grid_system.gd
│   ├── battle/
│   │   ├── battle_manager.gd
│   │   ├── troop_controller.gd
│   │   └── defense_ai.gd
│   └── troops/
│       ├── troop_base.gd
│       └── pathfinding.gd
├── resources/
│   ├── buildings/
│   └── troops/
└── data/
    ├── buildings.json
    ├── troops.json
    └── upgrades.json
```

---

## Core Systems

### Building Manager

```gdscript
# scripts/base/building_manager.gd
class_name BuildingManager
extends Node

signal building_placed(building: Building)
signal building_upgraded(building: Building)
signal building_removed(building: Building)
signal construction_completed(building: Building)

@export var grid_system: GridSystem

var buildings: Array[Building] = []
var construction_queue: Array[Dictionary] = []

func _ready() -> void:
    pass

func _process(delta: float) -> void:
    _update_constructions(delta)

func place_building(building_type: String, grid_pos: Vector2i) -> Building:
    var building_data = _load_building_data(building_type)
    if not building_data:
        return null

    if not grid_system.can_place(grid_pos, building_data.size):
        return null

    var resource_manager = get_tree().get_first_node_in_group("resource_manager")
    if not resource_manager.can_afford(building_data.cost):
        return null

    resource_manager.spend(building_data.cost)

    var building = _create_building(building_data, grid_pos)
    buildings.append(building)
    grid_system.occupy(grid_pos, building_data.size, building)

    if building_data.build_time > 0:
        _start_construction(building, building_data.build_time)
    else:
        building.complete_construction()

    building_placed.emit(building)
    return building

func _create_building(data: Dictionary, grid_pos: Vector2i) -> Building:
    var scene_path = "res://scenes/buildings/%s/%s.tscn" % [data.category, data.id]
    var scene = load(scene_path)
    var building = scene.instantiate()

    building.setup(data, grid_pos)
    building.global_position = grid_system.grid_to_world(grid_pos)

    add_child(building)
    return building

func _start_construction(building: Building, duration: float) -> void:
    construction_queue.append({
        "building": building,
        "remaining": duration,
        "total": duration
    })
    building.start_construction()

func _update_constructions(delta: float) -> void:
    var completed: Array[Dictionary] = []

    for construction in construction_queue:
        construction.remaining -= delta

        var progress = 1.0 - (construction.remaining / construction.total)
        construction.building.update_construction_progress(progress)

        if construction.remaining <= 0:
            completed.append(construction)

    for construction in completed:
        construction_queue.erase(construction)
        construction.building.complete_construction()
        construction_completed.emit(construction.building)

func upgrade_building(building: Building) -> bool:
    var upgrade_data = building.get_upgrade_data()
    if not upgrade_data:
        return false

    var resource_manager = get_tree().get_first_node_in_group("resource_manager")
    if not resource_manager.can_afford(upgrade_data.cost):
        return false

    resource_manager.spend(upgrade_data.cost)

    if upgrade_data.upgrade_time > 0:
        _start_construction(building, upgrade_data.upgrade_time)
    else:
        building.apply_upgrade()

    building_upgraded.emit(building)
    return true

func remove_building(building: Building) -> void:
    grid_system.free_cells(building.grid_position, building.size)
    buildings.erase(building)
    building_removed.emit(building)
    building.queue_free()

func get_buildings_by_type(type: String) -> Array[Building]:
    var result: Array[Building] = []
    for building in buildings:
        if building.building_type == type:
            result.append(building)
    return result

func _load_building_data(building_type: String) -> Dictionary:
    var file = FileAccess.open("res://data/buildings.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        json.parse(file.get_as_text())
        return json.data.get(building_type, {})
    return {}
```

### Resource Manager

```gdscript
# scripts/base/resource_manager.gd
class_name ResourceManager
extends Node

signal resource_changed(resource_type: String, amount: int)
signal storage_full(resource_type: String)

var resources: Dictionary = {
    "gold": 0,
    "elixir": 0,
    "dark_elixir": 0,
    "gems": 0
}

var storage_capacity: Dictionary = {
    "gold": 10000,
    "elixir": 10000,
    "dark_elixir": 0,
    "gems": 999999
}

var generation_rate: Dictionary = {
    "gold": 0.0,
    "elixir": 0.0,
    "dark_elixir": 0.0
}

func _ready() -> void:
    add_to_group("resource_manager")

func _process(delta: float) -> void:
    _generate_resources(delta)

func _generate_resources(delta: float) -> void:
    for resource_type in generation_rate:
        if generation_rate[resource_type] > 0:
            var amount = generation_rate[resource_type] * delta / 3600.0
            add_resource(resource_type, int(amount))

func add_resource(resource_type: String, amount: int) -> void:
    if resource_type not in resources:
        return

    var new_amount = resources[resource_type] + amount
    var capacity = storage_capacity.get(resource_type, 0)

    if new_amount >= capacity:
        new_amount = capacity
        storage_full.emit(resource_type)

    resources[resource_type] = new_amount
    resource_changed.emit(resource_type, resources[resource_type])

func spend(cost: Dictionary) -> bool:
    if not can_afford(cost):
        return false

    for resource_type in cost:
        resources[resource_type] -= cost[resource_type]
        resource_changed.emit(resource_type, resources[resource_type])

    return true

func can_afford(cost: Dictionary) -> bool:
    for resource_type in cost:
        if resources.get(resource_type, 0) < cost[resource_type]:
            return false
    return true

func get_resource(resource_type: String) -> int:
    return resources.get(resource_type, 0)

func update_storage_capacity(resource_type: String, capacity: int) -> void:
    storage_capacity[resource_type] = capacity

func update_generation_rate(resource_type: String, rate: float) -> void:
    generation_rate[resource_type] = rate

func add_to_generation_rate(resource_type: String, amount: float) -> void:
    generation_rate[resource_type] += amount
```

### Battle Manager

```gdscript
# scripts/battle/battle_manager.gd
class_name BattleManager
extends Node

signal battle_started()
signal battle_ended(result: BattleResult)
signal star_earned(stars: int)
signal destruction_updated(percentage: float)
signal troop_deployed(troop: Troop)
signal spell_cast(spell: Spell)

enum BattlePhase { SCOUT, BATTLE, ENDED }

@export var battle_duration: float = 180.0
@export var scout_duration: float = 30.0

var current_phase: BattlePhase = BattlePhase.SCOUT
var battle_timer: float = 0.0
var scout_timer: float = 0.0

var stars_earned: int = 0
var destruction_percentage: float = 0.0
var town_hall_destroyed: bool = false

var deployed_troops: Array[Troop] = []
var available_troops: Array[Dictionary] = []
var available_spells: Array[Dictionary] = []

var enemy_buildings: Array[Building] = []
var total_building_hp: float = 0.0
var destroyed_hp: float = 0.0

func _ready() -> void:
    pass

func start_battle(enemy_base: Node, army: Dictionary) -> void:
    _load_enemy_base(enemy_base)
    _load_army(army)

    current_phase = BattlePhase.SCOUT
    scout_timer = scout_duration

    battle_started.emit()

func _load_enemy_base(base: Node) -> void:
    enemy_buildings = base.get_all_buildings()
    total_building_hp = 0.0

    for building in enemy_buildings:
        total_building_hp += building.max_hp
        building.destroyed.connect(_on_building_destroyed.bind(building))

func _load_army(army: Dictionary) -> void:
    available_troops = army.get("troops", []).duplicate(true)
    available_spells = army.get("spells", []).duplicate(true)

func _process(delta: float) -> void:
    match current_phase:
        BattlePhase.SCOUT:
            scout_timer -= delta
            if scout_timer <= 0:
                _start_battle_phase()
        BattlePhase.BATTLE:
            battle_timer -= delta
            if battle_timer <= 0 or _is_battle_complete():
                _end_battle()

func _start_battle_phase() -> void:
    current_phase = BattlePhase.BATTLE
    battle_timer = battle_duration

func deploy_troop(troop_index: int, position: Vector3) -> bool:
    if current_phase != BattlePhase.BATTLE:
        return false

    if troop_index >= available_troops.size():
        return false

    var troop_data = available_troops[troop_index]
    if troop_data.count <= 0:
        return false

    troop_data.count -= 1
    if troop_data.count <= 0:
        available_troops.remove_at(troop_index)

    var troop = _spawn_troop(troop_data, position)
    deployed_troops.append(troop)
    troop_deployed.emit(troop)

    return true

func _spawn_troop(data: Dictionary, position: Vector3) -> Troop:
    var scene = load(data.scene)
    var troop = scene.instantiate()

    troop.setup(data)
    troop.global_position = position
    troop.died.connect(_on_troop_died.bind(troop))

    add_child(troop)
    return troop

func cast_spell(spell_index: int, position: Vector3) -> bool:
    if current_phase != BattlePhase.BATTLE:
        return false

    if spell_index >= available_spells.size():
        return false

    var spell_data = available_spells[spell_index]
    if spell_data.count <= 0:
        return false

    spell_data.count -= 1
    if spell_data.count <= 0:
        available_spells.remove_at(spell_index)

    var spell = _create_spell(spell_data, position)
    spell_cast.emit(spell)

    return true

func _create_spell(data: Dictionary, position: Vector3) -> Spell:
    var scene = load(data.scene)
    var spell = scene.instantiate()

    spell.setup(data)
    spell.global_position = position

    add_child(spell)
    spell.activate()

    return spell

func _on_building_destroyed(building: Building) -> void:
    destroyed_hp += building.max_hp
    destruction_percentage = (destroyed_hp / total_building_hp) * 100.0
    destruction_updated.emit(destruction_percentage)

    if building.is_town_hall:
        town_hall_destroyed = true
        _check_stars()

    _check_stars()

func _check_stars() -> void:
    var new_stars = 0

    if destruction_percentage >= 50:
        new_stars = 1
    if town_hall_destroyed:
        new_stars = max(new_stars, 2)
    if destruction_percentage >= 100:
        new_stars = 3

    if new_stars > stars_earned:
        stars_earned = new_stars
        star_earned.emit(stars_earned)

func _on_troop_died(troop: Troop) -> void:
    deployed_troops.erase(troop)

func _is_battle_complete() -> bool:
    return destruction_percentage >= 100 or deployed_troops.is_empty()

func _end_battle() -> void:
    current_phase = BattlePhase.ENDED

    var result = BattleResult.new()
    result.stars = stars_earned
    result.destruction = destruction_percentage
    result.loot = _calculate_loot()

    battle_ended.emit(result)

func _calculate_loot() -> Dictionary:
    var loot_percentage = destruction_percentage / 100.0
    return {
        "gold": int(50000 * loot_percentage),
        "elixir": int(50000 * loot_percentage)
    }

class BattleResult:
    var stars: int = 0
    var destruction: float = 0.0
    var loot: Dictionary = {}
```

### Troop Controller

```gdscript
# scripts/troops/troop_base.gd
class_name Troop
extends CharacterBody3D

signal died()
signal target_changed(target: Node3D)
signal attacked(target: Node3D)

enum TroopType { GROUND, AIR }
enum TargetPriority { ANY, DEFENSE, RESOURCE, WALL }

@export var troop_name: String = "Troop"
@export var troop_type: TroopType = TroopType.GROUND
@export var target_priority: TargetPriority = TargetPriority.ANY

@export_group("Stats")
@export var max_hp: float = 100.0
@export var damage: float = 20.0
@export var attack_speed: float = 1.0
@export var move_speed: float = 3.0
@export var attack_range: float = 1.0

var current_hp: float
var current_target: Node3D = null
var attack_timer: float = 0.0
var is_alive: bool = true

@onready var nav_agent: NavigationAgent3D = $NavigationAgent3D

func _ready() -> void:
    current_hp = max_hp
    add_to_group("troops")

func setup(data: Dictionary) -> void:
    troop_name = data.get("name", troop_name)
    max_hp = data.get("hp", max_hp)
    damage = data.get("damage", damage)
    attack_speed = data.get("attack_speed", attack_speed)
    move_speed = data.get("move_speed", move_speed)
    attack_range = data.get("range", attack_range)
    current_hp = max_hp

func _physics_process(delta: float) -> void:
    if not is_alive:
        return

    if not current_target or not is_instance_valid(current_target):
        _find_target()

    if current_target:
        var distance = global_position.distance_to(current_target.global_position)

        if distance <= attack_range:
            _attack(delta)
        else:
            _move_to_target(delta)

func _find_target() -> void:
    var buildings = get_tree().get_nodes_in_group("enemy_buildings")
    var best_target: Node3D = null
    var best_distance: float = INF

    for building in buildings:
        if not building.is_alive:
            continue

        if not _matches_priority(building):
            continue

        var distance = global_position.distance_to(building.global_position)
        if distance < best_distance:
            best_distance = distance
            best_target = building

    if best_target != current_target:
        current_target = best_target
        target_changed.emit(current_target)

func _matches_priority(building: Node3D) -> bool:
    match target_priority:
        TargetPriority.ANY:
            return true
        TargetPriority.DEFENSE:
            return building.is_defense
        TargetPriority.RESOURCE:
            return building.is_resource
        TargetPriority.WALL:
            return building.is_wall
    return true

func _move_to_target(delta: float) -> void:
    nav_agent.target_position = current_target.global_position

    if nav_agent.is_navigation_finished():
        return

    var next_pos = nav_agent.get_next_path_position()
    var direction = (next_pos - global_position).normalized()

    velocity = direction * move_speed
    move_and_slide()

    look_at(Vector3(current_target.global_position.x, global_position.y, current_target.global_position.z))

func _attack(delta: float) -> void:
    velocity = Vector3.ZERO
    attack_timer += delta

    if attack_timer >= 1.0 / attack_speed:
        attack_timer = 0.0
        _deal_damage()

func _deal_damage() -> void:
    if current_target and current_target.has_method("take_damage"):
        current_target.take_damage(damage)
        attacked.emit(current_target)

func take_damage(amount: float) -> void:
    current_hp -= amount

    if current_hp <= 0:
        _die()

func _die() -> void:
    is_alive = false
    died.emit()
    queue_free()

func apply_buff(buff_type: String, value: float, duration: float) -> void:
    match buff_type:
        "rage":
            damage *= value
            move_speed *= value
        "heal":
            current_hp = min(current_hp + value, max_hp)

    if duration > 0:
        await get_tree().create_timer(duration).timeout
        _remove_buff(buff_type, value)

func _remove_buff(buff_type: String, value: float) -> void:
    match buff_type:
        "rage":
            damage /= value
            move_speed /= value
```

### Defense AI

```gdscript
# scripts/battle/defense_ai.gd
class_name DefenseAI
extends Node

var defense_building: Node3D
var current_target: Troop = null
var attack_timer: float = 0.0

@export var damage: float = 50.0
@export var attack_speed: float = 1.0
@export var attack_range: float = 10.0
@export var target_air: bool = false
@export var splash_radius: float = 0.0

func _ready() -> void:
    defense_building = get_parent()

func _process(delta: float) -> void:
    if not defense_building.is_alive:
        return

    if not current_target or not is_instance_valid(current_target) or not current_target.is_alive:
        _find_target()

    if current_target:
        _attack(delta)

func _find_target() -> void:
    var troops = get_tree().get_nodes_in_group("troops")
    var best_target: Troop = null
    var best_distance: float = attack_range

    for troop in troops:
        if not troop.is_alive:
            continue

        if troop.troop_type == Troop.TroopType.AIR and not target_air:
            continue

        var distance = defense_building.global_position.distance_to(troop.global_position)
        if distance < best_distance:
            best_distance = distance
            best_target = troop

    current_target = best_target

func _attack(delta: float) -> void:
    var distance = defense_building.global_position.distance_to(current_target.global_position)

    if distance > attack_range:
        current_target = null
        return

    attack_timer += delta

    if attack_timer >= 1.0 / attack_speed:
        attack_timer = 0.0
        _deal_damage()

func _deal_damage() -> void:
    if splash_radius > 0:
        _deal_splash_damage()
    else:
        current_target.take_damage(damage)

func _deal_splash_damage() -> void:
    var troops = get_tree().get_nodes_in_group("troops")
    var center = current_target.global_position

    for troop in troops:
        var distance = center.distance_to(troop.global_position)
        if distance <= splash_radius:
            var damage_mult = 1.0 - (distance / splash_radius) * 0.5
            troop.take_damage(damage * damage_mult)
```

---

## Data Formats

### Buildings Configuration (buildings.json)

```json
{
  "gold_mine": {
    "id": "gold_mine",
    "name": "Gold Mine",
    "category": "resource",
    "size": [3, 3],
    "levels": [
      {
        "level": 1,
        "hp": 400,
        "generation_rate": 150,
        "storage": 500,
        "cost": {"gold": 150},
        "build_time": 10
      },
      {
        "level": 2,
        "hp": 440,
        "generation_rate": 200,
        "storage": 1000,
        "cost": {"gold": 300},
        "build_time": 60
      }
    ]
  },
  "cannon": {
    "id": "cannon",
    "name": "Cannon",
    "category": "defense",
    "size": [3, 3],
    "is_defense": true,
    "levels": [
      {
        "level": 1,
        "hp": 420,
        "damage": 9,
        "attack_speed": 0.8,
        "range": 9,
        "cost": {"gold": 250},
        "build_time": 60
      }
    ]
  }
}
```

### Troops Configuration (troops.json)

```json
{
  "troops": [
    {
      "id": "barbarian",
      "name": "Barbarian",
      "type": "ground",
      "scene": "res://scenes/troops/ground/barbarian.tscn",
      "housing": 1,
      "training_time": 20,
      "levels": [
        {
          "level": 1,
          "hp": 45,
          "damage": 8,
          "cost": {"elixir": 25}
        }
      ]
    },
    {
      "id": "dragon",
      "name": "Dragon",
      "type": "air",
      "scene": "res://scenes/troops/air/dragon.tscn",
      "housing": 20,
      "training_time": 1800,
      "levels": [
        {
          "level": 1,
          "hp": 1900,
          "damage": 140,
          "splash_radius": 0.3,
          "cost": {"elixir": 25000}
        }
      ]
    }
  ]
}
```

---

## Testing Checklist

### Base Building
- [ ] Buildings place correctly
- [ ] Construction timers work
- [ ] Upgrades apply properly
- [ ] Grid collision works

### Resources
- [ ] Generation accumulates
- [ ] Storage limits work
- [ ] Spending deducts correctly
- [ ] Loot calculates properly

### Battle
- [ ] Troops deploy correctly
- [ ] Pathfinding works
- [ ] Combat resolves properly
- [ ] Stars calculate correctly

### Defenses
- [ ] Target acquisition works
- [ ] Damage applies correctly
- [ ] Splash damage functions
- [ ] Range limits enforced

---

*This technical design provides implementation patterns for build & battle games in Godot 4.6 / 4.7. Adapt building types, troop balance, and battle mechanics to your specific requirements.*
