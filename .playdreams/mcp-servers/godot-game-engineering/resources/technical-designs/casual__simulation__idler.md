# Idle/Incremental Game - Technical Design (Gameplay Systems)

> **Related:** See [casual__simulation__idler_metagame.md](casual__simulation__idler_metagame.md) for upgrade, prestige, offline progress, and achievement systems.

## Overview

Technical specification for implementing idle and incremental game core gameplay systems (production loop) in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
idle_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── BigNumber.gd
│   │   ├── SaveManager.gd
│   │   └── TimeManager.gd
│   ├── core/
│   │   ├── Generator.gd
│   │   ├── Upgrade.gd
│   │   ├── PrestigeSystem.gd
│   │   └── Currency.gd
│   ├── systems/
│   │   ├── ProductionManager.gd
│   │   ├── UpgradeManager.gd
│   │   └── AchievementManager.gd
│   └── ui/
│       ├── CurrencyDisplay.gd
│       ├── GeneratorPanel.gd
│       └── PrestigeUI.gd
├── scenes/
│   ├── main/
│   └── ui/
└── resources/
    ├── generators/
    └── upgrades/
```

---

## Core Systems

### 1. Big Number Class

```gdscript
extends RefCounted
class_name BigNumber

# Store as mantissa x 10^exponent
var mantissa: float = 0.0
var exponent: int = 0

const MAX_MANTISSA = 10.0
const MIN_MANTISSA = 1.0

func _init(value: float = 0.0) -> void:
    set_value(value)

func set_value(value: float) -> void:
    if value == 0:
        mantissa = 0.0
        exponent = 0
        return

    exponent = int(floor(log(abs(value)) / log(10.0)))
    mantissa = value / pow(10.0, exponent)
    _normalize()

func _normalize() -> void:
    if mantissa == 0:
        exponent = 0
        return

    while abs(mantissa) >= MAX_MANTISSA:
        mantissa /= 10.0
        exponent += 1

    while abs(mantissa) < MIN_MANTISSA and exponent > 0:
        mantissa *= 10.0
        exponent -= 1

func add(other: BigNumber) -> BigNumber:
    var result = BigNumber.new()

    if exponent > other.exponent + 15:
        result.mantissa = mantissa
        result.exponent = exponent
    elif other.exponent > exponent + 15:
        result.mantissa = other.mantissa
        result.exponent = other.exponent
    else:
        var diff = exponent - other.exponent
        if diff >= 0:
            result.mantissa = mantissa + other.mantissa / pow(10.0, diff)
            result.exponent = exponent
        else:
            result.mantissa = mantissa / pow(10.0, -diff) + other.mantissa
            result.exponent = other.exponent

    result._normalize()
    return result

func subtract(other: BigNumber) -> BigNumber:
    var neg = other.clone()
    neg.mantissa *= -1
    return add(neg)

func multiply(other: BigNumber) -> BigNumber:
    var result = BigNumber.new()
    result.mantissa = mantissa * other.mantissa
    result.exponent = exponent + other.exponent
    result._normalize()
    return result

func multiply_scalar(scalar: float) -> BigNumber:
    var result = BigNumber.new()
    result.mantissa = mantissa * scalar
    result.exponent = exponent
    result._normalize()
    return result

func divide(other: BigNumber) -> BigNumber:
    if other.mantissa == 0:
        return BigNumber.new(INF)

    var result = BigNumber.new()
    result.mantissa = mantissa / other.mantissa
    result.exponent = exponent - other.exponent
    result._normalize()
    return result

func power(exp: float) -> BigNumber:
    var result = BigNumber.new()
    var log_value = log(mantissa) + exponent * log(10.0)
    var new_log = log_value * exp
    result.exponent = int(floor(new_log / log(10.0)))
    result.mantissa = exp(new_log - result.exponent * log(10.0))
    result._normalize()
    return result

func compare(other: BigNumber) -> int:
    if exponent != other.exponent:
        return 1 if exponent > other.exponent else -1
    if mantissa > other.mantissa:
        return 1
    elif mantissa < other.mantissa:
        return -1
    return 0

func gte(other: BigNumber) -> bool:
    return compare(other) >= 0

func lte(other: BigNumber) -> bool:
    return compare(other) <= 0

func clone() -> BigNumber:
    var copy = BigNumber.new()
    copy.mantissa = mantissa
    copy.exponent = exponent
    return copy

func to_float() -> float:
    return mantissa * pow(10.0, exponent)

func to_string_short() -> String:
    if exponent < 3:
        return "%d" % int(to_float())
    elif exponent < 6:
        return "%.2fK" % (to_float() / 1e3)
    elif exponent < 9:
        return "%.2fM" % (to_float() / 1e6)
    elif exponent < 12:
        return "%.2fB" % (to_float() / 1e9)
    elif exponent < 15:
        return "%.2fT" % (to_float() / 1e12)
    else:
        return "%.2fe%d" % [mantissa, exponent]

func to_string_full() -> String:
    return "%.3fe%d" % [mantissa, exponent]
```

### 2. Currency Manager

```gdscript
extends Node

signal currency_changed(currency_id: String, new_value: BigNumber)
signal currency_earned(currency_id: String, amount: BigNumber)
signal currency_spent(currency_id: String, amount: BigNumber)

var currencies: Dictionary = {}  # currency_id -> BigNumber
var lifetime_earned: Dictionary = {}

func _ready() -> void:
    # Initialize default currencies
    add_currency("gold")
    add_currency("prestige_points")
    add_currency("gems")

func add_currency(currency_id: String) -> void:
    currencies[currency_id] = BigNumber.new(0)
    lifetime_earned[currency_id] = BigNumber.new(0)

func get_currency(currency_id: String) -> BigNumber:
    return currencies.get(currency_id, BigNumber.new(0))

func add_amount(currency_id: String, amount: BigNumber) -> void:
    if not currencies.has(currency_id):
        add_currency(currency_id)

    currencies[currency_id] = currencies[currency_id].add(amount)
    lifetime_earned[currency_id] = lifetime_earned[currency_id].add(amount)

    currency_changed.emit(currency_id, currencies[currency_id])
    currency_earned.emit(currency_id, amount)

func spend_amount(currency_id: String, amount: BigNumber) -> bool:
    if not can_afford(currency_id, amount):
        return false

    currencies[currency_id] = currencies[currency_id].subtract(amount)
    currency_changed.emit(currency_id, currencies[currency_id])
    currency_spent.emit(currency_id, amount)
    return true

func can_afford(currency_id: String, amount: BigNumber) -> bool:
    return currencies.get(currency_id, BigNumber.new(0)).gte(amount)

func reset_currency(currency_id: String) -> void:
    currencies[currency_id] = BigNumber.new(0)
    currency_changed.emit(currency_id, currencies[currency_id])

func get_lifetime(currency_id: String) -> BigNumber:
    return lifetime_earned.get(currency_id, BigNumber.new(0))
```

### 3. Generator System

```gdscript
extends Resource
class_name GeneratorData

@export var id: String
@export var display_name: String
@export var description: String
@export var base_cost: float = 10.0
@export var cost_multiplier: float = 1.15
@export var base_production: float = 1.0
@export var currency_produced: String = "gold"
@export var currency_cost: String = "gold"
@export var unlock_requirement: float = 0.0
@export var tier: int = 1

var quantity: int = 0
var multiplier: float = 1.0

func get_cost(amount: int = 1) -> BigNumber:
    if amount == 1:
        return BigNumber.new(base_cost * pow(cost_multiplier, quantity))

    # Sum of geometric series for bulk buy
    var total = base_cost * pow(cost_multiplier, quantity)
    total *= (pow(cost_multiplier, amount) - 1) / (cost_multiplier - 1)
    return BigNumber.new(total)

func get_production() -> BigNumber:
    return BigNumber.new(base_production * quantity * multiplier)

func get_max_affordable(currency: BigNumber) -> int:
    if currency.to_float() <= 0:
        return 0

    # Solve: currency >= base_cost * c^n * (c^amount - 1) / (c - 1)
    var current_cost = base_cost * pow(cost_multiplier, quantity)
    var affordable = 0

    # Binary search for max affordable
    var low = 0
    var high = 1000

    while low < high:
        var mid = (low + high + 1) / 2
        if get_cost(mid).lte(currency):
            low = mid
        else:
            high = mid - 1

    return low

func buy(amount: int = 1) -> void:
    quantity += amount
```

### 4. Production Manager

```gdscript
extends Node

signal production_updated(per_second: BigNumber)

var generators: Array[GeneratorData] = []
var global_multiplier: float = 1.0
var prestige_multiplier: float = 1.0

var production_per_second: BigNumber = BigNumber.new(0)
var accumulated_production: BigNumber = BigNumber.new(0)

func _ready() -> void:
    _load_generators()

func _load_generators() -> void:
    var dir = DirAccess.open("res://resources/generators/")
    if dir:
        dir.list_dir_begin()
        var file_name = dir.get_next()
        while file_name != "":
            if file_name.ends_with(".tres"):
                var gen = load("res://resources/generators/" + file_name)
                generators.append(gen)
            file_name = dir.get_next()

    generators.sort_custom(func(a, b): return a.tier < b.tier)

func _process(delta: float) -> void:
    _calculate_production()

    # Add production
    var earned = production_per_second.multiply_scalar(delta)
    CurrencyManager.add_amount("gold", earned)

func _calculate_production() -> void:
    var total = BigNumber.new(0)

    for gen in generators:
        var gen_prod = gen.get_production()
        total = total.add(gen_prod)

    # Apply global multipliers
    total = total.multiply_scalar(global_multiplier * prestige_multiplier)

    production_per_second = total
    production_updated.emit(production_per_second)

func buy_generator(gen_id: String, amount: int = 1) -> bool:
    var gen = get_generator(gen_id)
    if not gen:
        return false

    var cost = gen.get_cost(amount)
    if CurrencyManager.spend_amount(gen.currency_cost, cost):
        gen.buy(amount)
        return true

    return false

func get_generator(gen_id: String) -> GeneratorData:
    for gen in generators:
        if gen.id == gen_id:
            return gen
    return null

func get_unlocked_generators() -> Array[GeneratorData]:
    var unlocked: Array[GeneratorData] = []
    var gold = CurrencyManager.get_lifetime("gold").to_float()

    for gen in generators:
        if gold >= gen.unlock_requirement or gen.quantity > 0:
            unlocked.append(gen)

    return unlocked

func apply_multiplier(gen_id: String, mult: float) -> void:
    var gen = get_generator(gen_id)
    if gen:
        gen.multiplier *= mult
        _calculate_production()

func set_global_multiplier(mult: float) -> void:
    global_multiplier = mult
    _calculate_production()

func set_prestige_multiplier(mult: float) -> void:
    prestige_multiplier = mult
    _calculate_production()

func reset_generators() -> void:
    for gen in generators:
        gen.quantity = 0
        gen.multiplier = 1.0
    _calculate_production()
```

---

## Scene Structure

```
IdleGame
├── GameManager (autoload)
├── MainArea
│   ├── ClickTarget
│   └── VisualEffects
└── Systems
    └── ProductionManager
```

---

## Data Formats

### Generator Definition

```json
{
    "id": "cursor",
    "display_name": "Cursor",
    "description": "Auto-clicks for you",
    "base_cost": 15,
    "cost_multiplier": 1.15,
    "base_production": 0.1,
    "tier": 1,
    "unlock_requirement": 0
}
```

---

## Signal Flow Diagram

```
CurrencyManager
├── currency_changed
├── currency_earned
└── currency_spent

ProductionManager
└── production_updated
```

---

## Testing Checklist

- [ ] Big numbers calculate correctly
- [ ] Generator costs scale properly
- [ ] Production rates are accurate
- [ ] Bulk buy calculates correct cost
- [ ] Currency add/spend/afford logic works
- [ ] Lifetime tracking accumulates correctly

---

## Common Pitfalls

1. **BigNumber Precision**: When exponent difference > 15, smaller number is effectively zero
2. **Production Tick Rate**: Calculate production per-frame using delta, not fixed intervals

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides implementation patterns for idle game gameplay systems in Godot 4.6 / 4.7.*
