# Tactical Battler Technical Design Document

> **Related:** See [mid-core__strategy__tactical-battler_metagame.md](mid-core__strategy__tactical-battler_metagame.md) for UI, progression, economy, and metagame systems.

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing a tactical auto-battler game in Godot 4.6 / 4.7 using GDScript.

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
│   ├── board/
│   │   ├── hex_board.tscn
│   │   ├── hex_cell.tscn
│   │   └── bench.tscn
│   ├── units/
│   │   ├── unit_base.tscn
│   │   └── units/
│   ├── shop/
│   │   ├── shop_panel.tscn
│   │   └── shop_slot.tscn
│   └── ui/
│       ├── game_hud.tscn
│       ├── player_hud.tscn
│       ├── synergy_panel.tscn
│       └── economy_display.tscn
├── scripts/
│   ├── core/
│   │   ├── match_manager.gd
│   │   ├── round_controller.gd
│   │   └── player_state.gd
│   ├── board/
│   │   ├── board_manager.gd
│   │   └── hex_grid.gd
│   ├── units/
│   │   ├── unit_controller.gd
│   │   └── unit_pool.gd
│   ├── combat/
│   │   ├── combat_manager.gd
│   │   └── targeting_system.gd
│   ├── economy/
│   │   ├── shop_manager.gd
│   │   └── gold_manager.gd
│   └── synergy/
│       └── synergy_manager.gd
├── resources/
│   ├── units/
│   └── synergies/
└── data/
    ├── units.json
    ├── synergies.json
    └── shop_odds.json
```

---

## Core Systems

### Unit Controller

```gdscript
# scripts/units/unit_controller.gd
class_name UnitController
extends Node3D

signal died()
signal ability_cast()
signal attacked(target: UnitController)
signal star_upgraded(new_star: int)

@export var unit_data: UnitData

var unit_id: String = ""
var unit_name: String = ""
var star_level: int = 1
var cost: int = 1

var max_hp: float = 500
var current_hp: float = 500
var attack_damage: float = 50
var ability_power: float = 0
var attack_speed: float = 0.7
var armor: float = 20
var magic_resist: float = 20
var attack_range: int = 1
var max_mana: float = 100
var current_mana: float = 0

var origin_traits: Array[String] = []
var class_traits: Array[String] = []

var current_target: UnitController = null
var attack_timer: float = 0.0
var is_alive: bool = true
var team: int = 0
var board_position: Vector2i = Vector2i(-1, -1)

@onready var health_bar: ProgressBar = $HealthBar
@onready var mana_bar: ProgressBar = $ManaBar

func _ready() -> void:
    _update_ui()

func setup(data: Dictionary, star: int = 1) -> void:
    unit_id = data.id
    unit_name = data.name
    cost = data.cost
    origin_traits = data.get("origins", [])
    class_traits = data.get("classes", [])

    var stats = data.stats
    max_hp = stats.hp
    attack_damage = stats.ad
    ability_power = stats.get("ap", 0)
    attack_speed = stats.attack_speed
    armor = stats.armor
    magic_resist = stats.mr
    attack_range = stats.range
    max_mana = stats.mana

    star_level = star
    _apply_star_bonus()
    current_hp = max_hp
    _update_ui()

func _apply_star_bonus() -> void:
    var multiplier = 1.0 + (star_level - 1) * 1.0
    max_hp *= multiplier
    attack_damage *= multiplier
    ability_power *= multiplier

func upgrade_star() -> void:
    if star_level >= 3:
        return

    star_level += 1
    _apply_star_bonus()
    current_hp = max_hp
    _update_ui()
    star_upgraded.emit(star_level)

func _process(delta: float) -> void:
    if not is_alive:
        return

func process_combat(delta: float) -> void:
    if not is_alive:
        return

    if not current_target or not current_target.is_alive:
        current_target = null
        return

    var distance = _get_hex_distance(board_position, current_target.board_position)

    if distance <= attack_range:
        _process_attack(delta)
    else:
        _move_towards_target()

func _process_attack(delta: float) -> void:
    attack_timer += delta

    if attack_timer >= 1.0 / attack_speed:
        attack_timer = 0.0
        _perform_attack()

func _perform_attack() -> void:
    if not current_target:
        return

    var damage = _calculate_physical_damage(attack_damage, current_target.armor)
    current_target.take_damage(damage, self)

    current_mana += 10
    if current_mana >= max_mana:
        _cast_ability()

    attacked.emit(current_target)

func _cast_ability() -> void:
    current_mana = 0
    ability_cast.emit()

func take_damage(amount: float, source: UnitController) -> void:
    current_hp -= amount
    current_mana += amount / max_hp * 50

    current_mana = min(current_mana, max_mana)
    _update_ui()

    if current_hp <= 0:
        _die()

func _die() -> void:
    is_alive = false
    died.emit()
    visible = false

func _move_towards_target() -> void:
    pass

func _calculate_physical_damage(base: float, target_armor: float) -> float:
    return base * (100.0 / (100.0 + target_armor))

func _calculate_magic_damage(base: float, target_mr: float) -> float:
    return base * (100.0 / (100.0 + target_mr))

func _get_hex_distance(a: Vector2i, b: Vector2i) -> int:
    var diff = b - a
    return (abs(diff.x) + abs(diff.x + diff.y) + abs(diff.y)) / 2

func _update_ui() -> void:
    if health_bar:
        health_bar.value = current_hp / max_hp * 100
    if mana_bar:
        mana_bar.value = current_mana / max_mana * 100

func set_target(target: UnitController) -> void:
    current_target = target

func get_all_traits() -> Array[String]:
    var traits: Array[String] = []
    traits.append_array(origin_traits)
    traits.append_array(class_traits)
    return traits

func apply_synergy_bonus(stat: String, value: float) -> void:
    match stat:
        "attack_damage":
            attack_damage += value
        "ability_power":
            ability_power += value
        "armor":
            armor += value
        "magic_resist":
            magic_resist += value
        "attack_speed":
            attack_speed += value
        "max_hp":
            var hp_percent = current_hp / max_hp
            max_hp += value
            current_hp = max_hp * hp_percent
    _update_ui()

func reset_for_combat() -> void:
    current_hp = max_hp
    current_mana = 0
    is_alive = true
    visible = true
    current_target = null
    attack_timer = 0.0
    _update_ui()
```

### Combat Manager

```gdscript
# scripts/combat/combat_manager.gd
class_name CombatManager
extends Node

signal combat_started()
signal combat_ended(winner_team: int)
signal unit_died(unit: UnitController)

enum CombatState { IDLE, FIGHTING, FINISHED }

var current_state: CombatState = CombatState.IDLE
var team_0_units: Array[UnitController] = []
var team_1_units: Array[UnitController] = []
var all_units: Array[UnitController] = []

var targeting_system: TargetingSystem

func _ready() -> void:
    targeting_system = TargetingSystem.new()

func start_combat(units_team_0: Array[UnitController], units_team_1: Array[UnitController]) -> void:
    team_0_units = units_team_0.duplicate()
    team_1_units = units_team_1.duplicate()
    all_units.clear()
    all_units.append_array(team_0_units)
    all_units.append_array(team_1_units)

    for unit in all_units:
        unit.reset_for_combat()
        unit.died.connect(_on_unit_died.bind(unit))

    _assign_initial_targets()

    current_state = CombatState.FIGHTING
    combat_started.emit()

func _process(delta: float) -> void:
    if current_state != CombatState.FIGHTING:
        return

    for unit in all_units:
        if unit.is_alive:
            _update_unit_target(unit)
            unit.process_combat(delta)

    _check_combat_end()

func _assign_initial_targets() -> void:
    for unit in team_0_units:
        var target = targeting_system.find_target(unit, team_1_units)
        unit.set_target(target)

    for unit in team_1_units:
        var target = targeting_system.find_target(unit, team_0_units)
        unit.set_target(target)

func _update_unit_target(unit: UnitController) -> void:
    if unit.current_target and unit.current_target.is_alive:
        return

    var enemy_team = team_1_units if unit.team == 0 else team_0_units
    var target = targeting_system.find_target(unit, enemy_team)
    unit.set_target(target)

func _on_unit_died(unit: UnitController) -> void:
    unit_died.emit(unit)

func _check_combat_end() -> void:
    var team_0_alive = _count_alive(team_0_units)
    var team_1_alive = _count_alive(team_1_units)

    if team_0_alive == 0 or team_1_alive == 0:
        current_state = CombatState.FINISHED
        var winner = 0 if team_1_alive == 0 else 1
        if team_0_alive == 0 and team_1_alive == 0:
            winner = -1
        combat_ended.emit(winner)

func _count_alive(units: Array[UnitController]) -> int:
    var count = 0
    for unit in units:
        if unit.is_alive:
            count += 1
    return count

func get_surviving_units(team: int) -> int:
    var units = team_0_units if team == 0 else team_1_units
    return _count_alive(units)

func calculate_damage(losing_team: int, stage: int) -> int:
    var surviving = get_surviving_units(1 - losing_team)
    var base_damage = _get_stage_damage(stage)
    var unit_damage = surviving * 2
    return base_damage + unit_damage

func _get_stage_damage(stage: int) -> int:
    if stage <= 2:
        return 0
    elif stage <= 4:
        return 2 + (stage - 2) * 2
    elif stage <= 6:
        return 8 + (stage - 4) * 4
    else:
        return 16 + (stage - 6) * 5

class TargetingSystem:
    func find_target(unit: UnitController, enemies: Array[UnitController]) -> UnitController:
        var nearest: UnitController = null
        var nearest_distance: int = 999

        for enemy in enemies:
            if not enemy.is_alive:
                continue

            var distance = _get_hex_distance(unit.board_position, enemy.board_position)
            if distance < nearest_distance:
                nearest_distance = distance
                nearest = enemy

        return nearest

    func _get_hex_distance(a: Vector2i, b: Vector2i) -> int:
        var diff = b - a
        return (abs(diff.x) + abs(diff.x + diff.y) + abs(diff.y)) / 2
```

### Synergy Manager

```gdscript
# scripts/synergy/synergy_manager.gd
class_name SynergyManager
extends Node

signal synergies_updated(active_synergies: Dictionary)

var synergy_data: Dictionary = {}
var active_synergies: Dictionary = {}

func _ready() -> void:
    _load_synergy_data()

func _load_synergy_data() -> void:
    var file = FileAccess.open("res://data/synergies.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        json.parse(file.get_as_text())
        synergy_data = json.data.get("synergies", {})

func calculate_synergies(units: Array[UnitController]) -> void:
    var trait_counts: Dictionary = {}

    for unit in units:
        for trait in unit.get_all_traits():
            trait_counts[trait] = trait_counts.get(trait, 0) + 1

    active_synergies.clear()

    for trait in trait_counts:
        var count = trait_counts[trait]
        var synergy = synergy_data.get(trait, {})
        var breakpoints = synergy.get("breakpoints", [])

        var active_breakpoint = 0
        for bp in breakpoints:
            if count >= bp:
                active_breakpoint = bp

        if active_breakpoint > 0:
            active_synergies[trait] = {
                "count": count,
                "breakpoint": active_breakpoint,
                "bonus": _get_bonus_for_breakpoint(synergy, active_breakpoint)
            }

    synergies_updated.emit(active_synergies)

func _get_bonus_for_breakpoint(synergy: Dictionary, breakpoint: int) -> Dictionary:
    var bonuses = synergy.get("bonuses", {})
    return bonuses.get(str(breakpoint), {})

func apply_synergies_to_units(units: Array[UnitController]) -> void:
    for unit in units:
        for trait in unit.get_all_traits():
            if trait in active_synergies:
                var bonus = active_synergies[trait].bonus
                _apply_bonus_to_unit(unit, bonus)

func _apply_bonus_to_unit(unit: UnitController, bonus: Dictionary) -> void:
    for stat in bonus:
        var value = bonus[stat]
        unit.apply_synergy_bonus(stat, value)

func get_active_synergies() -> Dictionary:
    return active_synergies

func get_synergy_display() -> Array[Dictionary]:
    var display: Array[Dictionary] = []

    for trait in active_synergies:
        var synergy = synergy_data.get(trait, {})
        display.append({
            "name": synergy.get("name", trait),
            "count": active_synergies[trait].count,
            "breakpoint": active_synergies[trait].breakpoint,
            "next_breakpoint": _get_next_breakpoint(synergy, active_synergies[trait].breakpoint),
            "description": synergy.get("description", "")
        })

    return display

func _get_next_breakpoint(synergy: Dictionary, current: int) -> int:
    var breakpoints = synergy.get("breakpoints", [])
    for bp in breakpoints:
        if bp > current:
            return bp
    return 0
```

---

## Data Formats

### Units Configuration (units.json)

```json
{
  "units": [
    {
      "id": "knight",
      "name": "Knight",
      "cost": 1,
      "origins": ["noble"],
      "classes": ["knight"],
      "stats": {
        "hp": 550,
        "ad": 50,
        "attack_speed": 0.55,
        "armor": 35,
        "mr": 20,
        "range": 1,
        "mana": 100
      },
      "ability": {
        "name": "Shield Bash",
        "type": "damage",
        "damage": [150, 250, 400],
        "effect": "stun",
        "duration": 1.5
      }
    },
    {
      "id": "assassin",
      "name": "Shadow Assassin",
      "cost": 3,
      "origins": ["shadow"],
      "classes": ["assassin"],
      "stats": {
        "hp": 450,
        "ad": 70,
        "attack_speed": 0.75,
        "armor": 20,
        "mr": 20,
        "range": 1,
        "mana": 50
      },
      "ability": {
        "name": "Shadow Strike",
        "type": "damage",
        "damage": [300, 450, 700],
        "target": "farthest"
      }
    }
  ]
}
```

### Synergies Configuration (synergies.json)

```json
{
  "synergies": {
    "knight": {
      "name": "Knight",
      "description": "Knights block damage at start of combat",
      "breakpoints": [2, 4, 6],
      "bonuses": {
        "2": {"damage_block": 15},
        "4": {"damage_block": 30},
        "6": {"damage_block": 55}
      }
    },
    "assassin": {
      "name": "Assassin",
      "description": "Assassins gain critical strike chance and jump to backline",
      "breakpoints": [2, 4, 6],
      "bonuses": {
        "2": {"crit_chance": 10, "crit_damage": 25},
        "4": {"crit_chance": 25, "crit_damage": 50},
        "6": {"crit_chance": 40, "crit_damage": 75}
      }
    }
  }
}
```

---

## Testing Checklist

### Units
- [ ] Units spawn correctly
- [ ] Star upgrades work
- [ ] Stats scale properly
- [ ] Abilities cast at mana full

### Combat
- [ ] Units find targets
- [ ] Damage calculates correctly
- [ ] Combat ends properly
- [ ] Winner determined correctly

### Synergies
- [ ] Traits count correctly
- [ ] Breakpoints activate
- [ ] Bonuses apply to units
- [ ] Display updates properly

---

*This technical design provides implementation patterns for tactical battler games in Godot 4.6 / 4.7. Adapt unit pools, synergy systems, and combat mechanics to your specific requirements.*
