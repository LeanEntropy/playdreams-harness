# Metroidvania Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__action__metroidvania.md](mid-core__action__metroidvania.md) for core gameplay systems, architecture, and scene tree.

## Overview

This document covers the metagame and persistence systems for a 2D Metroidvania game in Godot 4.6 / 4.7:

- Save/load system with multiple slots and checkpoint support
- Charm/equipment loadout system
- Map screen and completion tracking
- HUD (health, energy, currency)
- Pause menu with equipment management

---

## Save System (SaveManager.gd)

```gdscript
extends Node

signal save_completed
signal load_completed

const SAVE_PATH: String = "user://save_slot_%d.json"
const MAX_SLOTS: int = 3

var current_slot: int = 0

func save_game(slot: int = -1) -> void:
	if slot >= 0:
		current_slot = slot

	var data: Dictionary = _gather_save_data()
	var path: String = SAVE_PATH % current_slot
	var file: FileAccess = FileAccess.open(path, FileAccess.WRITE)
	if file:
		file.store_string(JSON.stringify(data, "\t"))
		file.close()
		save_completed.emit()

func load_game(slot: int = -1) -> bool:
	if slot >= 0:
		current_slot = slot

	var path: String = SAVE_PATH % current_slot
	if not FileAccess.file_exists(path):
		return false

	var file: FileAccess = FileAccess.open(path, FileAccess.READ)
	if not file:
		return false

	var json: JSON = JSON.new()
	var parse_result: int = json.parse(file.get_as_text())
	file.close()

	if parse_result != OK:
		return false

	_apply_save_data(json.data)
	load_completed.emit()
	return true

func has_save(slot: int) -> bool:
	return FileAccess.file_exists(SAVE_PATH % slot)

func _gather_save_data() -> Dictionary:
	var player: Player = _get_player()
	var data: Dictionary = {
		"player": {
			"max_health": player.max_health if player else 5,
			"max_energy": player.max_energy if player else 3,
			"currency": player.currency if player else 0,
			"current_room": TransitionManager.current_room_id,
		},
		"abilities": AbilityManager.serialize(),
		"map": MapManager.serialize(),
		"play_time": GameManager.play_time,
		"death_count": GameManager.death_count,
	}
	return data

func _apply_save_data(data: Dictionary) -> void:
	AbilityManager.deserialize(data.get("abilities", []))
	MapManager.deserialize(data.get("map", {}))
	GameManager.play_time = data.get("play_time", 0.0)
	GameManager.death_count = data.get("death_count", 0)

	var player_data: Dictionary = data.get("player", {})
	var room: String = player_data.get("current_room", "")
	if room != "":
		TransitionManager.transition_to_room("res://scenes/rooms/" + room + ".tscn")

func _get_player() -> Player:
	var players: Array[Node] = get_tree().get_nodes_in_group("player")
	if players.size() > 0:
		return players[0] as Player
	return null
```

---

## Charm System (CharmData.gd)

```gdscript
extends Resource
class_name CharmData

@export var charm_id: String = ""
@export var charm_name: String = ""
@export var description: String = ""
@export var slot_cost: int = 1
@export var icon: Texture2D

# Stat modifiers
@export var health_bonus: int = 0
@export var energy_bonus: int = 0
@export var damage_multiplier: float = 1.0
@export var speed_multiplier: float = 1.0
@export var dash_cooldown_reduction: float = 0.0
@export var heal_amount_bonus: int = 0

# Special effects (identified by string keys)
@export var special_effects: Array[String] = []
```

### Charm Equip System

The charm system uses a slot-based loadout:

- Player has a maximum number of charm notches (default: 5, upgradeable)
- Each charm has a slot cost (1-3 notches)
- Player equips charms at save points or pause menu
- Equipped charms apply stat modifiers and special effects
- Special effects are identified by string keys processed by the player controller

### Save Data Structure for Charms

```gdscript
"charms": {
    "unlocked": [],  # Array of charm IDs
    "equipped": [],  # Array of equipped charm IDs
    "max_slots": 5,
}
```

---

## Map Screen

The map system tracks room visits and reveals adjacent rooms:

- **Visited rooms**: Shown with full detail (background colour matches zone)
- **Revealed rooms**: Shown as outline only (adjacent to visited rooms)
- **Hidden rooms**: Not shown at all
- **Special markers**: Save points, boss arenas, shops, fast travel stations
- **Completion percentage**: Based on rooms visited / total rooms

The `MapManager` (documented in the gameplay file) handles data. The map screen UI renders it as a grid display.

---

## UI Scene Trees

### HUD (HUD.tscn)

```
HUD (CanvasLayer)
+-- HealthBar (HBoxContainer)
|   +-- Heart1 (TextureRect)
|   +-- Heart2 (TextureRect)
|   +-- Heart3 (TextureRect)
+-- EnergyBar (HBoxContainer)
|   +-- Orb1 (TextureRect)
|   +-- Orb2 (TextureRect)
|   +-- Orb3 (TextureRect)
+-- CurrencyDisplay (HBoxContainer)
|   +-- CurrencyIcon (TextureRect)
|   +-- CurrencyLabel (Label)
+-- BossHealthBar (Control) [hidden by default]
|   +-- BossNameLabel (Label)
|   +-- BossHealthProgress (ProgressBar)
```

### Pause Menu (PauseMenu.tscn)

```
PauseMenu (Control)
+-- TabContainer
|   +-- MapTab (Control)
|   |   +-- MapScreen
|   +-- EquipmentTab (Control)
|   |   +-- CharmEquipScreen
|   |   +-- CharmSlotDisplay
|   +-- SettingsTab (Control)
|       +-- VolumeSliders
|       +-- ControlsDisplay
+-- PlayTimeLabel (Label)
+-- CompletionLabel (Label)
```

### Charm Equip Screen

```
CharmEquipScreen (Control)
+-- AvailableCharms (GridContainer)
+-- EquippedSlots (HBoxContainer)
+-- SlotCounter (Label) ["3/5 notches used"]
+-- CharmDescription (RichTextLabel)
```

---

## Save Data Structure

```gdscript
var save_data: Dictionary = {
    "player": {
        "max_health": 5,
        "max_energy": 3,
        "currency": 0,
        "position": Vector2.ZERO,
        "current_room": "Room_01_01",
        "current_zone": "STARTING_CAVES",
    },
    "abilities": [],  # Array of unlocked AbilityType values
    "charms": {
        "unlocked": [],  # Array of charm IDs
        "equipped": [],  # Array of equipped charm IDs
        "max_slots": 5,
    },
    "map": {
        "visited_rooms": [],  # Array of room IDs
        "revealed_rooms": [],  # Array of room IDs revealed by cartographer
    },
    "bosses_defeated": [],  # Array of boss IDs
    "items_collected": [],  # Array of item IDs
    "fast_travel_unlocked": [],  # Array of station IDs
    "play_time": 0.0,
    "death_count": 0,
}
```

---

## Testing Checklist

### Save/Load
- [ ] Save game writes correct data to slot file
- [ ] Load game restores all state (abilities, map, currency, room)
- [ ] Multiple save slots work independently
- [ ] Corrupted save files handled gracefully
- [ ] Save at checkpoint preserves player position
- [ ] Load respawns at correct save point

### Charms
- [ ] Charms can be equipped and unequipped
- [ ] Slot cost prevents over-equipping
- [ ] Stat modifiers apply correctly when equipped
- [ ] Stat modifiers remove correctly when unequipped
- [ ] Special effects activate during gameplay
- [ ] Charm state persists across save/load
- [ ] Charm equip screen shows correct availability

### Map
- [ ] Visited rooms shown with full detail
- [ ] Adjacent rooms revealed as outlines
- [ ] Special markers (saves, bosses, shops) display correctly
- [ ] Completion percentage updates on room visit
- [ ] Map scrolling/panning works smoothly

### HUD
- [ ] Health display updates on damage/heal
- [ ] Energy display updates on spell use/recharge
- [ ] Currency display updates on pickup
- [ ] Boss health bar appears during boss fights
- [ ] Boss health bar hides after boss defeat
- [ ] Play time counter is accurate

---

*This document covers metagame systems for Metroidvania games in Godot 4.6 / 4.7. See the gameplay file for core systems, combat, abilities, and world design.*
