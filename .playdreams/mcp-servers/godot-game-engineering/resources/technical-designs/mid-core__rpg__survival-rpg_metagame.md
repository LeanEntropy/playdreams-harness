# Survival RPG Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__rpg__survival-rpg.md](mid-core__rpg__survival-rpg.md) for core gameplay systems (survival stats, gathering, crafting, building, day/night, threats, weather).

## Overview

Metagame systems for survival RPGs: inventory management, equipment, UI, and weight-based item management.

---

## Systems

### 1. Inventory System

```gdscript
extends Node

signal item_added(item: ItemData, amount: int, slot: int)
signal item_removed(item: ItemData, amount: int, slot: int)
signal item_used(item: ItemData)
signal inventory_full()
signal weight_changed(current: float, maximum: float)

const MAX_SLOTS = 30
const MAX_STACK_SIZE = 99

var slots: Array[InventorySlot] = []
var equipment: Dictionary = {}  # slot_name -> ItemData

@export var max_weight: float = 100.0
var current_weight: float = 0.0

func _ready() -> void:
    slots.resize(MAX_SLOTS)
    for i in range(MAX_SLOTS):
        slots[i] = InventorySlot.new()

    # Initialize equipment slots
    equipment = {
        "head": null,
        "chest": null,
        "legs": null,
        "feet": null,
        "hands": null,
        "back": null,
        "main_hand": null,
        "off_hand": null
    }

func add_item(item_id: String, amount: int = 1) -> int:
    var item_data = ItemDatabase.get_item(item_id)
    if not item_data:
        return amount

    # Check weight
    var item_weight = item_data.weight * amount
    if current_weight + item_weight > max_weight:
        inventory_full.emit()
        return amount

    var remaining = amount

    # Try to stack with existing items
    if item_data.is_stackable:
        for i in range(MAX_SLOTS):
            if slots[i].item_id == item_id and slots[i].amount < MAX_STACK_SIZE:
                var can_add = min(remaining, MAX_STACK_SIZE - slots[i].amount)
                slots[i].amount += can_add
                remaining -= can_add
                item_added.emit(item_data, can_add, i)

                if remaining <= 0:
                    break

    # Find empty slots for remaining items
    while remaining > 0:
        var empty_slot = _find_empty_slot()
        if empty_slot == -1:
            inventory_full.emit()
            break

        var stack_amount = min(remaining, MAX_STACK_SIZE if item_data.is_stackable else 1)
        slots[empty_slot].item_id = item_id
        slots[empty_slot].amount = stack_amount
        remaining -= stack_amount
        item_added.emit(item_data, stack_amount, empty_slot)

    _update_weight()
    return remaining  # Return items that couldn't fit

func remove_item(item_id: String, amount: int = 1) -> int:
    var remaining = amount

    for i in range(MAX_SLOTS - 1, -1, -1):  # Remove from end first
        if slots[i].item_id == item_id:
            var can_remove = min(remaining, slots[i].amount)
            slots[i].amount -= can_remove
            remaining -= can_remove

            var item_data = ItemDatabase.get_item(item_id)
            item_removed.emit(item_data, can_remove, i)

            if slots[i].amount <= 0:
                slots[i].clear()

            if remaining <= 0:
                break

    _update_weight()
    return remaining  # Return items that couldn't be removed

func has_item(item_id: String, amount: int = 1) -> bool:
    return get_item_count(item_id) >= amount

func get_item_count(item_id: String) -> int:
    var count = 0
    for slot in slots:
        if slot.item_id == item_id:
            count += slot.amount
    return count

func use_item(slot_index: int) -> bool:
    if slot_index < 0 or slot_index >= MAX_SLOTS:
        return false

    var slot = slots[slot_index]
    if slot.is_empty():
        return false

    var item_data = ItemDatabase.get_item(slot.item_id)
    if not item_data or not item_data.is_usable:
        return false

    # Apply item effects
    var player = get_tree().get_first_node_in_group("player")
    if player:
        item_data.use(player)

    # Consume item
    slot.amount -= 1
    if slot.amount <= 0:
        slot.clear()

    item_used.emit(item_data)
    _update_weight()
    return true

func equip_item(slot_index: int) -> bool:
    if slot_index < 0 or slot_index >= MAX_SLOTS:
        return false

    var slot = slots[slot_index]
    if slot.is_empty():
        return false

    var item_data = ItemDatabase.get_item(slot.item_id)
    if not item_data or item_data.equipment_slot.is_empty():
        return false

    var equip_slot = item_data.equipment_slot

    # Swap with currently equipped item
    var current_equipped = equipment[equip_slot]
    equipment[equip_slot] = item_data

    # Remove from inventory
    slot.clear()

    # Add old item to inventory if exists
    if current_equipped:
        add_item(current_equipped.id, 1)

    _apply_equipment_stats()
    _update_weight()
    return true

func unequip_item(equip_slot: String) -> bool:
    if equip_slot not in equipment or equipment[equip_slot] == null:
        return false

    var item = equipment[equip_slot]
    var added = add_item(item.id, 1)

    if added > 0:
        return false  # Inventory full

    equipment[equip_slot] = null
    _apply_equipment_stats()
    return true

func get_equipped_tool() -> ItemData:
    return equipment.get("main_hand")

func _find_empty_slot() -> int:
    for i in range(MAX_SLOTS):
        if slots[i].is_empty():
            return i
    return -1

func _update_weight() -> void:
    current_weight = 0.0

    for slot in slots:
        if not slot.is_empty():
            var item_data = ItemDatabase.get_item(slot.item_id)
            if item_data:
                current_weight += item_data.weight * slot.amount

    for item in equipment.values():
        if item:
            current_weight += item.weight

    weight_changed.emit(current_weight, max_weight)

func _apply_equipment_stats() -> void:
    var player = get_tree().get_first_node_in_group("player")
    if not player:
        return

    # Reset bonuses
    player.stats.reset_equipment_bonuses()

    # Apply all equipped item stats
    for item in equipment.values():
        if item:
            for stat_name in item.stat_bonuses:
                player.stats.add_equipment_bonus(stat_name, item.stat_bonuses[stat_name])
```

---

## Scene Structure (UI Layer)

```
UI (CanvasLayer)
├── SurvivalHUD
│   ├── HealthBar
│   ├── HungerBar
│   ├── ThirstBar
│   ├── StaminaBar
│   ├── TemperatureIndicator
│   ├── TimeDisplay
│   └── Hotbar
├── InventoryUI
├── CraftingUI
├── BuildingUI
└── MapUI
```

---

## Testing Checklist

- [ ] Inventory weight limits work
- [ ] Equipment stat bonuses apply
- [ ] Item stacking respects MAX_STACK_SIZE
- [ ] Equip/unequip swaps items correctly
- [ ] Weight updates on add/remove/equip
- [ ] Inventory full signal fires at weight cap
- [ ] UI displays correct slot contents

---

*This document provides metagame implementation patterns for survival RPGs in Godot 4.6 / 4.7.*
