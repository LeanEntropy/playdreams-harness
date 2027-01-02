# Tactical Battler Metagame Technical Design Document

> **Related:** See [mid-core__strategy__tactical-battler.md](mid-core__strategy__tactical-battler.md) for core gameplay systems, architecture, and scene tree.

## Godot 4.6 / 4.7 Implementation Specification

This document covers shop, economy, and progression systems for tactical auto-battler games.

---

## Table of Contents

1. [Shop Manager](#1-shop-manager)
2. [Gold Manager](#2-gold-manager)
3. [Data Formats](#3-data-formats)
4. [Testing Checklist](#4-testing-checklist)

---

## 1. Shop Manager

```gdscript
# scripts/economy/shop_manager.gd
class_name ShopManager
extends Node

signal shop_refreshed(units: Array)
signal unit_purchased(unit_data: Dictionary)
signal unit_sold(unit_data: Dictionary, gold: int)

const REFRESH_COST: int = 2
const SHOP_SIZE: int = 5

@export var unit_pool: UnitPool

var current_shop: Array[Dictionary] = []
var is_locked: bool = false
var player_level: int = 1

var roll_odds: Dictionary = {}

func _ready() -> void:
    _load_roll_odds()

func _load_roll_odds() -> void:
    var file = FileAccess.open("res://data/shop_odds.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        json.parse(file.get_as_text())
        roll_odds = json.data

func refresh_shop(gold_manager: GoldManager, force: bool = false) -> bool:
    if is_locked and not force:
        return false

    if not force and not gold_manager.spend(REFRESH_COST):
        return false

    current_shop.clear()

    for i in SHOP_SIZE:
        var unit = _roll_unit()
        current_shop.append(unit)

    shop_refreshed.emit(current_shop)
    return true

func _roll_unit() -> Dictionary:
    var tier = _roll_tier()
    return unit_pool.get_random_unit(tier)

func _roll_tier() -> int:
    var level_odds = roll_odds.get(str(player_level), roll_odds["1"])
    var roll = randf()
    var cumulative = 0.0

    for tier in range(1, 6):
        cumulative += level_odds.get(str(tier), 0) / 100.0
        if roll < cumulative:
            return tier

    return 1

func purchase_unit(index: int, gold_manager: GoldManager) -> Dictionary:
    if index < 0 or index >= current_shop.size():
        return {}

    var unit_data = current_shop[index]
    if unit_data.is_empty():
        return {}

    if not gold_manager.spend(unit_data.cost):
        return {}

    unit_pool.remove_from_pool(unit_data.id)
    current_shop[index] = {}
    unit_purchased.emit(unit_data)
    return unit_data

func sell_unit(unit: UnitController, gold_manager: GoldManager) -> void:
    var sell_value = unit.cost * unit.star_level

    if unit.star_level == 3:
        sell_value = unit.cost * 9

    gold_manager.add_gold(sell_value)

    var copies = 1
    if unit.star_level == 2:
        copies = 3
    elif unit.star_level == 3:
        copies = 9

    for i in copies:
        unit_pool.return_to_pool(unit.unit_id)

    unit_sold.emit({"id": unit.unit_id, "star": unit.star_level}, sell_value)

func lock_shop() -> void:
    is_locked = true

func unlock_shop() -> void:
    is_locked = false

func set_player_level(level: int) -> void:
    player_level = level

func get_shop_contents() -> Array[Dictionary]:
    return current_shop
```

---

## 2. Gold Manager

```gdscript
# scripts/economy/gold_manager.gd
class_name GoldManager
extends Node

signal gold_changed(amount: int)
signal interest_gained(amount: int)

const BASE_INCOME: int = 5
const MAX_INTEREST: int = 5
const INTEREST_THRESHOLD: int = 10

var current_gold: int = 0
var win_streak: int = 0
var lose_streak: int = 0

func _ready() -> void:
    current_gold = 0

func add_gold(amount: int) -> void:
    current_gold += amount
    gold_changed.emit(current_gold)

func spend(amount: int) -> bool:
    if current_gold < amount:
        return false

    current_gold -= amount
    gold_changed.emit(current_gold)
    return true

func can_afford(amount: int) -> bool:
    return current_gold >= amount

func process_income(won_round: bool) -> int:
    var income = BASE_INCOME

    var interest = min(current_gold / INTEREST_THRESHOLD, MAX_INTEREST)
    income += interest
    interest_gained.emit(interest)

    if won_round:
        lose_streak = 0
        win_streak += 1
    else:
        win_streak = 0
        lose_streak += 1

    income += _get_streak_bonus()

    add_gold(income)
    return income

func _get_streak_bonus() -> int:
    var streak = max(win_streak, lose_streak)

    if streak >= 5:
        return 3
    elif streak >= 3:
        return 2
    elif streak >= 2:
        return 1
    return 0

func get_gold() -> int:
    return current_gold

func get_interest_preview() -> int:
    return min(current_gold / INTEREST_THRESHOLD, MAX_INTEREST)

func get_streak_bonus_preview() -> int:
    return _get_streak_bonus()

func reset() -> void:
    current_gold = 0
    win_streak = 0
    lose_streak = 0
    gold_changed.emit(current_gold)
```

---

## 3. Data Formats

### Shop Odds (shop_odds.json)

```json
{
  "1": {"1": 100, "2": 0, "3": 0, "4": 0, "5": 0},
  "2": {"1": 100, "2": 0, "3": 0, "4": 0, "5": 0},
  "3": {"1": 75, "2": 25, "3": 0, "4": 0, "5": 0},
  "4": {"1": 55, "2": 30, "3": 15, "4": 0, "5": 0},
  "5": {"1": 45, "2": 33, "3": 20, "4": 2, "5": 0},
  "6": {"1": 35, "2": 35, "3": 25, "4": 5, "5": 0},
  "7": {"1": 22, "2": 35, "3": 30, "4": 12, "5": 1},
  "8": {"1": 15, "2": 25, "3": 35, "4": 20, "5": 5},
  "9": {"1": 10, "2": 15, "3": 30, "4": 30, "5": 15}
}
```

---

## 4. Testing Checklist

### Shop
- [ ] Refresh costs gold
- [ ] Purchase works correctly
- [ ] Sell returns proper gold
- [ ] Lock/unlock functions

### Economy
- [ ] Income calculates correctly
- [ ] Interest applies
- [ ] Streak bonuses work
- [ ] XP and leveling function

---

*This metagame document covers shop, gold management, and economy systems for tactical battler games. See [mid-core__strategy__tactical-battler.md](mid-core__strategy__tactical-battler.md) for core gameplay mechanics.*
