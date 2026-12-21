# Visual Novel Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__lifestyle__visual-novel_metagame.md](casual__lifestyle__visual-novel_metagame.md) for UI, progression, save/load, audio, transitions, and metagame systems.

## Overview

Technical specification for implementing a visual novel with branching routes, affection tracking, character sprite management, and gallery systems in Godot 4.6 / 4.7. This design supports multiple character routes, save/load with flowchart visualization, CG gallery, and full reader controls (auto, skip, backlog).

---

## Architecture

### Design Principles

1. **Data-Driven Narrative**: All story content in JSON/Resource files, not hardcoded in scripts
2. **Signal-Based Communication**: Loose coupling between UI, story engine, and presentation layers
3. **State Persistence**: Comprehensive save/load with global completion tracking across playthroughs
4. **Configuration-Driven**: Text speed, auto delay, skip behavior all exposed as settings
5. **Modular Presentation**: Dialogue box, choice menu, character display, and transitions are independent components

### Directory Structure

```
visual_novel/
+-- scripts/
|   +-- autoload/
|   |   +-- StoryManager.gd         # Core narrative engine
|   |   +-- SaveManager.gd          # Save/load and global completion
|   |   +-- AudioManager.gd         # Music and SFX management
|   |   +-- GameConfig.gd           # Player settings (text speed, etc.)
|   +-- core/
|   |   +-- DialogueParser.gd       # Parse story JSON into commands
|   |   +-- AffectionTracker.gd     # Character affection point system
|   |   +-- FlagManager.gd          # Story flags and conditions
|   |   +-- RouteManager.gd         # Route selection and unlock logic
|   +-- ui/
|   |   +-- DialogueBox.gd          # Text display with typewriter effect
|   |   +-- ChoiceMenu.gd           # Choice button presentation
|   |   +-- CharacterDisplay.gd     # Sprite positioning and expressions
|   |   +-- BacklogPanel.gd         # Text history viewer
|   |   +-- TransitionManager.gd    # Screen transitions and effects
|   +-- metagame/
|       +-- GalleryManager.gd       # CG and music gallery tracking
|       +-- FlowchartManager.gd     # Branching path visualization
+-- scenes/
|   +-- Main.tscn                   # Root scene
|   +-- TitleScreen.tscn            # Title menu
|   +-- GameScene.tscn              # Main gameplay scene
|   +-- ui/
|   |   +-- DialogueBox.tscn        # Dialogue box prefab
|   |   +-- ChoiceMenu.tscn         # Choice overlay prefab
|   |   +-- BacklogPanel.tscn       # Backlog viewer prefab
|   |   +-- SettingsMenu.tscn       # Settings prefab
|   |   +-- SaveLoadScreen.tscn     # Save/load interface
|   +-- metagame/
|       +-- Gallery.tscn            # CG gallery viewer
|       +-- MusicRoom.tscn          # Music player
|       +-- Flowchart.tscn          # Route flowchart
+-- story/
|   +-- common/
|   |   +-- prologue.json
|   |   +-- chapter1.json
|   |   +-- chapter2.json
|   +-- routes/
|   |   +-- sakura/
|   |   |   +-- chapter1.json
|   |   |   +-- chapter2.json
|   |   |   +-- endings.json
|   |   +-- hanako/
|   |   +-- rin/
|   +-- shared/
|       +-- characters.json         # Character definitions
|       +-- endings.json            # All ending conditions
+-- assets/
|   +-- characters/
|   |   +-- sakura/
|   |   |   +-- neutral.png
|   |   |   +-- happy.png
|   |   |   +-- sad.png
|   |   +-- hanako/
|   |   +-- rin/
|   +-- backgrounds/
|   |   +-- classroom_day.png
|   |   +-- classroom_evening.png
|   |   +-- rooftop.png
|   +-- cg/
|   |   +-- sakura_confession.png
|   |   +-- hanako_festival.png
|   +-- audio/
|       +-- bgm/
|       |   +-- daily_life.ogg
|       |   +-- romantic.ogg
|       |   +-- tension.ogg
|       +-- sfx/
|       |   +-- text_blip.wav
|       |   +-- choice_select.wav
|       |   +-- page_turn.wav
|       +-- voice/ (optional)
+-- config/
    +-- game_settings.tres          # Default game settings resource
```

---

## Core Systems

### 1. Story Manager (Autoload Singleton)

```gdscript
extends Node

## Core narrative engine that drives the visual novel.
## Processes story data, manages dialogue flow, and coordinates
## with AffectionTracker, FlagManager, and RouteManager.

signal dialogue_started(speaker: String, text: String, expression: String, position: String)
signal narration_started(text: String)
signal choice_presented(choices: Array[Dictionary])
signal choice_made(choice_index: int, choice_data: Dictionary)
signal scene_changed(scene_id: String, background: String, bgm: String)
signal cg_displayed(cg_path: String, cg_id: String)
signal cg_hidden
signal character_entered(char_name: String, expression: String, position: String)
signal character_exited(position: String)
signal character_expression_changed(position: String, expression: String)
signal transition_requested(type: String, duration: float)
signal story_ended(ending_id: String)
signal chapter_started(chapter_id: String)
signal waiting_for_input

var current_chapter: String = ""
var current_scene_id: String = ""
var current_command_index: int = 0
var story_data: Dictionary = {}
var is_waiting_for_choice: bool = false
var is_waiting_for_input: bool = false
var is_processing: bool = false

@onready var affection_tracker: Node = $"/root/AffectionTracker" if has_node("/root/AffectionTracker") else null
@onready var flag_manager: Node = $"/root/FlagManager" if has_node("/root/FlagManager") else null
@onready var route_manager: Node = $"/root/RouteManager" if has_node("/root/RouteManager") else null


func load_chapter(chapter_path: String) -> void:
	var file: FileAccess = FileAccess.open(chapter_path, FileAccess.READ)
	if not file:
		push_error("Failed to open chapter: %s" % chapter_path)
		return

	story_data = JSON.parse_string(file.get_as_text())
	file.close()

	current_chapter = chapter_path
	current_command_index = 0
	current_scene_id = story_data.get("scene_id", "")

	chapter_started.emit(story_data.get("chapter_id", ""))

	# Apply initial scene settings
	if story_data.has("background"):
		scene_changed.emit(current_scene_id, story_data.background, story_data.get("bgm", ""))

	_process_next_command()


func _process_next_command() -> void:
	if is_processing:
		return
	is_processing = true

	var commands: Array = story_data.get("commands", [])
	if current_command_index >= commands.size():
		_handle_chapter_end()
		is_processing = false
		return

	var cmd: Dictionary = commands[current_command_index]

	match cmd.get("type", ""):
		"dialogue":
			_execute_dialogue(cmd)
		"narration":
			_execute_narration(cmd)
		"choice":
			_execute_choice(cmd)
		"branch":
			_execute_branch(cmd)
		"set_flag":
			_execute_set_flag(cmd)
		"set_affection":
			_execute_set_affection(cmd)
		"check_affection":
			_execute_check_affection(cmd)
		"show_character":
			_execute_show_character(cmd)
		"hide_character":
			_execute_hide_character(cmd)
		"change_expression":
			_execute_change_expression(cmd)
		"change_background":
			_execute_change_background(cmd)
		"play_bgm":
			_execute_play_bgm(cmd)
		"play_sfx":
			_execute_play_sfx(cmd)
		"show_cg":
			_execute_show_cg(cmd)
		"hide_cg":
			_execute_hide_cg(cmd)
		"transition":
			_execute_transition(cmd)
		"wait":
			_execute_wait(cmd)
		"jump":
			_execute_jump(cmd)
		"load_chapter":
			_execute_load_chapter(cmd)
		"ending":
			_execute_ending(cmd)
		_:
			push_warning("Unknown command type: %s" % cmd.get("type", ""))
			current_command_index += 1
			is_processing = false
			_process_next_command()
			return

	is_processing = false


func _execute_dialogue(cmd: Dictionary) -> void:
	var speaker: String = cmd.get("speaker", "")
	var text: String = _process_text_variables(cmd.get("text", ""))
	var expression: String = cmd.get("expression", "neutral")
	var position: String = cmd.get("position", "center")

	if cmd.has("expression"):
		character_expression_changed.emit(position, expression)

	dialogue_started.emit(speaker, text, expression, position)
	is_waiting_for_input = true
	waiting_for_input.emit()

	# Add to backlog
	_add_to_backlog(speaker, text)


func _execute_narration(cmd: Dictionary) -> void:
	var text: String = _process_text_variables(cmd.get("text", ""))
	narration_started.emit(text)
	is_waiting_for_input = true
	waiting_for_input.emit()
	_add_to_backlog("", text)


func _execute_choice(cmd: Dictionary) -> void:
	var valid_choices: Array[Dictionary] = []

	for choice in cmd.get("choices", []):
		var conditions: Dictionary = choice.get("conditions", {})
		if _check_conditions(conditions):
			valid_choices.append(choice)

	if valid_choices.is_empty():
		current_command_index += 1
		_process_next_command()
		return

	is_waiting_for_choice = true
	choice_presented.emit(valid_choices)


func select_choice(index: int) -> void:
	if not is_waiting_for_choice:
		return

	is_waiting_for_choice = false
	var cmd: Dictionary = story_data.commands[current_command_index]
	var valid_choices: Array[Dictionary] = []

	for choice in cmd.get("choices", []):
		if _check_conditions(choice.get("conditions", {})):
			valid_choices.append(choice)

	if index < 0 or index >= valid_choices.size():
		return

	var selected: Dictionary = valid_choices[index]
	choice_made.emit(index, selected)

	# Apply effects
	_apply_choice_effects(selected)

	# Add to backlog
	_add_to_backlog("[Choice]", selected.get("text", ""))

	# Navigate
	if selected.has("jump"):
		_jump_to_label(selected.jump)
	else:
		current_command_index += 1
		_process_next_command()


func advance() -> void:
	if not is_waiting_for_input:
		return

	is_waiting_for_input = false
	current_command_index += 1
	_process_next_command()


func _execute_branch(cmd: Dictionary) -> void:
	for branch in cmd.get("branches", []):
		if _check_conditions(branch.get("conditions", {})):
			if branch.has("jump"):
				_jump_to_label(branch.jump)
				return
			elif branch.has("chapter"):
				load_chapter(branch.chapter)
				return

	if cmd.has("default"):
		_jump_to_label(cmd.default)
	else:
		current_command_index += 1
		_process_next_command()


func _execute_set_flag(cmd: Dictionary) -> void:
	if flag_manager:
		flag_manager.set_flag(cmd.get("flag", ""), cmd.get("value", true))
	current_command_index += 1
	_process_next_command()


func _execute_set_affection(cmd: Dictionary) -> void:
	if affection_tracker:
		var character: String = cmd.get("character", "")
		var amount: int = cmd.get("amount", 0)
		affection_tracker.add_affection(character, amount)
	current_command_index += 1
	_process_next_command()


func _execute_check_affection(cmd: Dictionary) -> void:
	if affection_tracker:
		var character: String = cmd.get("character", "")
		var threshold: int = cmd.get("threshold", 0)
		var current_value: int = affection_tracker.get_affection(character)

		if current_value >= threshold and cmd.has("pass"):
			_jump_to_label(cmd.pass)
			return
		elif current_value < threshold and cmd.has("fail"):
			_jump_to_label(cmd.fail)
			return

	current_command_index += 1
	_process_next_command()


func _execute_show_character(cmd: Dictionary) -> void:
	var char_name: String = cmd.get("character", "")
	var expression: String = cmd.get("expression", "neutral")
	var position: String = cmd.get("position", "center")
	character_entered.emit(char_name, expression, position)
	current_command_index += 1
	_process_next_command()


func _execute_hide_character(cmd: Dictionary) -> void:
	var position: String = cmd.get("position", "")
	character_exited.emit(position)
	current_command_index += 1
	_process_next_command()


func _execute_change_expression(cmd: Dictionary) -> void:
	var position: String = cmd.get("position", "center")
	var expression: String = cmd.get("expression", "neutral")
	character_expression_changed.emit(position, expression)
	current_command_index += 1
	_process_next_command()


func _execute_change_background(cmd: Dictionary) -> void:
	var bg_path: String = cmd.get("path", "")
	var transition_type: String = cmd.get("transition", "crossfade")
	var duration: float = cmd.get("duration", 0.5)
	transition_requested.emit(transition_type, duration)
	scene_changed.emit(current_scene_id, bg_path, "")
	current_command_index += 1

	if duration > 0:
		await get_tree().create_timer(duration).timeout

	_process_next_command()


func _execute_play_bgm(cmd: Dictionary) -> void:
	AudioManager.play_bgm(cmd.get("path", ""), cmd.get("fade_duration", 1.5))
	current_command_index += 1
	_process_next_command()


func _execute_play_sfx(cmd: Dictionary) -> void:
	AudioManager.play_sfx(cmd.get("path", ""))
	current_command_index += 1
	_process_next_command()


func _execute_show_cg(cmd: Dictionary) -> void:
	var cg_path: String = cmd.get("path", "")
	var cg_id: String = cmd.get("id", "")
	cg_displayed.emit(cg_path, cg_id)

	# Register CG as seen for gallery
	SaveManager.register_cg_viewed(cg_id)

	is_waiting_for_input = true
	waiting_for_input.emit()


func _execute_hide_cg(cmd: Dictionary) -> void:
	cg_hidden.emit()
	current_command_index += 1
	_process_next_command()


func _execute_transition(cmd: Dictionary) -> void:
	var type: String = cmd.get("effect", "fade_black")
	var duration: float = cmd.get("duration", 0.5)
	transition_requested.emit(type, duration)
	current_command_index += 1

	if duration > 0:
		await get_tree().create_timer(duration).timeout

	_process_next_command()


func _execute_wait(cmd: Dictionary) -> void:
	var duration: float = cmd.get("duration", 1.0)
	current_command_index += 1
	await get_tree().create_timer(duration).timeout
	_process_next_command()


func _execute_jump(cmd: Dictionary) -> void:
	if cmd.has("label"):
		_jump_to_label(cmd.label)
	elif cmd.has("chapter"):
		load_chapter(cmd.chapter)


func _execute_load_chapter(cmd: Dictionary) -> void:
	load_chapter(cmd.get("path", ""))


func _execute_ending(cmd: Dictionary) -> void:
	var ending_id: String = cmd.get("ending_id", "")
	SaveManager.register_ending(ending_id)
	story_ended.emit(ending_id)


func _jump_to_label(label: String) -> void:
	var commands: Array = story_data.get("commands", [])
	for i in range(commands.size()):
		if commands[i].get("label", "") == label:
			current_command_index = i
			_process_next_command()
			return

	push_error("Label not found: %s" % label)


func _apply_choice_effects(choice: Dictionary) -> void:
	var effects: Dictionary = choice.get("effects", {})

	if effects.has("flags"):
		for flag_name in effects.flags:
			if flag_manager:
				flag_manager.set_flag(flag_name, effects.flags[flag_name])

	if effects.has("affection"):
		for char_name in effects.affection:
			if affection_tracker:
				affection_tracker.add_affection(char_name, effects.affection[char_name])


func _check_conditions(conditions: Dictionary) -> bool:
	if conditions.is_empty():
		return true

	if conditions.has("flags") and flag_manager:
		for flag_name in conditions.flags:
			if flag_manager.get_flag(flag_name) != conditions.flags[flag_name]:
				return false

	if conditions.has("affection_min") and affection_tracker:
		for char_name in conditions.affection_min:
			if affection_tracker.get_affection(char_name) < conditions.affection_min[char_name]:
				return false

	if conditions.has("affection_max") and affection_tracker:
		for char_name in conditions.affection_max:
			if affection_tracker.get_affection(char_name) > conditions.affection_max[char_name]:
				return false

	if conditions.has("ending_completed"):
		for ending_id in conditions.ending_completed:
			if not SaveManager.is_ending_completed(ending_id):
				return false

	if conditions.has("route_completed"):
		for route_id in conditions.route_completed:
			if not SaveManager.is_route_completed(route_id):
				return false

	return true


func _process_text_variables(text: String) -> String:
	if flag_manager:
		text = text.replace("{player_name}", str(flag_manager.get_flag("player_name")))
	return text


## Backlog storage
var _backlog: Array[Dictionary] = []
const MAX_BACKLOG_SIZE: int = 500

func _add_to_backlog(speaker: String, text: String) -> void:
	_backlog.append({
		"speaker": speaker,
		"text": text,
		"command_index": current_command_index,
		"chapter": current_chapter
	})

	if _backlog.size() > MAX_BACKLOG_SIZE:
		_backlog.pop_front()


func get_backlog() -> Array[Dictionary]:
	return _backlog


func _handle_chapter_end() -> void:
	if story_data.has("next_chapter"):
		load_chapter(story_data.next_chapter)
	else:
		story_ended.emit("")
```

### 2. Affection Tracker

```gdscript
extends Node

## Tracks affection points for each character across the story.
## Provides threshold checking for route selection and ending determination.

signal affection_changed(character: String, new_value: int, change: int)
signal threshold_reached(character: String, threshold_name: String)

var _affection: Dictionary = {}  # character_name -> int
var _thresholds: Dictionary = {
	"acquaintance": 16,
	"friend": 36,
	"close_friend": 56,
	"intimate": 76,
	"bonded": 91,
	"route_entry": 50,
	"good_ending": 75,
	"true_ending": 90
}

const MIN_AFFECTION: int = 0
const MAX_AFFECTION: int = 100


func add_affection(character: String, amount: int) -> void:
	if not _affection.has(character):
		_affection[character] = 0  # Default starting affection

	var old_value: int = _affection[character]
	_affection[character] = clampi(_affection[character] + amount, MIN_AFFECTION, MAX_AFFECTION)
	var new_value: int = _affection[character]

	if old_value != new_value:
		affection_changed.emit(character, new_value, amount)

	# Check if we crossed any thresholds
	for threshold_name in _thresholds:
		var threshold_value: int = _thresholds[threshold_name]
		if old_value < threshold_value and new_value >= threshold_value:
			threshold_reached.emit(character, threshold_name)


func get_affection(character: String) -> int:
	return _affection.get(character, 50)


func set_affection(character: String, value: int) -> void:
	_affection[character] = clampi(value, MIN_AFFECTION, MAX_AFFECTION)


func get_highest_affection_character() -> String:
	var highest_char: String = ""
	var highest_value: int = -1

	for character in _affection:
		if _affection[character] > highest_value:
			highest_value = _affection[character]
			highest_char = character

	return highest_char


func meets_threshold(character: String, threshold_name: String) -> bool:
	if not _thresholds.has(threshold_name):
		return false
	return get_affection(character) >= _thresholds[threshold_name]


func get_relationship_stage(character: String) -> String:
	var value: int = get_affection(character)

	if value >= _thresholds.bonded:
		return "bonded"
	elif value >= _thresholds.intimate:
		return "intimate"
	elif value >= _thresholds.close_friend:
		return "close_friend"
	elif value >= _thresholds.friend:
		return "friend"
	elif value >= _thresholds.acquaintance:
		return "acquaintance"
	else:
		return "stranger"


func get_all_affection() -> Dictionary:
	return _affection.duplicate()


func reset() -> void:
	_affection.clear()
```

### 3. Flag Manager

```gdscript
extends Node

## Manages story flags and counters for branching logic.
## Supports boolean flags, integer counters, and string states.

signal flag_set(flag_name: String, value: Variant)

var _flags: Dictionary = {}


func set_flag(flag_name: String, value: Variant = true) -> void:
	_flags[flag_name] = value
	flag_set.emit(flag_name, value)


func get_flag(flag_name: String, default: Variant = false) -> Variant:
	return _flags.get(flag_name, default)


func has_flag(flag_name: String) -> bool:
	return _flags.has(flag_name)


func increment_counter(flag_name: String, amount: int = 1) -> int:
	var current: int = int(_flags.get(flag_name, 0))
	current += amount
	_flags[flag_name] = current
	flag_set.emit(flag_name, current)
	return current


func get_all_flags() -> Dictionary:
	return _flags.duplicate()


func load_flags(flags: Dictionary) -> void:
	_flags = flags.duplicate()


func reset() -> void:
	_flags.clear()
```

### 4. Dialogue Box UI

```gdscript
extends Control
class_name DialogueBox

## Displays dialogue text with typewriter effect, speaker name,
## and advance indicator. Supports auto-mode and skip functionality.

signal text_completed
signal advance_requested
signal skip_toggled(enabled: bool)

@export var default_text_speed: float = 40.0  # Characters per second
@export var auto_advance_delay: float = 2.0
@export var fast_skip_speed: float = 0.02  # Seconds between lines in skip mode

@onready var speaker_label: Label = $SpeakerPanel/SpeakerLabel
@onready var text_label: RichTextLabel = $TextPanel/TextLabel
@onready var continue_indicator: Control = $TextPanel/ContinueIndicator
@onready var auto_indicator: Label = $StatusBar/AutoIndicator
@onready var skip_indicator: Label = $StatusBar/SkipIndicator

var _full_text: String = ""
var _visible_chars: float = 0.0
var _is_typing: bool = false
var _auto_mode: bool = false
var _skip_mode: bool = false
var _text_speed: float = 40.0
var _is_narration: bool = false


func _ready() -> void:
	StoryManager.dialogue_started.connect(_on_dialogue_started)
	StoryManager.narration_started.connect(_on_narration_started)
	continue_indicator.visible = false
	auto_indicator.visible = false
	skip_indicator.visible = false

	_text_speed = GameConfig.get_setting("text_speed", default_text_speed)


func _process(delta: float) -> void:
	if _is_typing:
		_visible_chars += _text_speed * delta
		text_label.visible_characters = int(_visible_chars)

		if _visible_chars >= _full_text.length():
			_finish_typing()


func _input(event: InputEvent) -> void:
	if not visible:
		return

	if event.is_action_pressed("advance_text"):
		if _is_typing:
			_instant_complete()
		elif not _skip_mode:
			_request_advance()

	if event.is_action_pressed("toggle_auto"):
		set_auto_mode(not _auto_mode)

	if event.is_action_pressed("toggle_skip"):
		set_skip_mode(not _skip_mode)

	if event.is_action_pressed("hide_ui"):
		visible = not visible


func _on_dialogue_started(speaker: String, text: String, _expression: String, _position: String) -> void:
	_is_narration = false
	speaker_label.text = speaker
	speaker_label.get_parent().visible = speaker != ""
	_start_text_display(text)


func _on_narration_started(text: String) -> void:
	_is_narration = true
	speaker_label.get_parent().visible = false
	_start_text_display(text)


func _start_text_display(text: String) -> void:
	_full_text = text
	text_label.text = text
	_visible_chars = 0.0
	text_label.visible_characters = 0
	_is_typing = true
	continue_indicator.visible = false

	if _skip_mode and _can_skip_line():
		_instant_complete()


func _instant_complete() -> void:
	_visible_chars = float(_full_text.length())
	text_label.visible_characters = -1
	_finish_typing()


func _finish_typing() -> void:
	_is_typing = false
	text_label.visible_characters = -1
	continue_indicator.visible = true
	text_completed.emit()

	if _skip_mode and _can_skip_line():
		await get_tree().create_timer(fast_skip_speed).timeout
		_request_advance()
	elif _auto_mode:
		var delay: float = GameConfig.get_setting("auto_delay", auto_advance_delay)
		await get_tree().create_timer(delay).timeout
		if _auto_mode and not _is_typing:
			_request_advance()


func _request_advance() -> void:
	advance_requested.emit()
	StoryManager.advance()


func _can_skip_line() -> bool:
	var skip_all: bool = GameConfig.get_setting("skip_all_text", false)
	if skip_all:
		return true
	# Only skip previously read text
	return SaveManager.is_text_read(StoryManager.current_chapter, StoryManager.current_command_index)


func set_auto_mode(enabled: bool) -> void:
	_auto_mode = enabled
	_skip_mode = false if enabled else _skip_mode
	auto_indicator.visible = enabled
	skip_indicator.visible = false if enabled else skip_indicator.visible


func set_skip_mode(enabled: bool) -> void:
	_skip_mode = enabled
	_auto_mode = false if enabled else _auto_mode
	skip_indicator.visible = enabled
	auto_indicator.visible = false if enabled else auto_indicator.visible
	skip_toggled.emit(enabled)

	if enabled and not _is_typing:
		_request_advance()


func set_text_speed(speed: float) -> void:
	_text_speed = clampf(speed, 10.0, 200.0)
```

### 5. Choice Menu

```gdscript
extends Control
class_name ChoiceMenu

## Displays choice buttons when story reaches a decision point.
## Supports timed choices and conditional option visibility.

signal choice_selected(index: int)

@export var choice_button_scene: PackedScene
@export var timed_choice_bar: ProgressBar
@export var choice_appear_delay: float = 0.1  # Stagger per button

@onready var button_container: VBoxContainer = $PanelContainer/ButtonContainer

var _timer: Timer = null
var _timed_duration: float = 0.0
var _is_timed: bool = false


func _ready() -> void:
	StoryManager.choice_presented.connect(_on_choices_presented)
	visible = false

	if timed_choice_bar:
		timed_choice_bar.visible = false


func _on_choices_presented(choices: Array[Dictionary]) -> void:
	_clear_buttons()
	visible = true

	# Check for timed choice
	_timed_duration = 0.0
	for choice in choices:
		if choice.has("time_limit"):
			_timed_duration = choice.time_limit
			break

	# Create buttons with stagger animation
	for i in range(choices.size()):
		var button: Button = choice_button_scene.instantiate()
		button.text = choices[i].get("text", "...")
		button.pressed.connect(_on_choice_pressed.bind(i))
		button_container.add_child(button)

		# Stagger appearance
		button.modulate.a = 0.0
		var tween: Tween = create_tween()
		tween.tween_property(button, "modulate:a", 1.0, 0.2).set_delay(choice_appear_delay * i)

	# Start timer if timed
	if _timed_duration > 0.0:
		_start_timed_choice(_timed_duration)


func _on_choice_pressed(index: int) -> void:
	_stop_timer()
	visible = false
	choice_selected.emit(index)
	StoryManager.select_choice(index)


func _start_timed_choice(duration: float) -> void:
	_is_timed = true
	if timed_choice_bar:
		timed_choice_bar.visible = true
		timed_choice_bar.max_value = duration
		timed_choice_bar.value = duration

	_timer = Timer.new()
	_timer.wait_time = duration
	_timer.one_shot = true
	_timer.timeout.connect(_on_timer_expired)
	add_child(_timer)
	_timer.start()


func _process(delta: float) -> void:
	if _is_timed and _timer and timed_choice_bar:
		timed_choice_bar.value = _timer.time_left


func _on_timer_expired() -> void:
	# Select default (last option) or first option on timeout
	var default_index: int = button_container.get_child_count() - 1
	_on_choice_pressed(default_index)


func _stop_timer() -> void:
	_is_timed = false
	if _timer:
		_timer.stop()
		_timer.queue_free()
		_timer = null
	if timed_choice_bar:
		timed_choice_bar.visible = false


func _clear_buttons() -> void:
	for child in button_container.get_children():
		child.queue_free()
```

### 6. Character Display

```gdscript
extends Node2D
class_name CharacterDisplay

## Manages character sprites on screen with positions, expressions,
## and transition animations (fade in/out, slide).

@export var transition_duration: float = 0.3
@export var speaking_highlight_alpha: float = 1.0
@export var non_speaking_alpha: float = 0.7

@onready var left_position: Marker2D = $LeftPosition
@onready var center_position: Marker2D = $CenterPosition
@onready var right_position: Marker2D = $RightPosition
@onready var far_left_position: Marker2D = $FarLeftPosition
@onready var far_right_position: Marker2D = $FarRightPosition

var _active_sprites: Dictionary = {}  # position_name -> {sprite: Sprite2D, character: String}
var _character_textures: Dictionary = {}  # "char/expression" -> Texture2D


func _ready() -> void:
	StoryManager.character_entered.connect(_on_character_entered)
	StoryManager.character_exited.connect(_on_character_exited)
	StoryManager.character_expression_changed.connect(_on_expression_changed)
	StoryManager.dialogue_started.connect(_on_dialogue_started)


func _on_character_entered(char_name: String, expression: String, pos_name: String) -> void:
	# Remove existing character at position
	if _active_sprites.has(pos_name):
		_remove_sprite(pos_name)

	var sprite: Sprite2D = Sprite2D.new()
	sprite.texture = _load_texture(char_name, expression)
	sprite.position = _get_position(pos_name)
	sprite.set_meta("character_name", char_name)
	add_child(sprite)

	_active_sprites[pos_name] = {
		"sprite": sprite,
		"character": char_name
	}

	# Fade in animation
	sprite.modulate.a = 0.0
	var tween: Tween = create_tween()
	tween.tween_property(sprite, "modulate:a", speaking_highlight_alpha, transition_duration)


func _on_character_exited(pos_name: String) -> void:
	_remove_sprite(pos_name)


func _on_expression_changed(pos_name: String, expression: String) -> void:
	if not _active_sprites.has(pos_name):
		return

	var data: Dictionary = _active_sprites[pos_name]
	var sprite: Sprite2D = data.sprite
	var char_name: String = data.character

	sprite.texture = _load_texture(char_name, expression)


func _on_dialogue_started(speaker: String, _text: String, _expression: String, _position: String) -> void:
	# Highlight speaking character, dim others
	for pos_name in _active_sprites:
		var data: Dictionary = _active_sprites[pos_name]
		var sprite: Sprite2D = data.sprite
		var target_alpha: float

		if data.character.to_lower() == speaker.to_lower():
			target_alpha = speaking_highlight_alpha
		else:
			target_alpha = non_speaking_alpha

		var tween: Tween = create_tween()
		tween.tween_property(sprite, "modulate:a", target_alpha, 0.15)


func _remove_sprite(pos_name: String) -> void:
	if not _active_sprites.has(pos_name):
		return

	var sprite: Sprite2D = _active_sprites[pos_name].sprite
	var tween: Tween = create_tween()
	tween.tween_property(sprite, "modulate:a", 0.0, transition_duration)
	tween.tween_callback(sprite.queue_free)
	_active_sprites.erase(pos_name)


func _load_texture(char_name: String, expression: String) -> Texture2D:
	var cache_key: String = "%s/%s" % [char_name.to_lower(), expression]

	if _character_textures.has(cache_key):
		return _character_textures[cache_key]

	var path: String = "res://assets/characters/%s/%s.png" % [char_name.to_lower(), expression]
	if ResourceLoader.exists(path):
		var tex: Texture2D = load(path)
		_character_textures[cache_key] = tex
		return tex

	# Fallback to neutral
	var fallback: String = "res://assets/characters/%s/neutral.png" % char_name.to_lower()
	if ResourceLoader.exists(fallback):
		var tex: Texture2D = load(fallback)
		_character_textures[cache_key] = tex
		return tex

	push_warning("Character texture not found: %s" % path)
	return PlaceholderTexture2D.new()


func _get_position(pos_name: String) -> Vector2:
	match pos_name:
		"far_left":
			return far_left_position.position
		"left":
			return left_position.position
		"center":
			return center_position.position
		"right":
			return right_position.position
		"far_right":
			return far_right_position.position
		_:
			return center_position.position


func clear_all() -> void:
	for pos_name in _active_sprites.keys():
		_remove_sprite(pos_name)
```

### 7. Route Manager

```gdscript
extends Node

## Determines which character route the player enters based on
## accumulated affection points and story flags.

signal route_determined(route_id: String, character: String)
signal route_locked(route_id: String, reason: String)

var _route_definitions: Dictionary = {}
var _current_route: String = ""


func load_route_definitions(path: String) -> void:
	var file: FileAccess = FileAccess.open(path, FileAccess.READ)
	if file:
		_route_definitions = JSON.parse_string(file.get_as_text())
		file.close()


func determine_route() -> String:
	if not AffectionTracker:
		return "default"

	var highest_char: String = AffectionTracker.get_highest_affection_character()
	var highest_value: int = AffectionTracker.get_affection(highest_char)

	# Check route-specific requirements
	for route_id in _route_definitions:
		var route: Dictionary = _route_definitions[route_id]
		var character: String = route.get("character", "")
		var affection_min: int = route.get("affection_min", 50)
		var required_flags: Dictionary = route.get("required_flags", {})
		var required_routes: Array = route.get("required_routes", [])

		# Check completion prerequisites
		var prereqs_met: bool = true
		for req_route in required_routes:
			if not SaveManager.is_route_completed(req_route):
				prereqs_met = false
				break

		if not prereqs_met:
			continue

		# Check flag requirements
		var flags_met: bool = true
		if FlagManager:
			for flag_name in required_flags:
				if FlagManager.get_flag(flag_name) != required_flags[flag_name]:
					flags_met = false
					break

		if not flags_met:
			continue

		# Check affection threshold
		if character == highest_char and highest_value >= affection_min:
			_current_route = route_id
			route_determined.emit(route_id, character)
			return route_id

	# Default/common route if no character route qualifies
	_current_route = "default"
	route_determined.emit("default", "")
	return "default"


func get_current_route() -> String:
	return _current_route


func get_route_chapter_path(route_id: String, chapter_number: int) -> String:
	if _route_definitions.has(route_id):
		var chapters: Array = _route_definitions[route_id].get("chapters", [])
		if chapter_number < chapters.size():
			return chapters[chapter_number]
	return ""
```

---

## Story JSON Format

### Chapter File Structure

```json
{
    "chapter_id": "common_ch1",
    "scene_id": "school_morning",
    "background": "res://assets/backgrounds/classroom_day.png",
    "bgm": "res://assets/audio/bgm/daily_life.ogg",
    "next_chapter": "res://story/common/chapter2.json",
    "commands": [
        {
            "type": "show_character",
            "character": "Sakura",
            "expression": "happy",
            "position": "right"
        },
        {
            "type": "dialogue",
            "speaker": "Sakura",
            "text": "Good morning, {player_name}! Ready for class?",
            "expression": "happy",
            "position": "right"
        },
        {
            "type": "choice",
            "choices": [
                {
                    "text": "Ready as I'll ever be!",
                    "effects": {
                        "affection": {"sakura": 3}
                    }
                },
                {
                    "text": "I'd rather go back to bed...",
                    "effects": {
                        "flags": {"tired_today": true}
                    }
                },
                {
                    "text": "Only if you help me study.",
                    "effects": {
                        "affection": {"sakura": 5},
                        "flags": {"study_request": true}
                    }
                }
            ]
        },
        {
            "type": "branch",
            "branches": [
                {
                    "conditions": {"flags": {"study_request": true}},
                    "jump": "study_together"
                }
            ],
            "default": "normal_morning"
        },
        {
            "label": "study_together",
            "type": "change_expression",
            "position": "right",
            "expression": "embarrassed"
        },
        {
            "type": "dialogue",
            "speaker": "Sakura",
            "text": "S-Sure! I'd love to help you study!",
            "expression": "embarrassed",
            "position": "right"
        },
        {
            "type": "show_cg",
            "path": "res://assets/cg/sakura_study.png",
            "id": "cg_sakura_study_01"
        },
        {
            "label": "normal_morning",
            "type": "narration",
            "text": "The morning sun streamed through the classroom windows as students filed in."
        },
        {
            "type": "transition",
            "effect": "fade_black",
            "duration": 0.8
        }
    ]
}
```

### Route Definition File

```json
{
    "sakura": {
        "character": "Sakura",
        "affection_min": 50,
        "required_flags": {},
        "required_routes": [],
        "chapters": [
            "res://story/routes/sakura/chapter1.json",
            "res://story/routes/sakura/chapter2.json",
            "res://story/routes/sakura/endings.json"
        ]
    },
    "hanako": {
        "character": "Hanako",
        "affection_min": 50,
        "required_flags": {},
        "required_routes": [],
        "chapters": [
            "res://story/routes/hanako/chapter1.json",
            "res://story/routes/hanako/chapter2.json"
        ]
    },
    "true_route": {
        "character": "",
        "affection_min": 0,
        "required_flags": {"all_secrets_found": true},
        "required_routes": ["sakura", "hanako", "rin"],
        "chapters": [
            "res://story/routes/true/chapter1.json",
            "res://story/routes/true/chapter2.json"
        ]
    }
}
```

---

## Scene Tree

```
Main (Node2D)
+-- Background (Sprite2D)
|     - Displays current background image
+-- CharacterDisplay (Node2D)
|     +-- FarLeftPosition (Marker2D) [x=192, y=400]
|     +-- LeftPosition (Marker2D) [x=384, y=400]
|     +-- CenterPosition (Marker2D) [x=960, y=400]
|     +-- RightPosition (Marker2D) [x=1536, y=400]
|     +-- FarRightPosition (Marker2D) [x=1728, y=400]
+-- CGDisplay (TextureRect)
|     - Full-screen CG illustration overlay
+-- TransitionManager (CanvasLayer) [layer=10]
|     +-- ColorRect (covers full screen)
|     +-- TextureRect (for dissolve effects)
+-- UI (CanvasLayer) [layer=5]
|     +-- DialogueBox (Control)
|     |     +-- SpeakerPanel
|     |     |     +-- SpeakerLabel (Label)
|     |     +-- TextPanel (NinePatchRect)
|     |     |     +-- TextLabel (RichTextLabel)
|     |     |     +-- ContinueIndicator (AnimatedSprite2D)
|     |     +-- StatusBar
|     |           +-- AutoIndicator (Label)
|     |           +-- SkipIndicator (Label)
|     +-- ChoiceMenu (Control)
|     |     +-- PanelContainer
|     |           +-- ButtonContainer (VBoxContainer)
|     +-- ControlBar (HBoxContainer)
|     |     +-- AutoButton, SkipButton, LogButton
|     |     +-- SaveButton, LoadButton, ConfigButton
|     +-- BacklogPanel (Control)
|     |     +-- ScrollContainer
|     |     |     +-- EntryContainer (VBoxContainer)
|     |     +-- CloseButton
|     +-- SaveLoadScreen (Control)
|     +-- SettingsMenu (Control)
+-- AudioManager (Node) [Autoload]
      +-- BGMPlayerA (AudioStreamPlayer)
      +-- BGMPlayerB (AudioStreamPlayer)
      +-- SFXPlayer (AudioStreamPlayer)
      +-- AmbientPlayer (AudioStreamPlayer)
      +-- VoicePlayer (AudioStreamPlayer)
```

---

## Input Map Configuration

```
# project.godot Input Map settings:

[input]
advance_text = Key.Space, Key.Enter, MouseButton.Left
toggle_auto = Key.A
toggle_skip = Key.Ctrl (held), Key.S (toggle)
toggle_backlog = Key.L, MouseButton.WheelUp
hide_ui = Key.H, Key.Space (context: no dialogue)
quick_save = Key.F5
quick_load = Key.F9
open_menu = Key.Escape
screenshot = Key.F12
fullscreen = Key.F11
```

---

## Autoload Configuration

```
# project.godot Autoload settings:

[autoload]
GameConfig = "*res://scripts/autoload/GameConfig.gd"
StoryManager = "*res://scripts/autoload/StoryManager.gd"
SaveManager = "*res://scripts/autoload/SaveManager.gd"
AudioManager = "*res://scripts/autoload/AudioManager.gd"
AffectionTracker = "*res://scripts/core/AffectionTracker.gd"
FlagManager = "*res://scripts/core/FlagManager.gd"
RouteManager = "*res://scripts/core/RouteManager.gd"
```

---

## Testing Checklist

- [ ] All dialogue displays correctly with typewriter effect
- [ ] Text speed setting changes are reflected immediately
- [ ] Auto-mode advances after configured delay
- [ ] Skip mode only skips previously read text (default setting)
- [ ] Skip mode stops at choice points
- [ ] Choices branch to correct story paths
- [ ] Affection points accumulate and threshold checks work
- [ ] Flags set and check correctly across scenes
- [ ] Route determination selects correct character route
- [ ] Character sprites display at correct positions
- [ ] Expression changes animate smoothly
- [ ] Timed choices count down and auto-select on expiry

---

*This document provides implementation patterns for visual novels in Godot 4.6 / 4.7. Adapt story formats, character systems, and UI layouts to your specific narrative design.*
