# Puzzle RPG - Technical Design (Metagame Systems)

> **Related:** See [mid-core__rpg__puzzle-rpg.md](mid-core__rpg__puzzle-rpg.md) for match-3 puzzle combat, hero stats, element system, and damage calculation.

## Overview

Metagame systems for Puzzle RPG games in Godot 4.6 / 4.7. Covers gacha/summoning mechanics and stage progression.

---

## Core Systems

### 1. Gacha Manager

```gdscript
extends Node

signal summon_completed(results: Array[HeroData])
signal pity_updated(current: int, soft_pity: int, hard_pity: int)

@export var all_heroes: Array[HeroData] = []

# Pity system
var pity_counter: int = 0
var soft_pity_start: int = 50
var hard_pity: int = 100

# Base rates
var base_rates: Dictionary = {
	6: 0.01,   # 6-star
	5: 0.04,   # 5-star
	4: 0.25,   # 4-star
	3: 0.70    # 3-star
}

# Current event machine
var featured_heroes: Array[HeroData] = []
var godfest_active: bool = false
var godfest_multiplier: float = 3.0

func _ready() -> void:
	_load_hero_pool()

func _load_hero_pool() -> void:
	var dir = DirAccess.open("res://resources/heroes/")
	if dir:
		dir.list_dir_begin()
		var file_name = dir.get_next()
		while file_name != "":
			if file_name.ends_with(".tres"):
				var hero = load("res://resources/heroes/" + file_name) as HeroData
				if hero:
					all_heroes.append(hero)
			file_name = dir.get_next()

func single_pull() -> HeroData:
	var results = pull(1)
	return results[0] if results.size() > 0 else null

func multi_pull(count: int = 10) -> Array[HeroData]:
	return pull(count)

func pull(count: int) -> Array[HeroData]:
	var results: Array[HeroData] = []

	for i in range(count):
		var hero = _do_single_pull()
		results.append(hero)

	summon_completed.emit(results)
	return results

func _do_single_pull() -> HeroData:
	pity_counter += 1

	var effective_rates = _calculate_effective_rates()
	var rarity = _roll_rarity(effective_rates)

	# Reset pity on 6-star
	if rarity == 6:
		pity_counter = 0

	pity_updated.emit(pity_counter, soft_pity_start, hard_pity)

	return _select_hero(rarity)

func _calculate_effective_rates() -> Dictionary:
	var rates = base_rates.duplicate()

	# Apply godfest multiplier to top rarities
	if godfest_active:
		rates[6] *= godfest_multiplier
		rates[5] *= godfest_multiplier

	# Apply soft pity
	if pity_counter >= soft_pity_start:
		var pity_bonus = (pity_counter - soft_pity_start) * 0.02
		rates[6] = min(rates[6] + pity_bonus, 1.0)

	# Hard pity guarantee
	if pity_counter >= hard_pity:
		rates[6] = 1.0

	# Normalize rates
	var top_rate = rates[6]
	var remaining = 1.0 - top_rate
	var original_remaining = 1.0 - base_rates[6]

	if original_remaining > 0:
		for rarity in rates:
			if rarity != 6:
				rates[rarity] = base_rates[rarity] * (remaining / original_remaining)

	return rates

func _roll_rarity(rates: Dictionary) -> int:
	var roll = randf()
	var cumulative = 0.0

	for rarity in [6, 5, 4, 3]:
		cumulative += rates[rarity]
		if roll < cumulative:
			return rarity

	return 3

func _select_hero(rarity: int) -> HeroData:
	var pool = all_heroes.filter(func(h): return h.rarity == rarity)

	if pool.is_empty():
		push_error("No heroes found for rarity: " + str(rarity))
		return null

	# Featured hero rate-up (33% chance if featured exists)
	var featured_of_rarity = featured_heroes.filter(func(h): return h.rarity == rarity)
	if featured_of_rarity.size() > 0 and randf() < 0.33:
		return featured_of_rarity[randi() % featured_of_rarity.size()]

	return pool[randi() % pool.size()]

func get_pity_info() -> Dictionary:
	return {
		"current": pity_counter,
		"soft_pity": soft_pity_start,
		"hard_pity": hard_pity,
		"current_rate": _calculate_effective_rates()[6]
	}

func set_featured(heroes: Array[HeroData]) -> void:
	featured_heroes = heroes

func set_godfest(active: bool) -> void:
	godfest_active = active
```

### 2. Stage Progression

```gdscript
extends Node
class_name StageProgression

signal stage_completed(stage_id: String, rewards: Dictionary)
signal stage_failed(stage_id: String)
signal new_dungeon_unlocked(dungeon_id: String)

var cleared_stages: Dictionary = {}  # stage_id -> clear_count
var max_stamina: int = 100
var current_stamina: int = 100
var stamina_regen_minutes: float = 3.0

@onready var stamina_timer: Timer = Timer.new()

func _ready() -> void:
	add_child(stamina_timer)
	stamina_timer.wait_time = stamina_regen_minutes * 60.0
	stamina_timer.timeout.connect(_on_stamina_regen)
	stamina_timer.start()

func attempt_stage(stage_id: String) -> bool:
	var stage_data = StageDatabase.get_stage(stage_id)
	if not stage_data:
		return false

	if current_stamina < stage_data.stamina_cost:
		return false

	current_stamina -= stage_data.stamina_cost
	return true

func complete_stage(stage_id: String, victory: bool) -> void:
	if victory:
		var stage_data = StageDatabase.get_stage(stage_id)

		if not cleared_stages.has(stage_id):
			cleared_stages[stage_id] = 0
		cleared_stages[stage_id] += 1

		var rewards = _calculate_rewards(stage_data)
		stage_completed.emit(stage_id, rewards)

		# Check dungeon unlocks
		_check_unlocks()
	else:
		stage_failed.emit(stage_id)

func _calculate_rewards(stage_data: StageData) -> Dictionary:
	var rewards = {
		"gold": stage_data.gold_reward,
		"rank_xp": stage_data.rank_xp,
		"drops": _roll_drops(stage_data.drop_table)
	}
	return rewards

func _roll_drops(drop_table: Array) -> Array:
	var drops = []
	for entry in drop_table:
		if randf() < entry.drop_rate:
			drops.append(entry.item_id)
	return drops

func _check_unlocks() -> void:
	# Check if clearing stages unlocks new dungeons
	for dungeon in DungeonDatabase.get_all():
		if not dungeon.unlocked and _meets_requirements(dungeon):
			dungeon.unlocked = true
			new_dungeon_unlocked.emit(dungeon.id)

func _meets_requirements(dungeon: DungeonData) -> bool:
	for req in dungeon.requirements:
		if not cleared_stages.has(req.stage_id):
			return false
		if cleared_stages[req.stage_id] < req.clear_count:
			return false
	return true

func _on_stamina_regen() -> void:
	if current_stamina < max_stamina:
		current_stamina = min(current_stamina + 1, max_stamina)

func get_stamina_info() -> Dictionary:
	return {
		"current": current_stamina,
		"max": max_stamina,
		"regen_minutes": stamina_regen_minutes
	}

func is_stage_cleared(stage_id: String) -> bool:
	return cleared_stages.has(stage_id)
```

---

## Supporting Data Classes

### Stage Definition

```gdscript
extends Resource
class_name StageData

@export var id: String
@export var display_name: String
@export var dungeon_id: String
@export var stamina_cost: int = 25
@export var difficulty: int = 1
@export var waves: Array[WaveData] = []
@export var gold_reward: int = 0
@export var rank_xp: int = 0
@export var drop_table: Array[DropEntry] = []
@export var boss_stage: bool = false
```

---

## Signal Flow Diagram

```
GachaManager
├── summon_completed
└── pity_updated

StageProgression
├── stage_completed
├── stage_failed
└── new_dungeon_unlocked
```

---

## Testing Checklist

### Gacha System
- [ ] Rates match expected values
- [ ] Pity counter increments correctly
- [ ] Soft pity increases rates
- [ ] Hard pity guarantees 6-star
- [ ] Godfest multiplier applies correctly
- [ ] Featured hero rate-up works

### Stage Progression
- [ ] Stamina deducted on stage entry
- [ ] Stamina regenerates over time
- [ ] Stage clear counts track correctly
- [ ] Drop rates match configuration
- [ ] Dungeon unlocks trigger on requirements met

---

## Common Pitfalls

1. **Pity Persistence**: Save pity counter between sessions
2. **Stamina Sync**: Validate stamina server-side to prevent exploits

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides implementation patterns for Puzzle RPG metagame systems in Godot 4.6 / 4.7.*
