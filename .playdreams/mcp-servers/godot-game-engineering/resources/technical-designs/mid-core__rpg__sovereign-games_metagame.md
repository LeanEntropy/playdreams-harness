# Sovereign Games Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__rpg__sovereign-games.md](mid-core__rpg__sovereign-games.md) for core gameplay systems (kingdom state, decision cards, consequences, advisors, narrative engine).

## Overview

Metagame systems for sovereign/ruler games: ending tracker, new game plus progression, endings gallery, and death/game-over UI.

---

## Systems

### 1. Ending Tracker

```gdscript
extends Node
class_name EndingTracker

signal ending_unlocked(ending: EndingData)
signal new_game_plus_available(bonuses: Array[String])

var all_endings: Array[EndingData] = []
var unlocked_endings: Array[String] = []  # IDs of unlocked endings
var total_reigns: int = 0
var best_reign_length: int = 0

func _ready() -> void:
	_load_endings()
	_load_progress()

func _load_endings() -> void:
	var dir = DirAccess.open("res://resources/endings/")
	if dir:
		dir.list_dir_begin()
		var file_name = dir.get_next()
		while file_name != "":
			if file_name.ends_with(".tres"):
				var ending = load("res://resources/endings/" + file_name) as EndingData
				if ending:
					all_endings.append(ending)
			file_name = dir.get_next()

func _load_progress() -> void:
	if FileAccess.file_exists("user://endings.save"):
		var file = FileAccess.open("user://endings.save", FileAccess.READ)
		var data = JSON.parse_string(file.get_as_text())
		if data:
			unlocked_endings = data.get("unlocked", [])
			total_reigns = data.get("total_reigns", 0)
			best_reign_length = data.get("best_reign", 0)

func save_progress() -> void:
	var file = FileAccess.open("user://endings.save", FileAccess.WRITE)
	file.store_string(JSON.stringify({
		"unlocked": unlocked_endings,
		"total_reigns": total_reigns,
		"best_reign": best_reign_length
	}))

func check_ending(kingdom: KingdomState, death_type: String) -> EndingData:
	for ending in all_endings:
		if ending.matches_death(death_type, kingdom):
			if ending.id not in unlocked_endings:
				unlocked_endings.append(ending.id)
				ending_unlocked.emit(ending)
				save_progress()
			return ending
	return null

func record_reign(kingdom: KingdomState) -> Dictionary:
	total_reigns += 1

	if kingdom.decisions_made > best_reign_length:
		best_reign_length = kingdom.decisions_made

	save_progress()

	return {
		"decisions": kingdom.decisions_made,
		"years": kingdom.year,
		"is_best": kingdom.decisions_made == best_reign_length,
		"total_reigns": total_reigns
	}

func get_unlocked_count() -> int:
	return unlocked_endings.size()

func get_total_endings() -> int:
	return all_endings.size()

func get_completion_percentage() -> float:
	if all_endings.is_empty():
		return 0.0
	return float(unlocked_endings.size()) / float(all_endings.size()) * 100.0

func is_ending_unlocked(ending_id: String) -> bool:
	return ending_id in unlocked_endings

func get_ending_details(ending_id: String) -> EndingData:
	for ending in all_endings:
		if ending.id == ending_id:
			return ending
	return null

func get_new_game_plus_bonuses() -> Array[String]:
	var bonuses: Array[String] = []

	# Unlock bonuses based on achievements
	if total_reigns >= 5:
		bonuses.append("consequence_preview")  # Can see hidden consequences
	if total_reigns >= 10:
		bonuses.append("starting_bonus")  # +10 to all starting resources
	if unlocked_endings.size() >= 5:
		bonuses.append("extra_advisor")  # Start with additional advisor
	if best_reign_length >= 100:
		bonuses.append("death_delay")  # One-time save from death

	return bonuses
```

### 2. Ending Data

```gdscript
extends Resource
class_name EndingData

@export var id: String
@export var title: String
@export_multiline var description: String
@export var epilogue: String

@export var death_type: String  # Match specific death type, or "any"
@export var required_flags: Array[String] = []
@export var required_resources: Dictionary = {}  # resource -> min value at death
@export var max_resources: Dictionary = {}  # resource -> max value at death
@export var min_reign_length: int = 0  # Minimum decisions

@export var category: String = "standard"  # standard, secret, character, quest
@export var rarity: String = "common"  # common, rare, legendary

@export var unlock_reward: String = ""  # Card pool, cosmetic, etc.
@export var achievement_icon: Texture2D

func matches_death(death: String, kingdom: KingdomState) -> bool:
	# Check death type
	if death_type != "any" and death_type != death:
		return false

	# Check required flags
	for flag in required_flags:
		if not kingdom.has_flag(flag):
			return false

	# Check resource requirements
	for resource in required_resources:
		if kingdom.get_resource(resource) < required_resources[resource]:
			return false

	for resource in max_resources:
		if kingdom.get_resource(resource) > max_resources[resource]:
			return false

	# Check reign length
	if kingdom.decisions_made < min_reign_length:
		return false

	return true

func get_display_status(is_unlocked: bool) -> Dictionary:
	if is_unlocked:
		return {
			"title": title,
			"description": description,
			"icon": achievement_icon,
			"locked": false
		}
	else:
		return {
			"title": "???",
			"description": "This ending has not been discovered.",
			"icon": null,
			"locked": true
		}
```

---

## Scene Structure (Metagame UI)

```
Menus
├── ChronicleView
├── EndingsGallery
└── PauseMenu

GameOver (Death/Ending Scene)
├── Background
├── UI
│   ├── DeathTitle
│   ├── DeathDescription
│   ├── ReignSummary
│   │   ├── YearsReigned
│   │   ├── DecisionsMade
│   │   └── NotableEvents
│   ├── EndingUnlock (if applicable)
│   └── Buttons
│       ├── NewReignButton
│       ├── MainMenuButton
│       └── EndingsButton
└── Effects
```

---

## Testing Checklist

- [ ] Endings unlock and save permanently
- [ ] New Game Plus bonuses apply correctly
- [ ] Completion percentage calculates accurately
- [ ] Ending gallery shows locked/unlocked status
- [ ] Game over screen displays reign summary
- [ ] Best reign tracking updates correctly
- [ ] Save/load preserves ending progress across sessions

---

*This document provides metagame implementation patterns for sovereign/ruler games in Godot 4.6 / 4.7.*
