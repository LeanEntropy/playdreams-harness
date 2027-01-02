# Time Management Metagame Design (Godot 4.6 / 4.7)

> **Related:** See [casual__simulation__time-management.md](casual__simulation__time-management.md) for core gameplay systems, architecture, and scene tree.

## Overview

Metagame systems for time management games: scoring, combos, upgrades, and progression.

---

## Score Manager

```gdscript
extends Node

signal score_changed(new_score: int)
signal combo_changed(combo: int, multiplier: float)
signal perfect_order()

var current_score: int = 0
var combo_count: int = 0
var combo_timer: float = 0.0
var orders_completed: int = 0
var perfect_orders: int = 0

const COMBO_WINDOW = 10.0  # Seconds to maintain combo
const COMBO_MULTIPLIERS = [1.0, 1.25, 1.5, 1.75, 2.0]

func _process(delta: float) -> void:
    if combo_count > 0:
        combo_timer -= delta
        if combo_timer <= 0:
            _reset_combo()

func add_order_score(base_score: int, was_perfect: bool) -> int:
    orders_completed += 1

    # Apply combo
    combo_count += 1
    combo_timer = COMBO_WINDOW

    var multiplier = _get_combo_multiplier()
    var final_score = int(base_score * multiplier)

    if was_perfect:
        perfect_orders += 1
        final_score = int(final_score * 1.5)
        perfect_order.emit()

    current_score += final_score
    score_changed.emit(current_score)
    combo_changed.emit(combo_count, multiplier)

    return final_score

func _get_combo_multiplier() -> float:
    var index = mini(combo_count - 1, COMBO_MULTIPLIERS.size() - 1)
    return COMBO_MULTIPLIERS[index]

func _reset_combo() -> void:
    combo_count = 0
    combo_changed.emit(0, 1.0)

func penalize(amount: int) -> void:
    current_score = maxi(0, current_score - amount)
    _reset_combo()
    score_changed.emit(current_score)

func get_star_rating(thresholds: Array[int]) -> int:
    for i in range(thresholds.size() - 1, -1, -1):
        if current_score >= thresholds[i]:
            return i + 1
    return 0

func reset() -> void:
    current_score = 0
    combo_count = 0
    combo_timer = 0.0
    orders_completed = 0
    perfect_orders = 0
```

---

## Upgrade Manager

```gdscript
extends Node

signal upgrade_purchased(upgrade: UpgradeData)
signal currency_changed(amount: int)

var currency: int = 0
var purchased_upgrades: Dictionary = {}  # upgrade_id -> level

func add_currency(amount: int) -> void:
    currency += amount
    currency_changed.emit(currency)

func can_afford(upgrade: UpgradeData) -> bool:
    var current_level = purchased_upgrades.get(upgrade.id, 0)
    if current_level >= upgrade.max_level:
        return false

    var cost = upgrade.get_cost(current_level + 1)
    return currency >= cost

func purchase_upgrade(upgrade: UpgradeData) -> bool:
    if not can_afford(upgrade):
        return false

    var current_level = purchased_upgrades.get(upgrade.id, 0)
    var cost = upgrade.get_cost(current_level + 1)

    currency -= cost
    purchased_upgrades[upgrade.id] = current_level + 1

    _apply_upgrade(upgrade, current_level + 1)

    currency_changed.emit(currency)
    upgrade_purchased.emit(upgrade)

    return true

func _apply_upgrade(upgrade: UpgradeData, level: int) -> void:
    match upgrade.effect_type:
        "station_speed":
            var station = get_node(upgrade.target_path)
            if station:
                station.station_data.speed_modifier *= upgrade.effect_values[level - 1]

        "station_capacity":
            var station = get_node(upgrade.target_path)
            if station:
                station.station_data.capacity += int(upgrade.effect_values[level - 1])

        "patience_boost":
            GameManager.global_patience_modifier *= upgrade.effect_values[level - 1]

        "tip_boost":
            GameManager.global_tip_modifier *= upgrade.effect_values[level - 1]

func get_upgrade_level(upgrade_id: String) -> int:
    return purchased_upgrades.get(upgrade_id, 0)

func reset_upgrades() -> void:
    purchased_upgrades.clear()
```

---

## Data Formats

### Upgrade Definition

```json
{
    "id": "grill_speed_1",
    "display_name": "Better Grill",
    "description": "Cook faster",
    "effect_type": "station_speed",
    "target_path": "/root/Level/Stations/Grill",
    "max_level": 3,
    "costs": [100, 300, 700],
    "effect_values": [1.1, 1.2, 1.3]
}
```

---

## Testing Checklist

- [ ] Score calculates with combos
- [ ] Stars award at thresholds
- [ ] Upgrades apply effects
- [ ] Save/load preserves progress

---

*This metagame document covers scoring and upgrade progression for time management games in Godot 4.6 / 4.7.*
