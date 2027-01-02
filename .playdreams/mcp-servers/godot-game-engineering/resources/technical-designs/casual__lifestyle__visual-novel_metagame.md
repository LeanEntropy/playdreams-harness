# Visual Novel Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__lifestyle__visual-novel.md](casual__lifestyle__visual-novel.md) for the core narrative engine, affection tracking, flag management, dialogue box, choice menu, character display, and route management systems.

## Overview

Metagame systems for visual novels: save/load with slot management, audio management with crossfade, screen transitions, and text backlog viewer. These systems support the core narrative engine with persistence, presentation polish, and reader convenience features.

---

## Core Systems

### 1. Save Manager (Autoload Singleton)

```gdscript
extends Node

## Manages save/load slots, global completion tracking across playthroughs,
## and read-text history for skip functionality.

signal save_completed(slot: int)
signal load_completed(slot: int)
signal global_data_updated

const MAX_SAVE_SLOTS: int = 20
const SAVE_DIR: String = "user://saves/"
const GLOBAL_SAVE_PATH: String = "user://global.save"

# Global completion data (persists across all playthroughs)
var _completed_endings: Array[String] = []
var _completed_routes: Array[String] = []
var _viewed_cgs: Array[String] = []
var _read_text: Dictionary = {}  # "chapter_path:command_index" -> true
var _played_bgm: Array[String] = []
var _total_playtime: float = 0.0


func _ready() -> void:
	_ensure_save_dir()
	_load_global_data()


func _ensure_save_dir() -> void:
	if not DirAccess.dir_exists_absolute(SAVE_DIR):
		DirAccess.make_dir_recursive_absolute(SAVE_DIR)


# --- Save/Load Slots ---

func save_game(slot: int) -> void:
	var save_data: Dictionary = {
		"version": 1,
		"timestamp": Time.get_unix_time_from_system(),
		"chapter": StoryManager.current_chapter,
		"command_index": StoryManager.current_command_index,
		"scene_id": StoryManager.current_scene_id,
		"affection": AffectionTracker.get_all_affection(),
		"flags": FlagManager.get_all_flags(),
		"route": RouteManager.get_current_route(),
		"backlog_size": StoryManager.get_backlog().size()
	}

	var path: String = _get_slot_path(slot)
	var file: FileAccess = FileAccess.open(path, FileAccess.WRITE)
	if file:
		file.store_string(JSON.stringify(save_data))
		file.close()
		save_completed.emit(slot)


func load_game(slot: int) -> bool:
	var path: String = _get_slot_path(slot)
	if not FileAccess.file_exists(path):
		return false

	var file: FileAccess = FileAccess.open(path, FileAccess.READ)
	if not file:
		return false

	var data: Dictionary = JSON.parse_string(file.get_as_text())
	file.close()

	if data.is_empty():
		return false

	# Restore state
	FlagManager.load_flags(data.get("flags", {}))

	var affection_data: Dictionary = data.get("affection", {})
	for character in affection_data:
		AffectionTracker.set_affection(character, affection_data[character])

	# Load chapter at saved position
	StoryManager.current_command_index = data.get("command_index", 0)
	StoryManager.load_chapter(data.get("chapter", ""))

	load_completed.emit(slot)
	return true


func get_slot_info(slot: int) -> Dictionary:
	var path: String = _get_slot_path(slot)
	if not FileAccess.file_exists(path):
		return {"empty": true}

	var file: FileAccess = FileAccess.open(path, FileAccess.READ)
	if not file:
		return {"empty": true}

	var data: Dictionary = JSON.parse_string(file.get_as_text())
	file.close()

	return {
		"empty": false,
		"timestamp": data.get("timestamp", 0),
		"chapter": data.get("chapter", ""),
		"scene_id": data.get("scene_id", ""),
		"route": data.get("route", "")
	}


func delete_save(slot: int) -> void:
	var path: String = _get_slot_path(slot)
	if FileAccess.file_exists(path):
		DirAccess.remove_absolute(path)


func _get_slot_path(slot: int) -> String:
	return SAVE_DIR + "slot_%02d.save" % slot


# --- Global Completion Tracking ---

func register_ending(ending_id: String) -> void:
	if ending_id not in _completed_endings:
		_completed_endings.append(ending_id)
		_save_global_data()
		global_data_updated.emit()


func is_ending_completed(ending_id: String) -> bool:
	return ending_id in _completed_endings


func register_route_completed(route_id: String) -> void:
	if route_id not in _completed_routes:
		_completed_routes.append(route_id)
		_save_global_data()


func is_route_completed(route_id: String) -> bool:
	return route_id in _completed_routes


func register_cg_viewed(cg_id: String) -> void:
	if cg_id not in _viewed_cgs:
		_viewed_cgs.append(cg_id)
		_save_global_data()


func is_cg_viewed(cg_id: String) -> bool:
	return cg_id in _viewed_cgs


func get_viewed_cgs() -> Array[String]:
	return _viewed_cgs


func register_bgm_played(bgm_path: String) -> void:
	if bgm_path not in _played_bgm:
		_played_bgm.append(bgm_path)
		_save_global_data()


func get_played_bgm() -> Array[String]:
	return _played_bgm


# --- Read Text Tracking (for skip functionality) ---

func mark_text_read(chapter: String, command_index: int) -> void:
	var key: String = "%s:%d" % [chapter, command_index]
	_read_text[key] = true


func is_text_read(chapter: String, command_index: int) -> bool:
	var key: String = "%s:%d" % [chapter, command_index]
	return _read_text.has(key)


# --- Persistence ---

func _save_global_data() -> void:
	var data: Dictionary = {
		"completed_endings": _completed_endings,
		"completed_routes": _completed_routes,
		"viewed_cgs": _viewed_cgs,
		"read_text": _read_text,
		"played_bgm": _played_bgm,
		"total_playtime": _total_playtime
	}

	var file: FileAccess = FileAccess.open(GLOBAL_SAVE_PATH, FileAccess.WRITE)
	if file:
		file.store_string(JSON.stringify(data))
		file.close()


func _load_global_data() -> void:
	if not FileAccess.file_exists(GLOBAL_SAVE_PATH):
		return

	var file: FileAccess = FileAccess.open(GLOBAL_SAVE_PATH, FileAccess.READ)
	if not file:
		return

	var data: Dictionary = JSON.parse_string(file.get_as_text())
	file.close()

	if data.is_empty():
		return

	_completed_endings = data.get("completed_endings", [])
	_completed_routes = data.get("completed_routes", [])
	_viewed_cgs = data.get("viewed_cgs", [])
	_read_text = data.get("read_text", {})
	_played_bgm = data.get("played_bgm", [])
	_total_playtime = data.get("total_playtime", 0.0)
```

### 2. Audio Manager (Autoload Singleton)

```gdscript
extends Node

## Manages background music with crossfade, sound effects, ambient audio,
## and voice playback. Supports dual BGM players for seamless transitions.

signal bgm_changed(path: String)

@onready var bgm_player_a: AudioStreamPlayer = $BGMPlayerA
@onready var bgm_player_b: AudioStreamPlayer = $BGMPlayerB
@onready var sfx_player: AudioStreamPlayer = $SFXPlayer
@onready var ambient_player: AudioStreamPlayer = $AmbientPlayer
@onready var voice_player: AudioStreamPlayer = $VoicePlayer

var _active_bgm_player: AudioStreamPlayer
var _current_bgm_path: String = ""

# Volume settings (linear, 0.0 - 1.0)
var bgm_volume: float = 0.8
var sfx_volume: float = 1.0
var voice_volume: float = 1.0
var ambient_volume: float = 0.5


func _ready() -> void:
	_active_bgm_player = bgm_player_a
	_apply_volumes()


func play_bgm(path: String, fade_duration: float = 1.5) -> void:
	if path == _current_bgm_path:
		return

	if path.is_empty():
		stop_bgm(fade_duration)
		return

	var stream: AudioStream = load(path)
	if not stream:
		push_warning("BGM not found: %s" % path)
		return

	_current_bgm_path = path

	# Crossfade between A and B players
	var outgoing: AudioStreamPlayer = _active_bgm_player
	var incoming: AudioStreamPlayer = bgm_player_b if _active_bgm_player == bgm_player_a else bgm_player_a

	incoming.stream = stream
	incoming.volume_db = -80.0
	incoming.play()

	var tween: Tween = create_tween()
	tween.set_parallel(true)
	tween.tween_property(outgoing, "volume_db", -80.0, fade_duration)
	tween.tween_property(incoming, "volume_db", linear_to_db(bgm_volume), fade_duration)
	tween.set_parallel(false)
	tween.tween_callback(outgoing.stop)

	_active_bgm_player = incoming

	# Track for music room
	SaveManager.register_bgm_played(path)
	bgm_changed.emit(path)


func stop_bgm(fade_duration: float = 1.0) -> void:
	_current_bgm_path = ""
	var tween: Tween = create_tween()
	tween.tween_property(_active_bgm_player, "volume_db", -80.0, fade_duration)
	tween.tween_callback(_active_bgm_player.stop)


func play_sfx(path: String) -> void:
	var stream: AudioStream = load(path)
	if stream:
		sfx_player.stream = stream
		sfx_player.play()


func play_voice(path: String) -> void:
	var stream: AudioStream = load(path)
	if stream:
		voice_player.stream = stream
		voice_player.play()


func stop_voice() -> void:
	voice_player.stop()


func play_ambient(path: String, fade_duration: float = 2.0) -> void:
	var stream: AudioStream = load(path)
	if not stream:
		return

	ambient_player.stream = stream
	ambient_player.volume_db = -80.0
	ambient_player.play()

	var tween: Tween = create_tween()
	tween.tween_property(ambient_player, "volume_db", linear_to_db(ambient_volume), fade_duration)


func stop_ambient(fade_duration: float = 1.0) -> void:
	var tween: Tween = create_tween()
	tween.tween_property(ambient_player, "volume_db", -80.0, fade_duration)
	tween.tween_callback(ambient_player.stop)


func set_bgm_volume(volume: float) -> void:
	bgm_volume = clampf(volume, 0.0, 1.0)
	if _active_bgm_player.playing:
		_active_bgm_player.volume_db = linear_to_db(bgm_volume)


func set_sfx_volume(volume: float) -> void:
	sfx_volume = clampf(volume, 0.0, 1.0)
	sfx_player.volume_db = linear_to_db(sfx_volume)


func set_voice_volume(volume: float) -> void:
	voice_volume = clampf(volume, 0.0, 1.0)
	voice_player.volume_db = linear_to_db(voice_volume)


func _apply_volumes() -> void:
	sfx_player.volume_db = linear_to_db(sfx_volume)
	voice_player.volume_db = linear_to_db(voice_volume)
	ambient_player.volume_db = linear_to_db(ambient_volume)
```

### 3. Transition Manager

```gdscript
extends CanvasLayer

## Handles screen transitions: fade to black, fade to white,
## crossfade/dissolve between scenes. Layer 10 ensures it renders above all game content.

signal transition_started(type: String)
signal transition_midpoint
signal transition_completed

@onready var color_rect: ColorRect = $ColorRect
@onready var texture_rect: TextureRect = $TextureRect

var _is_transitioning: bool = false


func _ready() -> void:
	layer = 10
	color_rect.color = Color(0, 0, 0, 0)
	color_rect.mouse_filter = Control.MOUSE_FILTER_IGNORE
	texture_rect.modulate.a = 0.0
	texture_rect.mouse_filter = Control.MOUSE_FILTER_IGNORE

	StoryManager.transition_requested.connect(_on_transition_requested)


func fade_to_black(duration: float = 0.5) -> void:
	if _is_transitioning:
		return

	_is_transitioning = true
	transition_started.emit("fade_black")
	color_rect.color = Color(0, 0, 0, 0)
	color_rect.mouse_filter = Control.MOUSE_FILTER_STOP

	var tween: Tween = create_tween()
	tween.tween_property(color_rect, "color:a", 1.0, duration)
	tween.tween_callback(transition_midpoint.emit)
	await tween.finished


func fade_from_black(duration: float = 0.5) -> void:
	var tween: Tween = create_tween()
	tween.tween_property(color_rect, "color:a", 0.0, duration)
	await tween.finished

	color_rect.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_is_transitioning = false
	transition_completed.emit()


func fade_to_white(duration: float = 0.5) -> void:
	if _is_transitioning:
		return

	_is_transitioning = true
	transition_started.emit("fade_white")
	color_rect.color = Color(1, 1, 1, 0)
	color_rect.mouse_filter = Control.MOUSE_FILTER_STOP

	var tween: Tween = create_tween()
	tween.tween_property(color_rect, "color:a", 1.0, duration)
	tween.tween_callback(transition_midpoint.emit)
	await tween.finished


func fade_from_white(duration: float = 0.5) -> void:
	var tween: Tween = create_tween()
	tween.tween_property(color_rect, "color:a", 0.0, duration)
	await tween.finished

	color_rect.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_is_transitioning = false
	transition_completed.emit()


func dissolve(texture: Texture2D, duration: float = 1.0) -> void:
	if _is_transitioning:
		return

	_is_transitioning = true
	transition_started.emit("dissolve")

	texture_rect.texture = texture
	texture_rect.modulate.a = 0.0

	var tween: Tween = create_tween()
	tween.tween_property(texture_rect, "modulate:a", 1.0, duration * 0.5)
	tween.tween_callback(transition_midpoint.emit)
	tween.tween_property(texture_rect, "modulate:a", 0.0, duration * 0.5)
	await tween.finished

	_is_transitioning = false
	transition_completed.emit()


func _on_transition_requested(type: String, duration: float) -> void:
	match type:
		"fade_black":
			await fade_to_black(duration * 0.5)
			await fade_from_black(duration * 0.5)
		"fade_white":
			await fade_to_white(duration * 0.5)
			await fade_from_white(duration * 0.5)
		"crossfade":
			# Crossfade handled by dissolve with no texture
			await fade_to_black(duration * 0.5)
			await fade_from_black(duration * 0.5)
		_:
			await fade_to_black(duration * 0.5)
			await fade_from_black(duration * 0.5)


func is_transitioning() -> bool:
	return _is_transitioning
```

### 4. Backlog Panel

```gdscript
extends Control

## Displays scrollable history of dialogue and narration text.
## Activated by scrolling up or pressing the log button.

signal closed
signal entry_jumped(chapter: String, command_index: int)

@onready var scroll_container: ScrollContainer = $ScrollContainer
@onready var entry_container: VBoxContainer = $ScrollContainer/EntryContainer
@onready var close_button: Button = $CloseButton

@export var entry_scene: PackedScene
@export var max_visible_entries: int = 100


func _ready() -> void:
	visible = false
	close_button.pressed.connect(_on_close_pressed)


func open() -> void:
	visible = true
	_populate_entries()

	# Scroll to bottom (most recent)
	await get_tree().process_frame
	scroll_container.scroll_vertical = scroll_container.get_v_scroll_bar().max_value


func close() -> void:
	visible = false
	closed.emit()


func _populate_entries() -> void:
	_clear_entries()

	var backlog: Array[Dictionary] = StoryManager.get_backlog()
	var start_index: int = maxi(0, backlog.size() - max_visible_entries)

	for i in range(start_index, backlog.size()):
		var entry_data: Dictionary = backlog[i]
		_add_entry(entry_data)


func _add_entry(data: Dictionary) -> void:
	var entry: Control

	if entry_scene:
		entry = entry_scene.instantiate()
	else:
		entry = _create_default_entry(data)

	entry_container.add_child(entry)


func _create_default_entry(data: Dictionary) -> Control:
	var container: VBoxContainer = VBoxContainer.new()

	var speaker: String = data.get("speaker", "")
	var text: String = data.get("text", "")

	if not speaker.is_empty():
		var speaker_label: Label = Label.new()
		speaker_label.text = speaker
		speaker_label.add_theme_color_override("font_color", Color(0.8, 0.6, 0.2))
		speaker_label.add_theme_font_size_override("font_size", 14)
		container.add_child(speaker_label)

	var text_label: RichTextLabel = RichTextLabel.new()
	text_label.text = text
	text_label.fit_content = true
	text_label.bbcode_enabled = false
	text_label.custom_minimum_size.y = 40
	container.add_child(text_label)

	var separator: HSeparator = HSeparator.new()
	container.add_child(separator)

	return container


func _clear_entries() -> void:
	for child in entry_container.get_children():
		child.queue_free()


func _on_close_pressed() -> void:
	close()


func _input(event: InputEvent) -> void:
	if not visible:
		if event.is_action_pressed("toggle_backlog"):
			open()
		return

	if event.is_action_pressed("toggle_backlog") or event.is_action_pressed("ui_cancel"):
		close()
		get_viewport().set_input_as_handled()
```

---

## Scene Tree (Metagame Nodes)

```
Main (Node2D)
+-- TransitionManager (CanvasLayer) [layer=10]
|     +-- ColorRect (covers full screen, default transparent)
|     +-- TextureRect (for dissolve effects, default transparent)
+-- UI (CanvasLayer) [layer=5]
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

## Testing Checklist

- [ ] Save/load correctly persists all game state
- [ ] Quick save (F5) and quick load (F9) function
- [ ] Global completion data persists across playthroughs
- [ ] CG gallery tracks viewed CGs
- [ ] Music room tracks played BGM
- [ ] Read text tracking enables skip-read-only mode
- [ ] BGM crossfade transitions smoothly between tracks
- [ ] SFX and voice play without interrupting BGM
- [ ] Fade to black/white transitions block input during transition
- [ ] Dissolve transition displays correctly
- [ ] Backlog shows full dialogue history
- [ ] Backlog scrolls to most recent entry on open
- [ ] Volume settings persist via GameConfig

---

*This document covers metagame systems for visual novels in Godot 4.6 / 4.7. See the related gameplay document for the core narrative engine.*
