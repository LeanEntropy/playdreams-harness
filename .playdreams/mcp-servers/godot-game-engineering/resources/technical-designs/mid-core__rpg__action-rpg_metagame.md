# Action RPG Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__rpg__action-rpg.md](mid-core__rpg__action-rpg.md) for core gameplay systems (character stats, combat system, player controller, movement, dash, leveling).

## Overview

Metagame systems for action RPGs: item data with rarity/affixes, loot generation, skill system, inventory management, and UI.

---

## Systems

### 1. Item System

```gdscript
extends Resource
class_name ItemData

@export var id: String
@export var display_name: String
@export var description: String
@export var icon: Texture2D
@export var rarity: Rarity
@export var item_type: ItemType
@export var stack_size: int = 1

@export var base_stats: Dictionary = {}  # stat_name -> value
@export var affixes: Array[AffixData] = []
@export var set_id: String = ""
@export var required_level: int = 1
@export var sell_value: int = 10

enum Rarity { COMMON, UNCOMMON, RARE, EPIC, LEGENDARY }
enum ItemType { WEAPON, ARMOR_HEAD, ARMOR_CHEST, ARMOR_LEGS, ARMOR_FEET, ACCESSORY, CONSUMABLE, MATERIAL }

func get_rarity_color() -> Color:
    match rarity:
        Rarity.COMMON: return Color.WHITE
        Rarity.UNCOMMON: return Color.GREEN
        Rarity.RARE: return Color.BLUE
        Rarity.EPIC: return Color.PURPLE
        Rarity.LEGENDARY: return Color.ORANGE
    return Color.WHITE

func get_total_stat(stat_name: String) -> float:
    var total = base_stats.get(stat_name, 0.0)
    for affix in affixes:
        if affix.stat_name == stat_name:
            total += affix.value
    return total

func get_display_stats() -> Array[String]:
    var lines: Array[String] = []

    for stat_name in base_stats:
        lines.append("+%d %s" % [base_stats[stat_name], stat_name.capitalize()])

    for affix in affixes:
        if affix.is_percentage:
            lines.append("+%.1f%% %s" % [affix.value * 100, affix.stat_name.capitalize()])
        else:
            lines.append("+%d %s" % [affix.value, affix.stat_name.capitalize()])

    return lines
```

### 2. Loot Generation

```gdscript
extends Node

var rarity_weights: Dictionary = {
    ItemData.Rarity.COMMON: 50.0,
    ItemData.Rarity.UNCOMMON: 30.0,
    ItemData.Rarity.RARE: 15.0,
    ItemData.Rarity.EPIC: 4.0,
    ItemData.Rarity.LEGENDARY: 1.0
}

var affix_pool: Array[AffixData] = []

func generate_loot(loot_table: LootTable) -> Array[ItemData]:
    var drops: Array[ItemData] = []

    for entry in loot_table.entries:
        if randf() < entry.drop_chance:
            var item = _generate_item(entry.item_base, entry.level_range)
            drops.append(item)

    return drops

func _generate_item(base_item: ItemData, level_range: Vector2i) -> ItemData:
    var item = base_item.duplicate()

    # Determine rarity
    item.rarity = _roll_rarity()

    # Scale base stats by level
    var item_level = randi_range(level_range.x, level_range.y)
    var level_mult = 1.0 + item_level * 0.1

    for stat in item.base_stats:
        item.base_stats[stat] = int(item.base_stats[stat] * level_mult)

    # Add affixes based on rarity
    var affix_count = _get_affix_count(item.rarity)
    item.affixes = _roll_affixes(affix_count, item.item_type)

    # Calculate sell value
    item.sell_value = _calculate_value(item)

    return item

func _roll_rarity() -> ItemData.Rarity:
    var total = 0.0
    for weight in rarity_weights.values():
        total += weight

    var roll = randf() * total
    var cumulative = 0.0

    for rarity in rarity_weights:
        cumulative += rarity_weights[rarity]
        if roll <= cumulative:
            return rarity

    return ItemData.Rarity.COMMON

func _get_affix_count(rarity: ItemData.Rarity) -> int:
    match rarity:
        ItemData.Rarity.COMMON: return 0
        ItemData.Rarity.UNCOMMON: return 1
        ItemData.Rarity.RARE: return 2
        ItemData.Rarity.EPIC: return 3
        ItemData.Rarity.LEGENDARY: return 4
    return 0

func _roll_affixes(count: int, item_type: ItemData.ItemType) -> Array[AffixData]:
    var valid_affixes = affix_pool.filter(func(a): return item_type in a.valid_types)
    var selected: Array[AffixData] = []

    for i in range(count):
        if valid_affixes.is_empty():
            break

        var affix = valid_affixes[randi() % valid_affixes.size()].duplicate()
        affix.value = randf_range(affix.min_value, affix.max_value)
        selected.append(affix)

        # Remove to prevent duplicates
        valid_affixes.erase(affix)

    return selected

func _calculate_value(item: ItemData) -> int:
    var base = 10 * (int(item.rarity) + 1)
    var stat_value = 0

    for stat in item.base_stats:
        stat_value += item.base_stats[stat]

    for affix in item.affixes:
        stat_value += affix.value * 5

    return int(base + stat_value)
```

### 3. Skill System

```gdscript
extends Resource
class_name SkillData

@export var id: String
@export var display_name: String
@export var description: String
@export var icon: Texture2D

@export var mana_cost: float = 10.0
@export var cooldown: float = 5.0
@export var damage_multiplier: float = 1.5
@export var range: float = 100.0
@export var area_of_effect: float = 0.0  # 0 = single target

@export var skill_type: SkillType
@export var damage_type: String = "physical"
@export var projectile_scene: PackedScene
@export var effect_scene: PackedScene

enum SkillType { MELEE, RANGED, AREA, BUFF, SUMMON }

var current_cooldown: float = 0.0

func is_on_cooldown() -> bool:
    return current_cooldown > 0

func update_cooldown(delta: float) -> void:
    if current_cooldown > 0:
        current_cooldown -= delta

func activate(caster: Node) -> void:
    current_cooldown = cooldown

    match skill_type:
        SkillType.MELEE:
            _activate_melee(caster)
        SkillType.RANGED:
            _activate_ranged(caster)
        SkillType.AREA:
            _activate_area(caster)
        SkillType.BUFF:
            _activate_buff(caster)
        SkillType.SUMMON:
            _activate_summon(caster)

func _activate_melee(caster: Node) -> void:
    var targets = _get_targets_in_range(caster.global_position, range, caster)

    for target in targets:
        var damage = CombatSystem.calculate_damage(caster.stats, target.stats, damage_multiplier)
        CombatSystem.apply_damage(caster, target, damage)

func _activate_ranged(caster: Node) -> void:
    if projectile_scene:
        var proj = projectile_scene.instantiate()
        proj.global_position = caster.global_position
        proj.direction = (caster.get_global_mouse_position() - caster.global_position).normalized()
        proj.damage = caster.stats.attack_power * damage_multiplier
        proj.caster = caster
        caster.get_tree().current_scene.add_child(proj)

func _activate_area(caster: Node) -> void:
    var target_pos = caster.get_global_mouse_position()
    var targets = _get_targets_in_range(target_pos, area_of_effect, caster)

    if effect_scene:
        var effect = effect_scene.instantiate()
        effect.global_position = target_pos
        caster.get_tree().current_scene.add_child(effect)

    for target in targets:
        var damage = CombatSystem.calculate_damage(caster.stats, target.stats, damage_multiplier)
        CombatSystem.apply_damage(caster, target, damage)

func _activate_buff(caster: Node) -> void:
    # Apply buff to caster
    pass

func _activate_summon(caster: Node) -> void:
    # Spawn summon
    pass

func _get_targets_in_range(pos: Vector2, radius: float, caster: Node) -> Array:
    var targets = []
    var enemies = caster.get_tree().get_nodes_in_group("enemies")

    for enemy in enemies:
        if pos.distance_to(enemy.global_position) <= radius:
            targets.append(enemy)

    return targets
```

### 4. Inventory System

```gdscript
extends RefCounted
class_name Inventory

signal item_added(item: ItemData, slot: int)
signal item_removed(item: ItemData, slot: int)
signal item_equipped(item: ItemData, slot: String)

const MAX_SLOTS = 40

var items: Array[ItemData] = []
var equipped: Dictionary = {}  # slot_name -> ItemData

func _init() -> void:
    items.resize(MAX_SLOTS)

func add_item(item: ItemData) -> bool:
    # Try to stack
    if item.stack_size > 1:
        for i in range(MAX_SLOTS):
            if items[i] and items[i].id == item.id:
                # Stack logic here
                return true

    # Find empty slot
    for i in range(MAX_SLOTS):
        if items[i] == null:
            items[i] = item
            item_added.emit(item, i)
            return true

    return false  # Inventory full

func remove_item(slot: int) -> ItemData:
    if slot < 0 or slot >= MAX_SLOTS:
        return null

    var item = items[slot]
    items[slot] = null
    item_removed.emit(item, slot)
    return item

func equip_item(item: ItemData) -> ItemData:
    var slot_name = _get_equip_slot(item.item_type)
    if slot_name.is_empty():
        return null

    var old_item = equipped.get(slot_name)
    equipped[slot_name] = item

    item_equipped.emit(item, slot_name)

    return old_item

func unequip_item(slot_name: String) -> ItemData:
    var item = equipped.get(slot_name)
    if item:
        equipped.erase(slot_name)
        add_item(item)
    return item

func _get_equip_slot(item_type: ItemData.ItemType) -> String:
    match item_type:
        ItemData.ItemType.WEAPON: return "weapon"
        ItemData.ItemType.ARMOR_HEAD: return "head"
        ItemData.ItemType.ARMOR_CHEST: return "chest"
        ItemData.ItemType.ARMOR_LEGS: return "legs"
        ItemData.ItemType.ARMOR_FEET: return "feet"
        ItemData.ItemType.ACCESSORY: return "accessory"
    return ""

func get_total_stat_bonus(stat_name: String) -> float:
    var total = 0.0
    for item in equipped.values():
        if item:
            total += item.get_total_stat(stat_name)
    return total
```

---

## Scene Structure (Metagame UI)

```
UI (CanvasLayer)
├── HUD
├── InventoryUI
├── SkillTreeUI
└── DialogueUI
```

---

## Data Formats

### Skill Definition

```json
{
    "id": "fireball",
    "display_name": "Fireball",
    "skill_type": "RANGED",
    "damage_type": "fire",
    "mana_cost": 20,
    "cooldown": 3.0,
    "damage_multiplier": 2.0,
    "projectile_scene": "res://scenes/projectiles/fireball.tscn"
}
```

---

## Testing Checklist

- [ ] Loot generates with appropriate rarity
- [ ] Equipment stat bonuses apply
- [ ] Skills activate and deal damage
- [ ] Inventory management functions
- [ ] Save/load preserves all data
- [ ] Affix rolling produces valid items
- [ ] Sell value calculation is correct

---

*This document provides metagame implementation patterns for action RPGs in Godot 4.6 / 4.7.*
