# Idle/Incremental Game - Technical Design (Metagame Systems)

> **Related:** See [casual__simulation__idler.md](casual__simulation__idler.md) for big number math, currency, generator, and production systems.

## Overview

Metagame systems for idle and incremental games in Godot 4.6 / 4.7. Covers upgrades, prestige, offline progress, and achievements.

---

## Core Systems

### 1. Upgrade System

```gdscript
extends Resource
class_name UpgradeData

@export var id: String
@export var display_name: String
@export var description: String
@export var cost: float
@export var currency: String = "gold"
@export var effect_type: EffectType
@export var effect_target: String  # generator_id or "global"
@export var effect_value: float
@export var max_purchases: int = 1
@export var cost_scaling: float = 1.0  # For repeatable upgrades
@export var unlock_requirement: String = ""  # Achievement or currency

enum EffectType {
    MULTIPLY_PRODUCTION,
    MULTIPLY_GLOBAL,
    REDUCE_COST,
    ADD_PRODUCTION,
    UNLOCK_FEATURE
}

var purchases: int = 0

func is_purchased() -> bool:
    return purchases >= max_purchases

func get_current_cost() -> BigNumber:
    return BigNumber.new(cost * pow(cost_scaling, purchases))

func can_purchase() -> bool:
    return purchases < max_purchases
```

### 2. Upgrade Manager

```gdscript
extends Node

signal upgrade_purchased(upgrade: UpgradeData)
signal upgrade_unlocked(upgrade: UpgradeData)

var upgrades: Array[UpgradeData] = []
var unlocked_upgrades: Array[UpgradeData] = []

func _ready() -> void:
    _load_upgrades()

func _load_upgrades() -> void:
    var dir = DirAccess.open("res://resources/upgrades/")
    if dir:
        dir.list_dir_begin()
        var file_name = dir.get_next()
        while file_name != "":
            if file_name.ends_with(".tres"):
                var upgrade = load("res://resources/upgrades/" + file_name)
                upgrades.append(upgrade)
            file_name = dir.get_next()

func purchase_upgrade(upgrade_id: String) -> bool:
    var upgrade = get_upgrade(upgrade_id)
    if not upgrade or not upgrade.can_purchase():
        return false

    var cost = upgrade.get_current_cost()
    if not CurrencyManager.spend_amount(upgrade.currency, cost):
        return false

    upgrade.purchases += 1
    _apply_upgrade_effect(upgrade)
    upgrade_purchased.emit(upgrade)

    return true

func _apply_upgrade_effect(upgrade: UpgradeData) -> void:
    match upgrade.effect_type:
        UpgradeData.EffectType.MULTIPLY_PRODUCTION:
            ProductionManager.apply_multiplier(upgrade.effect_target, upgrade.effect_value)

        UpgradeData.EffectType.MULTIPLY_GLOBAL:
            var current = ProductionManager.global_multiplier
            ProductionManager.set_global_multiplier(current * upgrade.effect_value)

        UpgradeData.EffectType.REDUCE_COST:
            var gen = ProductionManager.get_generator(upgrade.effect_target)
            if gen:
                gen.cost_multiplier *= upgrade.effect_value

        UpgradeData.EffectType.ADD_PRODUCTION:
            var gen = ProductionManager.get_generator(upgrade.effect_target)
            if gen:
                gen.base_production += upgrade.effect_value

func get_upgrade(upgrade_id: String) -> UpgradeData:
    for upgrade in upgrades:
        if upgrade.id == upgrade_id:
            return upgrade
    return null

func get_available_upgrades() -> Array[UpgradeData]:
    var available: Array[UpgradeData] = []
    for upgrade in upgrades:
        if upgrade.can_purchase() and _check_unlock(upgrade):
            available.append(upgrade)
    return available

func _check_unlock(upgrade: UpgradeData) -> bool:
    if upgrade.unlock_requirement.is_empty():
        return true

    # Check achievement or currency requirement
    if upgrade.unlock_requirement.begins_with("achievement:"):
        var ach_id = upgrade.unlock_requirement.substr(12)
        return AchievementManager.is_unlocked(ach_id)

    if upgrade.unlock_requirement.begins_with("currency:"):
        var parts = upgrade.unlock_requirement.substr(9).split(":")
        var currency_id = parts[0]
        var amount = float(parts[1])
        return CurrencyManager.get_lifetime(currency_id).gte(BigNumber.new(amount))

    return true

func reset_upgrades() -> void:
    for upgrade in upgrades:
        upgrade.purchases = 0
```

### 3. Prestige System

```gdscript
extends Node

signal prestige_available(points: BigNumber)
signal prestige_completed(points_gained: BigNumber)
signal prestige_upgrade_purchased(upgrade: PrestigeUpgrade)

var prestige_points: BigNumber = BigNumber.new(0)
var pending_prestige_points: BigNumber = BigNumber.new(0)
var total_prestiges: int = 0

var prestige_upgrades: Array[PrestigeUpgrade] = []

const PRESTIGE_REQUIREMENT = 1e10
const PRESTIGE_EXPONENT = 0.5

func _process(_delta: float) -> void:
    _calculate_pending_prestige()

func _calculate_pending_prestige() -> void:
    var lifetime = CurrencyManager.get_lifetime("gold")

    if lifetime.to_float() < PRESTIGE_REQUIREMENT:
        pending_prestige_points = BigNumber.new(0)
        return

    # Formula: floor(lifetime^0.5 / 1e5)
    var points = lifetime.power(PRESTIGE_EXPONENT).divide(BigNumber.new(1e5))
    pending_prestige_points = BigNumber.new(floor(points.to_float()))

    prestige_available.emit(pending_prestige_points)

func can_prestige() -> bool:
    return pending_prestige_points.to_float() >= 1

func perform_prestige() -> void:
    if not can_prestige():
        return

    var gained = pending_prestige_points.clone()
    prestige_points = prestige_points.add(gained)
    total_prestiges += 1

    # Reset game state
    _reset_for_prestige()

    # Apply prestige bonuses
    _apply_prestige_bonuses()

    prestige_completed.emit(gained)

func _reset_for_prestige() -> void:
    CurrencyManager.reset_currency("gold")
    CurrencyManager.lifetime_earned["gold"] = BigNumber.new(0)
    ProductionManager.reset_generators()
    UpgradeManager.reset_upgrades()

func _apply_prestige_bonuses() -> void:
    # Base prestige bonus
    var bonus = 1.0 + prestige_points.to_float() * 0.1
    ProductionManager.set_prestige_multiplier(bonus)

    # Apply prestige upgrades
    for upgrade in prestige_upgrades:
        if upgrade.purchased:
            _apply_prestige_upgrade(upgrade)

func purchase_prestige_upgrade(upgrade_id: String) -> bool:
    var upgrade = _get_prestige_upgrade(upgrade_id)
    if not upgrade or upgrade.purchased:
        return false

    if not prestige_points.gte(BigNumber.new(upgrade.cost)):
        return false

    prestige_points = prestige_points.subtract(BigNumber.new(upgrade.cost))
    upgrade.purchased = true

    _apply_prestige_upgrade(upgrade)
    prestige_upgrade_purchased.emit(upgrade)

    return true

func _apply_prestige_upgrade(upgrade: PrestigeUpgrade) -> void:
    match upgrade.effect_type:
        "production_mult":
            var current = ProductionManager.prestige_multiplier
            ProductionManager.set_prestige_multiplier(current * upgrade.effect_value)
        "start_currency":
            CurrencyManager.add_amount("gold", BigNumber.new(upgrade.effect_value))
        "unlock_generator":
            pass  # Handle unlock

func _get_prestige_upgrade(upgrade_id: String) -> PrestigeUpgrade:
    for upgrade in prestige_upgrades:
        if upgrade.id == upgrade_id:
            return upgrade
    return null

func get_prestige_multiplier_preview() -> float:
    var future_points = prestige_points.add(pending_prestige_points)
    return 1.0 + future_points.to_float() * 0.1
```

### 4. Offline Progress

```gdscript
extends Node

signal offline_earnings_calculated(earnings: BigNumber, time_away: float)

const MAX_OFFLINE_HOURS = 24.0
const OFFLINE_EFFICIENCY = 0.5

var last_save_time: float = 0.0

func _ready() -> void:
    last_save_time = Time.get_unix_time_from_system()

func calculate_offline_earnings() -> Dictionary:
    var current_time = Time.get_unix_time_from_system()
    var time_away = current_time - last_save_time

    # Cap offline time
    var max_offline_seconds = MAX_OFFLINE_HOURS * 3600.0
    time_away = min(time_away, max_offline_seconds)

    if time_away < 60:  # Less than 1 minute, ignore
        return {"earnings": BigNumber.new(0), "time": 0}

    # Calculate earnings
    var production = ProductionManager.production_per_second
    var earnings = production.multiply_scalar(time_away * OFFLINE_EFFICIENCY)

    return {
        "earnings": earnings,
        "time": time_away
    }

func apply_offline_earnings(earnings: BigNumber) -> void:
    CurrencyManager.add_amount("gold", earnings)
    last_save_time = Time.get_unix_time_from_system()

func apply_with_multiplier(earnings: BigNumber, multiplier: float) -> void:
    var boosted = earnings.multiply_scalar(multiplier)
    apply_offline_earnings(boosted)

func update_save_time() -> void:
    last_save_time = Time.get_unix_time_from_system()

func get_offline_rate() -> float:
    return OFFLINE_EFFICIENCY

func set_offline_efficiency(efficiency: float) -> void:
    # For premium users
    pass
```

### 5. Achievement System

```gdscript
extends Node

signal achievement_unlocked(achievement: Achievement)
signal achievement_progress(achievement: Achievement, progress: float)

var achievements: Array[Achievement] = []
var unlocked_achievements: Dictionary = {}  # id -> unlock_time

func _ready() -> void:
    _load_achievements()
    CurrencyManager.currency_changed.connect(_on_currency_changed)
    ProductionManager.production_updated.connect(_on_production_updated)

func _load_achievements() -> void:
    # Load from resources
    pass

func _on_currency_changed(currency_id: String, value: BigNumber) -> void:
    _check_currency_achievements(currency_id, value)

func _on_production_updated(per_second: BigNumber) -> void:
    _check_production_achievements(per_second)

func _check_currency_achievements(currency_id: String, value: BigNumber) -> void:
    for ach in achievements:
        if ach.type == "currency" and ach.target == currency_id:
            if not is_unlocked(ach.id) and value.gte(BigNumber.new(ach.threshold)):
                _unlock_achievement(ach)

func _check_production_achievements(production: BigNumber) -> void:
    for ach in achievements:
        if ach.type == "production":
            if not is_unlocked(ach.id) and production.gte(BigNumber.new(ach.threshold)):
                _unlock_achievement(ach)

func _unlock_achievement(achievement: Achievement) -> void:
    unlocked_achievements[achievement.id] = Time.get_unix_time_from_system()

    # Apply reward
    if achievement.reward_type == "multiplier":
        ProductionManager.set_global_multiplier(
            ProductionManager.global_multiplier * achievement.reward_value
        )

    achievement_unlocked.emit(achievement)

func is_unlocked(ach_id: String) -> bool:
    return unlocked_achievements.has(ach_id)

func get_progress(ach_id: String) -> float:
    for ach in achievements:
        if ach.id == ach_id:
            match ach.type:
                "currency":
                    var current = CurrencyManager.get_lifetime(ach.target).to_float()
                    return min(current / ach.threshold, 1.0)
                "production":
                    var current = ProductionManager.production_per_second.to_float()
                    return min(current / ach.threshold, 1.0)
    return 0.0
```

---

## Scene Structure

```
IdleGame (metagame layer)
├── UI (CanvasLayer)
│   ├── TopBar
│   │   ├── CurrencyDisplay
│   │   └── ProductionDisplay
│   ├── GeneratorPanel
│   │   └── GeneratorList
│   ├── UpgradePanel
│   ├── PrestigePanel
│   └── AchievementPanel
└── Systems
    ├── UpgradeManager
    ├── PrestigeSystem
    ├── OfflineProgress
    └── AchievementManager
```

---

## Data Formats

### Upgrade Definition

```json
{
    "id": "cursor_double",
    "display_name": "Reinforced Clicking",
    "description": "Cursors are twice as efficient",
    "cost": 100,
    "effect_type": "MULTIPLY_PRODUCTION",
    "effect_target": "cursor",
    "effect_value": 2.0,
    "unlock_requirement": "currency:gold:100"
}
```

---

## Signal Flow Diagram

```
UpgradeManager
├── upgrade_purchased
└── upgrade_unlocked

PrestigeSystem
├── prestige_available
├── prestige_completed
└── prestige_upgrade_purchased

OfflineProgress
└── offline_earnings_calculated

AchievementManager
├── achievement_unlocked
└── achievement_progress
```

---

## Testing Checklist

### Upgrades
- [ ] Upgrades apply correctly
- [ ] Repeatable upgrades cost-scale properly
- [ ] Unlock requirements checked correctly
- [ ] Upgrade reset works on prestige

### Prestige
- [ ] Prestige calculates and resets properly
- [ ] Prestige points accumulate across resets
- [ ] Prestige upgrades persist across resets
- [ ] Prestige multiplier preview is accurate

### Offline Progress
- [ ] Offline earnings calculate correctly
- [ ] Max offline hours cap enforced
- [ ] Offline efficiency multiplier applies
- [ ] Ad-boost multiplier works

### Achievements
- [ ] Achievements unlock correctly
- [ ] Achievement rewards apply
- [ ] Progress tracking is accurate

### Persistence
- [ ] Save/load preserves all state
- [ ] UI updates in real-time

---

## Common Pitfalls

1. **Prestige Reset Scope**: Ensure prestige resets only the correct systems (not prestige points themselves)
2. **Offline Time Manipulation**: Use server time or validate system clock changes
3. **Achievement Check Performance**: Don't check all achievements every frame; use signal-driven checks

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides implementation patterns for idle game metagame systems in Godot 4.6 / 4.7.*
