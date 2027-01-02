# Interactive Story / Visual Novel Technical Design (Godot 4.6 / 4.7)

## Overview

Technical specification for implementing visual novels and interactive stories in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
visual_novel/
+-- scripts/
|   +-- autoload/
|   |   +-- StoryManager.gd
|   |   +-- SaveManager.gd
|   +-- core/
|   |   +-- DialogueParser.gd
|   |   +-- ChoiceHandler.gd
|   |   +-- CharacterManager.gd
|   +-- ui/
|       +-- DialogueBox.gd
|       +-- ChoiceMenu.gd
+-- scenes/
+-- story/
|   +-- chapter1/
|       +-- scene1.json
+-- assets/
    +-- characters/
    +-- backgrounds/
    +-- audio/
```

---

## Core Systems

### 1. Story Manager

```gdscript
extends Node

signal dialogue_started(speaker: String, text: String)
signal choice_presented(choices: Array)
signal choice_made(index: int)
signal scene_changed(scene_id: String)
signal story_ended

var current_scene: String = ""
var story_flags: Dictionary = {}
var character_affinity: Dictionary = {}
var current_dialogue_index: int = 0
var story_data: Dictionary = {}

func load_scene(scene_path: String) -> void:
    var file = FileAccess.open(scene_path, FileAccess.READ)
    story_data = JSON.parse_string(file.get_as_text())
    current_dialogue_index = 0
    current_scene = scene_path
    scene_changed.emit(story_data.get("scene_id", ""))
    _process_next()

func _process_next() -> void:
    if current_dialogue_index >= story_data.dialogues.size():
        _handle_scene_end()
        return

    var entry = story_data.dialogues[current_dialogue_index]

    match entry.type:
        "dialogue":
            _show_dialogue(entry)
        "choice":
            _show_choices(entry)
        "branch":
            _evaluate_branch(entry)
        "set_flag":
            _set_flag(entry)
            current_dialogue_index += 1
            _process_next()
        "change_scene":
            load_scene(entry.target)

func _show_dialogue(entry: Dictionary) -> void:
    var speaker = entry.get("speaker", "")
    var text = entry.get("text", "")

    # Process text variables
    text = _process_variables(text)

    dialogue_started.emit(speaker, text)

func _show_choices(entry: Dictionary) -> void:
    var valid_choices = []

    for choice in entry.choices:
        if _check_conditions(choice.get("conditions", {})):
            valid_choices.append(choice)

    choice_presented.emit(valid_choices)

func select_choice(index: int) -> void:
    var entry = story_data.dialogues[current_dialogue_index]
    var choice = entry.choices[index]

    # Apply effects
    if choice.has("effects"):
        _apply_effects(choice.effects)

    choice_made.emit(index)

    # Go to next or jump
    if choice.has("jump"):
        _jump_to_label(choice.jump)
    else:
        current_dialogue_index += 1
        _process_next()

func advance() -> void:
    current_dialogue_index += 1
    _process_next()

func _set_flag(entry: Dictionary) -> void:
    story_flags[entry.flag] = entry.value

func _apply_effects(effects: Dictionary) -> void:
    if effects.has("flags"):
        for flag in effects.flags:
            story_flags[flag] = effects.flags[flag]

    if effects.has("affinity"):
        for char_name in effects.affinity:
            if not character_affinity.has(char_name):
                character_affinity[char_name] = 50
            character_affinity[char_name] += effects.affinity[char_name]

func _check_conditions(conditions: Dictionary) -> bool:
    for flag in conditions.get("flags", {}):
        if story_flags.get(flag) != conditions.flags[flag]:
            return false

    for char_name in conditions.get("affinity_min", {}):
        if character_affinity.get(char_name, 0) < conditions.affinity_min[char_name]:
            return false

    return true

func _evaluate_branch(entry: Dictionary) -> void:
    for branch in entry.branches:
        if _check_conditions(branch.conditions):
            _jump_to_label(branch.target)
            return

    # Default branch
    if entry.has("default"):
        _jump_to_label(entry.default)
    else:
        current_dialogue_index += 1
        _process_next()

func _jump_to_label(label: String) -> void:
    for i in range(story_data.dialogues.size()):
        if story_data.dialogues[i].get("label") == label:
            current_dialogue_index = i
            _process_next()
            return

func _process_variables(text: String) -> String:
    # Replace {player_name} etc
    text = text.replace("{player_name}", story_flags.get("player_name", "Player"))
    return text

func _handle_scene_end() -> void:
    if story_data.has("next_scene"):
        load_scene(story_data.next_scene)
    else:
        story_ended.emit()
```

### 2. Story JSON Format

```json
{
    "scene_id": "chapter1_scene1",
    "background": "res://assets/backgrounds/cafe.png",
    "bgm": "res://assets/audio/calm.ogg",
    "dialogues": [
        {
            "type": "dialogue",
            "speaker": "Alice",
            "text": "Hello, {player_name}! How are you today?",
            "expression": "happy",
            "position": "left"
        },
        {
            "type": "choice",
            "choices": [
                {
                    "text": "I'm doing great!",
                    "effects": {
                        "affinity": {"alice": 5}
                    }
                },
                {
                    "text": "Not so good, actually.",
                    "effects": {
                        "flags": {"mood": "sad"}
                    }
                }
            ]
        },
        {
            "type": "branch",
            "branches": [
                {
                    "conditions": {"flags": {"mood": "sad"}},
                    "target": "comfort_scene"
                }
            ],
            "default": "happy_path"
        },
        {
            "label": "happy_path",
            "type": "dialogue",
            "speaker": "Alice",
            "text": "That's wonderful to hear!"
        }
    ],
    "next_scene": "res://story/chapter1/scene2.json"
}
```

### 3. Dialogue Box UI

```gdscript
extends Control
class_name DialogueBox

signal text_finished
signal advance_requested

@export var text_speed: float = 30.0  # Characters per second
@export var auto_advance_delay: float = 2.0

var full_text: String = ""
var visible_chars: int = 0
var is_typing: bool = false
var auto_mode: bool = false

@onready var name_label: Label = $NameLabel
@onready var text_label: RichTextLabel = $TextLabel
@onready var continue_indicator: Control = $ContinueIndicator

func _ready() -> void:
    StoryManager.dialogue_started.connect(_on_dialogue_started)
    continue_indicator.visible = false

func _process(delta: float) -> void:
    if is_typing:
        visible_chars += text_speed * delta
        text_label.visible_characters = int(visible_chars)

        if visible_chars >= full_text.length():
            _finish_typing()

func _input(event: InputEvent) -> void:
    if event.is_action_pressed("advance"):
        if is_typing:
            # Skip to end
            visible_chars = full_text.length()
            text_label.visible_characters = -1
            _finish_typing()
        else:
            advance_requested.emit()
            StoryManager.advance()

func _on_dialogue_started(speaker: String, text: String) -> void:
    name_label.text = speaker
    full_text = text
    text_label.text = text
    visible_chars = 0
    text_label.visible_characters = 0
    is_typing = true
    continue_indicator.visible = false

func _finish_typing() -> void:
    is_typing = false
    text_label.visible_characters = -1
    continue_indicator.visible = true
    text_finished.emit()

    if auto_mode:
        await get_tree().create_timer(auto_advance_delay).timeout
        advance_requested.emit()
        StoryManager.advance()

func set_auto_mode(enabled: bool) -> void:
    auto_mode = enabled
```

### 4. Choice Menu

```gdscript
extends Control
class_name ChoiceMenu

@export var choice_button_scene: PackedScene

@onready var button_container: VBoxContainer = $ButtonContainer

func _ready() -> void:
    StoryManager.choice_presented.connect(_on_choices_presented)
    visible = false

func _on_choices_presented(choices: Array) -> void:
    _clear_buttons()
    visible = true

    for i in range(choices.size()):
        var button = choice_button_scene.instantiate()
        button.text = choices[i].text
        button.pressed.connect(_on_choice_selected.bind(i))
        button_container.add_child(button)

func _on_choice_selected(index: int) -> void:
    visible = false
    StoryManager.select_choice(index)

func _clear_buttons() -> void:
    for child in button_container.get_children():
        child.queue_free()
```

### 5. Character Display

```gdscript
extends Node2D
class_name CharacterDisplay

@export var character_data: Dictionary = {}  # name -> sprite data

var active_characters: Dictionary = {}  # position -> CharacterSprite

@onready var left_position: Marker2D = $LeftPosition
@onready var center_position: Marker2D = $CenterPosition
@onready var right_position: Marker2D = $RightPosition

func show_character(char_name: String, expression: String, position: String) -> void:
    var pos_node = _get_position_node(position)

    if active_characters.has(position):
        active_characters[position].queue_free()

    var sprite = Sprite2D.new()
    sprite.texture = _get_character_texture(char_name, expression)
    sprite.position = pos_node.position
    add_child(sprite)

    active_characters[position] = sprite

    # Fade in
    sprite.modulate.a = 0
    var tween = create_tween()
    tween.tween_property(sprite, "modulate:a", 1.0, 0.3)

func hide_character(position: String) -> void:
    if active_characters.has(position):
        var sprite = active_characters[position]
        var tween = create_tween()
        tween.tween_property(sprite, "modulate:a", 0.0, 0.3)
        tween.tween_callback(sprite.queue_free)
        active_characters.erase(position)

func change_expression(position: String, expression: String) -> void:
    if active_characters.has(position):
        var char_name = active_characters[position].get_meta("character_name")
        active_characters[position].texture = _get_character_texture(char_name, expression)

func _get_position_node(position: String) -> Marker2D:
    match position:
        "left": return left_position
        "center": return center_position
        "right": return right_position
        _: return center_position

func _get_character_texture(char_name: String, expression: String) -> Texture2D:
    var path = "res://assets/characters/%s/%s.png" % [char_name.to_lower(), expression]
    if ResourceLoader.exists(path):
        return load(path)
    return load("res://assets/characters/%s/neutral.png" % char_name.to_lower())
```

### 6. Save Manager

```gdscript
extends Node

const SAVE_PATH = "user://saves/"
const MAX_SAVES = 20

func save_game(slot: int) -> void:
    var save_data = {
        "timestamp": Time.get_unix_time_from_system(),
        "scene": StoryManager.current_scene,
        "dialogue_index": StoryManager.current_dialogue_index,
        "flags": StoryManager.story_flags,
        "affinity": StoryManager.character_affinity
    }

    var file = FileAccess.open(SAVE_PATH + "save_%d.json" % slot, FileAccess.WRITE)
    file.store_string(JSON.stringify(save_data))

func load_game(slot: int) -> void:
    var path = SAVE_PATH + "save_%d.json" % slot
    if not FileAccess.file_exists(path):
        return

    var file = FileAccess.open(path, FileAccess.READ)
    var save_data = JSON.parse_string(file.get_as_text())

    StoryManager.story_flags = save_data.flags
    StoryManager.character_affinity = save_data.affinity
    StoryManager.load_scene(save_data.scene)
    StoryManager.current_dialogue_index = save_data.dialogue_index

func get_save_info(slot: int) -> Dictionary:
    var path = SAVE_PATH + "save_%d.json" % slot
    if not FileAccess.file_exists(path):
        return {}

    var file = FileAccess.open(path, FileAccess.READ)
    var save_data = JSON.parse_string(file.get_as_text())

    return {
        "timestamp": save_data.timestamp,
        "scene": save_data.scene
    }

func delete_save(slot: int) -> void:
    var path = SAVE_PATH + "save_%d.json" % slot
    if FileAccess.file_exists(path):
        DirAccess.remove_absolute(path)
```

---

## Scene Structure

```
Main
+-- Background (Sprite2D)
+-- CharacterDisplay
+-- UI (CanvasLayer)
    +-- DialogueBox
    +-- ChoiceMenu
    +-- NameBox
    +-- ControlButtons
```

---

## Testing Checklist

- [ ] All dialogue displays correctly
- [ ] Choices branch properly
- [ ] Flags set and check correctly
- [ ] Affinity tracking works
- [ ] Save/Load preserves state
- [ ] Character expressions change
- [ ] Text speed adjustable
- [ ] Auto mode works

---

*This document provides implementation patterns for visual novels in Godot 4.6 / 4.7.*
