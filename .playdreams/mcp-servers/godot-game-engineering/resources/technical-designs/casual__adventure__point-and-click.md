# Point-and-Click Adventure Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__adventure__point-and-click_metagame.md](casual__adventure__point-and-click_metagame.md) for inventory, dialogue UI, hint system, data formats, and save/load systems.

## Overview

Technical specification for implementing a point-and-click adventure game in Godot 4.6 / 4.7. This design supports scene-based exploration with interactive hotspots, dialogue trees, puzzle systems, cutscene integration, cursor state management, and character pathfinding within scenes.

---

## Architecture

### Design Principles

1. **Scene-Driven Design**: Each game location is a Godot scene with embedded hotspot data
2. **Data-Driven Puzzles**: Puzzle logic, dialogue, and item interactions defined in JSON resources
3. **Signal-Based Communication**: All systems communicate through Godot signals for loose coupling
4. **State Machine Cursor**: Cursor modes managed through explicit state machine
5. **Layered Rendering**: Background, interactive layer, character layer, foreground, UI layer
6. **Modular Inventory**: Items defined as resources with combination rules and usage targets

### Directory Structure

```
point_and_click/
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd          # Core game state and scene transitions
|   |   +-- InventoryManager.gd     # Inventory and item combination
|   |   +-- DialogueManager.gd      # Dialogue tree navigation
|   |   +-- PuzzleManager.gd        # Puzzle state and validation
|   |   +-- HintManager.gd          # Contextual hint system
|   |   +-- SaveManager.gd          # Save/load system
|   |   +-- AudioManager.gd         # Music and SFX management
|   |   +-- CursorManager.gd        # Cursor state and icon management
|   +-- core/
|   |   +-- Hotspot.gd              # Interactive hotspot component
|   |   +-- InventoryItem.gd        # Item resource definition
|   |   +-- DialogueData.gd         # Dialogue tree data class
|   |   +-- PlayerCharacter.gd      # Player walk, interact, animate
|   |   +-- NPCCharacter.gd         # NPC idle, talk animations
|   |   +-- SceneController.gd      # Per-scene logic and hotspot setup
|   |   +-- CutscenePlayer.gd       # In-engine cutscene playback
|   +-- ui/
|   |   +-- InventoryBar.gd         # Inventory display and interaction
|   |   +-- DialoguePanel.gd        # Dialogue display and choices
|   |   +-- HintButton.gd           # Hint request button
|   |   +-- PauseMenu.gd            # Pause/save/load/settings
|   |   +-- JournalPanel.gd         # Clue tracking journal
+-- scenes/
|   +-- Main.tscn                   # Root scene with UI layers
|   +-- locations/
|   |   +-- town_square.tscn        # Example location scene
|   |   +-- library.tscn
|   |   +-- dark_alley.tscn
|   +-- ui/
|   |   +-- InventoryBar.tscn
|   |   +-- DialoguePanel.tscn
|   |   +-- PauseMenu.tscn
|   |   +-- JournalPanel.tscn
|   +-- cutscenes/
|       +-- opening.tscn
|       +-- act2_transition.tscn
+-- data/
|   +-- items/
|   |   +-- items.json              # All item definitions
|   |   +-- combinations.json       # Item combination recipes
|   +-- dialogue/
|   |   +-- npc_merchant.json       # Per-NPC dialogue trees
|   |   +-- npc_guard.json
|   +-- puzzles/
|   |   +-- puzzles.json            # All puzzle definitions
|   +-- hints/
|   |   +-- hints.json              # Per-puzzle hint progressions
|   +-- scenes/
|       +-- scene_data.json         # Scene metadata and connections
+-- assets/
|   +-- backgrounds/
|   |   +-- town_square.png
|   |   +-- town_square_fg.png      # Foreground overlay
|   +-- characters/
|   |   +-- player/
|   |   |   +-- walk_right.png      # Spritesheet
|   |   |   +-- walk_left.png
|   |   |   +-- idle.png
|   |   |   +-- interact.png
|   |   +-- npcs/
|   |       +-- merchant_idle.png
|   +-- items/
|   |   +-- key_rusty.png           # Inventory icon
|   |   +-- rope.png
|   +-- cursors/
|   |   +-- default.png
|   |   +-- hand.png
|   |   +-- eye.png
|   |   +-- talk.png
|   |   +-- exit.png
|   |   +-- gear.png
|   +-- audio/
|       +-- bgm/
|       +-- sfx/
|       +-- voice/ (optional)
```

---

## Core Systems

### 1. Game Manager (Autoload Singleton)

```gdscript
extends Node

## Core game state manager. Handles scene transitions, act progression,
## and coordination between all game systems.

signal scene_transition_started(from_scene: String, to_scene: String)
signal scene_transition_completed(scene_id: String)
signal act_changed(act_number: int)
signal game_saved
signal game_loaded

var current_scene_id: String = ""
var current_act: int = 1
var game_flags: Dictionary = {}
var is_transitioning: bool = false
var is_cutscene_playing: bool = false

var _scene_data: Dictionary = {}
var _scene_container: Node = null
var _current_scene_node: Node = null

const SCENE_DATA_PATH: String = "res://data/scenes/scene_data.json"


func _ready() -> void:
	_load_scene_data()


func initialize(scene_container: Node) -> void:
	_scene_container = scene_container


func load_scene(scene_id: String, exit_id: String = "") -> void:
	if is_transitioning:
		return

	is_transitioning = true
	var previous_scene: String = current_scene_id
	scene_transition_started.emit(previous_scene, scene_id)

	# Fade out
	await _fade_out(0.4)

	# Remove current scene
	if _current_scene_node:
		_current_scene_node.queue_free()
		_current_scene_node = null

	# Load new scene
	var scene_info: Dictionary = _scene_data.get(scene_id, {})
	var scene_path: String = scene_info.get("scene_path", "")

	if scene_path.is_empty():
		push_error("Scene not found: %s" % scene_id)
		is_transitioning = false
		return

	var scene_resource: PackedScene = load(scene_path)
	_current_scene_node = scene_resource.instantiate()
	_scene_container.add_child(_current_scene_node)

	current_scene_id = scene_id

	# Position player at entry point
	if not exit_id.is_empty():
		var player: Node = _current_scene_node.get_node_or_null("PlayerCharacter")
		var entry_point: Node = _current_scene_node.get_node_or_null("EntryPoints/%s" % exit_id)
		if player and entry_point:
			player.global_position = entry_point.global_position

	# Play scene BGM
	if scene_info.has("bgm"):
		AudioManager.play_bgm(scene_info.bgm)

	# Fade in
	await _fade_in(0.4)

	is_transitioning = false
	scene_transition_completed.emit(scene_id)


func set_flag(flag_name: String, value: Variant = true) -> void:
	game_flags[flag_name] = value


func get_flag(flag_name: String, default: Variant = false) -> Variant:
	return game_flags.get(flag_name, default)


func check_conditions(conditions: Dictionary) -> bool:
	if conditions.has("flags"):
		for flag_name in conditions.flags:
			if game_flags.get(flag_name) != conditions.flags[flag_name]:
				return false

	if conditions.has("has_item"):
		for item_id in conditions.has_item:
			if not InventoryManager.has_item(item_id):
				return false

	if conditions.has("puzzle_solved"):
		for puzzle_id in conditions.puzzle_solved:
			if not PuzzleManager.is_solved(puzzle_id):
				return false

	if conditions.has("act_min"):
		if current_act < conditions.act_min:
			return false

	return true


func play_cutscene(cutscene_path: String) -> void:
	is_cutscene_playing = true
	var cutscene: PackedScene = load(cutscene_path)
	var cutscene_node: Node = cutscene.instantiate()
	_scene_container.add_child(cutscene_node)

	if cutscene_node.has_signal("cutscene_finished"):
		await cutscene_node.cutscene_finished

	cutscene_node.queue_free()
	is_cutscene_playing = false


func get_save_data() -> Dictionary:
	return {
		"version": 1,
		"scene": current_scene_id,
		"act": current_act,
		"flags": game_flags.duplicate(),
		"inventory": InventoryManager.get_save_data(),
		"puzzles": PuzzleManager.get_save_data(),
		"dialogue": DialogueManager.get_save_data(),
		"timestamp": Time.get_unix_time_from_system()
	}


func load_save_data(data: Dictionary) -> void:
	current_act = data.get("act", 1)
	game_flags = data.get("flags", {})
	InventoryManager.load_save_data(data.get("inventory", {}))
	PuzzleManager.load_save_data(data.get("puzzles", {}))
	DialogueManager.load_save_data(data.get("dialogue", {}))
	load_scene(data.get("scene", ""))


func _fade_out(duration: float) -> void:
	var overlay: ColorRect = get_node_or_null("/root/Main/TransitionOverlay")
	if overlay:
		var tween: Tween = create_tween()
		tween.tween_property(overlay, "color:a", 1.0, duration)
		await tween.finished


func _fade_in(duration: float) -> void:
	var overlay: ColorRect = get_node_or_null("/root/Main/TransitionOverlay")
	if overlay:
		var tween: Tween = create_tween()
		tween.tween_property(overlay, "color:a", 0.0, duration)
		await tween.finished


func output_text(text: String) -> void:
	## Display text in the game's text output area (description panel, dialogue box, etc.)
	var text_display: RichTextLabel = get_node_or_null("/root/Main/UI/TextDisplay")
	if text_display:
		text_display.text = text


func _load_scene_data() -> void:
	var file: FileAccess = FileAccess.open(SCENE_DATA_PATH, FileAccess.READ)
	if file:
		_scene_data = JSON.parse_string(file.get_as_text())
		file.close()
```

### 2. Hotspot Component

```gdscript
extends Area2D
class_name Hotspot

## Interactive hotspot in a scene. Defines clickable regions that
## respond to player interaction with examine, use, pickup, or talk actions.

signal hotspot_clicked(hotspot: Hotspot)
signal hotspot_hovered(hotspot: Hotspot)
signal hotspot_exited(hotspot: Hotspot)

enum HotspotType {
	EXAMINE,      # Look at / describe
	PICKUP,       # Add to inventory
	USE,          # Interact / trigger
	TALK,         # NPC dialogue
	EXIT,         # Scene transition
	PUZZLE,       # Opens puzzle interface
	CONTAINER     # Openable container with items
}

@export var hotspot_id: String = ""
@export var display_name: String = ""
@export var hotspot_type: HotspotType = HotspotType.EXAMINE
@export var cursor_override: String = ""  # Override default cursor for type
@export_multiline var examine_text: String = ""
@export_multiline var use_text: String = ""
@export_multiline var use_fail_text: String = "That doesn't work."
@export var walk_to_position: Marker2D = null  # Where player walks to interact
@export var is_active: bool = true
@export var highlight_on_hover: bool = true
@export var required_item_id: String = ""  # Item needed to interact
@export var activation_conditions: Dictionary = {}

# Exit-specific
@export var exit_target_scene: String = ""
@export var exit_entry_point: String = ""

# Pickup-specific
@export var item_data_id: String = ""

# Container-specific
@export var contained_items: Array[String] = []
@export var is_open: bool = false
@export_multiline var open_text: String = ""
@export_multiline var locked_text: String = "It's locked."

var _is_highlighted: bool = false
var _original_modulate: Color = Color.WHITE


func _ready() -> void:
	input_pickable = true
	mouse_entered.connect(_on_mouse_entered)
	mouse_exited.connect(_on_mouse_exited)

	# Check activation conditions
	if not activation_conditions.is_empty():
		if not GameManager.check_conditions(activation_conditions):
			is_active = false
			visible = false


func _input_event(_viewport: Viewport, event: InputEvent, _shape_idx: int) -> void:
	if not is_active:
		return

	if event is InputEventMouseButton and event.pressed:
		if event.button_index == MOUSE_BUTTON_LEFT:
			hotspot_clicked.emit(self)
		elif event.button_index == MOUSE_BUTTON_RIGHT:
			# Right-click always examines
			_show_examine_text()


func interact(item_id: String = "") -> Dictionary:
	if not is_active:
		return {"text": "Nothing happens.", "style": "normal"}

	match hotspot_type:
		HotspotType.EXAMINE:
			return _handle_examine()
		HotspotType.PICKUP:
			return _handle_pickup()
		HotspotType.USE:
			return _handle_use(item_id)
		HotspotType.TALK:
			return _handle_talk()
		HotspotType.EXIT:
			return _handle_exit()
		HotspotType.PUZZLE:
			return _handle_puzzle()
		HotspotType.CONTAINER:
			return _handle_container(item_id)

	return {"text": "Nothing happens.", "style": "normal"}


func use_item_on(item_id: String) -> Dictionary:
	# Check if this hotspot accepts this item
	if not required_item_id.is_empty() and item_id == required_item_id:
		return _handle_use(item_id)

	# Check puzzle manager for item-on-target solutions
	var puzzle_result: Dictionary = PuzzleManager.try_use_item_on(item_id, hotspot_id)
	if not puzzle_result.is_empty():
		return puzzle_result

	# Generic rejection
	var item_name: String = InventoryManager.get_item_name(item_id)
	return {
		"text": "Using the %s on the %s doesn't seem to work." % [item_name, display_name],
		"style": "normal"
	}


func _handle_examine() -> Dictionary:
	return {"text": examine_text if not examine_text.is_empty() else "Nothing special about the %s." % display_name, "style": "examine"}


func _handle_pickup() -> Dictionary:
	if item_data_id.is_empty():
		return {"text": "You can't take that.", "style": "normal"}

	var item: Dictionary = InventoryManager.get_item_definition(item_data_id)
	if item.is_empty():
		return {"text": "You can't take that.", "style": "normal"}

	InventoryManager.add_item(item_data_id)
	is_active = false
	visible = false

	return {
		"text": item.get("pickup_text", "You take the %s." % display_name),
		"style": "pickup"
	}


func _handle_use(item_id: String) -> Dictionary:
	if not required_item_id.is_empty() and item_id != required_item_id:
		return {"text": use_fail_text, "style": "normal"}

	if not required_item_id.is_empty() and item_id == required_item_id:
		# Consume item if specified
		if InventoryManager.has_item(item_id):
			InventoryManager.remove_item(item_id)

	GameManager.set_flag("used_%s" % hotspot_id, true)
	return {"text": use_text if not use_text.is_empty() else "You use the %s." % display_name, "style": "use"}


func _handle_talk() -> Dictionary:
	DialogueManager.start_dialogue(hotspot_id)
	return {}


func _handle_exit() -> Dictionary:
	if exit_target_scene.is_empty():
		return {"text": "You can't go that way.", "style": "normal"}

	GameManager.load_scene(exit_target_scene, exit_entry_point)
	return {}


func _handle_puzzle() -> Dictionary:
	PuzzleManager.open_puzzle_interface(hotspot_id)
	return {}


func _handle_container(item_id: String) -> Dictionary:
	if not is_open:
		if not required_item_id.is_empty() and item_id != required_item_id:
			return {"text": locked_text, "style": "normal"}

		is_open = true
		# Give contained items
		for contained_id in contained_items:
			InventoryManager.add_item(contained_id)

		var item_names: Array = []
		for contained_id in contained_items:
			item_names.append(InventoryManager.get_item_name(contained_id))

		var contents_text: String = " Inside you find: %s." % ", ".join(item_names) if not item_names.is_empty() else ""
		return {"text": open_text + contents_text, "style": "discovery"}

	return {"text": "It's already open. There's nothing else inside.", "style": "normal"}


func _show_examine_text() -> void:
	GameManager.output_text(examine_text if not examine_text.is_empty() else "You see the %s." % display_name)


func _on_mouse_entered() -> void:
	if not is_active:
		return

	hotspot_hovered.emit(self)

	if highlight_on_hover:
		_is_highlighted = true
		_original_modulate = modulate
		modulate = Color(1.2, 1.2, 1.2, 1.0)

	# Set cursor
	var cursor_type: String = cursor_override
	if cursor_type.is_empty():
		match hotspot_type:
			HotspotType.EXAMINE: cursor_type = "eye"
			HotspotType.PICKUP: cursor_type = "hand"
			HotspotType.USE: cursor_type = "gear"
			HotspotType.TALK: cursor_type = "talk"
			HotspotType.EXIT: cursor_type = "exit"
			HotspotType.PUZZLE: cursor_type = "gear"
			HotspotType.CONTAINER: cursor_type = "hand"

	CursorManager.set_cursor(cursor_type)


func _on_mouse_exited() -> void:
	hotspot_exited.emit(self)

	if _is_highlighted:
		modulate = _original_modulate
		_is_highlighted = false

	CursorManager.set_cursor("default")
```

### 3. Cursor Manager

```gdscript
extends Node

## Manages cursor state, icon, and selected inventory item.

signal cursor_changed(cursor_name: String)
signal item_selected(item_id: String)
signal item_deselected

var _current_cursor: String = "default"
var _selected_item_id: String = ""
var _cursor_textures: Dictionary = {}

const CURSOR_SIZE: Vector2 = Vector2(32, 32)
const CURSOR_HOTSPOT: Vector2 = Vector2(0, 0)  # Top-left for arrow


func _ready() -> void:
	_load_cursor_textures()
	set_cursor("default")


func set_cursor(cursor_name: String) -> void:
	if not _selected_item_id.is_empty():
		return  # Don't change cursor while holding item

	_current_cursor = cursor_name
	if _cursor_textures.has(cursor_name):
		Input.set_custom_mouse_cursor(_cursor_textures[cursor_name], Input.CURSOR_ARROW, CURSOR_HOTSPOT)
		cursor_changed.emit(cursor_name)


func select_item(item_id: String) -> void:
	_selected_item_id = item_id
	var icon_path: String = InventoryManager.get_item_icon_path(item_id)
	if ResourceLoader.exists(icon_path):
		Input.set_custom_mouse_cursor(load(icon_path), Input.CURSOR_ARROW, CURSOR_SIZE / 2.0)
	item_selected.emit(item_id)


func deselect_item() -> void:
	_selected_item_id = ""
	set_cursor("default")
	item_deselected.emit()


func get_selected_item() -> String:
	return _selected_item_id


func has_selected_item() -> bool:
	return not _selected_item_id.is_empty()


func _input(event: InputEvent) -> void:
	if event is InputEventMouseButton and event.pressed:
		if event.button_index == MOUSE_BUTTON_RIGHT and has_selected_item():
			deselect_item()


func _load_cursor_textures() -> void:
	var cursor_names: Array[String] = ["default", "hand", "eye", "talk", "exit", "gear"]
	for name in cursor_names:
		var path: String = "res://assets/cursors/%s.png" % name
		if ResourceLoader.exists(path):
			_cursor_textures[name] = load(path)
```

### 4. Player Character

```gdscript
extends CharacterBody2D
class_name PlayerCharacter

## Player character with click-to-move pathfinding, interaction
## animations, and walk-to-hotspot behavior.

signal arrived_at_destination
signal interaction_started(hotspot: Hotspot)

@export var walk_speed: float = 200.0
@export var run_speed: float = 400.0
@export var arrival_distance: float = 10.0

@onready var sprite: AnimatedSprite2D = $AnimatedSprite2D
@onready var navigation_agent: NavigationAgent2D = $NavigationAgent2D

var _is_walking: bool = false
var _is_running: bool = false
var _target_hotspot: Hotspot = null
var _selected_item_for_hotspot: String = ""
var _facing_right: bool = true


func _ready() -> void:
	navigation_agent.velocity_computed.connect(_on_velocity_computed)
	navigation_agent.target_reached.connect(_on_target_reached)


func _physics_process(_delta: float) -> void:
	if not _is_walking:
		return

	if navigation_agent.is_navigation_finished():
		_stop_walking()
		return

	var next_pos: Vector2 = navigation_agent.get_next_path_position()
	var direction: Vector2 = (next_pos - global_position).normalized()
	var speed: float = run_speed if _is_running else walk_speed

	velocity = direction * speed

	# Update facing
	if direction.x > 0.1:
		_facing_right = true
		sprite.flip_h = false
	elif direction.x < -0.1:
		_facing_right = false
		sprite.flip_h = true

	sprite.play("walk")
	move_and_slide()


func walk_to(target_position: Vector2, hotspot: Hotspot = null, item_id: String = "") -> void:
	_target_hotspot = hotspot
	_selected_item_for_hotspot = item_id

	# Use hotspot walk-to position if available
	if hotspot and hotspot.walk_to_position:
		target_position = hotspot.walk_to_position.global_position

	navigation_agent.target_position = target_position
	_is_walking = true
	_is_running = false


func run_to(target_position: Vector2) -> void:
	navigation_agent.target_position = target_position
	_is_walking = true
	_is_running = true
	_target_hotspot = null


func _stop_walking() -> void:
	_is_walking = false
	_is_running = false
	velocity = Vector2.ZERO
	sprite.play("idle")
	arrived_at_destination.emit()

	# Interact with hotspot if walking toward one
	if _target_hotspot:
		_interact_with_hotspot()


func _interact_with_hotspot() -> void:
	if not _target_hotspot:
		return

	var hotspot: Hotspot = _target_hotspot
	_target_hotspot = null

	interaction_started.emit(hotspot)

	# Play interaction animation
	sprite.play("interact")
	await sprite.animation_finished
	sprite.play("idle")

	# Execute interaction
	var result: Dictionary
	if not _selected_item_for_hotspot.is_empty():
		result = hotspot.use_item_on(_selected_item_for_hotspot)
		CursorManager.deselect_item()
	else:
		result = hotspot.interact()

	_selected_item_for_hotspot = ""

	if result.has("text") and not result.text.is_empty():
		GameManager.output_text(result.text)


func _on_velocity_computed(safe_velocity: Vector2) -> void:
	velocity = safe_velocity


func _on_target_reached() -> void:
	_stop_walking()
```

### 5. Scene Controller

```gdscript
extends Node2D
class_name SceneController

## Per-scene logic that manages hotspots, entry/exit points,
## and scene-specific state. Attached to each location scene.

@export var scene_id: String = ""
@export var scene_name: String = ""

@onready var background: Sprite2D = $Background
@onready var foreground: Sprite2D = $Foreground
@onready var hotspot_container: Node2D = $Hotspots
@onready var entry_points: Node2D = $EntryPoints
@onready var player_character: PlayerCharacter = $PlayerCharacter
@onready var navigation_region: NavigationRegion2D = $NavigationRegion2D

var _hotspots: Array[Hotspot] = []


func _ready() -> void:
	_collect_hotspots()
	_setup_hotspot_connections()
	_apply_scene_state()


func _unhandled_input(event: InputEvent) -> void:
	if GameManager.is_transitioning or GameManager.is_cutscene_playing:
		return

	if event is InputEventMouseButton and event.pressed:
		if event.button_index == MOUSE_BUTTON_LEFT:
			_handle_left_click(event.global_position)
		elif event.button_index == MOUSE_BUTTON_RIGHT:
			if CursorManager.has_selected_item():
				CursorManager.deselect_item()

	# Hotspot reveal toggle
	if event.is_action_pressed("reveal_hotspots"):
		_toggle_hotspot_highlights(true)
	elif event.is_action_released("reveal_hotspots"):
		_toggle_hotspot_highlights(false)


func _handle_left_click(click_position: Vector2) -> void:
	# If carrying an item and clicking empty space, deselect
	if CursorManager.has_selected_item():
		# Check if clicking on a hotspot (handled by hotspot signals)
		# If clicking empty space, deselect item
		CursorManager.deselect_item()
		return

	# Walk to clicked position
	player_character.walk_to(click_position)


func _on_hotspot_clicked(hotspot: Hotspot) -> void:
	if CursorManager.has_selected_item():
		# Using inventory item on hotspot
		var item_id: String = CursorManager.get_selected_item()
		player_character.walk_to(hotspot.global_position, hotspot, item_id)
	else:
		# Normal interaction
		player_character.walk_to(hotspot.global_position, hotspot)


func _collect_hotspots() -> void:
	_hotspots.clear()
	for child in hotspot_container.get_children():
		if child is Hotspot:
			_hotspots.append(child)


func _setup_hotspot_connections() -> void:
	for hotspot in _hotspots:
		hotspot.hotspot_clicked.connect(_on_hotspot_clicked)


func _apply_scene_state() -> void:
	# Apply saved state to hotspots
	for hotspot in _hotspots:
		var flag_key: String = "hotspot_%s_%s" % [scene_id, hotspot.hotspot_id]

		# Check if item was already picked up
		if hotspot.hotspot_type == Hotspot.HotspotType.PICKUP:
			if GameManager.get_flag("picked_up_%s" % hotspot.item_data_id, false):
				hotspot.is_active = false
				hotspot.visible = false

		# Check if container was already opened
		if hotspot.hotspot_type == Hotspot.HotspotType.CONTAINER:
			if GameManager.get_flag("opened_%s" % hotspot.hotspot_id, false):
				hotspot.is_open = true

		# Check activation conditions
		if not hotspot.activation_conditions.is_empty():
			hotspot.is_active = GameManager.check_conditions(hotspot.activation_conditions)
			hotspot.visible = hotspot.is_active


func _toggle_hotspot_highlights(show: bool) -> void:
	for hotspot in _hotspots:
		if not hotspot.is_active:
			continue

		if show:
			# Pulse effect
			var tween: Tween = create_tween()
			tween.tween_property(hotspot, "modulate", Color(1.5, 1.5, 1.0, 1.0), 0.2)
			tween.tween_property(hotspot, "modulate", Color.WHITE, 0.2)
		else:
			hotspot.modulate = Color.WHITE
```

### 6. Dialogue Manager

```gdscript
extends Node

## Manages dialogue trees for NPC conversations with topic tracking,
## item-triggered responses, and state-dependent dialogue.

signal dialogue_started(npc_id: String)
signal dialogue_line(speaker: String, text: String, portrait: String)
signal dialogue_choices(choices: Array[Dictionary])
signal dialogue_ended(npc_id: String)

var _dialogue_data: Dictionary = {}  # npc_id -> dialogue tree
var _dialogue_state: Dictionary = {} # npc_id -> {visited_topics: [], relationship: int}
var _current_npc: String = ""
var _current_node: String = ""

const DIALOGUE_DIR: String = "res://data/dialogue/"


func start_dialogue(npc_id: String) -> void:
	_current_npc = npc_id
	_load_npc_dialogue(npc_id)

	if _dialogue_data.is_empty():
		dialogue_line.emit(npc_id, "...", "")
		dialogue_ended.emit(npc_id)
		return

	if not _dialogue_state.has(npc_id):
		_dialogue_state[npc_id] = {"visited_topics": [], "relationship": 0}

	dialogue_started.emit(npc_id)

	# Show greeting
	var greeting: String = _get_greeting(npc_id)
	var portrait: String = _dialogue_data.get("portrait", "")
	var display_name: String = _dialogue_data.get("name", npc_id)
	dialogue_line.emit(display_name, greeting, portrait)

	# Show available topics
	_show_topics()


func select_topic(topic_id: String) -> void:
	var topics: Dictionary = _dialogue_data.get("topics", {})
	if not topics.has(topic_id):
		return

	var topic: Dictionary = topics[topic_id]
	var npc_name: String = _dialogue_data.get("name", _current_npc)
	var portrait: String = _dialogue_data.get("portrait", "")

	# Mark as visited
	if topic_id not in _dialogue_state[_current_npc].visited_topics:
		_dialogue_state[_current_npc].visited_topics.append(topic_id)

	# Show topic dialogue lines
	var lines: Array = topic.get("lines", [])
	for line in lines:
		var speaker: String = line.get("speaker", npc_name)
		var text: String = line.get("text", "")
		dialogue_line.emit(speaker, text, portrait)
		await get_tree().create_timer(0.05).timeout  # Small delay for UI

	# Apply effects
	if topic.has("effects"):
		_apply_topic_effects(topic.effects)

	# Check for sub-choices
	if topic.has("choices"):
		dialogue_choices.emit(topic.choices)
	else:
		# Return to topic list
		_show_topics()


func end_dialogue() -> void:
	var npc_id: String = _current_npc
	_current_npc = ""
	dialogue_ended.emit(npc_id)


func get_npc_item_response(npc_id: String, item_id: String) -> String:
	_load_npc_dialogue(npc_id)
	var responses: Dictionary = _dialogue_data.get("item_responses", {})
	return responses.get(item_id, "They don't seem interested in that.")


func _show_topics() -> void:
	var topics: Dictionary = _dialogue_data.get("topics", {})
	var available_topics: Array[Dictionary] = []

	for topic_id in topics:
		var topic: Dictionary = topics[topic_id]

		# Check conditions
		var conditions: Dictionary = topic.get("conditions", {})
		if not conditions.is_empty() and not GameManager.check_conditions(conditions):
			continue

		var is_visited: bool = topic_id in _dialogue_state.get(_current_npc, {}).get("visited_topics", [])

		available_topics.append({
			"id": topic_id,
			"text": topic.get("prompt", topic_id),
			"visited": is_visited,
			"new": not is_visited
		})

	# Add goodbye option
	available_topics.append({
		"id": "_goodbye",
		"text": "Goodbye.",
		"visited": false,
		"new": false
	})

	dialogue_choices.emit(available_topics)


func _get_greeting(npc_id: String) -> String:
	var state: Dictionary = _dialogue_state.get(npc_id, {})
	var visited: Array = state.get("visited_topics", [])

	if visited.is_empty():
		return _dialogue_data.get("first_greeting", "Hello there.")
	else:
		return _dialogue_data.get("return_greeting", "Welcome back.")


func _apply_topic_effects(effects: Dictionary) -> void:
	if effects.has("set_flags"):
		for flag in effects.set_flags:
			GameManager.set_flag(flag, effects.set_flags[flag])

	if effects.has("give_item"):
		InventoryManager.add_item(effects.give_item)

	if effects.has("relationship"):
		_dialogue_state[_current_npc].relationship += effects.relationship


func _load_npc_dialogue(npc_id: String) -> void:
	var path: String = DIALOGUE_DIR + "npc_%s.json" % npc_id
	var file: FileAccess = FileAccess.open(path, FileAccess.READ)
	if file:
		_dialogue_data = JSON.parse_string(file.get_as_text())
		file.close()
	else:
		_dialogue_data = {}


func get_save_data() -> Dictionary:
	return _dialogue_state.duplicate(true)


func load_save_data(data: Dictionary) -> void:
	_dialogue_state = data.duplicate(true) if data is Dictionary else {}
```

---

## Scene Tree

```
Main (Node2D)
+-- SceneContainer (Node2D)
|     [Current location scene loaded here]
|     +-- Background (Sprite2D)
|     +-- NavigationRegion2D
|     +-- Hotspots (Node2D)
|     |     +-- Hotspot_Door (Area2D + CollisionShape2D)
|     |     +-- Hotspot_Chest (Area2D + CollisionShape2D)
|     |     +-- Hotspot_NPC (Area2D + CollisionShape2D)
|     +-- EntryPoints (Node2D)
|     |     +-- FromTownSquare (Marker2D)
|     |     +-- FromLibrary (Marker2D)
|     +-- PlayerCharacter (CharacterBody2D)
|     |     +-- AnimatedSprite2D
|     |     +-- NavigationAgent2D
|     |     +-- CollisionShape2D
|     +-- NPCs (Node2D)
|     |     +-- Merchant (CharacterBody2D)
|     +-- Foreground (Sprite2D)
+-- UILayer (CanvasLayer) [layer=10]
|     +-- InventoryBar (Control)
|     |     +-- ScrollLeft (Button)
|     |     +-- SlotContainer (HBoxContainer)
|     |     +-- ScrollRight (Button)
|     +-- DialoguePanel (Control)
|     |     +-- Portrait (TextureRect)
|     |     +-- SpeakerLabel (Label)
|     |     +-- TextLabel (RichTextLabel)
|     |     +-- ChoiceContainer (VBoxContainer)
|     |     +-- ContinueButton (Button)
|     +-- HintButton (Button)
|     +-- JournalButton (Button)
|     +-- MenuButton (Button)
+-- OverlayLayer (CanvasLayer) [layer=20]
|     +-- PauseMenu (Control)
|     +-- JournalPanel (Control)
|     +-- SaveLoadScreen (Control)
+-- TransitionOverlay (ColorRect) [layer=30]
|     - Full screen, starts transparent
+-- AudioManager (Node)
      +-- BGMPlayer (AudioStreamPlayer)
      +-- SFXPlayer (AudioStreamPlayer)
      +-- AmbientPlayer (AudioStreamPlayer)
      +-- VoicePlayer (AudioStreamPlayer)
```

---

## Input Map Configuration

```
# project.godot Input Map settings:

[input]
click_interact = MouseButton.Left
click_examine = MouseButton.Right
reveal_hotspots = Key.Tab
open_inventory = Key.I
open_journal = Key.J
request_hint = Key.H
pause_menu = Key.Escape
quick_save = Key.F5
quick_load = Key.F9
toggle_fullscreen = Key.F11
skip_cutscene = Key.Escape, Key.Space
```

---

## Autoload Configuration

```
# project.godot Autoload settings:

[autoload]
GameManager = "*res://scripts/autoload/GameManager.gd"
InventoryManager = "*res://scripts/autoload/InventoryManager.gd"
DialogueManager = "*res://scripts/autoload/DialogueManager.gd"
PuzzleManager = "*res://scripts/autoload/PuzzleManager.gd"
HintManager = "*res://scripts/autoload/HintManager.gd"
SaveManager = "*res://scripts/autoload/SaveManager.gd"
AudioManager = "*res://scripts/autoload/AudioManager.gd"
CursorManager = "*res://scripts/autoload/CursorManager.gd"
```

---

## Navigation Setup

```
NAVIGATION CONFIGURATION:

1. Each location scene has a NavigationRegion2D defining walkable area
2. PlayerCharacter uses NavigationAgent2D for pathfinding
3. Navigation polygon covers the floor/walkable ground area
4. Hotspot walk-to positions (Marker2D) placed at accessible points
5. Player walks to hotspot's walk_to_position before interacting

NAVIGATION REGION SETUP:
  - Draw NavigationPolygon matching walkable floor area
  - Exclude furniture, walls, and obstacle areas
  - Ensure all hotspot walk-to positions are within the polygon
  - Test pathfinding from all entry points to all hotspots
```

---

## Testing Checklist

- [ ] All hotspots respond to hover (cursor change, highlight)
- [ ] All hotspots respond to left-click (interact) and right-click (examine)
- [ ] Hotspot highlight toggle (Tab) reveals all active hotspots
- [ ] Player character walks to click position via navigation
- [ ] Player character walks to hotspot walk-to position before interacting
- [ ] Dialogue trees navigate correctly with topic tracking
- [ ] Dialogue shows visited/new indicators on topics
- [ ] NPCs respond to shown items with specific dialogue
- [ ] Puzzles track state and validate solutions
- [ ] Scene transitions fade smoothly and position player correctly
- [ ] Cursor changes based on hotspot type
- [ ] BGM transitions between scenes with crossfade
- [ ] Cutscenes are skippable
- [ ] No game state becomes unwinnable

---

*This document provides implementation patterns for point-and-click adventure games in Godot 4.6 / 4.7. Adapt scene design, puzzle complexity, and interaction systems to your specific game.*
