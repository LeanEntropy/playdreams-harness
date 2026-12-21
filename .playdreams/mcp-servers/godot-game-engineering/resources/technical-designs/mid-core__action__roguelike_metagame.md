# Roguelike / Roguelite Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__action__roguelike.md](mid-core__action__roguelike.md) for core gameplay systems, architecture, and scene tree.

## Overview

This document covers the metagame and UI systems for a 2D action roguelite in Godot 4.6 / 4.7:

- Meta-progression with persistent currency and upgrades
- Item choice UI (pick-one-of-three after room clear)
- Hub scene structure (between-run)
- Death screen and run summary
- Save/load for persistent meta-data

---

## Meta-Progression Manager (MetaManager.gd)

```gdscript
extends Node

signal currency_changed(amount: int)
signal upgrade_purchased(upgrade_id: String)
signal item_unlocked(item_id: String)
signal character_unlocked(character_id: String)

const SAVE_PATH: String = "user://meta_save.json"

var meta_currency: int = 0
var purchased_upgrades: Array[String] = []
var unlocked_items: Array[String] = []
var unlocked_characters: Array[String] = ["default"]
var total_runs: int = 0
var total_wins: int = 0
var best_run_zone: int = 0

# Upgrade definitions
var upgrades: Dictionary = {
	"health_1": {"name": "Vitality I", "cost": 50, "stat": Enums.Stat.MAX_HEALTH, "flat": 1.0},
	"health_2": {"name": "Vitality II", "cost": 150, "cost_requires": "health_1", "stat": Enums.Stat.MAX_HEALTH, "flat": 1.0},
	"damage_1": {"name": "Strength I", "cost": 75, "stat": Enums.Stat.DAMAGE, "percent": 10.0},
	"speed_1": {"name": "Swiftness I", "cost": 60, "stat": Enums.Stat.MOVE_SPEED, "flat": 20.0},
	"luck_1": {"name": "Fortune I", "cost": 100, "stat": Enums.Stat.LUCK, "flat": 5.0},
}

func _ready() -> void:
	_load_meta()

func add_currency(amount: int) -> void:
	meta_currency += amount
	currency_changed.emit(meta_currency)
	_save_meta()

func purchase_upgrade(upgrade_id: String) -> bool:
	if upgrade_id in purchased_upgrades:
		return false
	if not upgrades.has(upgrade_id):
		return false

	var upgrade: Dictionary = upgrades[upgrade_id]
	if meta_currency < upgrade["cost"]:
		return false

	# Check prerequisite
	if upgrade.has("cost_requires") and upgrade["cost_requires"] not in purchased_upgrades:
		return false

	meta_currency -= upgrade["cost"]
	purchased_upgrades.append(upgrade_id)
	currency_changed.emit(meta_currency)
	upgrade_purchased.emit(upgrade_id)
	_save_meta()
	return true

func apply_meta_bonuses(stats: PlayerStats) -> void:
	for upgrade_id in purchased_upgrades:
		if upgrades.has(upgrade_id):
			var upgrade: Dictionary = upgrades[upgrade_id]
			stats.add_modifier(
				upgrade["stat"],
				"meta_" + upgrade_id,
				upgrade.get("flat", 0.0),
				upgrade.get("percent", 0.0)
			)

func record_run(victory: bool, zone_reached: int) -> void:
	total_runs += 1
	if victory:
		total_wins += 1
	if zone_reached > best_run_zone:
		best_run_zone = zone_reached
	_save_meta()

func _save_meta() -> void:
	var data: Dictionary = {
		"meta_currency": meta_currency,
		"purchased_upgrades": purchased_upgrades,
		"unlocked_items": unlocked_items,
		"unlocked_characters": unlocked_characters,
		"total_runs": total_runs,
		"total_wins": total_wins,
		"best_run_zone": best_run_zone,
	}
	var file: FileAccess = FileAccess.open(SAVE_PATH, FileAccess.WRITE)
	if file:
		file.store_string(JSON.stringify(data, "\t"))
		file.close()

func _load_meta() -> void:
	if not FileAccess.file_exists(SAVE_PATH):
		return
	var file: FileAccess = FileAccess.open(SAVE_PATH, FileAccess.READ)
	if not file:
		return
	var json: JSON = JSON.new()
	if json.parse(file.get_as_text()) == OK:
		var data: Dictionary = json.data
		meta_currency = data.get("meta_currency", 0)
		purchased_upgrades = data.get("purchased_upgrades", [])
		unlocked_items = data.get("unlocked_items", [])
		unlocked_characters = data.get("unlocked_characters", ["default"])
		total_runs = data.get("total_runs", 0)
		total_wins = data.get("total_wins", 0)
		best_run_zone = data.get("best_run_zone", 0)
	file.close()
```

---

## Item Choice UI (ItemChoiceUI.gd)

```gdscript
extends CanvasLayer
class_name ItemChoiceUI

signal item_chosen(item: ItemData)
signal choice_skipped

@onready var item_panels: Array[Node] = [
	$Panel/Item1,
	$Panel/Item2,
	$Panel/Item3,
]
@onready var skip_button: Button = $Panel/SkipButton

var offered_items: Array[ItemData] = []

func _ready() -> void:
	skip_button.pressed.connect(_on_skip)
	for i in range(item_panels.size()):
		item_panels[i].get_node("ChooseButton").pressed.connect(_on_item_chosen.bind(i))
	visible = false

func show_choices(items: Array[ItemData]) -> void:
	offered_items = items
	for i in range(item_panels.size()):
		if i < items.size():
			_populate_panel(item_panels[i], items[i])
			item_panels[i].visible = true
		else:
			item_panels[i].visible = false
	visible = true
	get_tree().paused = true

func _populate_panel(panel: Node, item: ItemData) -> void:
	panel.get_node("Icon").texture = item.icon
	panel.get_node("Name").text = item.item_name
	panel.get_node("Description").text = item.description
	panel.get_node("Rarity").text = Enums.ItemRarity.keys()[item.rarity]
	var rarity_color: Color = _get_rarity_color(item.rarity)
	panel.get_node("RarityBorder").modulate = rarity_color

func _on_item_chosen(index: int) -> void:
	if index < offered_items.size():
		visible = false
		get_tree().paused = false
		item_chosen.emit(offered_items[index])

func _on_skip() -> void:
	visible = false
	get_tree().paused = false
	choice_skipped.emit()

func _get_rarity_color(rarity: Enums.ItemRarity) -> Color:
	match rarity:
		Enums.ItemRarity.COMMON:
			return Color.GRAY
		Enums.ItemRarity.UNCOMMON:
			return Color.GREEN
		Enums.ItemRarity.RARE:
			return Color.CORNFLOWER_BLUE
		Enums.ItemRarity.LEGENDARY:
			return Color.GOLD
		_:
			return Color.WHITE
```

---

## MetaManager Signals

```gdscript
signal currency_changed(amount: int)
signal upgrade_purchased(upgrade_id: String)
signal item_unlocked(item_id: String)
signal character_unlocked(character_id: String)
```

---

## Hub Scene Structure

```
Hub (Node2D)
+-- Environment (TileMapLayer)
+-- Player (Player)
+-- NPCs (Node2D)
|   +-- UpgradeShrine (Area2D)
|   +-- WeaponShop (Area2D)
|   +-- CharacterSelect (Area2D)
|   +-- Codex (Area2D)
+-- RunPortal (Area2D)
+-- CanvasLayer
    +-- HubUI
```

---

## UI Scene Structures

### HUD Scene (ui/HUD.tscn)

```
HUD (CanvasLayer)
+-- HealthBar (ProgressBar)
+-- EnergyBar (ProgressBar)
+-- GoldLabel (Label)
+-- KeyLabel (Label)
+-- MinimapContainer (Control)
+-- ItemChoiceUI
+-- DeathScreen (Control)
```

### Death Screen

The death screen shows a run summary after the player dies or wins:
- Rooms cleared, enemies killed, damage dealt/taken
- Gold collected, items found
- Meta-currency earned
- "Return to Hub" button

### Meta Upgrade UI (MetaUpgradeUI)

Displayed at the UpgradeShrine NPC in the Hub:
- Shows all available upgrades with costs and prerequisites
- Greys out purchased upgrades
- Shows current meta-currency balance
- Purchase confirmation with animation

---

## Testing Checklist

### Meta-Progression
- [ ] Meta-currency is awarded on run end (proportional to progress)
- [ ] Meta-upgrades persist between sessions (save/load)
- [ ] Purchased upgrades apply stat bonuses to new runs
- [ ] Upgrade prerequisites enforce correct purchase order
- [ ] Character/item unlock conditions trigger correctly
- [ ] Save/load meta data validates on load
- [ ] Corrupted save files handled gracefully

### UI
- [ ] Item choice UI shows 3 options after room clear
- [ ] Item choice UI pauses the game while active
- [ ] Skip button works correctly
- [ ] Death screen shows accurate run stats
- [ ] Hub UI displays current meta-currency
- [ ] Meta upgrade shop shows correct prices and states
- [ ] Minimap updates only on room change (not per-frame)

---

*This document covers metagame systems for roguelite games in Godot 4.6 / 4.7. See the gameplay file for core systems, combat, and procedural generation.*
