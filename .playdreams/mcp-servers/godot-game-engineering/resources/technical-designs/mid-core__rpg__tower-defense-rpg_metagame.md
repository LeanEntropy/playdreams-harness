# Tower Defense RPG - Technical Design (Metagame Systems)

> **Related:** See [mid-core__rpg__td-rpg.md](mid-core__rpg__td-rpg.md) for tile deployment, combat, wave spawning, and synergy systems.

## Overview

Metagame systems for Tower Defense RPG games in Godot 4.6 / 4.7. Covers gacha/summoning mechanics and banner configuration.

---

## Core Systems

### 1. Gacha Manager

```gdscript
extends Node

signal pull_completed(results: Array[OperatorConfig])
signal pity_updated(current: int, soft_pity: int, hard_pity: int)

@export var all_operators: Array[OperatorConfig] = []

# Pity system
var pity_counter: int = 0
var soft_pity_start: int = 50
var hard_pity: int = 100

# Base rates
var base_rates: Dictionary = {
	TDEnums.Rarity.STAR_6: 0.02,
	TDEnums.Rarity.STAR_5: 0.08,
	TDEnums.Rarity.STAR_4: 0.50,
	TDEnums.Rarity.STAR_3: 0.40
}

# Current banner
var current_banner: BannerConfig
var rate_up_operators: Array[OperatorConfig] = []

func _ready() -> void:
	_load_operators()

func _load_operators() -> void:
	# Load all operator configs from resources
	var dir = DirAccess.open("res://config/operators/")
	if dir:
		dir.list_dir_begin()
		var file_name = dir.get_next()
		while file_name != "":
			if file_name.ends_with(".tres"):
				var op = load("res://config/operators/" + file_name) as OperatorConfig
				if op:
					all_operators.append(op)
			file_name = dir.get_next()

func set_banner(banner: BannerConfig) -> void:
	current_banner = banner
	rate_up_operators = banner.rate_up_operators

func single_pull() -> OperatorConfig:
	var results = pull(1)
	return results[0] if results.size() > 0 else null

func ten_pull() -> Array[OperatorConfig]:
	return pull(10)

func pull(count: int) -> Array[OperatorConfig]:
	var results: Array[OperatorConfig] = []

	for i in range(count):
		var op = _do_single_pull()
		results.append(op)

	pull_completed.emit(results)
	return results

func _do_single_pull() -> OperatorConfig:
	pity_counter += 1

	# Calculate effective rates with pity
	var effective_rates = _calculate_effective_rates()

	# Roll rarity
	var rarity = _roll_rarity(effective_rates)

	# Reset pity on 6-star
	if rarity == TDEnums.Rarity.STAR_6:
		pity_counter = 0

	pity_updated.emit(pity_counter, soft_pity_start, hard_pity)

	# Select operator of that rarity
	return _select_operator(rarity)

func _calculate_effective_rates() -> Dictionary:
	var rates = base_rates.duplicate()

	# Apply soft pity
	if pity_counter >= soft_pity_start:
		var pity_bonus = (pity_counter - soft_pity_start) * 0.02
		rates[TDEnums.Rarity.STAR_6] = min(rates[TDEnums.Rarity.STAR_6] + pity_bonus, 1.0)

	# Hard pity guarantee
	if pity_counter >= hard_pity:
		rates[TDEnums.Rarity.STAR_6] = 1.0

	# Normalize other rates
	var six_star_rate = rates[TDEnums.Rarity.STAR_6]
	var remaining = 1.0 - six_star_rate
	var original_remaining = 1.0 - base_rates[TDEnums.Rarity.STAR_6]

	for rarity in rates:
		if rarity != TDEnums.Rarity.STAR_6:
			rates[rarity] = base_rates[rarity] * (remaining / original_remaining)

	return rates

func _roll_rarity(rates: Dictionary) -> TDEnums.Rarity:
	var roll = randf()
	var cumulative = 0.0

	# Check from highest to lowest rarity
	for rarity in [TDEnums.Rarity.STAR_6, TDEnums.Rarity.STAR_5, TDEnums.Rarity.STAR_4, TDEnums.Rarity.STAR_3]:
		cumulative += rates[rarity]
		if roll < cumulative:
			return rarity

	return TDEnums.Rarity.STAR_3

func _select_operator(rarity: TDEnums.Rarity) -> OperatorConfig:
	# Get operators of this rarity
	var pool = all_operators.filter(func(op): return op.rarity == rarity)

	if pool.is_empty():
		push_error("No operators found for rarity: " + str(rarity))
		return null

	# Check for rate-up (50% chance to be rate-up if rate-up exists)
	if rarity == TDEnums.Rarity.STAR_6 or rarity == TDEnums.Rarity.STAR_5:
		var rate_up_of_rarity = rate_up_operators.filter(func(op): return op.rarity == rarity)
		if rate_up_of_rarity.size() > 0 and randf() < 0.5:
			return rate_up_of_rarity[randi() % rate_up_of_rarity.size()]

	# Random from pool
	return pool[randi() % pool.size()]

func get_pity_info() -> Dictionary:
	return {
		"current": pity_counter,
		"soft_pity": soft_pity_start,
		"hard_pity": hard_pity,
		"current_rate": _calculate_effective_rates()[TDEnums.Rarity.STAR_6]
	}

func simulate_pulls(count: int) -> Dictionary:
	# Simulate pulls without affecting state (for analytics)
	var original_pity = pity_counter
	var results: Dictionary = {
		TDEnums.Rarity.STAR_6: 0,
		TDEnums.Rarity.STAR_5: 0,
		TDEnums.Rarity.STAR_4: 0,
		TDEnums.Rarity.STAR_3: 0
	}

	for i in range(count):
		var rates = _calculate_effective_rates()
		var rarity = _roll_rarity(rates)
		results[rarity] += 1

		if rarity == TDEnums.Rarity.STAR_6:
			pity_counter = 0
		else:
			pity_counter += 1

	pity_counter = original_pity
	return results
```

---

## Supporting Data Classes

### Banner Configuration

```gdscript
extends Resource
class_name BannerConfig

@export var id: String = ""
@export var display_name: String = "Standard Banner"
@export var start_date: String = ""
@export var end_date: String = ""
@export var rate_up_operators: Array[OperatorConfig] = []
@export var is_limited: bool = false
@export var spark_threshold: int = 300  # Pulls for guaranteed selection
```

---

## Signal Flow Diagram

```
GachaManager
├── pull_completed
└── pity_updated
```

---

## Testing Checklist

### Gacha System
- [ ] Rates match expected values
- [ ] Pity counter increments
- [ ] Soft pity increases rates
- [ ] Hard pity guarantees 6-star
- [ ] Rate-up increases featured odds

---

## Common Pitfalls

1. **Pity Persistence**: Save pity counter between sessions

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides implementation patterns for Tower Defense RPG metagame systems in Godot 4.6 / 4.7.*
