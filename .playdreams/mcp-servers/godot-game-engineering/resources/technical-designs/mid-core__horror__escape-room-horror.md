# Escape Room Horror Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document provides a complete technical specification for implementing an escape room horror game in Godot 4.6 / 4.7. It covers:

- First-person exploration with 3D object inspection
- Puzzle dependency graph system (locked-item chains)
- Inventory and item combination system
- Horror triggers tied to puzzle progress
- Room-based navigation with transition system
- Monster patrol and scripted encounter system
- Environmental interaction (switches, keypads, mechanisms)

---

## Architecture

### Design Principles

1. **Puzzle Dependency Graphs**: Items and puzzles form directed acyclic graphs; solving one unlocks the next
2. **Horror-Puzzle Sync**: Horror intensity escalates as puzzles are solved, not on a timer
3. **Signal-Driven Progression**: Puzzle completion signals drive both game state and horror triggers
4. **3D Inspection**: Objects can be picked up, rotated, and examined for clues
5. **Room Isolation**: Each room is a self-contained scene with its own puzzle set and horror events

### Recommended Directory Structure

```
your_escape_horror/
+-- config/
|   +-- game_config.tres
|   +-- puzzles/
|   |   +-- puzzle_fuse_box.tres
|   |   +-- puzzle_safe_combo.tres
|   |   +-- puzzle_music_box.tres
|   +-- rooms/
|   |   +-- living_room.tres
|   |   +-- basement.tres
|   |   +-- attic.tres
|   +-- items/
|       +-- rusty_key.tres
|       +-- fuse.tres
|       +-- photo_fragment.tres
+-- scripts/
|   +-- autoload/
|   |   +-- Eventbus.gd
|   |   +-- PuzzleManager.gd
|   |   +-- InventoryManager.gd
|   |   +-- HorrorProgressManager.gd
|   |   +-- SceneLoader.gd
|   +-- player/
|   |   +-- PlayerController.gd
|   |   +-- PlayerInteraction.gd
|   |   +-- InspectionCamera.gd
|   +-- puzzle/
|   |   +-- PuzzleBase.gd
|   |   +-- KeyLockPuzzle.gd
|   |   +-- CombinationPuzzle.gd
|   |   +-- SequencePuzzle.gd
|   |   +-- MechanismPuzzle.gd
|   |   +-- ItemCombinePuzzle.gd
|   +-- horror/
|   |   +-- HorrorTrigger.gd
|   |   +-- MonsterController.gd
|   |   +-- JumpScare.gd
|   |   +-- EnvironmentalHorror.gd
|   +-- environment/
|   |   +-- Interactable.gd
|   |   +-- PickupItem.gd
|   |   +-- InspectableObject.gd
|   |   +-- Door.gd
|   |   +-- Switch.gd
|   |   +-- Keypad.gd
|   +-- ui/
|       +-- InventoryUI.gd
|       +-- InspectionUI.gd
|       +-- HintSystem.gd
|       +-- PauseMenu.gd
+-- scenes/
|   +-- MainMenu.tscn
|   +-- player/
|   |   +-- Player.tscn
|   +-- rooms/
|   |   +-- LivingRoom.tscn
|   |   +-- Basement.tscn
|   |   +-- Attic.tscn
|   +-- puzzles/
|   |   +-- SafeLock.tscn
|   |   +-- FuseBox.tscn
|   |   +-- MusicBox.tscn
|   +-- items/
|   |   +-- RustyKey.tscn
|   |   +-- Fuse.tscn
|   +-- horror/
|   |   +-- Monster.tscn
|   +-- ui/
|       +-- InventoryPanel.tscn
|       +-- InspectionView.tscn
+-- assets/
```

### Autoload Order

```gdscript
Eventbus = "res://scripts/autoload/Eventbus.gd"
PuzzleManager = "res://scripts/autoload/PuzzleManager.gd"
InventoryManager = "res://scripts/autoload/InventoryManager.gd"
HorrorProgressManager = "res://scripts/autoload/HorrorProgressManager.gd"
SceneLoader = "res://scripts/autoload/SceneLoader.gd"
```

### Collision Layers

| Layer | Name | Purpose |
|-------|------|---------|
| 1 | World | Static geometry |
| 2 | Player | Player character |
| 3 | Interactables | Puzzles, items, switches |
| 4 | Monster | Horror entity |
| 5 | Triggers | Horror trigger zones |

### Signal Flow

```
PuzzleManager.puzzle_solved(puzzle_id)
  --> HorrorProgressManager (advance horror phase)
  --> Eventbus.puzzle_completed (room-level listeners)
  --> Door/Lock unlocked (if dependency met)

InventoryManager.item_picked_up(item_id)
  --> InventoryUI (update display)
  --> PuzzleManager (check if puzzle requirements met)

HorrorProgressManager.phase_changed(phase)
  --> MonsterController (update behavior)
  --> EnvironmentalHorror (trigger phase events)
  --> AudioManager (change atmosphere)

Eventbus.game_won
  --> EndScreen / credits
```

### Puzzle Dependency Graph Example

```
START
  |
  v
[Find Rusty Key] ---> [Unlock Drawer] ---> [Find Safe Combo Note]
                                                    |
                                                    v
[Find Fuse in Basement] ---> [Fix Fuse Box] ---> [Power On]
                                                    |
        [Enter Safe Combo] <------------------------+
              |
              v
        [Get Master Key] ---> [Unlock Exit Door] ---> WIN
              |
              +---> [Horror Phase 3 triggers]
```

---

## Core Systems

### 1. Puzzle Manager

Tracks puzzle state, dependencies, and completion across the entire game.

```gdscript
# PuzzleConfig.gd
class_name PuzzleConfig
extends Resource

@export var puzzle_id: String = ""
@export var display_name: String = ""
@export var requires_items: Array[String] = []     # item IDs needed
@export var requires_puzzles: Array[String] = []   # puzzle IDs that must be solved first
@export var unlocks: Array[String] = []            # puzzle/door IDs this unlocks
@export var horror_phase_trigger: int = -1         # advance horror to this phase on solve
@export var hint_text: String = ""
```

```gdscript
# PuzzleManager.gd
extends Node

signal puzzle_solved(puzzle_id: String)
signal puzzle_unlocked(puzzle_id: String)
signal all_puzzles_complete

var _puzzles: Dictionary = {}       # puzzle_id -> PuzzleConfig
var _solved: Array[String] = []
var _unlocked: Array[String] = []

func register_puzzle(config: PuzzleConfig) -> void:
	_puzzles[config.puzzle_id] = config
	# Check if immediately available (no dependencies)
	if _check_dependencies(config):
		_unlocked.append(config.puzzle_id)
		puzzle_unlocked.emit(config.puzzle_id)

func attempt_solve(puzzle_id: String) -> bool:
	if puzzle_id in _solved:
		return true
	if puzzle_id not in _puzzles:
		return false

	var config: PuzzleConfig = _puzzles[puzzle_id]

	# Check item requirements
	for item_id: String in config.requires_items:
		if not InventoryManager.has_item(item_id):
			return false

	# Check puzzle dependencies
	if not _check_dependencies(config):
		return false

	# Solve it
	_solved.append(puzzle_id)

	# Consume required items
	for item_id: String in config.requires_items:
		InventoryManager.consume_item(item_id)

	# Unlock dependent puzzles
	for unlock_id: String in config.unlocks:
		if unlock_id not in _unlocked:
			_unlocked.append(unlock_id)
			puzzle_unlocked.emit(unlock_id)

	# Trigger horror phase
	if config.horror_phase_trigger >= 0:
		HorrorProgressManager.set_phase(config.horror_phase_trigger)

	puzzle_solved.emit(puzzle_id)
	Eventbus.puzzle_completed.emit(puzzle_id)

	_check_win_condition()
	return true

func is_solved(puzzle_id: String) -> bool:
	return puzzle_id in _solved

func is_unlocked(puzzle_id: String) -> bool:
	return puzzle_id in _unlocked

func get_solved_count() -> int:
	return _solved.size()

func get_total_count() -> int:
	return _puzzles.size()

func _check_dependencies(config: PuzzleConfig) -> bool:
	for req: String in config.requires_puzzles:
		if req not in _solved:
			return false
	return true

func _check_win_condition() -> void:
	# Win when specific "exit" puzzle is solved
	if is_solved("unlock_exit"):
		all_puzzles_complete.emit()
		Eventbus.game_won.emit()
```

### 2. Inventory Manager

Manages collected items with support for inspection and combination.

```gdscript
# ItemConfig.gd
class_name ItemConfig
extends Resource

@export var item_id: String = ""
@export var display_name: String = ""
@export var description: String = ""
@export var icon: Texture2D
@export var inspect_scene: PackedScene  # 3D model for inspection
@export var combinable_with: Array[String] = []  # other item IDs
@export var combination_result: String = ""       # resulting item ID
@export var is_key_item: bool = true
```

```gdscript
# InventoryManager.gd
extends Node

signal item_added(item_id: String)
signal item_removed(item_id: String)
signal item_combined(item_a: String, item_b: String, result: String)

var _items: Dictionary = {}     # item_id -> ItemConfig
var _held_items: Array[String] = []
var _item_configs: Dictionary = {}

func register_item(config: ItemConfig) -> void:
	_item_configs[config.item_id] = config

func add_item(item_id: String) -> void:
	if item_id not in _held_items:
		_held_items.append(item_id)
		item_added.emit(item_id)

func remove_item(item_id: String) -> void:
	_held_items.erase(item_id)
	item_removed.emit(item_id)

func consume_item(item_id: String) -> void:
	remove_item(item_id)

func has_item(item_id: String) -> bool:
	return item_id in _held_items

func get_held_items() -> Array[String]:
	return _held_items.duplicate()

func get_config(item_id: String) -> ItemConfig:
	if item_id in _item_configs:
		return _item_configs[item_id]
	return null

func try_combine(item_a: String, item_b: String) -> bool:
	var config_a: ItemConfig = get_config(item_a)
	if config_a == null:
		return false

	if item_b in config_a.combinable_with:
		remove_item(item_a)
		remove_item(item_b)
		add_item(config_a.combination_result)
		item_combined.emit(item_a, item_b, config_a.combination_result)
		return true
	return false

func get_item_count() -> int:
	return _held_items.size()
```

### 3. Horror Progress Manager

Ties horror escalation to puzzle progress rather than a timer.

```gdscript
# HorrorProgressManager.gd
extends Node

signal phase_changed(phase: int)
signal horror_event_triggered(event_type: String)

var current_phase: int = 0  # 0 = calm, 1-5 = escalating horror
var _phase_configs: Array[Dictionary] = [
	{ "ambient": "calm", "monster": "inactive", "events": [] },
	{ "ambient": "uneasy", "monster": "inactive", "events": ["distant_sound", "light_flicker"] },
	{ "ambient": "tense", "monster": "peek", "events": ["door_slam", "shadow", "whisper"] },
	{ "ambient": "dread", "monster": "patrol", "events": ["chase_tease", "hallucination"] },
	{ "ambient": "panic", "monster": "hunt", "events": ["jumpscare", "pursuit"] },
	{ "ambient": "climax", "monster": "scripted", "events": ["final_chase"] },
]

func set_phase(phase: int) -> void:
	if phase <= current_phase:
		return
	current_phase = clampi(phase, 0, _phase_configs.size() - 1)
	phase_changed.emit(current_phase)

func get_phase_config() -> Dictionary:
	return _phase_configs[current_phase]

func get_available_events() -> Array:
	return _phase_configs[current_phase]["events"]

func get_monster_state() -> String:
	return _phase_configs[current_phase]["monster"]

func trigger_random_event() -> void:
	var events: Array = get_available_events()
	if events.is_empty():
		return
	var event: String = events[randi() % events.size()]
	horror_event_triggered.emit(event)
```

### 4. Eventbus (Global Signal Hub)

```gdscript
# Eventbus.gd
extends Node

# Puzzle signals
signal puzzle_completed(puzzle_id: String)
signal item_used_on(item_id: String, target_id: String)

# Room signals
signal room_entered(room_id: String)
signal room_exited(room_id: String)

# Monster signals
signal monster_spotted_player
signal monster_lost_player
signal player_hiding(is_hidden: bool)

# Game state
signal game_won
signal game_over

# Interaction
signal interact_highlight(target: Node3D, show: bool)
signal inspect_started(object: Node3D)
signal inspect_ended
```

### 5. 3D Object Inspection System

Allows the player to pick up objects, rotate them in 3D space, and examine details.

```gdscript
# InspectionCamera.gd
extends Node3D

signal inspection_started(object: Node3D)
signal inspection_ended

@export var rotation_speed: float = 0.005
@export var zoom_range: Vector2 = Vector2(0.5, 2.0)

@onready var camera: Camera3D = $InspectCamera
@onready var object_pivot: Node3D = $ObjectPivot
@onready var inspect_light: OmniLight3D = $InspectLight

var _is_inspecting: bool = false
var _current_object: Node3D = null
var _current_zoom: float = 1.0

func start_inspection(inspect_scene: PackedScene) -> void:
	if _current_object:
		end_inspection()

	_current_object = inspect_scene.instantiate() as Node3D
	object_pivot.add_child(_current_object)
	_current_object.position = Vector3.ZERO

	_is_inspecting = true
	camera.current = true
	inspect_light.visible = true
	Input.set_mouse_mode(Input.MOUSE_MODE_VISIBLE)
	inspection_started.emit(_current_object)

func end_inspection() -> void:
	if _current_object:
		_current_object.queue_free()
		_current_object = null

	_is_inspecting = false
	camera.current = false
	inspect_light.visible = false
	Input.set_mouse_mode(Input.MOUSE_MODE_CAPTURED)
	inspection_ended.emit()

func _unhandled_input(event: InputEvent) -> void:
	if not _is_inspecting:
		return

	if event is InputEventMouseMotion and Input.is_mouse_button_pressed(MOUSE_BUTTON_LEFT):
		var motion: InputEventMouseMotion = event as InputEventMouseMotion
		object_pivot.rotate_y(-motion.relative.x * rotation_speed)
		object_pivot.rotate_x(-motion.relative.y * rotation_speed)

	if event is InputEventMouseButton:
		var mb: InputEventMouseButton = event as InputEventMouseButton
		if mb.button_index == MOUSE_BUTTON_WHEEL_UP:
			_current_zoom = clampf(_current_zoom - 0.1, zoom_range.x, zoom_range.y)
			camera.position.z = _current_zoom
		elif mb.button_index == MOUSE_BUTTON_WHEEL_DOWN:
			_current_zoom = clampf(_current_zoom + 0.1, zoom_range.x, zoom_range.y)
			camera.position.z = _current_zoom

	if event.is_action_pressed("ui_cancel") or event.is_action_pressed("interact"):
		end_inspection()

func is_inspecting() -> bool:
	return _is_inspecting
```

### 6. Puzzle Base Class

```gdscript
# PuzzleBase.gd
class_name PuzzleBase
extends Node3D

signal puzzle_completed(puzzle_id: String)
signal puzzle_failed
signal puzzle_interacted

@export var puzzle_config: PuzzleConfig
@export var solved_animation: String = "solved"

@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var interact_area: Area3D = $InteractArea
@onready var highlight_mesh: MeshInstance3D = $HighlightMesh

var _is_solved: bool = false
var _highlight_material: StandardMaterial3D

func _ready() -> void:
	_highlight_material = StandardMaterial3D.new()
	_highlight_material.emission_enabled = true
	_highlight_material.emission = Color(0.3, 0.5, 0.8)
	_highlight_material.emission_energy_multiplier = 0.2

	if puzzle_config:
		PuzzleManager.register_puzzle(puzzle_config)
		PuzzleManager.puzzle_unlocked.connect(_on_puzzle_unlocked)

func interact(player: Node3D) -> void:
	if _is_solved:
		return
	puzzle_interacted.emit()
	_attempt_solve()

func _attempt_solve() -> void:
	# Override in subclasses for specific puzzle logic
	if PuzzleManager.attempt_solve(puzzle_config.puzzle_id):
		_on_solved()

func _on_solved() -> void:
	_is_solved = true
	if animation_player.has_animation(solved_animation):
		animation_player.play(solved_animation)
	puzzle_completed.emit(puzzle_config.puzzle_id)

func _on_puzzle_unlocked(puzzle_id: String) -> void:
	if puzzle_config and puzzle_id == puzzle_config.puzzle_id:
		# Visual feedback that this puzzle is now solvable
		highlight(true)

func highlight(enabled: bool) -> void:
	if highlight_mesh:
		highlight_mesh.material_overlay = _highlight_material if enabled else null
```

### 7. Combination Lock Puzzle

```gdscript
# CombinationPuzzle.gd
class_name CombinationPuzzle
extends PuzzleBase

@export var correct_combination: Array[int] = [3, 7, 1]
@export var dial_count: int = 3

@onready var dials: Array[Node3D] = []

var _current_values: Array[int] = []

func _ready() -> void:
	super._ready()
	_current_values.resize(dial_count)
	_current_values.fill(0)

	# Find dial nodes
	for i: int in dial_count:
		var dial: Node3D = get_node("Dial%d" % (i + 1))
		if dial:
			dials.append(dial)

func interact(player: Node3D) -> void:
	if _is_solved:
		return
	# Open combination UI
	puzzle_interacted.emit()

func rotate_dial(dial_index: int, direction: int) -> void:
	if dial_index < 0 or dial_index >= dial_count:
		return

	_current_values[dial_index] = (_current_values[dial_index] + direction) % 10
	if _current_values[dial_index] < 0:
		_current_values[dial_index] = 9

	# Rotate visual dial
	if dial_index < dials.size():
		var target_rot: float = _current_values[dial_index] * (TAU / 10.0)
		var tween: Tween = create_tween()
		tween.tween_property(dials[dial_index], "rotation:x", target_rot, 0.2)

	_check_combination()

func _check_combination() -> void:
	if _current_values.size() != correct_combination.size():
		return

	for i: int in _current_values.size():
		if _current_values[i] != correct_combination[i]:
			return

	# Correct combination entered
	_attempt_solve()

func get_current_values() -> Array[int]:
	return _current_values.duplicate()
```

### 8. Monster Controller

Monster behavior driven by horror phase, not a timer.

```gdscript
# MonsterController.gd
extends CharacterBody3D

signal player_caught
signal player_spotted
signal monster_retreated

enum State { INACTIVE, PEEK, PATROL, HUNT, SCRIPTED }

@export var patrol_speed: float = 2.0
@export var hunt_speed: float = 4.5
@export var detection_range: float = 15.0
@export var detection_angle: float = 60.0
@export var lose_interest_time: float = 8.0

@onready var nav_agent: NavigationAgent3D = $NavigationAgent3D
@onready var detection_area: Area3D = $DetectionArea
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var audio_player: AudioStreamPlayer3D = $AudioPlayer

var _state: State = State.INACTIVE
var _player: Node3D = null
var _patrol_points: Array[Vector3] = []
var _current_patrol_index: int = 0
var _chase_timer: float = 0.0
var _peek_timer: float = 0.0

func _ready() -> void:
	HorrorProgressManager.phase_changed.connect(_on_phase_changed)
	detection_area.body_entered.connect(_on_detection_entered)
	detection_area.body_exited.connect(_on_detection_exited)
	visible = false

func _physics_process(delta: float) -> void:
	match _state:
		State.INACTIVE:
			return
		State.PEEK:
			_process_peek(delta)
		State.PATROL:
			_process_patrol(delta)
		State.HUNT:
			_process_hunt(delta)
		State.SCRIPTED:
			return  # Handled by animation

func _process_peek(delta: float) -> void:
	_peek_timer -= delta
	if _peek_timer <= 0.0:
		_retreat()

func _process_patrol(delta: float) -> void:
	if _patrol_points.is_empty():
		return

	if nav_agent.is_navigation_finished():
		_current_patrol_index = (_current_patrol_index + 1) % _patrol_points.size()
		nav_agent.target_position = _patrol_points[_current_patrol_index]

	var next_pos: Vector3 = nav_agent.get_next_path_position()
	var direction: Vector3 = (next_pos - global_position).normalized()
	velocity = direction * patrol_speed
	move_and_slide()

	# Face movement direction
	if direction.length() > 0.1:
		look_at(global_position + direction)

func _process_hunt(delta: float) -> void:
	if _player == null:
		_chase_timer -= delta
		if _chase_timer <= 0.0:
			_retreat()
		return

	nav_agent.target_position = _player.global_position
	var next_pos: Vector3 = nav_agent.get_next_path_position()
	var direction: Vector3 = (next_pos - global_position).normalized()
	velocity = direction * hunt_speed
	move_and_slide()

	if direction.length() > 0.1:
		look_at(global_position + direction)

	# Catch check
	if global_position.distance_to(_player.global_position) < 1.5:
		player_caught.emit()
		Eventbus.game_over.emit()

func _on_phase_changed(phase: int) -> void:
	var monster_state: String = HorrorProgressManager.get_monster_state()
	match monster_state:
		"inactive":
			_set_state(State.INACTIVE)
		"peek":
			_set_state(State.PEEK)
			_peek_timer = 3.0
		"patrol":
			_set_state(State.PATROL)
		"hunt":
			_set_state(State.HUNT)
		"scripted":
			_set_state(State.SCRIPTED)

func _set_state(new_state: State) -> void:
	_state = new_state
	visible = new_state != State.INACTIVE

func _on_detection_entered(body: Node3D) -> void:
	if body.is_in_group("player") and _state == State.PATROL:
		# Check if player is hiding
		if Eventbus.player_hiding:
			return
		_player = body
		_set_state(State.HUNT)
		_chase_timer = lose_interest_time
		player_spotted.emit()
		Eventbus.monster_spotted_player.emit()

func _on_detection_exited(body: Node3D) -> void:
	if body == _player:
		_player = null
		_chase_timer = lose_interest_time

func _retreat() -> void:
	_set_state(State.INACTIVE)
	visible = false
	monster_retreated.emit()
	Eventbus.monster_lost_player.emit()

func set_patrol_points(points: Array[Vector3]) -> void:
	_patrol_points = points
	if not _patrol_points.is_empty():
		nav_agent.target_position = _patrol_points[0]
```

### 9. Scene Loader (Room Transitions)

```gdscript
# SceneLoader.gd
extends Node

signal scene_loading_started
signal scene_loading_finished

@onready var fade_overlay: ColorRect

var _fade_duration: float = 0.5

func _ready() -> void:
	# Create fade overlay
	var canvas: CanvasLayer = CanvasLayer.new()
	canvas.layer = 100
	add_child(canvas)

	fade_overlay = ColorRect.new()
	fade_overlay.color = Color.BLACK
	fade_overlay.modulate.a = 0.0
	fade_overlay.anchors_preset = Control.PRESET_FULL_RECT
	canvas.add_child(fade_overlay)

func load_scene(scene_path: String) -> void:
	scene_loading_started.emit()
	var tween: Tween = create_tween()
	tween.tween_property(fade_overlay, "modulate:a", 1.0, _fade_duration)
	tween.tween_callback(func() -> void:
		get_tree().change_scene_to_file(scene_path)
	)
	tween.tween_interval(0.2)
	tween.tween_property(fade_overlay, "modulate:a", 0.0, _fade_duration)
	tween.tween_callback(func() -> void:
		scene_loading_finished.emit()
	)

func load_room(room_id: String) -> void:
	var scene_path: String = "res://scenes/rooms/%s.tscn" % room_id
	Eventbus.room_exited.emit("")
	load_scene(scene_path)
	Eventbus.room_entered.emit(room_id)
```

### 10. Player Interaction System

```gdscript
# PlayerInteraction.gd
extends Node3D

signal interacted(target: Node3D)
signal highlight_changed(target: Node3D, show: bool)

@export var interact_distance: float = 2.5

@onready var raycast: RayCast3D = $RayCast3D
@onready var prompt_label: Label3D = $PromptLabel

var _current_target: Node3D = null

func _process(_delta: float) -> void:
	var new_target: Node3D = null

	if raycast.is_colliding():
		var collider: Node3D = raycast.get_collider() as Node3D
		if collider and collider.has_method("interact"):
			new_target = collider

	if new_target != _current_target:
		if _current_target and _current_target.has_method("highlight"):
			_current_target.highlight(false)
			highlight_changed.emit(_current_target, false)
			Eventbus.interact_highlight.emit(_current_target, false)

		_current_target = new_target

		if _current_target and _current_target.has_method("highlight"):
			_current_target.highlight(true)
			highlight_changed.emit(_current_target, true)
			Eventbus.interact_highlight.emit(_current_target, true)

	# Show prompt
	if _current_target:
		prompt_label.visible = true
		prompt_label.text = "[E] Interact"
		if _current_target.has_method("get_interact_text"):
			prompt_label.text = _current_target.get_interact_text()
	else:
		prompt_label.visible = false

func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("interact") and _current_target:
		_current_target.interact(get_parent())
		interacted.emit(_current_target)
```

### 11. Hint System

Provides progressive hints if the player is stuck, preserving the puzzle challenge.

```gdscript
# HintSystem.gd
extends Node

signal hint_available
signal hint_displayed(text: String)

var _stuck_timer: float = 0.0
var _stuck_threshold: float = 120.0  # 2 minutes without progress
var _last_progress_time: float = 0.0
var _hint_level: int = 0  # 0 = no hint, 1 = vague, 2 = specific, 3 = solution
var _hints_per_puzzle: Dictionary = {}  # puzzle_id -> Array[String]

func _ready() -> void:
	PuzzleManager.puzzle_solved.connect(_on_progress)
	InventoryManager.item_added.connect(func(_id: String) -> void: _on_progress(""))

func _process(delta: float) -> void:
	_stuck_timer += delta
	if _stuck_timer >= _stuck_threshold and _hint_level == 0:
		_hint_level = 1
		hint_available.emit()

func register_hints(puzzle_id: String, hints: Array[String]) -> void:
	_hints_per_puzzle[puzzle_id] = hints

func request_hint() -> String:
	var current_puzzle: String = _get_next_unsolved_puzzle()
	if current_puzzle.is_empty():
		return ""

	if current_puzzle not in _hints_per_puzzle:
		return ""

	var hints: Array = _hints_per_puzzle[current_puzzle]
	var idx: int = clampi(_hint_level - 1, 0, hints.size() - 1)
	var text: String = hints[idx]

	_hint_level = mini(_hint_level + 1, 3)
	_stuck_timer = 0.0
	hint_displayed.emit(text)
	return text

func _on_progress(_id: String) -> void:
	_stuck_timer = 0.0
	_hint_level = 0

func _get_next_unsolved_puzzle() -> String:
	# Find the first unlocked but unsolved puzzle
	for puzzle_id: String in PuzzleManager._unlocked:
		if not PuzzleManager.is_solved(puzzle_id):
			return puzzle_id
	return ""
```

### 12. Main Room Scene

```gdscript
# Room.gd (base room script)
extends Node3D

@export var room_id: String = ""
@export var room_horror_events: Array[String] = []
@export var patrol_path: Path3D

@onready var player: CharacterBody3D = $Player
@onready var monster: CharacterBody3D = $Monster
@onready var ambient_audio: AudioStreamPlayer = $AmbientAudio

var _event_timer: float = 0.0
var _event_interval: float = 30.0

func _ready() -> void:
	Eventbus.room_entered.emit(room_id)
	HorrorProgressManager.phase_changed.connect(_on_phase_changed)
	HorrorProgressManager.horror_event_triggered.connect(_on_horror_event)

	# Set up monster patrol if path exists
	if patrol_path:
		var points: Array[Vector3] = []
		for i: int in patrol_path.curve.point_count:
			points.append(patrol_path.curve.get_point_position(i) + patrol_path.global_position)
		monster.set_patrol_points(points)

	# Apply current horror phase
	_on_phase_changed(HorrorProgressManager.current_phase)

func _process(delta: float) -> void:
	if HorrorProgressManager.current_phase > 0:
		_event_timer -= delta
		if _event_timer <= 0.0:
			_event_timer = _event_interval / HorrorProgressManager.current_phase
			HorrorProgressManager.trigger_random_event()

func _on_phase_changed(phase: int) -> void:
	# Adjust room atmosphere
	match phase:
		0:
			ambient_audio.volume_db = -15.0
		1:
			ambient_audio.volume_db = -10.0
		2, 3:
			ambient_audio.volume_db = -5.0
		4, 5:
			ambient_audio.volume_db = 0.0

func _on_horror_event(event_type: String) -> void:
	match event_type:
		"light_flicker":
			_flicker_room_lights()
		"door_slam":
			_slam_random_door()
		"whisper":
			$WhisperAudio.play()
		"shadow":
			_show_shadow()

func _flicker_room_lights() -> void:
	for light: Node in get_tree().get_nodes_in_group("room_lights"):
		if light is Light3D:
			var l: Light3D = light as Light3D
			var tween: Tween = create_tween()
			var original: float = l.light_energy
			for i: int in 4:
				tween.tween_property(l, "light_energy", 0.0, 0.05)
				tween.tween_property(l, "light_energy", original, 0.05)

func _slam_random_door() -> void:
	var doors: Array[Node] = get_tree().get_nodes_in_group("doors")
	if not doors.is_empty():
		var door: Node = doors[randi() % doors.size()]
		if door.has_method("slam"):
			door.slam()

func _show_shadow() -> void:
	# Brief shadow figure at edge of vision
	monster.visible = true
	var tween: Tween = create_tween()
	tween.tween_interval(0.5)
	tween.tween_callback(func() -> void: monster.visible = false)
```

---

## Scene Tree Reference

```
Room (Node3D)
+-- WorldEnvironment (dark, volumetric fog)
+-- Lights (Node3D)
|   +-- OmniLight3D instances (dim, warm/cool, group "room_lights")
+-- RoomGeometry (Node3D)
|   +-- Walls, Floor, Ceiling (StaticBody3D)
|   +-- Furniture (StaticBody3D instances)
+-- Player (CharacterBody3D)
|   +-- CollisionShape3D
|   +-- Head (Node3D)
|   |   +-- Camera3D
|   |   |   +-- InteractRay (RayCast3D)
|   |   +-- Flashlight (SpotLight3D)
|   +-- PlayerInteraction
|   +-- InspectionCamera
+-- Monster (CharacterBody3D)
|   +-- MeshInstance3D
|   +-- AnimationPlayer
|   +-- NavigationAgent3D
|   +-- DetectionArea (Area3D)
|   +-- AudioPlayer (AudioStreamPlayer3D)
+-- Interactables (Node3D)
|   +-- Puzzle instances (PuzzleBase subclasses)
|   +-- PickupItem instances
|   +-- Door instances (group "doors")
+-- PatrolPath (Path3D)
+-- DoorTriggers (Node3D)
|   +-- Area3D instances (room transitions)
+-- AmbientAudio (AudioStreamPlayer)
+-- WhisperAudio (AudioStreamPlayer3D)
+-- HUD (CanvasLayer)
|   +-- InventoryPanel (Control)
|   +-- InteractPrompt (Label)
|   +-- HintButton (Button)
|   +-- PhaseIndicator (subtle visual)
```

---

## Input Actions

| Action | Key | Context |
|--------|-----|---------|
| forward | W | Walk forward |
| back | S | Walk backward |
| left | A | Strafe left |
| right | D | Strafe right |
| interact | E | Interact with objects, pick up items |
| inspect | R | Inspect held item in 3D |
| inventory | Tab | Toggle inventory |
| flashlight | F | Toggle flashlight |
| hint | H | Request hint (if available) |
| pause | Escape | Pause / close inspection |

---

## Testing Checklist

- [ ] Puzzle dependency graph: solving puzzle A unlocks puzzle B correctly
- [ ] Items can be picked up, stored, used, and combined
- [ ] 3D inspection: object rotates smoothly, zoom works, exit works
- [ ] Combination lock accepts correct code, rejects wrong code
- [ ] Horror phase advances when specific puzzles are solved
- [ ] Monster transitions between inactive, peek, patrol, hunt correctly
- [ ] Monster catches player in hunt mode when close enough
- [ ] Monster loses interest after timeout when player is hidden
- [ ] Room transitions fade correctly and preserve game state
- [ ] Hint system activates after player is stuck for configured duration
- [ ] All doors respond to puzzle unlock signals
- [ ] Audio atmosphere changes with horror phase
- [ ] Game win triggers when exit puzzle is solved

---

## Common Mistakes

- **Puzzle dependencies creating cycles**: Always use DAG (directed acyclic graph); validate at load time
- **Items lost on room transition**: InventoryManager is an autoload; items persist across scenes
- **Monster pathfinding through walls**: Bake NavigationRegion3D per room; re-bake when doors open
- **Interact raycast hitting player**: Exclude player collision layer from raycast mask
- **Horror events during inspection mode**: Check InspectionCamera.is_inspecting() before triggering
- **Too many locked doors without clues**: Each lock should have a nearby clue pointing to the key location
- **Puzzle solutions too obscure**: Test with fresh players; 90% should solve within 5 minutes per puzzle
- **Monster appearing before any puzzle solved**: Phase 0 must always be "inactive"
