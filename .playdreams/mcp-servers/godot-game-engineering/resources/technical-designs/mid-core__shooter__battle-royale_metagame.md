# Battle Royale Metagame Design Document

> **Related:** See [mid-core__shooter__battle-royale.md](mid-core__shooter__battle-royale.md) for core gameplay systems, architecture, and scene tree.

## Godot 4.6 / 4.7 Implementation Specification

This document covers inventory management, HUD, and UI systems for battle royale games.

---

## Inventory System

```gdscript
# scripts/player/inventory_system.gd
class_name InventorySystem
extends Node

signal item_added(item: Dictionary, slot: int)
signal item_removed(item: Dictionary, slot: int)
signal weapon_equipped(weapon: Dictionary, slot: int)
signal armor_changed(armor_type: String, armor: Dictionary)
signal inventory_full()

const MAX_WEAPONS: int = 2
const MAX_BACKPACK_SLOTS: int = 15

var weapons: Array[Dictionary] = [{}, {}]
var current_weapon_slot: int = 0
var backpack: Array[Dictionary] = []
var backpack_capacity: int = 10

var helmet: Dictionary = {}
var armor: Dictionary = {}
var backpack_item: Dictionary = {}

var ammo: Dictionary = {
    "light": 0,
    "medium": 0,
    "heavy": 0,
    "shotgun": 0,
    "sniper": 0
}

func _ready() -> void:
    backpack.resize(MAX_BACKPACK_SLOTS)
    for i in MAX_BACKPACK_SLOTS:
        backpack[i] = {}

func pickup_item(item: Dictionary) -> bool:
    match item.type:
        "weapon":
            return _pickup_weapon(item)
        "armor":
            return _pickup_armor(item)
        "helmet":
            return _pickup_helmet(item)
        "backpack":
            return _pickup_backpack(item)
        "ammo":
            return _pickup_ammo(item)
        "consumable":
            return _add_to_backpack(item)
        "attachment":
            return _add_to_backpack(item)
    return false

func _pickup_weapon(weapon: Dictionary) -> bool:
    for i in MAX_WEAPONS:
        if weapons[i].is_empty():
            weapons[i] = weapon
            weapon_equipped.emit(weapon, i)
            return true

    var old_weapon = weapons[current_weapon_slot]
    weapons[current_weapon_slot] = weapon
    weapon_equipped.emit(weapon, current_weapon_slot)
    drop_item(old_weapon)
    return true

func _pickup_armor(new_armor: Dictionary) -> bool:
    if armor.is_empty() or new_armor.level > armor.level:
        var old_armor = armor
        armor = new_armor
        armor_changed.emit("armor", armor)
        if not old_armor.is_empty():
            drop_item(old_armor)
        return true
    return false

func _pickup_helmet(new_helmet: Dictionary) -> bool:
    if helmet.is_empty() or new_helmet.level > helmet.level:
        var old_helmet = helmet
        helmet = new_helmet
        armor_changed.emit("helmet", helmet)
        if not old_helmet.is_empty():
            drop_item(old_helmet)
        return true
    return false

func _pickup_backpack(new_backpack: Dictionary) -> bool:
    if backpack_item.is_empty() or new_backpack.level > backpack_item.level:
        backpack_item = new_backpack
        backpack_capacity = 10 + (new_backpack.level * 5)
        armor_changed.emit("backpack", backpack_item)
        return true
    return false

func _pickup_ammo(ammo_item: Dictionary) -> bool:
    var ammo_type = ammo_item.ammo_type
    ammo[ammo_type] += ammo_item.amount
    return true

func _add_to_backpack(item: Dictionary) -> bool:
    var used_slots = _count_used_slots()
    if used_slots >= backpack_capacity:
        inventory_full.emit()
        return false

    if item.stackable:
        for i in backpack.size():
            if backpack[i].get("id") == item.id:
                backpack[i].quantity += item.get("quantity", 1)
                item_added.emit(backpack[i], i)
                return true

    for i in backpack.size():
        if backpack[i].is_empty():
            backpack[i] = item.duplicate()
            item_added.emit(item, i)
            return true

    inventory_full.emit()
    return false

func _count_used_slots() -> int:
    var count = 0
    for slot in backpack:
        if not slot.is_empty():
            count += 1
    return count

func drop_item(item: Dictionary) -> void:
    var drop_spawner = get_tree().get_first_node_in_group("drop_spawner")
    if drop_spawner:
        drop_spawner.spawn_drop(item, get_parent().global_position)

func switch_weapon(slot: int) -> void:
    if slot >= 0 and slot < MAX_WEAPONS and not weapons[slot].is_empty():
        current_weapon_slot = slot
        weapon_equipped.emit(weapons[slot], slot)

func get_current_weapon() -> Dictionary:
    return weapons[current_weapon_slot]

func consume_ammo(ammo_type: String, amount: int) -> bool:
    if ammo[ammo_type] >= amount:
        ammo[ammo_type] -= amount
        return true
    return false

func get_damage_reduction() -> float:
    var reduction = 0.0
    if not armor.is_empty():
        reduction += armor.damage_reduction
    if not helmet.is_empty():
        reduction += helmet.damage_reduction * 0.5
    return reduction
```

---

## Testing Checklist

### Inventory System
- [ ] Inventory limits are respected
- [ ] Duplicate stacking works correctly
- [ ] Weapon switching works
- [ ] Armor/helmet auto-upgrade works
- [ ] Backpack capacity increases with upgrades
- [ ] Ammo tracking is accurate
- [ ] Drop spawning on swap works

---

*This metagame document covers inventory and UI systems for battle royale games in Godot 4.6 / 4.7.*
