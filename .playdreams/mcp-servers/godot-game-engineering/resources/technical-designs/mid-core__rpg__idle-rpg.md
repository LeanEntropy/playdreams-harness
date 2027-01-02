# Idle RPG - Technical Design (Gameplay Systems)

> **Related:** See [mid-core__rpg__idle-rpg_metagame.md](mid-core__rpg__idle-rpg_metagame.md) for idle rewards, gacha, and stage progression systems.

## Overview

Technical specification for implementing idle RPG gameplay systems (hero combat and auto-battle) in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
idle_rpg/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── IdleManager.gd
│   │   ├── GachaManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── Hero.gd
│   │   ├── HeroData.gd
│   │   ├── Team.gd
│   │   └── Stage.gd
│   ├── battle/
│   │   ├── AutoBattle.gd
│   │   ├── BattleUnit.gd
│   │   └── SkillSystem.gd
│   ├── systems/
│   │   ├── ProgressionSystem.gd
│   │   ├── AscensionSystem.gd
│   │   └── EquipmentSystem.gd
│   └── ui/
│       ├── MainUI.gd
│       ├── HeroUI.gd
│       └── SummonUI.gd
├── scenes/
│   ├── battle/
│   ├── heroes/
│   └── ui/
└── resources/
    ├── heroes/
    ├── skills/
    └── stages/
```

---

## Core Systems

### 1. Hero Data

```gdscript
extends Resource
class_name HeroData

@export var id: String
@export var display_name: String
@export var portrait: Texture2D
@export var battle_sprite: SpriteFrames
@export var faction: Faction
@export var rarity: Rarity
@export var role: Role

# Base stats at level 1
@export var base_atk: int = 100
@export var base_hp: int = 500
@export var base_def: int = 50
@export var base_spd: int = 100

# Growth per level
@export var atk_growth: float = 5.0
@export var hp_growth: float = 25.0
@export var def_growth: float = 2.5
@export var spd_growth: float = 0.5

@export var skills: Array[SkillData] = []

enum Faction { LIGHT, DARK, FIRE, WATER, NATURE, CHAOS }
enum Rarity { COMMON, RARE, EPIC, LEGENDARY, MYTHIC }
enum Role { TANK, WARRIOR, MAGE, SUPPORT, ASSASSIN }

func get_stats_at_level(level: int, stars: int) -> Dictionary:
    var star_mult = 1.0 + stars * 0.2

    return {
        "atk": int((base_atk + atk_growth * level) * star_mult),
        "hp": int((base_hp + hp_growth * level) * star_mult),
        "def": int((base_def + def_growth * level) * star_mult),
        "spd": int((base_spd + spd_growth * level) * star_mult)
    }

func get_power(level: int, stars: int) -> int:
    var stats = get_stats_at_level(level, stars)
    return stats.atk + stats.hp + stats.def
```

### 2. Hero Instance

```gdscript
extends Resource
class_name HeroInstance

@export var hero_id: String
@export var level: int = 1
@export var stars: int = 1
@export var copies: int = 0

@export var equipped_gear: Dictionary = {}  # slot -> GearInstance
@export var xp: int = 0

var data: HeroData:
    get:
        return HeroDatabase.get_hero(hero_id)

func get_stats() -> Dictionary:
    var base_stats = data.get_stats_at_level(level, stars)

    # Apply gear bonuses
    for slot in equipped_gear:
        var gear = equipped_gear[slot]
        if gear:
            for stat in gear.stat_bonuses:
                base_stats[stat] += gear.stat_bonuses[stat]

    return base_stats

func get_power() -> int:
    var stats = get_stats()
    return stats.atk + stats.hp + stats.def

func add_xp(amount: int) -> bool:
    xp += amount
    var leveled = false

    while xp >= _get_xp_for_next_level():
        xp -= _get_xp_for_next_level()
        level += 1
        leveled = true

    return leveled

func _get_xp_for_next_level() -> int:
    return int(100 * pow(level, 1.8))

func can_ascend() -> bool:
    var required = _get_copies_for_next_star()
    return copies >= required and stars < 5

func ascend() -> bool:
    if not can_ascend():
        return false

    copies -= _get_copies_for_next_star()
    stars += 1
    return true

func _get_copies_for_next_star() -> int:
    return stars  # 1 copy for 2*, 2 for 3*, etc.
```

### 3. Auto Battle System

```gdscript
extends Node
class_name AutoBattle

signal battle_started()
signal battle_ended(victory: bool)
signal unit_attacked(attacker: BattleUnit, target: BattleUnit, damage: int)
signal unit_died(unit: BattleUnit)
signal skill_used(unit: BattleUnit, skill: SkillData)

var player_units: Array[BattleUnit] = []
var enemy_units: Array[BattleUnit] = []
var battle_speed: float = 1.0
var is_paused: bool = false

var battle_timer: float = 0.0
const TICK_INTERVAL = 0.1

func start_battle(player_heroes: Array[HeroInstance], enemies: Array[HeroData]) -> void:
    _spawn_units(player_heroes, enemies)
    battle_timer = 0.0
    battle_started.emit()

func _spawn_units(heroes: Array, enemies: Array) -> void:
    player_units.clear()
    enemy_units.clear()

    for hero in heroes:
        var unit = BattleUnit.new()
        unit.setup_from_hero(hero)
        unit.is_player = true
        player_units.append(unit)

    for enemy_data in enemies:
        var unit = BattleUnit.new()
        unit.setup_from_data(enemy_data, _get_enemy_level())
        unit.is_player = false
        enemy_units.append(unit)

func _process(delta: float) -> void:
    if is_paused:
        return

    battle_timer += delta * battle_speed

    if battle_timer >= TICK_INTERVAL:
        battle_timer -= TICK_INTERVAL
        _process_battle_tick()

func _process_battle_tick() -> void:
    var all_units = player_units + enemy_units
    all_units.sort_custom(func(a, b): return a.current_spd > b.current_spd)

    for unit in all_units:
        if unit.is_dead:
            continue

        # Generate energy
        unit.energy += 10

        # Basic attack
        var target = _select_target(unit)
        if target:
            _perform_attack(unit, target)

        # Check for skill use
        if unit.energy >= 100:
            _use_skill(unit)

        # Check battle end
        if _check_battle_end():
            return

func _select_target(attacker: BattleUnit) -> BattleUnit:
    var targets = enemy_units if attacker.is_player else player_units
    targets = targets.filter(func(u): return not u.is_dead)

    if targets.is_empty():
        return null

    # Target lowest HP by default
    targets.sort_custom(func(a, b): return a.current_hp < b.current_hp)
    return targets[0]

func _perform_attack(attacker: BattleUnit, target: BattleUnit) -> void:
    var damage = _calculate_damage(attacker, target)
    target.take_damage(damage)

    unit_attacked.emit(attacker, target, damage)

    if target.is_dead:
        unit_died.emit(target)

func _calculate_damage(attacker: BattleUnit, target: BattleUnit) -> int:
    var base = attacker.current_atk
    var defense = target.current_def

    # Faction advantage
    var faction_mult = _get_faction_multiplier(attacker.faction, target.faction)

    var damage = max(1, int((base - defense * 0.5) * faction_mult))

    # Variance
    damage = int(damage * randf_range(0.9, 1.1))

    return damage

func _get_faction_multiplier(attacker_faction: int, target_faction: int) -> float:
    # Implement faction triangle
    var advantages = {
        HeroData.Faction.FIRE: HeroData.Faction.NATURE,
        HeroData.Faction.NATURE: HeroData.Faction.WATER,
        HeroData.Faction.WATER: HeroData.Faction.FIRE,
        HeroData.Faction.LIGHT: HeroData.Faction.DARK,
        HeroData.Faction.DARK: HeroData.Faction.LIGHT
    }

    if advantages.get(attacker_faction) == target_faction:
        return 1.25
    elif advantages.get(target_faction) == attacker_faction:
        return 0.75

    return 1.0

func _use_skill(unit: BattleUnit) -> void:
    var skill = unit.get_active_skill()
    if not skill:
        return

    unit.energy = 0

    var targets = _get_skill_targets(unit, skill)
    for target in targets:
        var damage = int(unit.current_atk * skill.damage_multiplier)
        target.take_damage(damage)

        if target.is_dead:
            unit_died.emit(target)

    skill_used.emit(unit, skill)

func _get_skill_targets(unit: BattleUnit, skill: SkillData) -> Array:
    var pool = enemy_units if unit.is_player else player_units
    pool = pool.filter(func(u): return not u.is_dead)

    match skill.target_type:
        SkillData.TargetType.SINGLE:
            return [pool[0]] if not pool.is_empty() else []
        SkillData.TargetType.ALL:
            return pool
        SkillData.TargetType.RANDOM:
            var count = mini(skill.target_count, pool.size())
            pool.shuffle()
            return pool.slice(0, count)

    return []

func _check_battle_end() -> bool:
    var player_alive = player_units.filter(func(u): return not u.is_dead)
    var enemy_alive = enemy_units.filter(func(u): return not u.is_dead)

    if enemy_alive.is_empty():
        battle_ended.emit(true)
        return true
    elif player_alive.is_empty():
        battle_ended.emit(false)
        return true

    return false

func _get_enemy_level() -> int:
    return IdleManager.current_stage

func set_speed(speed: float) -> void:
    battle_speed = speed

func toggle_pause() -> void:
    is_paused = not is_paused
```

---

## Scene Structure

```
BattleScene
├── Background
├── PlayerUnits
│   ├── UnitSlot1
│   ├── UnitSlot2
│   ├── UnitSlot3
│   ├── UnitSlot4
│   └── UnitSlot5
├── EnemyUnits
│   ├── EnemySlot1
│   ├── EnemySlot2
│   └── EnemySlot3
├── EffectsLayer
└── BattleController
    └── AutoBattle
```

---

## Data Formats

### Hero Definition

```json
{
    "id": "flame_warrior",
    "display_name": "Flame Warrior",
    "faction": "FIRE",
    "rarity": "LEGENDARY",
    "role": "WARRIOR",
    "base_atk": 150,
    "base_hp": 800,
    "base_def": 60,
    "skills": [
        {
            "id": "fire_slash",
            "damage_multiplier": 2.5,
            "target_type": "SINGLE"
        }
    ]
}
```

---

## Signal Flow Diagram

```
AutoBattle
├── battle_started
├── battle_ended
├── unit_attacked
├── unit_died
└── skill_used
```

---

## Testing Checklist

- [ ] Auto-battle resolves properly
- [ ] Hero stats calculate with gear
- [ ] Ascension system functions
- [ ] Faction advantage applies correctly
- [ ] Skill targeting works for all types
- [ ] Battle speed multiplier works
- [ ] Hero leveling XP scales correctly

---

## Common Pitfalls

1. **Battle Speed**: Ensure tick-based combat scales with speed multiplier without skipping frames
2. **Stat Overflow**: High-level heroes with gear can overflow int; consider BigNumber for late-game

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides implementation patterns for idle RPG gameplay systems in Godot 4.6 / 4.7.*
