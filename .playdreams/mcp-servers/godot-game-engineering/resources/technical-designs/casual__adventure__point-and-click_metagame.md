# Point-and-Click Adventure Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__adventure__point-and-click.md](casual__adventure__point-and-click.md) for core gameplay systems, architecture, and scene tree.

## Overview

This document covers the metagame, UI, and persistence systems for a point-and-click adventure game in Godot 4.6 / 4.7:

- Inventory management with item combinations
- Inventory bar UI with drag-to-scene interaction
- Dialogue panel UI with typewriter effect
- Hint system with graduated contextual hints
- Data formats for items, combinations, puzzles, and scenes
- Save/load system

---

## Inventory Manager (InventoryManager.gd)

```gdscript
extends Node

## Manages the player's inventory: items, combinations, and usage tracking.

signal item_added(item_id: String, item_data: Dictionary)
signal item_removed(item_id: String)
signal items_combined(item_a: String, item_b: String, result_id: String)
signal inventory_changed

var _items: Dictionary = {}          # item_id -> item_data
var _item_definitions: Dictionary = {} # item_id -> definition from JSON
var _combinations: Dictionary = {}   # "a+b" -> result definition

const ITEMS_PATH: String = "res://data/items/items.json"
const COMBOS_PATH: String = "res://data/items/combinations.json"


func _ready() -> void:
	_load_definitions()
	_load_combinations()


func add_item(item_id: String) -> void:
	if _items.has(item_id):
		return  # Already have it

	var definition: Dictionary = _item_definitions.get(item_id, {})
	_items[item_id] = definition
	item_added.emit(item_id, definition)
	inventory_changed.emit()

	GameManager.set_flag("picked_up_%s" % item_id, true)


func remove_item(item_id: String) -> void:
	if _items.has(item_id):
		_items.erase(item_id)
		item_removed.emit(item_id)
		inventory_changed.emit()


func has_item(item_id: String) -> bool:
	return _items.has(item_id)


func get_item_name(item_id: String) -> String:
	var definition: Dictionary = _item_definitions.get(item_id, {})
	return definition.get("name", item_id)


func get_item_icon_path(item_id: String) -> String:
	var definition: Dictionary = _item_definitions.get(item_id, {})
	return definition.get("icon", "")


func get_item_definition(item_id: String) -> Dictionary:
	return _item_definitions.get(item_id, {})


func get_item_examine_text(item_id: String) -> String:
	var definition: Dictionary = _item_definitions.get(item_id, {})
	return definition.get("examine_text", "Nothing special about it.")


func get_all_items() -> Array:
	var result: Array = []
	for item_id in _items:
		result.append({"id": item_id, "data": _items[item_id]})
	return result


func try_combine(item_a_id: String, item_b_id: String) -> Dictionary:
	var key_1: String = "%s+%s" % [item_a_id, item_b_id]
	var key_2: String = "%s+%s" % [item_b_id, item_a_id]

	var combo_key: String = ""
	if _combinations.has(key_1):
		combo_key = key_1
	elif _combinations.has(key_2):
		combo_key = key_2
	else:
		return {"success": false, "text": "Those items can't be combined."}

	var combo: Dictionary = _combinations[combo_key]
	var result_id: String = combo.get("result", "")
	var combine_text: String = combo.get("text", "You combine the items.")

	# Remove components
	remove_item(item_a_id)
	remove_item(item_b_id)

	# Add result
	add_item(result_id)

	items_combined.emit(item_a_id, item_b_id, result_id)

	return {"success": true, "text": combine_text, "result_id": result_id}


func get_save_data() -> Dictionary:
	var item_ids: Array = []
	for item_id in _items:
		item_ids.append(item_id)
	return {"items": item_ids}


func load_save_data(data: Dictionary) -> void:
	_items.clear()
	for item_id in data.get("items", []):
		add_item(item_id)


func _load_definitions() -> void:
	var file: FileAccess = FileAccess.open(ITEMS_PATH, FileAccess.READ)
	if file:
		_item_definitions = JSON.parse_string(file.get_as_text())
		file.close()


func _load_combinations() -> void:
	var file: FileAccess = FileAccess.open(COMBOS_PATH, FileAccess.READ)
	if file:
		_combinations = JSON.parse_string(file.get_as_text())
		file.close()
```

---

## Inventory Bar UI (InventoryBar.gd)

```gdscript
extends Control
class_name InventoryBar

## Bottom-of-screen inventory bar displaying item icons.
## Supports drag-to-scene, item combination, and right-click examine.

signal item_clicked(item_id: String)
signal item_examine_requested(item_id: String)

@export var slot_size: Vector2 = Vector2(56, 56)
@export var max_visible_slots: int = 8

@onready var slot_container: HBoxContainer = $SlotContainer
@onready var scroll_left_button: Button = $ScrollLeft
@onready var scroll_right_button: Button = $ScrollRight

var _scroll_offset: int = 0
var _item_slots: Array[Control] = []


func _ready() -> void:
	InventoryManager.inventory_changed.connect(_refresh_display)
	scroll_left_button.pressed.connect(_scroll_left)
	scroll_right_button.pressed.connect(_scroll_right)
	_refresh_display()


func _refresh_display() -> void:
	# Clear existing slots
	for slot in _item_slots:
		slot.queue_free()
	_item_slots.clear()

	var items: Array = InventoryManager.get_all_items()

	# Apply scroll offset
	var visible_items: Array = items.slice(
		_scroll_offset,
		mini(_scroll_offset + max_visible_slots, items.size())
	)

	for item_data in visible_items:
		var item_id: String = item_data.id
		var definition: Dictionary = item_data.data
		var slot: TextureRect = _create_item_slot(item_id, definition)
		slot_container.add_child(slot)
		_item_slots.append(slot)

	# Update scroll button visibility
	scroll_left_button.visible = _scroll_offset > 0
	scroll_right_button.visible = _scroll_offset + max_visible_slots < items.size()


func _create_item_slot(item_id: String, definition: Dictionary) -> TextureRect:
	var slot: TextureRect = TextureRect.new()
	slot.custom_minimum_size = slot_size
	slot.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_CENTERED
	slot.mouse_filter = Control.MOUSE_FILTER_STOP

	var icon_path: String = definition.get("icon", "")
	if ResourceLoader.exists(icon_path):
		slot.texture = load(icon_path)

	slot.tooltip_text = definition.get("name", item_id)
	slot.set_meta("item_id", item_id)

	slot.gui_input.connect(_on_slot_input.bind(item_id))

	return slot


func _on_slot_input(event: InputEvent, item_id: String) -> void:
	if event is InputEventMouseButton and event.pressed:
		if event.button_index == MOUSE_BUTTON_LEFT:
			if CursorManager.has_selected_item():
				# Try to combine items
				var other_id: String = CursorManager.get_selected_item()
				if other_id != item_id:
					var result: Dictionary = InventoryManager.try_combine(other_id, item_id)
					if result.get("success", false):
						GameManager.output_text(result.text)
					else:
						GameManager.output_text(result.get("text", "Those can't be combined."))
				CursorManager.deselect_item()
			else:
				CursorManager.select_item(item_id)
				item_clicked.emit(item_id)

		elif event.button_index == MOUSE_BUTTON_RIGHT:
			# Examine item
			var examine_text: String = InventoryManager.get_item_examine_text(item_id)
			GameManager.output_text(examine_text)
			item_examine_requested.emit(item_id)


func _scroll_left() -> void:
	_scroll_offset = maxi(0, _scroll_offset - 1)
	_refresh_display()


func _scroll_right() -> void:
	var total_items: int = InventoryManager.get_all_items().size()
	_scroll_offset = mini(_scroll_offset + 1, maxi(0, total_items - max_visible_slots))
	_refresh_display()
```

---

## Dialogue Panel UI (DialoguePanel.gd)

```gdscript
extends Control
class_name DialoguePanel

## Displays NPC dialogue with portrait, text, and topic/choice buttons.

@export var text_speed: float = 40.0  # Chars per second

@onready var portrait_texture: TextureRect = $Portrait
@onready var speaker_label: Label = $SpeakerLabel
@onready var text_label: RichTextLabel = $TextLabel
@onready var choice_container: VBoxContainer = $ChoiceContainer
@onready var continue_button: Button = $ContinueButton

var _is_typing: bool = false
var _full_text: String = ""
var _visible_chars: float = 0.0


func _ready() -> void:
	DialogueManager.dialogue_started.connect(_on_dialogue_started)
	DialogueManager.dialogue_line.connect(_on_dialogue_line)
	DialogueManager.dialogue_choices.connect(_on_choices_presented)
	DialogueManager.dialogue_ended.connect(_on_dialogue_ended)
	continue_button.pressed.connect(_on_continue)
	visible = false


func _process(delta: float) -> void:
	if _is_typing:
		_visible_chars += text_speed * delta
		text_label.visible_characters = int(_visible_chars)

		if _visible_chars >= _full_text.length():
			_finish_typing()


func _on_dialogue_started(_npc_id: String) -> void:
	visible = true
	choice_container.visible = false
	continue_button.visible = false


func _on_dialogue_line(speaker: String, text: String, portrait: String) -> void:
	speaker_label.text = speaker

	if not portrait.is_empty() and ResourceLoader.exists(portrait):
		portrait_texture.texture = load(portrait)
		portrait_texture.visible = true
	else:
		portrait_texture.visible = false

	_full_text = text
	text_label.text = text
	_visible_chars = 0.0
	text_label.visible_characters = 0
	_is_typing = true
	continue_button.visible = false
	choice_container.visible = false


func _on_choices_presented(choices: Array[Dictionary]) -> void:
	_clear_choices()
	choice_container.visible = true
	continue_button.visible = false

	for choice in choices:
		var button: Button = Button.new()
		button.text = choice.get("text", "...")

		# Visual indicators for visited/new
		if choice.get("new", false):
			button.text = "[NEW] " + button.text

		if choice.get("visited", false):
			button.modulate = Color(0.7, 0.7, 0.7, 1.0)

		var topic_id: String = choice.get("id", "")
		button.pressed.connect(_on_choice_selected.bind(topic_id))
		choice_container.add_child(button)


func _on_choice_selected(topic_id: String) -> void:
	if topic_id == "_goodbye":
		DialogueManager.end_dialogue()
		return

	_clear_choices()
	choice_container.visible = false
	DialogueManager.select_topic(topic_id)


func _on_dialogue_ended(_npc_id: String) -> void:
	visible = false


func _finish_typing() -> void:
	_is_typing = false
	text_label.visible_characters = -1
	continue_button.visible = true


func _on_continue() -> void:
	if _is_typing:
		_visible_chars = float(_full_text.length())
		text_label.visible_characters = -1
		_finish_typing()


func _clear_choices() -> void:
	for child in choice_container.get_children():
		child.queue_free()
```

---

## Hint Manager (HintManager.gd)

```gdscript
extends Node

## Contextual hint system providing graduated hints per puzzle.

signal hint_available(puzzle_id: String)
signal hint_shown(puzzle_id: String, level: int, text: String)

var _hints: Dictionary = {}          # puzzle_id -> [hint strings]
var _hint_progress: Dictionary = {}  # puzzle_id -> current level
var _idle_time: float = 0.0
var _idle_threshold: float = 300.0   # 5 minutes before auto-suggesting hint

const HINTS_PATH: String = "res://data/hints/hints.json"


func _ready() -> void:
	_load_hints()


func _process(delta: float) -> void:
	_idle_time += delta

	if _idle_time >= _idle_threshold:
		var relevant_puzzle: String = _get_relevant_puzzle()
		if not relevant_puzzle.is_empty():
			hint_available.emit(relevant_puzzle)
			_idle_time = 0.0


func on_player_action() -> void:
	_idle_time = 0.0


func get_hint() -> String:
	var puzzle_id: String = _get_relevant_puzzle()
	if puzzle_id.is_empty():
		return "You seem to be doing well. Keep exploring!"

	return get_hint_for_puzzle(puzzle_id)


func get_hint_for_puzzle(puzzle_id: String) -> String:
	if not _hints.has(puzzle_id):
		return "No hints available."

	if not _hint_progress.has(puzzle_id):
		_hint_progress[puzzle_id] = 0

	var level: int = _hint_progress[puzzle_id]
	var hints: Array = _hints[puzzle_id]

	if level >= hints.size():
		return hints[-1] if not hints.is_empty() else "No more hints."

	var hint_text: String = hints[level]
	_hint_progress[puzzle_id] = level + 1
	hint_shown.emit(puzzle_id, level, hint_text)

	_idle_time = 0.0

	return hint_text


func _get_relevant_puzzle() -> String:
	var current_scene: String = GameManager.current_scene_id

	for puzzle_id in _hints:
		if PuzzleManager.is_solved(puzzle_id):
			continue

		var puzzle: Dictionary = PuzzleManager.get_puzzle_data(puzzle_id)
		var relevant_scenes: Array = puzzle.get("relevant_scenes", [])

		if current_scene in relevant_scenes:
			return puzzle_id

	# Return first unsolved puzzle
	for puzzle_id in _hints:
		if not PuzzleManager.is_solved(puzzle_id):
			return puzzle_id

	return ""


func reset() -> void:
	_hint_progress.clear()
	_idle_time = 0.0


func _load_hints() -> void:
	var file: FileAccess = FileAccess.open(HINTS_PATH, FileAccess.READ)
	if file:
		_hints = JSON.parse_string(file.get_as_text())
		file.close()
```

---

## Data Formats

### Item Definition (items.json)

```json
{
    "key_rusty": {
        "name": "Rusty Key",
        "icon": "res://assets/items/key_rusty.png",
        "examine_text": "An old, rusty key. It looks like it might fit a simple lock.",
        "pickup_text": "You pick up the rusty key.",
        "aliases": ["key", "rusty key", "old key"]
    },
    "rope": {
        "name": "Coil of Rope",
        "icon": "res://assets/items/rope.png",
        "examine_text": "A sturdy length of rope, about 15 feet long.",
        "pickup_text": "You pick up the rope.",
        "aliases": ["rope", "coil"]
    },
    "grappling_hook": {
        "name": "Grappling Hook",
        "icon": "res://assets/items/grappling_hook.png",
        "examine_text": "A rope attached to a metal hook. Perfect for climbing.",
        "aliases": ["hook", "grapple", "grappling hook"]
    }
}
```

### Combination Recipes (combinations.json)

```json
{
    "rope+hook_metal": {
        "result": "grappling_hook",
        "text": "You tie the rope to the metal hook, creating a grappling hook."
    },
    "cloth+oil_lamp": {
        "result": "torch_unlit",
        "text": "You wrap the oily cloth around the stick to make an unlit torch."
    }
}
```

### Puzzle Definition (puzzles.json)

```json
{
    "greenhouse_lock": {
        "id": "greenhouse_lock",
        "name": "Greenhouse Combination Lock",
        "relevant_scenes": ["garden", "greenhouse_exterior"],
        "steps": [
            {
                "type": "use_item",
                "item": "combination_note",
                "target": "greenhouse_lock",
                "success_text": "You compare the note to the lock. The combination is 3-5-7!",
                "set_flag": {"name": "knows_greenhouse_combo", "value": true}
            },
            {
                "type": "interact",
                "target": "greenhouse_lock",
                "action": "use",
                "conditions": {"flags": {"knows_greenhouse_combo": true}},
                "success_text": "You enter 3-5-7. The lock clicks open!",
                "set_flag": {"name": "greenhouse_open", "value": true}
            }
        ],
        "completion_text": "The greenhouse door swings open. Inside, exotic plants fill the humid air.",
        "score_reward": 10,
        "hints": [
            "Have you found any notes or clues around the garden?",
            "There's a torn note near the bench. Have you examined it?",
            "The note mentions two numbers. The gardener might know the missing one.",
            "The combination is 3-5-7. Use the note on the lock, then interact with it."
        ]
    }
}
```

### Scene Data (scene_data.json)

```json
{
    "town_square": {
        "scene_path": "res://scenes/locations/town_square.tscn",
        "name": "Town Square",
        "bgm": "res://assets/audio/bgm/town.ogg",
        "connected_scenes": ["library", "dark_alley", "market"],
        "act": 1
    },
    "library": {
        "scene_path": "res://scenes/locations/library.tscn",
        "name": "Old Library",
        "bgm": "res://assets/audio/bgm/quiet.ogg",
        "connected_scenes": ["town_square"],
        "act": 1
    }
}
```

---

## UI Scene Trees

### Inventory Bar (InventoryBar.tscn)

```
InventoryBar (Control)
+-- ScrollLeft (Button)
+-- SlotContainer (HBoxContainer)
+-- ScrollRight (Button)
```

### Dialogue Panel (DialoguePanel.tscn)

```
DialoguePanel (Control)
+-- Portrait (TextureRect)
+-- SpeakerLabel (Label)
+-- TextLabel (RichTextLabel)
+-- ChoiceContainer (VBoxContainer)
+-- ContinueButton (Button)
```

### Overlay Layer

```
OverlayLayer (CanvasLayer) [layer=20]
+-- PauseMenu (Control)
+-- JournalPanel (Control)
+-- SaveLoadScreen (Control)
```

---

## Testing Checklist

### Inventory
- [ ] Inventory items can be picked up from scenes
- [ ] Inventory bar displays all held items with correct icons
- [ ] Items can be selected and used on scene hotspots
- [ ] Item combinations produce correct results
- [ ] Right-click on inventory items shows examine text
- [ ] Inventory scrolling works when items exceed visible slots

### Dialogue UI
- [ ] Dialogue panel shows on conversation start
- [ ] Typewriter effect displays text progressively
- [ ] Click/continue skips to full text
- [ ] Topic choices show visited/new indicators
- [ ] Goodbye option closes dialogue panel

### Hints
- [ ] Hint system provides graduated, contextual hints
- [ ] Hints progress from vague to specific
- [ ] Idle timer triggers hint suggestion after threshold
- [ ] Hint state resets appropriately

### Save/Load
- [ ] Save/load preserves all game state (items, flags, puzzles, dialogue)
- [ ] Save files validate on load
- [ ] Corrupted saves handled gracefully

---

*This document covers metagame systems for point-and-click adventure games in Godot 4.6 / 4.7. See the gameplay file for core systems, hotspots, and scene management.*
