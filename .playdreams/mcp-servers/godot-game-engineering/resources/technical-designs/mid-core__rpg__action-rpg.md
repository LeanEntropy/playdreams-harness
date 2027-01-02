# Action RPG Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__rpg__action-rpg_metagame.md](mid-core__rpg__action-rpg_metagame.md) for item system, loot generation, skill system, inventory, and metagame systems.

## Overview

Technical specification for implementing action RPGs in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
action_rpg/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── LootManager.gd
│   │   ├── QuestManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── Character.gd
│   │   ├── Stats.gd
│   │   ├── Combat.gd
│   │   └── Inventory.gd
│   ├── entities/
│   │   ├── Player.gd
│   │   ├── Enemy.gd
│   │   ├── NPC.gd
│   │   └── Projectile.gd
│   ├── systems/
│   │   ├── SkillSystem.gd
│   │   ├── LevelingSystem.gd
│   │   └── EquipmentSystem.gd
│   └── ui/
│       ├── HUD.gd
│       ├── InventoryUI.gd
│       └── SkillTreeUI.gd
├── scenes/
│   ├── characters/
│   ├── weapons/
│   ├── enemies/
│   └── ui/
└── resources/
    ├── items/
    ├── skills/
    └── enemies/
```

---

## Core Systems

### 1. Character Stats

```gdscript
extends Resource
class_name CharacterStats

signal stat_changed(stat_name: String, new_value: float)
signal health_changed(current: float, maximum: float)
signal died()

# Base stats
@export var base_strength: int = 10
@export var base_dexterity: int = 10
@export var base_intelligence: int = 10
@export var base_vitality: int = 10

# Computed stats
var strength: int:
    get: return base_strength + bonus_strength
var dexterity: int:
    get: return base_dexterity + bonus_dexterity
var intelligence: int:
    get: return base_intelligence + bonus_intelligence
var vitality: int:
    get: return base_vitality + bonus_vitality

# Bonuses from equipment/skills
var bonus_strength: int = 0
var bonus_dexterity: int = 0
var bonus_intelligence: int = 0
var bonus_vitality: int = 0

# Derived stats
var max_health: float:
    get: return 100.0 + vitality * 10.0
var max_mana: float:
    get: return 50.0 + intelligence * 5.0
var attack_power: float:
    get: return 10.0 + strength * 2.0
var attack_speed: float:
    get: return 1.0 + dexterity * 0.02
var critical_chance: float:
    get: return 0.05 + dexterity * 0.005
var critical_damage: float:
    get: return 1.5 + strength * 0.01
var defense: float:
    get: return vitality * 2.0

var current_health: float = 100.0
var current_mana: float = 50.0

func take_damage(amount: float, damage_type: String = "physical") -> float:
    var mitigated = amount - defense * 0.5
    mitigated = max(mitigated, 1.0)

    current_health -= mitigated
    health_changed.emit(current_health, max_health)

    if current_health <= 0:
        current_health = 0
        died.emit()

    return mitigated

func heal(amount: float) -> void:
    current_health = min(current_health + amount, max_health)
    health_changed.emit(current_health, max_health)

func use_mana(amount: float) -> bool:
    if current_mana < amount:
        return false
    current_mana -= amount
    return true

func restore_mana(amount: float) -> void:
    current_mana = min(current_mana + amount, max_mana)

func add_stat_bonus(stat: String, amount: int) -> void:
    match stat:
        "strength": bonus_strength += amount
        "dexterity": bonus_dexterity += amount
        "intelligence": bonus_intelligence += amount
        "vitality": bonus_vitality += amount
    stat_changed.emit(stat, get(stat))

func reset_bonuses() -> void:
    bonus_strength = 0
    bonus_dexterity = 0
    bonus_intelligence = 0
    bonus_vitality = 0
```

### 2. Combat System

```gdscript
extends Node
class_name CombatSystem

signal damage_dealt(target: Node, amount: float, is_crit: bool)
signal enemy_killed(enemy: Node, xp: int, loot: Array)

func calculate_damage(attacker: CharacterStats, defender: CharacterStats, skill_multiplier: float = 1.0) -> Dictionary:
    var base_damage = attacker.attack_power * skill_multiplier

    # Check critical
    var is_crit = randf() < attacker.critical_chance
    if is_crit:
        base_damage *= attacker.critical_damage

    # Apply defense
    var final_damage = base_damage - defender.defense * 0.3
    final_damage = max(final_damage, 1.0)

    # Variance
    final_damage *= randf_range(0.9, 1.1)

    return {
        "damage": final_damage,
        "is_critical": is_crit
    }

func apply_damage(attacker: Node, target: Node, damage_data: Dictionary) -> void:
    var actual_damage = target.stats.take_damage(damage_data.damage)
    damage_dealt.emit(target, actual_damage, damage_data.is_critical)

    # Spawn damage number
    _spawn_damage_number(target.global_position, actual_damage, damage_data.is_critical)

    if target.stats.current_health <= 0:
        _handle_death(attacker, target)

func _handle_death(killer: Node, target: Node) -> void:
    if target.is_in_group("enemies"):
        var xp = target.xp_reward
        var loot = LootManager.generate_loot(target.loot_table)

        enemy_killed.emit(target, xp, loot)

        if killer.is_in_group("players"):
            killer.add_experience(xp)
            for item in loot:
                _spawn_loot_drop(target.global_position, item)

func _spawn_damage_number(pos: Vector2, damage: float, is_crit: bool) -> void:
    var number = preload("res://scenes/ui/damage_number.tscn").instantiate()
    number.global_position = pos + Vector2(0, -50)
    number.set_damage(damage, is_crit)
    get_tree().current_scene.add_child(number)

func _spawn_loot_drop(pos: Vector2, item: ItemData) -> void:
    var drop = preload("res://scenes/items/loot_drop.tscn").instantiate()
    drop.global_position = pos + Vector2(randf_range(-30, 30), randf_range(-30, 30))
    drop.item_data = item
    get_tree().current_scene.add_child(drop)
```

### 3. Player Controller

```gdscript
extends CharacterBody2D
class_name Player

signal level_up(new_level: int)
signal experience_gained(amount: int)

@export var stats: CharacterStats
@export var move_speed: float = 200.0
@export var dash_speed: float = 600.0
@export var dash_duration: float = 0.2

var level: int = 1
var experience: int = 0
var skill_points: int = 0
var stat_points: int = 0

var is_attacking: bool = false
var is_dashing: bool = false
var can_dash: bool = true
var dash_cooldown: float = 1.0

var equipped_skills: Array[SkillData] = []
var inventory: Inventory

@onready var sprite: AnimatedSprite2D = $AnimatedSprite2D
@onready var weapon_pivot: Node2D = $WeaponPivot
@onready var hitbox: Area2D = $WeaponPivot/Hitbox

func _ready() -> void:
    stats.health_changed.connect(_on_health_changed)
    stats.died.connect(_on_died)
    inventory = Inventory.new()

func _physics_process(delta: float) -> void:
    if is_dashing:
        return

    _handle_movement()
    _handle_combat()
    _handle_skills()

func _handle_movement() -> void:
    var input = Input.get_vector("move_left", "move_right", "move_up", "move_down")
    velocity = input * move_speed

    if velocity.length() > 0:
        sprite.play("run")
        sprite.flip_h = velocity.x < 0
    else:
        sprite.play("idle")

    move_and_slide()

func _handle_combat() -> void:
    if Input.is_action_just_pressed("attack") and not is_attacking:
        _perform_attack()

    if Input.is_action_just_pressed("dash") and can_dash:
        _perform_dash()

func _perform_attack() -> void:
    is_attacking = true
    sprite.play("attack")

    # Rotate weapon toward mouse
    var mouse_pos = get_global_mouse_position()
    weapon_pivot.look_at(mouse_pos)

    # Enable hitbox briefly
    hitbox.monitoring = true

    await get_tree().create_timer(0.2).timeout
    hitbox.monitoring = false

    await sprite.animation_finished
    is_attacking = false

func _perform_dash() -> void:
    is_dashing = true
    can_dash = false

    var dash_dir = velocity.normalized()
    if dash_dir == Vector2.ZERO:
        dash_dir = Vector2.RIGHT if not sprite.flip_h else Vector2.LEFT

    velocity = dash_dir * dash_speed

    # I-frames during dash
    set_collision_layer_value(2, false)

    await get_tree().create_timer(dash_duration).timeout

    is_dashing = false
    set_collision_layer_value(2, true)

    await get_tree().create_timer(dash_cooldown).timeout
    can_dash = true

func _handle_skills() -> void:
    for i in range(equipped_skills.size()):
        var key = "skill_%d" % (i + 1)
        if Input.is_action_just_pressed(key):
            use_skill(i)

func use_skill(index: int) -> void:
    if index >= equipped_skills.size():
        return

    var skill = equipped_skills[index]
    if skill.is_on_cooldown():
        return

    if not stats.use_mana(skill.mana_cost):
        return

    skill.activate(self)

func add_experience(amount: int) -> void:
    experience += amount
    experience_gained.emit(amount)

    var xp_needed = _get_xp_for_level(level + 1)
    while experience >= xp_needed:
        experience -= xp_needed
        _level_up()
        xp_needed = _get_xp_for_level(level + 1)

func _level_up() -> void:
    level += 1
    skill_points += 1
    stat_points += 5

    # Restore health/mana
    stats.current_health = stats.max_health
    stats.current_mana = stats.max_mana

    level_up.emit(level)

func _get_xp_for_level(lvl: int) -> int:
    return int(100 * pow(lvl, 1.5))

func _on_health_changed(current: float, maximum: float) -> void:
    # Update UI
    pass

func _on_died() -> void:
    # Handle death
    set_physics_process(false)
    sprite.play("death")
```

---

## Scene Structure

```
GameWorld
├── TileMap (terrain)
├── Entities
│   ├── Player
│   │   ├── AnimatedSprite2D
│   │   ├── CollisionShape2D
│   │   ├── WeaponPivot
│   │   │   └── Hitbox (Area2D)
│   │   └── Hurtbox (Area2D)
│   ├── Enemies (Node2D)
│   └── NPCs (Node2D)
├── LootDrops (Node2D)
├── Projectiles (Node2D)
└── Effects (Node2D)
```

---

## Data Formats

### Item Definition

```json
{
    "id": "sword_iron",
    "display_name": "Iron Sword",
    "item_type": "WEAPON",
    "rarity": "COMMON",
    "base_stats": {
        "attack_power": 15
    },
    "required_level": 5,
    "sell_value": 50
}
```

---

## Testing Checklist

- [ ] Combat damage calculates correctly
- [ ] Critical hits trigger properly
- [ ] Experience and leveling works
- [ ] Dash i-frames function correctly
- [ ] Attack hitbox timing is correct
- [ ] Enemy death triggers loot and XP

---

*This document provides core gameplay implementation patterns for action RPGs in Godot 4.6 / 4.7.*
