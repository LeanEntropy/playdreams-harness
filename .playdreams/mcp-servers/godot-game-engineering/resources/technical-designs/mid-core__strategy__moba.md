# MOBA Technical Design Document

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing a MOBA game in Godot 4.6 / 4.7 using GDScript.

---

## Directory Structure

```
res://
├── project.godot
├── scenes/
│   ├── main/
│   │   ├── game_manager.tscn
│   │   ├── match_controller.tscn
│   │   └── champion_select.tscn
│   ├── map/
│   │   ├── moba_map.tscn
│   │   ├── lane.tscn
│   │   ├── tower.tscn
│   │   └── nexus.tscn
│   ├── champions/
│   │   ├── champion_base.tscn
│   │   └── champions/
│   ├── minions/
│   │   ├── minion_base.tscn
│   │   ├── melee_minion.tscn
│   │   └── caster_minion.tscn
│   ├── jungle/
│   │   ├── camp.tscn
│   │   └── objectives/
│   └── ui/
│       ├── game_hud.tscn
│       ├── minimap.tscn
│       ├── ability_bar.tscn
│       └── shop.tscn
├── scripts/
│   ├── core/
│   │   ├── match_manager.gd
│   │   └── team_manager.gd
│   ├── champions/
│   │   ├── champion_controller.gd
│   │   ├── ability_system.gd
│   │   └── stats_manager.gd
│   ├── combat/
│   │   ├── damage_system.gd
│   │   └── cc_system.gd
│   ├── economy/
│   │   ├── gold_manager.gd
│   │   └── item_system.gd
│   └── map/
│       ├── lane_manager.gd
│       └── objective_manager.gd
├── resources/
│   ├── champions/
│   ├── abilities/
│   └── items/
└── data/
    ├── champions.json
    ├── abilities.json
    └── items.json
```

---

## Core Systems

### Champion Controller

```gdscript
# scripts/champions/champion_controller.gd
class_name ChampionController
extends CharacterBody3D

signal health_changed(current: float, maximum: float)
signal mana_changed(current: float, maximum: float)
signal level_up(level: int)
signal gold_changed(amount: int)
signal died(killer: Node3D)
signal respawned()
signal ability_cast(ability_index: int)

@export var champion_data: ChampionData
@export var team: int = 0

@onready var stats: StatsManager = $StatsManager
@onready var ability_system: AbilitySystem = $AbilitySystem
@onready var nav_agent: NavigationAgent3D = $NavigationAgent3D

var current_health: float
var current_mana: float
var current_level: int = 1
var current_xp: float = 0
var gold: int = 500

var is_alive: bool = true
var is_stunned: bool = false
var is_rooted: bool = false
var is_silenced: bool = false

var move_target: Vector3 = Vector3.ZERO
var attack_target: Node3D = null
var is_moving: bool = false
var attack_timer: float = 0.0

var gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity")

func _ready() -> void:
    _initialize_stats()
    ability_system.setup(champion_data.abilities)
    add_to_group("champions")
    add_to_group("team_%d" % team)

func _initialize_stats() -> void:
    stats.initialize(champion_data.base_stats)
    current_health = stats.max_health
    current_mana = stats.max_mana

func _physics_process(delta: float) -> void:
    if not is_alive:
        return

    _process_regeneration(delta)
    _process_movement(delta)
    _process_attack(delta)

    if not is_on_floor():
        velocity.y -= gravity * delta

    move_and_slide()

func _process_regeneration(delta: float) -> void:
    if current_health < stats.max_health:
        current_health += stats.health_regen * delta
        current_health = min(current_health, stats.max_health)
        health_changed.emit(current_health, stats.max_health)

    if current_mana < stats.max_mana:
        current_mana += stats.mana_regen * delta
        current_mana = min(current_mana, stats.max_mana)
        mana_changed.emit(current_mana, stats.max_mana)

func _process_movement(delta: float) -> void:
    if is_stunned or is_rooted:
        velocity.x = 0
        velocity.z = 0
        return

    if not is_moving:
        velocity.x = 0
        velocity.z = 0
        return

    nav_agent.target_position = move_target

    if nav_agent.is_navigation_finished():
        is_moving = false
        velocity.x = 0
        velocity.z = 0
        return

    var next_pos = nav_agent.get_next_path_position()
    var direction = (next_pos - global_position).normalized()

    velocity.x = direction.x * stats.move_speed
    velocity.z = direction.z * stats.move_speed

func _process_attack(delta: float) -> void:
    if not attack_target or not is_instance_valid(attack_target):
        attack_target = null
        return

    if is_stunned:
        return

    var distance = global_position.distance_to(attack_target.global_position)

    if distance > stats.attack_range:
        move_to(attack_target.global_position)
        return

    is_moving = false
    attack_timer += delta

    if attack_timer >= 1.0 / stats.attack_speed:
        attack_timer = 0.0
        _perform_attack()

func _perform_attack() -> void:
    if not attack_target:
        return

    var damage = DamageSystem.calculate_physical_damage(
        stats.attack_damage,
        attack_target.stats.armor
    )

    attack_target.take_damage(damage, self, "physical")

func move_to(position: Vector3) -> void:
    move_target = position
    is_moving = true
    attack_target = null

func attack(target: Node3D) -> void:
    attack_target = target

func cast_ability(index: int, target_position: Vector3 = Vector3.ZERO, target_unit: Node3D = null) -> bool:
    if is_stunned or is_silenced:
        return false

    var ability = ability_system.get_ability(index)
    if not ability:
        return false

    if current_mana < ability.mana_cost:
        return false

    if not ability_system.is_ready(index):
        return false

    current_mana -= ability.mana_cost
    mana_changed.emit(current_mana, stats.max_mana)

    ability_system.cast(index, self, target_position, target_unit)
    ability_cast.emit(index)
    return true

func take_damage(amount: float, source: Node3D, damage_type: String) -> void:
    if not is_alive:
        return

    current_health -= amount
    health_changed.emit(current_health, stats.max_health)

    if current_health <= 0:
        _die(source)

func _die(killer: Node3D) -> void:
    is_alive = false
    died.emit(killer)

    if killer and killer.has_method("grant_kill"):
        killer.grant_kill(self)

    visible = false
    set_physics_process(false)

    var respawn_time = 10 + (current_level * 2)
    await get_tree().create_timer(respawn_time).timeout
    _respawn()

func _respawn() -> void:
    var spawn_point = _get_spawn_point()
    global_position = spawn_point

    current_health = stats.max_health
    current_mana = stats.max_mana
    is_alive = true
    visible = true
    set_physics_process(true)

    respawned.emit()
    health_changed.emit(current_health, stats.max_health)
    mana_changed.emit(current_mana, stats.max_mana)

func _get_spawn_point() -> Vector3:
    var spawns = get_tree().get_nodes_in_group("spawn_team_%d" % team)
    if spawns.size() > 0:
        return spawns[0].global_position
    return Vector3.ZERO

func gain_xp(amount: float) -> void:
    current_xp += amount
    var xp_needed = _get_xp_for_level(current_level + 1)

    while current_xp >= xp_needed and current_level < 18:
        current_xp -= xp_needed
        _level_up()
        xp_needed = _get_xp_for_level(current_level + 1)

func _level_up() -> void:
    current_level += 1
    stats.apply_level_growth(champion_data.growth_stats)

    var health_percent = current_health / (stats.max_health - champion_data.growth_stats.health)
    var mana_percent = current_mana / (stats.max_mana - champion_data.growth_stats.mana)

    current_health = stats.max_health * health_percent
    current_mana = stats.max_mana * mana_percent

    level_up.emit(current_level)
    health_changed.emit(current_health, stats.max_health)
    mana_changed.emit(current_mana, stats.max_mana)

func _get_xp_for_level(level: int) -> float:
    return 100 + (level - 1) * 80

func grant_gold(amount: int) -> void:
    gold += amount
    gold_changed.emit(gold)

func grant_kill(victim: Node3D) -> void:
    var kill_gold = 300
    grant_gold(kill_gold)
    gain_xp(200)

func apply_cc(cc_type: String, duration: float) -> void:
    match cc_type:
        "stun":
            is_stunned = true
            await get_tree().create_timer(duration).timeout
            is_stunned = false
        "root":
            is_rooted = true
            await get_tree().create_timer(duration).timeout
            is_rooted = false
        "silence":
            is_silenced = true
            await get_tree().create_timer(duration).timeout
            is_silenced = false
```

### Ability System

```gdscript
# scripts/champions/ability_system.gd
class_name AbilitySystem
extends Node

signal ability_ready(index: int)
signal ability_cooldown_started(index: int, duration: float)

var abilities: Array[Ability] = []
var cooldowns: Array[float] = [0, 0, 0, 0]
var ability_levels: Array[int] = [0, 0, 0, 0]

func setup(ability_data: Array) -> void:
    for i in ability_data.size():
        var ability = Ability.new()
        ability.setup(ability_data[i])
        abilities.append(ability)

func _process(delta: float) -> void:
    for i in cooldowns.size():
        if cooldowns[i] > 0:
            cooldowns[i] -= delta
            if cooldowns[i] <= 0:
                cooldowns[i] = 0
                ability_ready.emit(i)

func get_ability(index: int) -> Ability:
    if index >= 0 and index < abilities.size():
        return abilities[index]
    return null

func is_ready(index: int) -> bool:
    return cooldowns[index] <= 0 and ability_levels[index] > 0

func cast(index: int, caster: Node3D, target_pos: Vector3, target_unit: Node3D) -> void:
    var ability = abilities[index]
    var level = ability_levels[index]

    ability.execute(caster, target_pos, target_unit, level)

    cooldowns[index] = ability.get_cooldown(level)
    ability_cooldown_started.emit(index, cooldowns[index])

func level_up_ability(index: int) -> bool:
    var max_level = 5 if index < 3 else 3

    if ability_levels[index] >= max_level:
        return false

    ability_levels[index] += 1
    return true

func get_cooldown_remaining(index: int) -> float:
    return cooldowns[index]

func get_ability_level(index: int) -> int:
    return ability_levels[index]

class Ability:
    var ability_name: String
    var ability_type: String
    var targeting: String
    var base_damage: Array[float]
    var mana_cost: float
    var cooldown: Array[float]
    var range_distance: float
    var effect_radius: float
    var cc_type: String
    var cc_duration: float
    var scene_path: String

    func setup(data: Dictionary) -> void:
        ability_name = data.get("name", "")
        ability_type = data.get("type", "damage")
        targeting = data.get("targeting", "point")
        base_damage = data.get("damage", [0])
        mana_cost = data.get("mana_cost", 50)
        cooldown = data.get("cooldown", [10])
        range_distance = data.get("range", 10)
        effect_radius = data.get("radius", 0)
        cc_type = data.get("cc_type", "")
        cc_duration = data.get("cc_duration", 0)
        scene_path = data.get("scene", "")

    func execute(caster: Node3D, target_pos: Vector3, target_unit: Node3D, level: int) -> void:
        match ability_type:
            "damage":
                _execute_damage(caster, target_pos, target_unit, level)
            "skillshot":
                _execute_skillshot(caster, target_pos, level)
            "aoe":
                _execute_aoe(caster, target_pos, level)
            "buff":
                _execute_buff(caster, level)
            "dash":
                _execute_dash(caster, target_pos, level)

    func _execute_damage(caster: Node3D, target_pos: Vector3, target: Node3D, level: int) -> void:
        if target and target.has_method("take_damage"):
            var damage = base_damage[level - 1]
            var caster_stats = caster.stats

            if ability_type == "magic":
                damage += caster_stats.ability_power * 0.6

            target.take_damage(damage, caster, "magic")

            if cc_type and cc_duration > 0:
                target.apply_cc(cc_type, cc_duration)

    func _execute_skillshot(caster: Node3D, target_pos: Vector3, level: int) -> void:
        if scene_path.is_empty():
            return

        var projectile = load(scene_path).instantiate()
        caster.get_tree().current_scene.add_child(projectile)

        projectile.global_position = caster.global_position + Vector3.UP
        var direction = (target_pos - caster.global_position).normalized()
        direction.y = 0

        projectile.setup(caster, direction, base_damage[level - 1], range_distance)

    func _execute_aoe(caster: Node3D, target_pos: Vector3, level: int) -> void:
        var units = caster.get_tree().get_nodes_in_group("champions")
        units.append_array(caster.get_tree().get_nodes_in_group("minions"))

        for unit in units:
            if unit == caster:
                continue
            if unit.team == caster.team:
                continue

            var distance = target_pos.distance_to(unit.global_position)
            if distance <= effect_radius:
                var damage = base_damage[level - 1]
                unit.take_damage(damage, caster, "magic")

                if cc_type and cc_duration > 0:
                    unit.apply_cc(cc_type, cc_duration)

    func _execute_buff(caster: Node3D, level: int) -> void:
        pass

    func _execute_dash(caster: Node3D, target_pos: Vector3, level: int) -> void:
        var direction = (target_pos - caster.global_position).normalized()
        var dash_distance = min(range_distance, caster.global_position.distance_to(target_pos))

        var tween = caster.create_tween()
        tween.tween_property(caster, "global_position",
            caster.global_position + direction * dash_distance, 0.2)

    func get_cooldown(level: int) -> float:
        if level > 0 and level <= cooldown.size():
            return cooldown[level - 1]
        return cooldown[0]
```

### Lane Manager

```gdscript
# scripts/map/lane_manager.gd
class_name LaneManager
extends Node

signal minion_wave_spawned(lane: String, team: int)
signal tower_destroyed(tower: Node3D, team: int)

const WAVE_INTERVAL: float = 30.0
const MINIONS_PER_WAVE: int = 6

@export var minion_scene: PackedScene
@export var super_minion_scene: PackedScene

var lanes: Dictionary = {
    "top": {"team_0_towers": [], "team_1_towers": [], "path_0": [], "path_1": []},
    "mid": {"team_0_towers": [], "team_1_towers": [], "path_0": [], "path_1": []},
    "bot": {"team_0_towers": [], "team_1_towers": [], "path_0": [], "path_1": []}
}

var wave_timer: float = 0.0
var inhibitors: Dictionary = {"team_0": {}, "team_1": {}}

func _ready() -> void:
    _find_lane_objects()

func _find_lane_objects() -> void:
    for lane_name in lanes:
        for team in [0, 1]:
            var towers = get_tree().get_nodes_in_group("%s_tower_team_%d" % [lane_name, team])
            lanes[lane_name]["team_%d_towers" % team] = towers

            for tower in towers:
                tower.destroyed.connect(_on_tower_destroyed.bind(tower, team, lane_name))

            var path_nodes = get_tree().get_nodes_in_group("%s_path_team_%d" % [lane_name, team])
            var path: Array[Vector3] = []
            for node in path_nodes:
                path.append(node.global_position)
            lanes[lane_name]["path_%d" % team] = path

func _process(delta: float) -> void:
    wave_timer += delta

    if wave_timer >= WAVE_INTERVAL:
        wave_timer = 0.0
        _spawn_waves()

func _spawn_waves() -> void:
    for lane_name in lanes:
        for team in [0, 1]:
            _spawn_wave(lane_name, team)

func _spawn_wave(lane_name: String, team: int) -> void:
    var spawn_point = lanes[lane_name]["path_%d" % team][0]
    var path = lanes[lane_name]["path_%d" % team]

    var melee_count = 3
    var caster_count = 3
    var use_super = _is_inhibitor_down(lane_name, 1 - team)

    for i in melee_count:
        var minion = _create_minion("melee", team, use_super)
        minion.global_position = spawn_point + Vector3(randf_range(-1, 1), 0, randf_range(-1, 1))
        minion.set_path(path)
        add_child(minion)

    for i in caster_count:
        var minion = _create_minion("caster", team, false)
        minion.global_position = spawn_point + Vector3(randf_range(-1, 1), 0, randf_range(-1, 1))
        minion.set_path(path)
        add_child(minion)

    minion_wave_spawned.emit(lane_name, team)

func _create_minion(minion_type: String, team: int, is_super: bool) -> Node3D:
    var scene = super_minion_scene if is_super else minion_scene
    var minion = scene.instantiate()
    minion.team = team
    minion.minion_type = minion_type
    return minion

func _on_tower_destroyed(tower: Node3D, team: int, lane_name: String) -> void:
    lanes[lane_name]["team_%d_towers" % team].erase(tower)
    tower_destroyed.emit(tower, team)

func _is_inhibitor_down(lane_name: String, team: int) -> bool:
    return inhibitors.get("team_%d" % team, {}).get(lane_name, false)

func set_inhibitor_down(lane_name: String, team: int, is_down: bool) -> void:
    if "team_%d" % team not in inhibitors:
        inhibitors["team_%d" % team] = {}
    inhibitors["team_%d" % team][lane_name] = is_down
```

### Damage System

```gdscript
# scripts/combat/damage_system.gd
class_name DamageSystem
extends Node

static func calculate_physical_damage(base_damage: float, armor: float,
                                       armor_pen_flat: float = 0, armor_pen_percent: float = 0) -> float:
    var effective_armor = armor * (1.0 - armor_pen_percent) - armor_pen_flat
    effective_armor = max(0, effective_armor)

    var damage_multiplier = 100.0 / (100.0 + effective_armor)
    return base_damage * damage_multiplier

static func calculate_magic_damage(base_damage: float, magic_resist: float,
                                   mr_pen_flat: float = 0, mr_pen_percent: float = 0) -> float:
    var effective_mr = magic_resist * (1.0 - mr_pen_percent) - mr_pen_flat
    effective_mr = max(0, effective_mr)

    var damage_multiplier = 100.0 / (100.0 + effective_mr)
    return base_damage * damage_multiplier

static func calculate_true_damage(base_damage: float) -> float:
    return base_damage

static func calculate_critical(base_damage: float, crit_chance: float, crit_damage: float) -> float:
    if randf() < crit_chance:
        return base_damage * crit_damage
    return base_damage
```

---

## Data Formats

### Champions Configuration (champions.json)

```json
{
  "champions": [
    {
      "id": "warrior",
      "name": "Steel Knight",
      "role": "fighter",
      "base_stats": {
        "health": 580,
        "mana": 280,
        "health_regen": 8,
        "mana_regen": 6,
        "attack_damage": 62,
        "ability_power": 0,
        "armor": 35,
        "magic_resist": 32,
        "attack_speed": 0.65,
        "move_speed": 345,
        "attack_range": 1.5
      },
      "growth_stats": {
        "health": 95,
        "mana": 40,
        "health_regen": 0.8,
        "mana_regen": 0.5,
        "attack_damage": 3.5,
        "armor": 4,
        "magic_resist": 1.25
      },
      "abilities": [
        {
          "name": "Cleave",
          "type": "aoe",
          "targeting": "cone",
          "damage": [60, 95, 130, 165, 200],
          "mana_cost": 50,
          "cooldown": [9, 8, 7, 6, 5],
          "range": 5,
          "radius": 3
        }
      ]
    }
  ]
}
```

### Items Configuration (items.json)

```json
{
  "items": [
    {
      "id": "long_sword",
      "name": "Long Sword",
      "cost": 350,
      "stats": {
        "attack_damage": 10
      },
      "builds_into": ["serrated_dirk", "pickaxe"]
    },
    {
      "id": "infinity_edge",
      "name": "Infinity Edge",
      "cost": 3400,
      "components": ["bf_sword", "pickaxe", "cloak"],
      "stats": {
        "attack_damage": 70,
        "critical_chance": 0.2
      },
      "passive": {
        "name": "Perfection",
        "description": "Critical strikes deal 35% bonus damage"
      }
    }
  ]
}
```

---

## Testing Checklist

### Champion Controller
- [ ] Movement works correctly
- [ ] Auto attacks function
- [ ] Abilities cast properly
- [ ] Level up works
- [ ] Death and respawn function

### Ability System
- [ ] All ability types work
- [ ] Cooldowns track correctly
- [ ] Mana costs deduct
- [ ] Damage calculates correctly

### Lane System
- [ ] Minions spawn on time
- [ ] Minions follow paths
- [ ] Towers attack correctly
- [ ] Super minions spawn when inhibitor down

### Combat
- [ ] Physical damage calculates
- [ ] Magic damage calculates
- [ ] Armor/MR reduces damage
- [ ] CC applies correctly

---

*This technical design provides implementation patterns for MOBA games in Godot 4.6 / 4.7. Adapt champion kits, item systems, and map mechanics to your specific requirements.*
