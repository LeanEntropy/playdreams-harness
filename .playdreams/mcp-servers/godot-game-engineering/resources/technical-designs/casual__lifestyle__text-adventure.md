# Text Adventure Technical Design (Godot 4.6 / 4.7)

## Overview

Technical specification for implementing a text adventure game in Godot 4.6 / 4.7. This design supports both parser-based and choice-based input, interconnected room graphs, inventory management with item combination, puzzle logic, NPC dialogue, graduated hint systems, auto-mapping, and undo/rewind functionality.

---

## Architecture

### Design Principles

1. **Data-Driven World**: All rooms, objects, NPCs, and puzzles defined in JSON/Resource files
2. **Command Pattern**: Player actions parsed into command objects for undo support
3. **Signal-Based Events**: Loose coupling between parser, world state, and UI
4. **Extensible Verbs**: New verbs added by registering handlers without modifying core parser
5. **State Snapshotting**: Full world state captured per turn for undo/rewind

### Directory Structure

```
text_adventure/
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd          # Core game state and turn management
|   |   +-- WorldManager.gd         # Room graph, navigation, world state
|   |   +-- InventoryManager.gd     # Player inventory management
|   |   +-- SaveManager.gd          # Save/load and undo history
|   |   +-- HintManager.gd          # Graduated hint system
|   +-- core/
|   |   +-- CommandParser.gd        # Parse text input into commands
|   |   +-- CommandExecutor.gd      # Execute parsed commands
|   |   +-- Room.gd                 # Room data class
|   |   +-- GameObject.gd           # Interactive object data class
|   |   +-- NPC.gd                  # NPC data and dialogue state
|   |   +-- PuzzleManager.gd        # Puzzle state tracking and validation
|   +-- ui/
|   |   +-- TextDisplay.gd          # Main text output panel
|   |   +-- InputPanel.gd           # Text input / choice buttons
|   |   +-- InventoryPanel.gd       # Inventory sidebar
|   |   +-- MapPanel.gd             # Auto-generated map display
|   |   +-- HintPanel.gd            # Hint request interface
+-- scenes/
|   +-- Main.tscn                   # Root game scene
|   +-- ui/
|       +-- TextDisplay.tscn
|       +-- InputPanel.tscn
|       +-- InventoryPanel.tscn
|       +-- MapPanel.tscn
+-- data/
|   +-- world/
|   |   +-- rooms.json              # All room definitions
|   |   +-- objects.json            # All object definitions
|   |   +-- npcs.json               # NPC definitions and dialogue
|   |   +-- puzzles.json            # Puzzle conditions and solutions
|   |   +-- combinations.json      # Item combination recipes
|   +-- config/
|       +-- verbs.json              # Verb synonyms and mappings
|       +-- settings.json           # Default game settings
+-- assets/
    +-- audio/
    |   +-- bgm/
    |   +-- sfx/
    |   +-- ambient/
    +-- fonts/
    +-- themes/
```

---

## Core Systems

### 1. Game Manager (Autoload Singleton)

```gdscript
extends Node

## Central game state manager. Tracks turns, score, and coordinates
## between world, inventory, and parser systems.

signal turn_completed(turn_number: int)
signal text_output(text: String, style: String)
signal game_started
signal game_ended(ending: String)
signal score_changed(new_score: int, max_score: int)

var turn_count: int = 0
var score: int = 0
var max_score: int = 100
var is_game_active: bool = false
var game_title: String = "Text Adventure"
var _command_history: Array[Dictionary] = []

const MAX_UNDO_HISTORY: int = 100


func start_game() -> void:
	turn_count = 0
	score = 0
	is_game_active = true

	WorldManager.load_world("res://data/world/rooms.json")
	InventoryManager.reset()
	HintManager.reset()

	game_started.emit()

	# Display opening text
	output_text(game_title, "title")
	output_text("", "blank")

	# Show first room
	var starting_room: Dictionary = WorldManager.get_current_room()
	_display_room(starting_room, true)


func process_input(raw_input: String) -> void:
	if not is_game_active:
		return

	var input: String = raw_input.strip_edges().to_lower()
	if input.is_empty():
		return

	# Save state for undo before processing
	_save_undo_state()

	# Parse command
	var command: Dictionary = CommandParser.parse(input)

	if command.is_empty():
		output_text("I don't understand that command. Type 'help' for a list of commands.", "error")
		return

	# Execute command
	var result: Dictionary = CommandExecutor.execute(command)

	# Display result
	if result.has("text"):
		output_text(result.text, result.get("style", "normal"))

	# Handle turn advancement
	if result.get("advances_turn", false):
		turn_count += 1
		turn_completed.emit(turn_count)
		HintManager.on_turn_advance()

	# Handle score changes
	if result.has("score_change"):
		score += result.score_change
		score = clampi(score, 0, max_score)
		score_changed.emit(score, max_score)

	# Handle room change
	if result.get("room_changed", false):
		var room: Dictionary = WorldManager.get_current_room()
		var first_visit: bool = not WorldManager.is_room_visited(room.get("id", ""))
		WorldManager.mark_room_visited(room.get("id", ""))
		_display_room(room, first_visit)

	# Check win/lose conditions
	if result.has("ending"):
		_end_game(result.ending)


func undo() -> void:
	if _command_history.is_empty():
		output_text("Nothing to undo.", "system")
		return

	var previous_state: Dictionary = _command_history.pop_back()
	WorldManager.restore_state(previous_state.get("world", {}))
	InventoryManager.restore_state(previous_state.get("inventory", {}))
	turn_count = previous_state.get("turn", turn_count - 1)
	score = previous_state.get("score", score)

	output_text("[Previous action undone]", "system")
	var room: Dictionary = WorldManager.get_current_room()
	_display_room(room, false)


func output_text(text: String, style: String = "normal") -> void:
	text_output.emit(text, style)


func _display_room(room: Dictionary, first_visit: bool) -> void:
	var room_name: String = room.get("name", "Unknown Location")
	output_text(room_name, "room_name")

	if first_visit:
		output_text(room.get("long_description", ""), "description")
	else:
		output_text(room.get("short_description", ""), "description")

	# Show state-dependent descriptions
	var state_descs: Array = room.get("state_descriptions", [])
	for state_desc in state_descs:
		var conditions: Dictionary = state_desc.get("conditions", {})
		if WorldManager.check_conditions(conditions):
			output_text(state_desc.get("text", ""), "description")

	# Show visible objects
	var objects: Array = WorldManager.get_room_objects(room.get("id", ""))
	var visible_objects: Array = []
	for obj in objects:
		if not obj.get("hidden", false) and not obj.get("taken", false):
			visible_objects.append(obj.get("name", ""))

	if not visible_objects.is_empty():
		output_text("You can see: %s." % ", ".join(visible_objects), "objects")

	# Show NPCs
	var npcs: Array = WorldManager.get_room_npcs(room.get("id", ""))
	for npc in npcs:
		output_text(npc.get("presence_text", "%s is here." % npc.get("name", "")), "npc")

	# Show exits
	var exits: Dictionary = room.get("exits", {})
	var exit_list: Array = []
	for direction in exits:
		exit_list.append(direction.capitalize())
	if not exit_list.is_empty():
		output_text("Exits: %s" % ", ".join(exit_list), "exits")


func _save_undo_state() -> void:
	var state: Dictionary = {
		"world": WorldManager.get_state_snapshot(),
		"inventory": InventoryManager.get_state_snapshot(),
		"turn": turn_count,
		"score": score
	}

	_command_history.append(state)
	if _command_history.size() > MAX_UNDO_HISTORY:
		_command_history.pop_front()


func _end_game(ending: String) -> void:
	is_game_active = false
	output_text("", "blank")
	output_text("=== %s ===" % ending.to_upper(), "ending")
	output_text("Final Score: %d/%d in %d turns" % [score, max_score, turn_count], "score")
	game_ended.emit(ending)
```

### 2. Command Parser

```gdscript
extends Node

## Parses raw text input into structured command dictionaries.
## Supports verb-noun parsing, prepositions, and synonym resolution.

var _verb_synonyms: Dictionary = {}
var _direction_words: Dictionary = {
	"north": "north", "n": "north",
	"south": "south", "s": "south",
	"east": "east", "e": "east",
	"west": "west", "w": "west",
	"up": "up", "u": "up",
	"down": "down", "d": "down",
	"northeast": "northeast", "ne": "northeast",
	"northwest": "northwest", "nw": "northwest",
	"southeast": "southeast", "se": "southeast",
	"southwest": "southwest", "sw": "southwest"
}

var _prepositions: Array[String] = ["on", "with", "in", "to", "at", "from", "into", "onto", "about", "under", "behind"]
var _articles: Array[String] = ["the", "a", "an", "some"]
var _meta_commands: Array[String] = ["save", "load", "quit", "restart", "help", "hint", "hints",
	"undo", "inventory", "i", "map", "score", "look", "l", "wait", "z", "examine", "x"]


func _ready() -> void:
	_load_verb_synonyms()


func parse(input: String) -> Dictionary:
	var words: PackedStringArray = input.split(" ", false)
	if words.is_empty():
		return {}

	# Remove articles
	var cleaned: Array[String] = []
	for word in words:
		if word not in _articles:
			cleaned.append(word)

	if cleaned.is_empty():
		return {}

	var first_word: String = cleaned[0]

	# Check for direction shorthand
	if _direction_words.has(first_word):
		return {
			"verb": "go",
			"direction": _direction_words[first_word]
		}

	# Check for meta commands
	if first_word in _meta_commands:
		return _parse_meta_command(first_word, cleaned)

	# Standard verb-noun parsing
	return _parse_verb_noun(cleaned)


func _parse_meta_command(command: String, words: Array[String]) -> Dictionary:
	match command:
		"look", "l":
			if words.size() > 1:
				# "look at X" or "look X"
				var target: String = _extract_noun(words, 1)
				return {"verb": "examine", "noun": target}
			return {"verb": "look"}
		"examine", "x":
			if words.size() > 1:
				var target: String = _extract_noun(words, 1)
				return {"verb": "examine", "noun": target}
			return {"verb": "look"}
		"inventory", "i":
			return {"verb": "inventory"}
		"wait", "z":
			return {"verb": "wait"}
		"undo":
			return {"verb": "undo"}
		"save":
			return {"verb": "save"}
		"load":
			return {"verb": "load"}
		"help":
			return {"verb": "help"}
		"hint", "hints":
			return {"verb": "hint"}
		"score":
			return {"verb": "score"}
		"map":
			return {"verb": "map"}
		"quit":
			return {"verb": "quit"}
		"restart":
			return {"verb": "restart"}

	return {"verb": command}


func _parse_verb_noun(words: Array[String]) -> Dictionary:
	if words.is_empty():
		return {}

	var verb: String = _resolve_verb(words[0])
	if verb.is_empty():
		return {}

	var result: Dictionary = {"verb": verb}

	if words.size() < 2:
		return result

	# Find preposition to split noun and indirect object
	var prep_index: int = -1
	for i in range(1, words.size()):
		if words[i] in _prepositions:
			prep_index = i
			break

	if prep_index > 1:
		# "use KEY on DOOR" -> verb=use, noun=key, preposition=on, indirect=door
		result["noun"] = _extract_noun(words, 1, prep_index)
		result["preposition"] = words[prep_index]
		if prep_index + 1 < words.size():
			result["indirect"] = _extract_noun(words, prep_index + 1)
	elif prep_index == 1:
		# "go to LIBRARY" -> verb=go, preposition=to, noun=library
		result["preposition"] = words[prep_index]
		if prep_index + 1 < words.size():
			result["noun"] = _extract_noun(words, prep_index + 1)
	else:
		# "take SWORD" -> verb=take, noun=sword
		result["noun"] = _extract_noun(words, 1)

	# Special case: "go" with direction
	if verb == "go" and result.has("noun"):
		if _direction_words.has(result.noun):
			result["direction"] = _direction_words[result.noun]
			result.erase("noun")

	return result


func _resolve_verb(word: String) -> String:
	if _verb_synonyms.has(word):
		return _verb_synonyms[word]
	return word


func _extract_noun(words: Array[String], start_index: int, end_index: int = -1) -> String:
	if end_index < 0:
		end_index = words.size()

	var noun_parts: Array[String] = []
	for i in range(start_index, end_index):
		if words[i] not in _articles and words[i] not in _prepositions:
			noun_parts.append(words[i])

	return " ".join(noun_parts)


func _load_verb_synonyms() -> void:
	var file: FileAccess = FileAccess.open("res://data/config/verbs.json", FileAccess.READ)
	if not file:
		_setup_default_synonyms()
		return

	_verb_synonyms = JSON.parse_string(file.get_as_text())
	file.close()


func _setup_default_synonyms() -> void:
	_verb_synonyms = {
		# Movement
		"go": "go", "walk": "go", "move": "go", "travel": "go", "head": "go",
		"enter": "go", "exit": "go", "leave": "go", "climb": "go",
		# Observation
		"look": "look", "examine": "examine", "inspect": "examine",
		"study": "examine", "read": "read", "search": "search",
		"listen": "listen", "smell": "smell", "touch": "touch",
		# Inventory
		"take": "take", "get": "take", "grab": "take", "pick": "take", "collect": "take",
		"drop": "drop", "put": "drop", "place": "drop", "discard": "drop",
		"give": "give", "offer": "give", "hand": "give",
		"throw": "throw", "toss": "throw",
		# Interaction
		"use": "use", "apply": "use", "activate": "use",
		"open": "open", "unlock": "open",
		"close": "close", "shut": "close", "lock": "close",
		"push": "push", "shove": "push", "press": "push",
		"pull": "pull", "yank": "pull", "tug": "pull",
		"turn": "turn", "rotate": "turn", "twist": "turn",
		"break": "break", "smash": "break", "destroy": "break",
		"light": "light", "ignite": "light", "burn": "light",
		"extinguish": "extinguish", "douse": "extinguish",
		"combine": "combine", "attach": "combine", "connect": "combine",
		"eat": "eat", "drink": "eat", "consume": "eat",
		# Communication
		"talk": "talk", "speak": "talk", "chat": "talk",
		"ask": "ask", "question": "ask", "inquire": "ask",
		"tell": "tell", "say": "tell", "shout": "tell",
		"show": "show", "present": "show", "display": "show",
		# Meta
		"help": "help", "hint": "hint", "save": "save",
		"load": "load", "undo": "undo", "inventory": "inventory",
		"map": "map", "quit": "quit", "restart": "restart",
		"score": "score", "wait": "wait"
	}
```

### 3. Command Executor

```gdscript
extends Node

## Executes parsed commands by dispatching to appropriate handlers.
## Returns result dictionaries with text output and state changes.

var _verb_handlers: Dictionary = {}


func _ready() -> void:
	_register_default_handlers()


func execute(command: Dictionary) -> Dictionary:
	var verb: String = command.get("verb", "")

	if _verb_handlers.has(verb):
		return _verb_handlers[verb].call(command)

	return {"text": "I don't know how to '%s'." % verb, "style": "error"}


func register_handler(verb: String, handler: Callable) -> void:
	_verb_handlers[verb] = handler


func _register_default_handlers() -> void:
	_verb_handlers = {
		"go": _handle_go,
		"look": _handle_look,
		"examine": _handle_examine,
		"take": _handle_take,
		"drop": _handle_drop,
		"use": _handle_use,
		"combine": _handle_combine,
		"open": _handle_open,
		"close": _handle_close,
		"push": _handle_push,
		"pull": _handle_pull,
		"talk": _handle_talk,
		"ask": _handle_ask,
		"show": _handle_show,
		"read": _handle_read,
		"search": _handle_search,
		"give": _handle_give,
		"inventory": _handle_inventory,
		"wait": _handle_wait,
		"help": _handle_help,
		"hint": _handle_hint,
		"undo": _handle_undo,
		"save": _handle_save,
		"load": _handle_load,
		"score": _handle_score,
		"map": _handle_map,
		"eat": _handle_eat,
		"light": _handle_light
	}


func _handle_go(cmd: Dictionary) -> Dictionary:
	var direction: String = cmd.get("direction", "")
	if direction.is_empty():
		return {"text": "Go where? Try a direction like 'north' or 'east'.", "style": "error"}

	var current_room: Dictionary = WorldManager.get_current_room()
	var exits: Dictionary = current_room.get("exits", {})

	if not exits.has(direction):
		return {"text": "You can't go %s from here." % direction, "style": "error"}

	var exit_data: Variant = exits[direction]
	var target_room_id: String = ""
	var locked: bool = false
	var lock_message: String = "That way is blocked."

	if exit_data is String:
		target_room_id = exit_data
	elif exit_data is Dictionary:
		target_room_id = exit_data.get("room", "")
		locked = exit_data.get("locked", false)
		lock_message = exit_data.get("locked_message", lock_message)

		# Check lock conditions
		if locked:
			var unlock_conditions: Dictionary = exit_data.get("unlock_conditions", {})
			if not unlock_conditions.is_empty() and WorldManager.check_conditions(unlock_conditions):
				locked = false

	if locked:
		return {"text": lock_message, "style": "normal"}

	WorldManager.move_to_room(target_room_id)
	return {"room_changed": true, "advances_turn": true}


func _handle_look(cmd: Dictionary) -> Dictionary:
	var room: Dictionary = WorldManager.get_current_room()
	GameManager._display_room(room, true)
	return {}


func _handle_examine(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	if noun.is_empty():
		return {"text": "Examine what?", "style": "error"}

	# Check room objects
	var obj: Dictionary = WorldManager.find_object_in_room(noun)
	if not obj.is_empty():
		var description: String = obj.get("examine_text", "Nothing special about the %s." % noun)

		# Check for hidden items revealed by examining
		if obj.has("reveals"):
			for revealed_id in obj.reveals:
				WorldManager.unhide_object(revealed_id)
				description += "\n" + obj.get("reveal_text", "You notice something hidden.")

		return {"text": description, "style": "description"}

	# Check inventory
	var inv_item: Dictionary = InventoryManager.find_item(noun)
	if not inv_item.is_empty():
		return {"text": inv_item.get("examine_text", "A %s." % noun), "style": "description"}

	return {"text": "You don't see a '%s' here." % noun, "style": "error"}


func _handle_take(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	if noun.is_empty():
		return {"text": "Take what?", "style": "error"}

	var obj: Dictionary = WorldManager.find_object_in_room(noun)
	if obj.is_empty():
		return {"text": "You don't see a '%s' here." % noun, "style": "error"}

	if not obj.get("takeable", false):
		return {"text": obj.get("take_fail_text", "You can't take the %s." % noun), "style": "normal"}

	if InventoryManager.is_full():
		return {"text": "You're carrying too much already.", "style": "error"}

	WorldManager.remove_object_from_room(obj.get("id", ""))
	InventoryManager.add_item(obj)

	var take_text: String = obj.get("take_text", "You take the %s." % obj.get("name", noun))
	return {"text": take_text, "style": "normal", "advances_turn": true}


func _handle_drop(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	if noun.is_empty():
		return {"text": "Drop what?", "style": "error"}

	var item: Dictionary = InventoryManager.find_item(noun)
	if item.is_empty():
		return {"text": "You're not carrying a '%s'." % noun, "style": "error"}

	InventoryManager.remove_item(item.get("id", ""))
	WorldManager.add_object_to_room(item)

	return {"text": "You drop the %s." % item.get("name", noun), "style": "normal", "advances_turn": true}


func _handle_use(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	var indirect: String = cmd.get("indirect", "")

	if noun.is_empty():
		return {"text": "Use what?", "style": "error"}

	# Check if using item on something
	if not indirect.is_empty():
		return _use_item_on_target(noun, indirect)

	# Use item alone
	var item: Dictionary = InventoryManager.find_item(noun)
	if item.is_empty():
		# Try room objects
		var obj: Dictionary = WorldManager.find_object_in_room(noun)
		if obj.is_empty():
			return {"text": "You don't have a '%s'." % noun, "style": "error"}
		return _use_room_object(obj)

	return _use_inventory_item(item)


func _use_item_on_target(item_name: String, target_name: String) -> Dictionary:
	var item: Dictionary = InventoryManager.find_item(item_name)
	if item.is_empty():
		return {"text": "You don't have a '%s'." % item_name, "style": "error"}

	var target: Dictionary = WorldManager.find_object_in_room(target_name)
	if target.is_empty():
		return {"text": "You don't see a '%s' here." % target_name, "style": "error"}

	# Check puzzle solutions
	var result: Dictionary = PuzzleManager.try_use_item_on(item.get("id", ""), target.get("id", ""))
	if not result.is_empty():
		return result

	return {
		"text": "Using the %s on the %s doesn't seem to do anything." % [
			item.get("name", item_name),
			target.get("name", target_name)
		],
		"style": "normal"
	}


func _use_inventory_item(item: Dictionary) -> Dictionary:
	if item.has("use_text"):
		return {"text": item.use_text, "style": "normal", "advances_turn": true}

	return {"text": "You're not sure how to use the %s by itself." % item.get("name", ""), "style": "normal"}


func _use_room_object(obj: Dictionary) -> Dictionary:
	if obj.has("use_text"):
		# Check for puzzle interaction
		var result: Dictionary = PuzzleManager.try_interact(obj.get("id", ""))
		if not result.is_empty():
			return result

		return {"text": obj.use_text, "style": "normal", "advances_turn": true}

	return {"text": "You're not sure how to use the %s." % obj.get("name", ""), "style": "normal"}


func _handle_combine(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	var indirect: String = cmd.get("indirect", "")

	if noun.is_empty() or indirect.is_empty():
		return {"text": "Combine what with what? Try 'combine X with Y'.", "style": "error"}

	var item_a: Dictionary = InventoryManager.find_item(noun)
	var item_b: Dictionary = InventoryManager.find_item(indirect)

	if item_a.is_empty():
		return {"text": "You don't have a '%s'." % noun, "style": "error"}
	if item_b.is_empty():
		return {"text": "You don't have a '%s'." % indirect, "style": "error"}

	var result: Dictionary = InventoryManager.try_combine(item_a.get("id", ""), item_b.get("id", ""))
	if result.get("success", false):
		return {"text": result.get("text", "You combine the items."), "style": "normal", "advances_turn": true}

	return {"text": "You can't combine those items.", "style": "normal"}


func _handle_open(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	if noun.is_empty():
		return {"text": "Open what?", "style": "error"}

	var obj: Dictionary = WorldManager.find_object_in_room(noun)
	if obj.is_empty():
		return {"text": "You don't see a '%s' here." % noun, "style": "error"}

	if not obj.get("openable", false):
		return {"text": "You can't open the %s." % obj.get("name", noun), "style": "normal"}

	var result: Dictionary = PuzzleManager.try_interact(obj.get("id", ""), "open")
	if not result.is_empty():
		return result

	return {"text": "The %s won't open." % obj.get("name", noun), "style": "normal"}


func _handle_close(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	return {"text": "You close the %s." % noun if not noun.is_empty() else "Close what?", "style": "normal"}


func _handle_push(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	if noun.is_empty():
		return {"text": "Push what?", "style": "error"}

	var result: Dictionary = PuzzleManager.try_interact(noun, "push")
	if not result.is_empty():
		return result

	return {"text": "Pushing the %s doesn't accomplish anything." % noun, "style": "normal"}


func _handle_pull(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	if noun.is_empty():
		return {"text": "Pull what?", "style": "error"}

	var result: Dictionary = PuzzleManager.try_interact(noun, "pull")
	if not result.is_empty():
		return result

	return {"text": "Pulling the %s doesn't accomplish anything." % noun, "style": "normal"}


func _handle_talk(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", cmd.get("indirect", ""))
	if noun.is_empty():
		return {"text": "Talk to whom?", "style": "error"}

	var npc: Dictionary = WorldManager.find_npc_in_room(noun)
	if npc.is_empty():
		return {"text": "There's no one called '%s' here." % noun, "style": "error"}

	var dialogue: Dictionary = WorldManager.get_npc_dialogue(npc.get("id", ""))
	if dialogue.is_empty():
		return {"text": "%s has nothing to say." % npc.get("name", noun), "style": "normal"}

	# Emit dialogue choices for UI
	GameManager.output_text('"%s"' % dialogue.get("greeting", "Hello."), "npc_speech")
	return {"text": "", "advances_turn": true}


func _handle_ask(cmd: Dictionary) -> Dictionary:
	return _handle_talk(cmd)


func _handle_show(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	var target: String = cmd.get("indirect", "")
	if noun.is_empty() or target.is_empty():
		return {"text": "Show what to whom?", "style": "error"}

	var item: Dictionary = InventoryManager.find_item(noun)
	if item.is_empty():
		return {"text": "You don't have a '%s'." % noun, "style": "error"}

	var npc: Dictionary = WorldManager.find_npc_in_room(target)
	if npc.is_empty():
		return {"text": "There's no '%s' here to show it to." % target, "style": "error"}

	var response: String = WorldManager.get_npc_item_response(npc.get("id", ""), item.get("id", ""))
	return {"text": response, "style": "npc_speech", "advances_turn": true}


func _handle_read(cmd: Dictionary) -> Dictionary:
	return _handle_examine(cmd)


func _handle_search(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	if noun.is_empty():
		# Search room
		var hidden_objects: Array = WorldManager.get_hidden_objects_in_room()
		if hidden_objects.is_empty():
			return {"text": "You search the area but find nothing hidden.", "style": "normal", "advances_turn": true}

		for obj in hidden_objects:
			WorldManager.unhide_object(obj.get("id", ""))

		var names: Array = []
		for obj in hidden_objects:
			names.append(obj.get("name", "something"))

		return {
			"text": "Searching carefully, you find: %s." % ", ".join(names),
			"style": "discovery",
			"advances_turn": true
		}

	return _handle_examine(cmd)


func _handle_give(cmd: Dictionary) -> Dictionary:
	return _handle_show(cmd)


func _handle_inventory(_cmd: Dictionary) -> Dictionary:
	var items: Array = InventoryManager.get_all_items()
	if items.is_empty():
		return {"text": "You are carrying nothing.", "style": "inventory"}

	var text: String = "You are carrying:\n"
	for item in items:
		var suffix: String = ""
		if item.has("state"):
			suffix = " (%s)" % item.state
		text += "  - %s%s\n" % [item.get("name", "unknown"), suffix]

	return {"text": text.strip_edges(), "style": "inventory"}


func _handle_wait(_cmd: Dictionary) -> Dictionary:
	return {"text": "Time passes.", "style": "normal", "advances_turn": true}


func _handle_help(_cmd: Dictionary) -> Dictionary:
	var help_text: String = """Available commands:
  go [direction] - Move (north, south, east, west, up, down)
  look - Describe your surroundings
  examine [object] - Look closely at something
  take [object] - Pick up an object
  drop [object] - Put down an object
  use [item] on [target] - Use an item on something
  combine [item] with [item] - Combine two items
  open/close [object] - Open or close something
  push/pull [object] - Push or pull something
  talk to [person] - Start a conversation
  show [item] to [person] - Show an item to someone
  search - Search the area for hidden things
  inventory - Check what you're carrying
  map - View the map
  hint - Get a hint
  save/load - Save or load your game
  undo - Undo your last action
  score - Check your score"""
	return {"text": help_text, "style": "system"}


func _handle_hint(_cmd: Dictionary) -> Dictionary:
	var hint: String = HintManager.get_next_hint()
	return {"text": hint, "style": "hint"}


func _handle_undo(_cmd: Dictionary) -> Dictionary:
	GameManager.undo()
	return {}


func _handle_save(_cmd: Dictionary) -> Dictionary:
	SaveManager.save_game(0)
	return {"text": "Game saved.", "style": "system"}


func _handle_load(_cmd: Dictionary) -> Dictionary:
	SaveManager.load_game(0)
	return {"text": "Game loaded.", "style": "system"}


func _handle_score(_cmd: Dictionary) -> Dictionary:
	return {
		"text": "Score: %d/%d (Turn %d)" % [GameManager.score, GameManager.max_score, GameManager.turn_count],
		"style": "system"
	}


func _handle_map(_cmd: Dictionary) -> Dictionary:
	# Trigger map panel display
	return {"text": "[Map displayed]", "style": "system"}


func _handle_eat(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	if noun.is_empty():
		return {"text": "Eat what?", "style": "error"}

	var item: Dictionary = InventoryManager.find_item(noun)
	if item.is_empty():
		return {"text": "You don't have a '%s'." % noun, "style": "error"}

	if not item.get("edible", false):
		return {"text": "You can't eat the %s." % item.get("name", noun), "style": "normal"}

	InventoryManager.remove_item(item.get("id", ""))
	return {"text": item.get("eat_text", "You eat the %s." % item.get("name", noun)), "style": "normal", "advances_turn": true}


func _handle_light(cmd: Dictionary) -> Dictionary:
	var noun: String = cmd.get("noun", "")
	if noun.is_empty():
		return {"text": "Light what?", "style": "error"}

	var result: Dictionary = PuzzleManager.try_interact(noun, "light")
	if not result.is_empty():
		return result

	return {"text": "You can't light the %s." % noun, "style": "normal"}
```

### 4. World Manager

```gdscript
extends Node

## Manages the room graph, object placement, NPC locations,
## and overall world state. Supports state snapshots for undo.

signal room_changed(room_id: String)

var _rooms: Dictionary = {}           # room_id -> room data
var _objects: Dictionary = {}         # object_id -> object data
var _npcs: Dictionary = {}            # npc_id -> npc data
var _current_room_id: String = ""
var _visited_rooms: Dictionary = {}   # room_id -> bool
var _room_object_map: Dictionary = {} # room_id -> [object_ids]
var _room_npc_map: Dictionary = {}    # room_id -> [npc_ids]
var _world_flags: Dictionary = {}     # flag_name -> value


func load_world(rooms_path: String) -> void:
	var file: FileAccess = FileAccess.open(rooms_path, FileAccess.READ)
	if not file:
		push_error("Failed to load world: %s" % rooms_path)
		return

	var world_data: Dictionary = JSON.parse_string(file.get_as_text())
	file.close()

	_rooms = world_data.get("rooms", {})
	_current_room_id = world_data.get("starting_room", "")

	# Load objects
	_load_objects("res://data/world/objects.json")
	_load_npcs("res://data/world/npcs.json")

	# Build spatial maps
	_build_object_map()
	_build_npc_map()


func get_current_room() -> Dictionary:
	return _rooms.get(_current_room_id, {})


func move_to_room(room_id: String) -> void:
	if _rooms.has(room_id):
		_current_room_id = room_id
		room_changed.emit(room_id)


func is_room_visited(room_id: String) -> bool:
	return _visited_rooms.get(room_id, false)


func mark_room_visited(room_id: String) -> void:
	_visited_rooms[room_id] = true


func get_room_objects(room_id: String) -> Array:
	var object_ids: Array = _room_object_map.get(room_id, [])
	var objects: Array = []
	for obj_id in object_ids:
		if _objects.has(obj_id):
			objects.append(_objects[obj_id])
	return objects


func get_room_npcs(room_id: String) -> Array:
	var npc_ids: Array = _room_npc_map.get(room_id, [])
	var npcs: Array = []
	for npc_id in npc_ids:
		if _npcs.has(npc_id):
			npcs.append(_npcs[npc_id])
	return npcs


func find_object_in_room(name: String) -> Dictionary:
	var room_objects: Array = get_room_objects(_current_room_id)
	var name_lower: String = name.to_lower()

	for obj in room_objects:
		if obj.get("taken", false):
			continue
		if obj.get("hidden", false):
			continue
		var obj_name: String = obj.get("name", "").to_lower()
		var obj_aliases: Array = obj.get("aliases", [])
		if obj_name == name_lower or name_lower in obj_aliases:
			return obj

	return {}


func find_npc_in_room(name: String) -> Dictionary:
	var npcs: Array = get_room_npcs(_current_room_id)
	var name_lower: String = name.to_lower()

	for npc in npcs:
		var npc_name: String = npc.get("name", "").to_lower()
		if npc_name == name_lower or name_lower in npc.get("aliases", []):
			return npc

	return {}


func get_npc_dialogue(npc_id: String) -> Dictionary:
	if not _npcs.has(npc_id):
		return {}
	return _npcs[npc_id].get("dialogue", {})


func get_npc_item_response(npc_id: String, item_id: String) -> String:
	if not _npcs.has(npc_id):
		return "They look at it with indifference."
	var responses: Dictionary = _npcs[npc_id].get("item_responses", {})
	return responses.get(item_id, "They don't seem interested in that.")


func remove_object_from_room(obj_id: String) -> void:
	if _objects.has(obj_id):
		_objects[obj_id]["taken"] = true


func add_object_to_room(obj_data: Dictionary) -> void:
	var obj_id: String = obj_data.get("id", "")
	_objects[obj_id] = obj_data
	_objects[obj_id]["taken"] = false
	_objects[obj_id]["room"] = _current_room_id

	if not _room_object_map.has(_current_room_id):
		_room_object_map[_current_room_id] = []
	if obj_id not in _room_object_map[_current_room_id]:
		_room_object_map[_current_room_id].append(obj_id)


func unhide_object(obj_id: String) -> void:
	if _objects.has(obj_id):
		_objects[obj_id]["hidden"] = false


func get_hidden_objects_in_room() -> Array:
	var room_objects: Array = get_room_objects(_current_room_id)
	var hidden: Array = []
	for obj in room_objects:
		if obj.get("hidden", false) and obj.get("searchable", true):
			hidden.append(obj)
	return hidden


func set_world_flag(flag: String, value: Variant) -> void:
	_world_flags[flag] = value


func get_world_flag(flag: String, default: Variant = false) -> Variant:
	return _world_flags.get(flag, default)


func check_conditions(conditions: Dictionary) -> bool:
	if conditions.has("flags"):
		for flag_name in conditions.flags:
			if _world_flags.get(flag_name) != conditions.flags[flag_name]:
				return false

	if conditions.has("has_item"):
		for item_id in conditions.has_item:
			if not InventoryManager.has_item(item_id):
				return false

	if conditions.has("visited_room"):
		for room_id in conditions.visited_room:
			if not _visited_rooms.get(room_id, false):
				return false

	return true


## State snapshot for undo

func get_state_snapshot() -> Dictionary:
	return {
		"current_room": _current_room_id,
		"visited": _visited_rooms.duplicate(),
		"objects": _objects.duplicate(true),
		"npcs": _npcs.duplicate(true),
		"flags": _world_flags.duplicate(),
		"room_object_map": _room_object_map.duplicate(true),
		"room_npc_map": _room_npc_map.duplicate(true)
	}


func restore_state(state: Dictionary) -> void:
	_current_room_id = state.get("current_room", _current_room_id)
	_visited_rooms = state.get("visited", {})
	_objects = state.get("objects", {})
	_npcs = state.get("npcs", {})
	_world_flags = state.get("flags", {})
	_room_object_map = state.get("room_object_map", {})
	_room_npc_map = state.get("room_npc_map", {})


func _load_objects(path: String) -> void:
	var file: FileAccess = FileAccess.open(path, FileAccess.READ)
	if file:
		_objects = JSON.parse_string(file.get_as_text())
		file.close()


func _load_npcs(path: String) -> void:
	var file: FileAccess = FileAccess.open(path, FileAccess.READ)
	if file:
		_npcs = JSON.parse_string(file.get_as_text())
		file.close()


func _build_object_map() -> void:
	_room_object_map.clear()
	for obj_id in _objects:
		var room_id: String = _objects[obj_id].get("room", "")
		if not _room_object_map.has(room_id):
			_room_object_map[room_id] = []
		_room_object_map[room_id].append(obj_id)


func _build_npc_map() -> void:
	_room_npc_map.clear()
	for npc_id in _npcs:
		var room_id: String = _npcs[npc_id].get("room", "")
		if not _room_npc_map.has(room_id):
			_room_npc_map[room_id] = []
		_room_npc_map[room_id].append(npc_id)
```

### 5. Inventory Manager

```gdscript
extends Node

## Manages player inventory with item combination support.

signal item_added(item: Dictionary)
signal item_removed(item_id: String)
signal items_combined(result: Dictionary)

var _items: Dictionary = {}  # item_id -> item data
var _combinations: Dictionary = {}  # "id_a+id_b" -> result item data
var _max_capacity: int = 20


func _ready() -> void:
	_load_combinations()


func add_item(item: Dictionary) -> void:
	var item_id: String = item.get("id", "")
	_items[item_id] = item
	item_added.emit(item)


func remove_item(item_id: String) -> void:
	_items.erase(item_id)
	item_removed.emit(item_id)


func has_item(item_id: String) -> bool:
	return _items.has(item_id)


func find_item(name: String) -> Dictionary:
	var name_lower: String = name.to_lower()
	for item_id in _items:
		var item: Dictionary = _items[item_id]
		if item.get("name", "").to_lower() == name_lower:
			return item
		if name_lower in item.get("aliases", []):
			return item
	return {}


func get_all_items() -> Array:
	return _items.values()


func is_full() -> bool:
	return _items.size() >= _max_capacity


func try_combine(id_a: String, id_b: String) -> Dictionary:
	var key_1: String = "%s+%s" % [id_a, id_b]
	var key_2: String = "%s+%s" % [id_b, id_a]

	var combo_key: String = ""
	if _combinations.has(key_1):
		combo_key = key_1
	elif _combinations.has(key_2):
		combo_key = key_2
	else:
		return {"success": false}

	var result_data: Dictionary = _combinations[combo_key]
	var result_item: Dictionary = result_data.get("result", {})
	var combine_text: String = result_data.get("text", "You combine the items.")

	# Remove components
	remove_item(id_a)
	remove_item(id_b)

	# Add result
	add_item(result_item)
	items_combined.emit(result_item)

	return {"success": true, "text": combine_text, "result": result_item}


func get_state_snapshot() -> Dictionary:
	return _items.duplicate(true)


func restore_state(state: Dictionary) -> void:
	_items = state.duplicate(true)


func reset() -> void:
	_items.clear()


func _load_combinations() -> void:
	var file: FileAccess = FileAccess.open("res://data/world/combinations.json", FileAccess.READ)
	if file:
		_combinations = JSON.parse_string(file.get_as_text())
		file.close()
```

### 6. Puzzle Manager

```gdscript
extends Node

## Tracks puzzle states and validates solutions.
## Puzzles can be triggered by item use, object interaction, or commands.

signal puzzle_solved(puzzle_id: String, reward_text: String)
signal puzzle_progressed(puzzle_id: String, step: int)

var _puzzles: Dictionary = {}       # puzzle_id -> puzzle definition
var _puzzle_states: Dictionary = {}  # puzzle_id -> current state

const PUZZLE_DATA_PATH: String = "res://data/world/puzzles.json"


func _ready() -> void:
	_load_puzzles()


func try_use_item_on(item_id: String, target_id: String) -> Dictionary:
	for puzzle_id in _puzzles:
		var puzzle: Dictionary = _puzzles[puzzle_id]
		if puzzle.get("solved", false):
			continue

		var steps: Array = puzzle.get("steps", [])
		var current_step: int = _puzzle_states.get(puzzle_id, 0)

		if current_step >= steps.size():
			continue

		var step: Dictionary = steps[current_step]
		if step.get("type", "") == "use_item" and step.get("item", "") == item_id and step.get("target", "") == target_id:
			return _advance_puzzle(puzzle_id, step)

	return {}


func try_interact(target_id: String, action: String = "use") -> Dictionary:
	for puzzle_id in _puzzles:
		var puzzle: Dictionary = _puzzles[puzzle_id]
		if puzzle.get("solved", false):
			continue

		var steps: Array = puzzle.get("steps", [])
		var current_step: int = _puzzle_states.get(puzzle_id, 0)

		if current_step >= steps.size():
			continue

		var step: Dictionary = steps[current_step]
		if step.get("type", "") == "interact" and step.get("target", "") == target_id and step.get("action", "use") == action:
			return _advance_puzzle(puzzle_id, step)

	return {}


func _advance_puzzle(puzzle_id: String, step: Dictionary) -> Dictionary:
	var current_step: int = _puzzle_states.get(puzzle_id, 0)
	_puzzle_states[puzzle_id] = current_step + 1

	var puzzle: Dictionary = _puzzles[puzzle_id]
	var steps: Array = puzzle.get("steps", [])

	# Apply step effects
	var result: Dictionary = {
		"text": step.get("success_text", "Something happens."),
		"style": "puzzle",
		"advances_turn": true
	}

	if step.has("set_flag"):
		WorldManager.set_world_flag(step.set_flag.get("name", ""), step.set_flag.get("value", true))

	if step.has("reveal_object"):
		WorldManager.unhide_object(step.reveal_object)

	if step.has("remove_item"):
		InventoryManager.remove_item(step.remove_item)

	if step.has("give_item"):
		InventoryManager.add_item(step.give_item)

	puzzle_progressed.emit(puzzle_id, current_step + 1)

	# Check if puzzle is complete
	if current_step + 1 >= steps.size():
		_puzzles[puzzle_id]["solved"] = true
		var reward_text: String = puzzle.get("completion_text", "Puzzle solved!")
		result["text"] += "\n" + reward_text

		if puzzle.has("score_reward"):
			result["score_change"] = puzzle.score_reward

		if puzzle.has("unlock_exit"):
			# Unlock a room exit
			var exit_data: Dictionary = puzzle.unlock_exit
			var room_id: String = exit_data.get("room", "")
			WorldManager.set_world_flag("exit_%s_%s_unlocked" % [room_id, exit_data.get("direction", "")], true)

		puzzle_solved.emit(puzzle_id, reward_text)

	return result


func _load_puzzles() -> void:
	var file: FileAccess = FileAccess.open(PUZZLE_DATA_PATH, FileAccess.READ)
	if file:
		_puzzles = JSON.parse_string(file.get_as_text())
		file.close()
```

### 7. Hint Manager

```gdscript
extends Node

## Graduated hint system that provides increasingly specific hints
## based on the player's current location and unsolved puzzles.

signal hint_available
signal hint_revealed(level: int, text: String)

var _puzzle_hints: Dictionary = {}   # puzzle_id -> [hint_level_texts]
var _hint_usage: Dictionary = {}     # puzzle_id -> current hint level
var _turns_since_progress: int = 0
var _idle_threshold: int = 10  # Turns before suggesting a hint


func _ready() -> void:
	_load_hints()


func on_turn_advance() -> void:
	_turns_since_progress += 1
	if _turns_since_progress >= _idle_threshold:
		hint_available.emit()


func on_puzzle_progress() -> void:
	_turns_since_progress = 0


func get_next_hint() -> String:
	# Find the most relevant puzzle to hint about
	var relevant_puzzle: String = _find_relevant_puzzle()
	if relevant_puzzle.is_empty():
		return "You seem to be doing well. Keep exploring!"

	if not _hint_usage.has(relevant_puzzle):
		_hint_usage[relevant_puzzle] = 0

	var level: int = _hint_usage[relevant_puzzle]
	var hints: Array = _puzzle_hints.get(relevant_puzzle, [])

	if level >= hints.size():
		return hints[-1] if not hints.is_empty() else "No more hints available."

	var hint_text: String = hints[level]
	_hint_usage[relevant_puzzle] = level + 1
	hint_revealed.emit(level, hint_text)

	return hint_text


func _find_relevant_puzzle() -> String:
	# Return the first unsolved puzzle in the current area
	var current_room: String = WorldManager._current_room_id

	for puzzle_id in _puzzle_hints:
		var puzzle: Dictionary = PuzzleManager._puzzles.get(puzzle_id, {})
		if puzzle.get("solved", false):
			continue
		if current_room in puzzle.get("relevant_rooms", []):
			return puzzle_id

	# Return first unsolved puzzle if none in current room
	for puzzle_id in _puzzle_hints:
		var puzzle: Dictionary = PuzzleManager._puzzles.get(puzzle_id, {})
		if not puzzle.get("solved", false):
			return puzzle_id

	return ""


func reset() -> void:
	_hint_usage.clear()
	_turns_since_progress = 0


func _load_hints() -> void:
	# Hints are stored alongside puzzle definitions
	for puzzle_id in PuzzleManager._puzzles:
		var puzzle: Dictionary = PuzzleManager._puzzles[puzzle_id]
		_puzzle_hints[puzzle_id] = puzzle.get("hints", [
			"Have you explored all the rooms in this area?",
			"Try examining everything carefully.",
			"Check your inventory for useful items.",
			"Maybe you need something from another room."
		])
```

### 8. Text Display UI

```gdscript
extends Control
class_name TextDisplay

## Main text output panel with styled text, scrolling, and animation.

@export var max_lines: int = 500
@export var text_appear_speed: float = 0.02  # Seconds per character (0 = instant)
@export var scroll_speed: float = 300.0

@onready var scroll_container: ScrollContainer = $ScrollContainer
@onready var text_container: VBoxContainer = $ScrollContainer/TextContainer

var _style_colors: Dictionary = {
	"normal": Color.WHITE,
	"description": Color(0.8, 0.9, 0.8),
	"room_name": Color(1.0, 1.0, 0.6),
	"objects": Color(0.6, 0.8, 1.0),
	"exits": Color(0.7, 0.7, 0.7),
	"npc": Color(0.9, 0.7, 1.0),
	"npc_speech": Color(1.0, 0.9, 0.5),
	"error": Color(1.0, 0.5, 0.5),
	"system": Color(0.5, 0.5, 0.5),
	"inventory": Color(0.6, 1.0, 0.6),
	"puzzle": Color(1.0, 0.8, 0.3),
	"discovery": Color(1.0, 1.0, 0.4),
	"hint": Color(0.4, 0.8, 1.0),
	"title": Color(1.0, 1.0, 1.0),
	"ending": Color(1.0, 0.8, 0.2),
	"score": Color(0.8, 0.8, 0.8),
	"blank": Color.TRANSPARENT
}


func _ready() -> void:
	GameManager.text_output.connect(_on_text_output)


func _on_text_output(text: String, style: String) -> void:
	if style == "blank":
		_add_blank_line()
		return

	var label: RichTextLabel = RichTextLabel.new()
	label.bbcode_enabled = true
	label.fit_content = true
	label.custom_minimum_size.x = scroll_container.size.x - 30

	var color: Color = _style_colors.get(style, Color.WHITE)
	var formatted_text: String = text

	match style:
		"room_name":
			formatted_text = "[b][color=#%s]%s[/color][/b]" % [color.to_html(false), text]
		"title":
			formatted_text = "[center][b][font_size=24]%s[/font_size][/b][/center]" % text
		"ending":
			formatted_text = "[center][b][color=#%s]%s[/color][/b][/center]" % [color.to_html(false), text]
		_:
			formatted_text = "[color=#%s]%s[/color]" % [color.to_html(false), text]

	label.text = formatted_text
	text_container.add_child(label)

	# Trim old lines
	while text_container.get_child_count() > max_lines:
		text_container.get_child(0).queue_free()

	# Auto-scroll to bottom
	await get_tree().process_frame
	scroll_container.scroll_vertical = scroll_container.get_v_scroll_bar().max_value


func _add_blank_line() -> void:
	var spacer: Control = Control.new()
	spacer.custom_minimum_size.y = 10
	text_container.add_child(spacer)


func clear() -> void:
	for child in text_container.get_children():
		child.queue_free()
```

### 9. Input Panel

```gdscript
extends Control
class_name InputPanel

## Handles player text input or choice-based selection.
## Supports both parser mode and choice mode.

signal command_submitted(text: String)

@export var parser_mode: bool = true  # false = choice-based only
@export var show_suggestions: bool = true

@onready var input_field: LineEdit = $InputContainer/InputField
@onready var submit_button: Button = $InputContainer/SubmitButton
@onready var choice_container: VBoxContainer = $ChoiceContainer
@onready var suggestion_container: HBoxContainer = $SuggestionContainer
@onready var prompt_label: Label = $InputContainer/PromptLabel

var _choice_mode_active: bool = false


func _ready() -> void:
	input_field.text_submitted.connect(_on_text_submitted)
	submit_button.pressed.connect(_on_submit_pressed)
	prompt_label.text = ">"

	if not parser_mode:
		input_field.visible = false
		submit_button.visible = false
		prompt_label.visible = false


func _on_text_submitted(text: String) -> void:
	if text.strip_edges().is_empty():
		return

	command_submitted.emit(text.strip_edges())
	GameManager.process_input(text.strip_edges())
	input_field.text = ""
	input_field.grab_focus()


func _on_submit_pressed() -> void:
	_on_text_submitted(input_field.text)


func show_choices(choices: Array[Dictionary]) -> void:
	_choice_mode_active = true
	choice_container.visible = true

	if parser_mode:
		input_field.editable = false

	for child in choice_container.get_children():
		child.queue_free()

	for i in range(choices.size()):
		var button: Button = Button.new()
		button.text = choices[i].get("text", "...")
		button.pressed.connect(_on_choice_selected.bind(i, choices[i]))
		choice_container.add_child(button)


func _on_choice_selected(index: int, choice_data: Dictionary) -> void:
	_choice_mode_active = false
	choice_container.visible = false

	if parser_mode:
		input_field.editable = true
		input_field.grab_focus()

	var text: String = choice_data.get("command", choice_data.get("text", ""))
	command_submitted.emit(text)
	GameManager.process_input(text)


func show_suggestions(suggestions: Array[String]) -> void:
	if not show_suggestions:
		return

	for child in suggestion_container.get_children():
		child.queue_free()

	for suggestion in suggestions:
		var button: Button = Button.new()
		button.text = suggestion
		button.flat = true
		button.pressed.connect(_on_suggestion_clicked.bind(suggestion))
		suggestion_container.add_child(button)


func _on_suggestion_clicked(text: String) -> void:
	if parser_mode:
		input_field.text = text
		input_field.grab_focus()
		input_field.caret_column = text.length()
	else:
		GameManager.process_input(text)
```

### 10. Map Panel

```gdscript
extends Control
class_name MapPanel

## Auto-generated map from visited rooms in the room graph.
## Displays rooms as boxes with connections.

@export var room_size: Vector2 = Vector2(80, 40)
@export var room_spacing: Vector2 = Vector2(120, 80)
@export var visited_color: Color = Color(0.3, 0.6, 0.3)
@export var current_color: Color = Color(0.2, 0.8, 0.2)
@export var unvisited_color: Color = Color(0.3, 0.3, 0.3)
@export var connection_color: Color = Color(0.5, 0.5, 0.5)

var _room_positions: Dictionary = {}  # room_id -> Vector2 (grid position)
var _is_visible: bool = false


func _ready() -> void:
	visible = false


func toggle() -> void:
	_is_visible = not _is_visible
	visible = _is_visible
	if _is_visible:
		_generate_map()
		queue_redraw()


func _generate_map() -> void:
	_room_positions.clear()

	# BFS from starting room to assign grid positions
	var visited: Dictionary = {}
	var queue: Array = [{"room_id": WorldManager._current_room_id, "pos": Vector2.ZERO}]
	visited[WorldManager._current_room_id] = true

	var direction_offsets: Dictionary = {
		"north": Vector2(0, -1),
		"south": Vector2(0, 1),
		"east": Vector2(1, 0),
		"west": Vector2(-1, 0),
		"up": Vector2(0.5, -1),
		"down": Vector2(0.5, 1),
		"northeast": Vector2(1, -1),
		"northwest": Vector2(-1, -1),
		"southeast": Vector2(1, 1),
		"southwest": Vector2(-1, 1)
	}

	while not queue.is_empty():
		var current: Dictionary = queue.pop_front()
		var room_id: String = current.room_id
		var grid_pos: Vector2 = current.pos

		_room_positions[room_id] = grid_pos

		if not WorldManager.is_room_visited(room_id):
			continue

		var room: Dictionary = WorldManager._rooms.get(room_id, {})
		var exits: Dictionary = room.get("exits", {})

		for direction in exits:
			var target_id: String = ""
			var exit_data: Variant = exits[direction]

			if exit_data is String:
				target_id = exit_data
			elif exit_data is Dictionary:
				target_id = exit_data.get("room", "")

			if target_id.is_empty() or visited.has(target_id):
				continue

			visited[target_id] = true
			var offset: Vector2 = direction_offsets.get(direction, Vector2.ZERO)
			queue.append({"room_id": target_id, "pos": grid_pos + offset})


func _draw() -> void:
	if not _is_visible:
		return

	var center_offset: Vector2 = size / 2.0

	# Draw connections
	for room_id in _room_positions:
		if not WorldManager.is_room_visited(room_id):
			continue

		var pos: Vector2 = _room_positions[room_id] * room_spacing + center_offset
		var room: Dictionary = WorldManager._rooms.get(room_id, {})

		for direction in room.get("exits", {}):
			var exit_data: Variant = room.exits[direction]
			var target_id: String = exit_data if exit_data is String else exit_data.get("room", "")

			if _room_positions.has(target_id):
				var target_pos: Vector2 = _room_positions[target_id] * room_spacing + center_offset
				draw_line(pos, target_pos, connection_color, 2.0)

	# Draw rooms
	for room_id in _room_positions:
		var pos: Vector2 = _room_positions[room_id] * room_spacing + center_offset
		var rect: Rect2 = Rect2(pos - room_size / 2.0, room_size)

		var color: Color
		if room_id == WorldManager._current_room_id:
			color = current_color
		elif WorldManager.is_room_visited(room_id):
			color = visited_color
		else:
			color = unvisited_color

		draw_rect(rect, color)
		draw_rect(rect, Color.WHITE, false, 1.0)

		# Room name
		var room: Dictionary = WorldManager._rooms.get(room_id, {})
		var room_name: String = room.get("short_name", room.get("name", "?"))
		if room_name.length() > 10:
			room_name = room_name.substr(0, 9) + "."

		var font: Font = ThemeDB.fallback_font
		var text_size: Vector2 = font.get_string_size(room_name, HORIZONTAL_ALIGNMENT_CENTER, -1, 10)
		var text_pos: Vector2 = pos - text_size / 2.0
		draw_string(font, text_pos, room_name, HORIZONTAL_ALIGNMENT_CENTER, room_size.x, 10)
```

---

## Data Format: Rooms JSON

```json
{
    "starting_room": "entrance_hall",
    "rooms": {
        "entrance_hall": {
            "id": "entrance_hall",
            "name": "Entrance Hall",
            "short_name": "Entrance",
            "short_description": "A grand entrance hall with a marble floor.",
            "long_description": "You stand in a grand entrance hall. The marble floor gleams under the light of a crystal chandelier high above. A wide staircase curves upward to the east, and a heavy oak door leads north into darkness. The front door behind you has locked itself.",
            "exits": {
                "north": {
                    "room": "dark_corridor",
                    "locked": true,
                    "locked_message": "The door is locked. You need a key.",
                    "unlock_conditions": {
                        "flags": {"has_entrance_key": true}
                    }
                },
                "east": "staircase",
                "west": "coat_room"
            },
            "state_descriptions": [
                {
                    "conditions": {"flags": {"chandelier_fallen": true}},
                    "text": "Broken crystal from the chandelier litters the floor."
                }
            ]
        }
    }
}
```

---

## Scene Tree

```
Main (Control)
+-- BackgroundPanel (PanelContainer)
|     - Dark themed background
+-- HSplitContainer
|   +-- LeftPanel (VBoxContainer) [60% width]
|   |   +-- TextDisplay (Control)
|   |   |     +-- ScrollContainer
|   |   |           +-- TextContainer (VBoxContainer)
|   |   +-- InputPanel (Control)
|   |         +-- SuggestionContainer (HBoxContainer)
|   |         +-- InputContainer (HBoxContainer)
|   |         |     +-- PromptLabel (Label) [">"]
|   |         |     +-- InputField (LineEdit)
|   |         |     +-- SubmitButton (Button)
|   |         +-- ChoiceContainer (VBoxContainer) [hidden by default]
|   +-- RightPanel (VBoxContainer) [40% width]
|       +-- InventoryPanel (Control)
|       |     +-- InventoryLabel (Label)
|       |     +-- ItemList (VBoxContainer)
|       +-- MapPanel (Control)
|       +-- HintButton (Button)
+-- AudioStreamPlayer (BGM)
+-- AudioStreamPlayer (SFX)
+-- AudioStreamPlayer (Ambient)
```

---

## Autoload Configuration

```
# project.godot Autoload settings:

[autoload]
GameManager = "*res://scripts/autoload/GameManager.gd"
WorldManager = "*res://scripts/autoload/WorldManager.gd"
InventoryManager = "*res://scripts/autoload/InventoryManager.gd"
SaveManager = "*res://scripts/autoload/SaveManager.gd"
HintManager = "*res://scripts/autoload/HintManager.gd"
CommandParser = "*res://scripts/core/CommandParser.gd"
CommandExecutor = "*res://scripts/core/CommandExecutor.gd"
PuzzleManager = "*res://scripts/core/PuzzleManager.gd"
```

---

## Input Map Configuration

```
# project.godot Input Map settings:

[input]
submit_command = Key.Enter
toggle_inventory = Key.I
toggle_map = Key.M
request_hint = Key.F1
undo = Key.Ctrl+Z
quick_save = Key.F5
quick_load = Key.F9
toggle_fullscreen = Key.F11
```

---

## Testing Checklist

- [ ] All rooms are reachable and described correctly
- [ ] All objects can be examined with meaningful descriptions
- [ ] All takeable objects can be picked up and dropped
- [ ] Inventory displays correctly and tracks item states
- [ ] Item combinations produce expected results
- [ ] Parser recognizes all documented verbs and synonyms
- [ ] Direction shortcuts (n, s, e, w, u, d) work correctly
- [ ] Locked exits block access until conditions met
- [ ] Puzzles can be solved in intended order
- [ ] No unwinnable game states exist
- [ ] Undo restores previous state accurately
- [ ] Save/load preserves complete world state
- [ ] Hint system provides relevant, graduated hints
- [ ] Auto-map displays visited rooms and connections
- [ ] NPC dialogue responds to game state changes
- [ ] Error messages are helpful and in-character
- [ ] Hidden objects found via search or examine
- [ ] Score tracks correctly and displays final total

---

*This document provides implementation patterns for text adventure games in Godot 4.6 / 4.7. Adapt parser complexity, world scale, and puzzle design to your specific game.*
