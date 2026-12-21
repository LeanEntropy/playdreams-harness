# Card-Chance Game Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document provides a complete technical specification for implementing a card-chance game in Godot 4.6 / 4.7. It covers:

- Round-based game flow with escalating stakes
- Probability tracking and information reveal system
- Item/power system that manipulates odds
- Bluffing and deception mechanics (single-player vs AI dealer)
- Escalating stakes and risk-reward decisions
- Card/item visual presentation and animation
- Dealer AI with personality-driven behavior

---

## Architecture

### Design Principles

1. **Known Probability Space**: Player can always calculate odds from revealed information
2. **Items Break the Math**: Powers let players manipulate, peek at, or alter the probability space
3. **Escalating Stakes**: Each round raises the penalty for losing, creating mounting tension
4. **Information Asymmetry**: Dealer and player have different knowledge; tension comes from the gap
5. **Personality in Randomness**: Dealer AI has personality that affects item usage and decision-making

### Recommended Directory Structure

```
your_card_chance/
+-- config/
|   +-- game_config.tres
|   +-- items/
|   |   +-- magnifying_glass.tres
|   |   +-- handcuffs.tres
|   |   +-- beer.tres
|   |   +-- inverter.tres
|   |   +-- phone.tres
|   +-- dealers/
|   |   +-- dealer_calm.tres
|   |   +-- dealer_aggressive.tres
|   |   +-- dealer_chaotic.tres
|   +-- rounds/
|       +-- round_1.tres
|       +-- round_2.tres
|       +-- round_3.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- AudioManager.gd
|   +-- core/
|   |   +-- RoundManager.gd
|   |   +-- LoadoutManager.gd
|   |   +-- ProbabilityTracker.gd
|   |   +-- ItemManager.gd
|   |   +-- StakeManager.gd
|   +-- ai/
|   |   +-- DealerAI.gd
|   |   +-- DealerPersonality.gd
|   +-- presentation/
|   |   +-- CardAnimator.gd
|   |   +-- ItemAnimator.gd
|   |   +-- TablePresenter.gd
|   |   +-- CameraController.gd
|   +-- ui/
|       +-- GameHUD.gd
|       +-- ProbabilityDisplay.gd
|       +-- ItemBar.gd
|       +-- HealthDisplay.gd
|       +-- RoundTransition.gd
+-- scenes/
|   +-- Main.tscn
|   +-- Table.tscn
|   +-- items/
|   |   +-- MagnifyingGlass.tscn
|   |   +-- Handcuffs.tscn
|   +-- ui/
|       +-- HUD.tscn
|       +-- MainMenu.tscn
+-- assets/
```

### Autoload Order

```gdscript
AudioManager = "res://scripts/autoload/AudioManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
```

### Signal Flow

```
RoundManager.round_started(round_num)
  --> LoadoutManager (generate new loadout)
  --> ItemManager (distribute items)
  --> StakeManager (set round stakes)
  --> TablePresenter (set up table)

LoadoutManager.shot_fired(is_live, target)
  --> ProbabilityTracker (update remaining)
  --> HealthDisplay (update HP)
  --> StakeManager (check elimination)
  --> CameraController (dramatic angle)

ItemManager.item_used(item_id, user)
  --> ProbabilityTracker (update knowledge)
  --> CardAnimator (play effect)
  --> DealerAI (react to player action)

StakeManager.player_eliminated(who)
  --> GameManager (check win/loss)
  --> RoundTransition (show result)
```

---

## Core Systems

### 1. Loadout Manager

Manages the hidden sequence of live and blank rounds. This is the core probability space.

```gdscript
# LoadoutManager.gd
extends Node

signal loadout_generated(live_count: int, blank_count: int)
signal shot_fired(is_live: bool, target: String)
signal loadout_empty
signal round_revealed(sequence: Array[bool])

var _sequence: Array[bool] = []  # true = live, false = blank
var _current_index: int = 0
var _live_count: int = 0
var _blank_count: int = 0
var _revealed_to_player: Dictionary = {}  # index -> bool (what player knows)

func generate_loadout(live: int, blank: int) -> void:
	_live_count = live
	_blank_count = blank
	_current_index = 0
	_revealed_to_player.clear()

	# Build sequence
	_sequence.clear()
	for i: int in live:
		_sequence.append(true)
	for i: int in blank:
		_sequence.append(false)

	# Shuffle
	_sequence.shuffle()
	loadout_generated.emit(live, blank)

func fire_current() -> bool:
	if _current_index >= _sequence.size():
		return false

	var is_live: bool = _sequence[_current_index]
	_current_index += 1

	# Update counts
	if is_live:
		_live_count -= 1
	else:
		_blank_count -= 1

	if _current_index >= _sequence.size():
		loadout_empty.emit()

	return is_live

func peek_current() -> bool:
	if _current_index >= _sequence.size():
		return false
	_revealed_to_player[_current_index] = _sequence[_current_index]
	return _sequence[_current_index]

func peek_at_index(index: int) -> bool:
	if index < 0 or index >= _sequence.size():
		return false
	_revealed_to_player[index] = _sequence[index]
	return _sequence[index]

func invert_current() -> void:
	if _current_index < _sequence.size():
		_sequence[_current_index] = not _sequence[_current_index]
		if _sequence[_current_index]:
			_live_count += 1
			_blank_count -= 1
		else:
			_live_count -= 1
			_blank_count += 1

func eject_current() -> bool:
	# Remove current round without firing (like "beer" item in Buckshot Roulette)
	if _current_index >= _sequence.size():
		return false
	var was_live: bool = _sequence[_current_index]
	_current_index += 1
	if was_live:
		_live_count -= 1
	else:
		_blank_count -= 1
	if _current_index >= _sequence.size():
		loadout_empty.emit()
	return was_live

func get_remaining_count() -> int:
	return _sequence.size() - _current_index

func get_live_remaining() -> int:
	return _live_count

func get_blank_remaining() -> int:
	return _blank_count

func get_live_probability() -> float:
	var remaining: int = get_remaining_count()
	if remaining == 0:
		return 0.0
	return float(_live_count) / float(remaining)

func is_current_known() -> bool:
	return _current_index in _revealed_to_player

func get_player_knowledge() -> Dictionary:
	return _revealed_to_player.duplicate()

func get_full_sequence() -> Array[bool]:
	return _sequence.duplicate()
```

### 2. Probability Tracker

Calculates and displays probability information for the player.

```gdscript
# ProbabilityTracker.gd
extends Node

signal probability_updated(live_chance: float, blank_chance: float)
signal certainty_reached(is_live: bool)

var _known_info: Dictionary = {}  # index -> is_live

func _process(_delta: float) -> void:
	_update_display()

func _update_display() -> void:
	var live_prob: float = LoadoutManager.get_live_probability()
	var blank_prob: float = 1.0 - live_prob
	probability_updated.emit(live_prob, blank_prob)

	# Check for certainty
	if LoadoutManager.get_remaining_count() > 0:
		if LoadoutManager.get_live_remaining() == 0:
			certainty_reached.emit(false)
		elif LoadoutManager.get_blank_remaining() == 0:
			certainty_reached.emit(true)

func get_optimal_action() -> String:
	var live_prob: float = LoadoutManager.get_live_probability()

	if LoadoutManager.is_current_known():
		var known_live: bool = LoadoutManager.peek_current()
		return "shoot_opponent" if known_live else "shoot_self"

	if live_prob > 0.5:
		return "shoot_opponent"
	elif live_prob < 0.5:
		return "shoot_self"  # Blank = safe, skip turn (if self-shot rule applies)
	else:
		return "coin_flip"

func get_probability_text() -> String:
	var live: int = LoadoutManager.get_live_remaining()
	var blank: int = LoadoutManager.get_blank_remaining()
	var total: int = LoadoutManager.get_remaining_count()
	return "%d live, %d blank (%d remaining)" % [live, blank, total]
```

### 3. Item Manager

Handles distribution, usage, and effects of items that manipulate the probability space.

```gdscript
# ItemConfig.gd
class_name ChanceItemConfig
extends Resource

@export var item_id: String = ""
@export var display_name: String = ""
@export var description: String = ""
@export var icon: Texture2D
@export var effect_type: String = ""  # peek, eject, invert, lock_turn, double_damage, phone
@export var rarity: float = 1.0       # weight for distribution
@export var available_from_round: int = 1
```

```gdscript
# ItemManager.gd
extends Node

signal item_distributed(player: String, item_id: String)
signal item_used(item_id: String, user: String)
signal item_effect_resolved(item_id: String, result: String)

var _player_items: Array[ChanceItemConfig] = []
var _dealer_items: Array[ChanceItemConfig] = []
var _all_items: Array[ChanceItemConfig] = []
var _max_items_per_player: int = 4

func register_item(config: ChanceItemConfig) -> void:
	_all_items.append(config)

func distribute_items(round_num: int, count_per_player: int) -> void:
	_player_items.clear()
	_dealer_items.clear()

	var available: Array[ChanceItemConfig] = []
	for item: ChanceItemConfig in _all_items:
		if item.available_from_round <= round_num:
			available.append(item)

	if available.is_empty():
		return

	for i: int in count_per_player:
		if _player_items.size() < _max_items_per_player:
			var item: ChanceItemConfig = available[randi() % available.size()]
			_player_items.append(item)
			item_distributed.emit("player", item.item_id)

		if _dealer_items.size() < _max_items_per_player:
			var item: ChanceItemConfig = available[randi() % available.size()]
			_dealer_items.append(item)
			item_distributed.emit("dealer", item.item_id)

func use_player_item(index: int) -> bool:
	if index < 0 or index >= _player_items.size():
		return false
	var item: ChanceItemConfig = _player_items[index]
	_player_items.remove_at(index)
	_apply_effect(item, "player")
	item_used.emit(item.item_id, "player")
	return true

func use_dealer_item(index: int) -> bool:
	if index < 0 or index >= _dealer_items.size():
		return false
	var item: ChanceItemConfig = _dealer_items[index]
	_dealer_items.remove_at(index)
	_apply_effect(item, "dealer")
	item_used.emit(item.item_id, "dealer")
	return true

func _apply_effect(item: ChanceItemConfig, user: String) -> void:
	match item.effect_type:
		"peek":
			var is_live: bool = LoadoutManager.peek_current()
			var result: String = "LIVE" if is_live else "BLANK"
			item_effect_resolved.emit(item.item_id, result)
		"eject":
			var was_live: bool = LoadoutManager.eject_current()
			var result: String = "Ejected: " + ("LIVE" if was_live else "BLANK")
			item_effect_resolved.emit(item.item_id, result)
		"invert":
			LoadoutManager.invert_current()
			item_effect_resolved.emit(item.item_id, "Round inverted")
		"lock_turn":
			# Opponent skips their next turn
			item_effect_resolved.emit(item.item_id, "Turn locked")
		"double_damage":
			# Next live shot does 2 damage instead of 1
			item_effect_resolved.emit(item.item_id, "Double damage active")
		"phone":
			# Reveals a random unrevealed round
			var remaining: int = LoadoutManager.get_remaining_count()
			if remaining > 0:
				var random_index: int = randi() % remaining
				var is_live: bool = LoadoutManager.peek_at_index(random_index)
				var result: String = "Round %d is %s" % [random_index + 1, "LIVE" if is_live else "BLANK"]
				item_effect_resolved.emit(item.item_id, result)

func get_player_items() -> Array[ChanceItemConfig]:
	return _player_items.duplicate()

func get_dealer_items() -> Array[ChanceItemConfig]:
	return _dealer_items.duplicate()
```

### 4. Stake Manager

Manages health, damage, and escalating stakes across rounds.

```gdscript
# StakeManager.gd
extends Node

signal health_changed(who: String, current: int, max_hp: int)
signal player_eliminated(who: String)
signal damage_dealt(who: String, amount: int, is_self: bool)

var _player_hp: int = 4
var _dealer_hp: int = 4
var _player_max_hp: int = 4
var _dealer_max_hp: int = 4
var _double_damage_active: Dictionary = {}  # "player"/"dealer" -> bool
var _turn_locked: Dictionary = {}           # "player"/"dealer" -> bool

func setup_round(round_num: int) -> void:
	# HP scales with round
	var hp: int = 2 + round_num  # Round 1: 3 HP, Round 2: 4 HP, Round 3: 5 HP
	_player_hp = hp
	_dealer_hp = hp
	_player_max_hp = hp
	_dealer_max_hp = hp
	_double_damage_active.clear()
	_turn_locked.clear()
	health_changed.emit("player", _player_hp, _player_max_hp)
	health_changed.emit("dealer", _dealer_hp, _dealer_max_hp)

func apply_damage(target: String, is_self_shot: bool) -> void:
	var shooter: String = "player" if target == "dealer" else "dealer"
	if is_self_shot:
		shooter = target

	var damage: int = 1
	if shooter in _double_damage_active and _double_damage_active[shooter]:
		damage = 2
		_double_damage_active.erase(shooter)

	if target == "player":
		_player_hp = maxi(_player_hp - damage, 0)
		health_changed.emit("player", _player_hp, _player_max_hp)
		if _player_hp <= 0:
			player_eliminated.emit("player")
	else:
		_dealer_hp = maxi(_dealer_hp - damage, 0)
		health_changed.emit("dealer", _dealer_hp, _dealer_max_hp)
		if _dealer_hp <= 0:
			player_eliminated.emit("dealer")

	damage_dealt.emit(target, damage, is_self_shot)

func set_double_damage(who: String) -> void:
	_double_damage_active[who] = true

func set_turn_locked(who: String) -> void:
	_turn_locked[who] = true

func is_turn_locked(who: String) -> bool:
	if who in _turn_locked and _turn_locked[who]:
		_turn_locked[who] = false
		return true
	return false

func get_player_hp() -> int:
	return _player_hp

func get_dealer_hp() -> int:
	return _dealer_hp
```

### 5. Round Manager

Orchestrates the flow of turns within a round.

```gdscript
# RoundManager.gd
extends Node

signal round_started(round_num: int)
signal turn_started(who: String)
signal turn_ended(who: String)
signal round_ended(winner: String)
signal game_over(winner: String)

enum TurnPhase { WAITING, ITEM_USE, DECISION, RESOLUTION, ANIMATING }

var current_round: int = 1
var max_rounds: int = 3
var current_turn: String = "player"  # "player" or "dealer"
var turn_phase: TurnPhase = TurnPhase.WAITING
var _items_used_this_turn: int = 0
var _max_items_per_turn: int = 2

func start_game() -> void:
	current_round = 1
	_start_round()

func _start_round() -> void:
	# Generate loadout: escalating live rounds per round
	var live: int = current_round + 1    # Round 1: 2 live, Round 2: 3, Round 3: 4
	var blank: int = current_round + 2   # Round 1: 3 blank, Round 2: 4, Round 3: 5
	LoadoutManager.generate_loadout(live, blank)

	# Setup stakes
	StakeManager.setup_round(current_round)

	# Distribute items
	var item_count: int = current_round + 1
	ItemManager.distribute_items(current_round, item_count)

	# Connect signals
	if not LoadoutManager.loadout_empty.is_connected(_on_loadout_empty):
		LoadoutManager.loadout_empty.connect(_on_loadout_empty)
	if not StakeManager.player_eliminated.is_connected(_on_player_eliminated):
		StakeManager.player_eliminated.connect(_on_player_eliminated)

	round_started.emit(current_round)
	current_turn = "player"
	_start_turn()

func _start_turn() -> void:
	# Check turn lock
	if StakeManager.is_turn_locked(current_turn):
		_end_turn(false)
		return

	_items_used_this_turn = 0
	turn_phase = TurnPhase.ITEM_USE
	turn_started.emit(current_turn)

	if current_turn == "dealer":
		# Dealer AI takes over
		await get_tree().create_timer(1.0).timeout
		DealerAI.take_turn()

func player_use_item(item_index: int) -> void:
	if current_turn != "player" or turn_phase != TurnPhase.ITEM_USE:
		return
	if _items_used_this_turn >= _max_items_per_turn:
		return
	if ItemManager.use_player_item(item_index):
		_items_used_this_turn += 1

func player_shoot(target: String) -> void:
	if current_turn != "player" or (turn_phase != TurnPhase.ITEM_USE and turn_phase != TurnPhase.DECISION):
		return
	turn_phase = TurnPhase.RESOLUTION
	_resolve_shot("player", target)

func _resolve_shot(shooter: String, target: String) -> void:
	turn_phase = TurnPhase.ANIMATING
	var is_live: bool = LoadoutManager.fire_current()

	if is_live:
		StakeManager.apply_damage(target, shooter == target)
		LoadoutManager.shot_fired.emit(true, target)
	else:
		LoadoutManager.shot_fired.emit(false, target)

	# After animation completes:
	await get_tree().create_timer(1.5).timeout

	# Self-shot with blank = extra turn
	var extra_turn: bool = (shooter == target and not is_live)
	_end_turn(extra_turn)

func _end_turn(extra_turn: bool) -> void:
	turn_ended.emit(current_turn)

	if extra_turn:
		_start_turn()
	else:
		current_turn = "dealer" if current_turn == "player" else "player"
		_start_turn()

func _on_loadout_empty() -> void:
	# Reload with new loadout, same round
	var live: int = current_round + 1
	var blank: int = current_round + 2
	LoadoutManager.generate_loadout(live, blank)
	var item_count: int = current_round
	ItemManager.distribute_items(current_round, item_count)

func _on_player_eliminated(who: String) -> void:
	var winner: String = "dealer" if who == "player" else "player"

	if winner == "player":
		current_round += 1
		if current_round > max_rounds:
			game_over.emit("player")
		else:
			_start_round()
	else:
		round_ended.emit("dealer")
		game_over.emit("dealer")
```

### 6. Dealer AI

AI opponent with personality-driven decision making.

```gdscript
# DealerPersonality.gd
class_name DealerPersonality
extends Resource

@export var personality_name: String = ""
@export var aggression: float = 0.5      # 0=cautious, 1=aggressive
@export var item_usage_rate: float = 0.7 # probability of using items when available
@export var bluff_tendency: float = 0.3  # how often dealer makes sub-optimal plays to confuse
@export var taunt_frequency: float = 0.2
```

```gdscript
# DealerAI.gd
extends Node

signal dealer_action(action: String, details: String)
signal dealer_taunt(text: String)

var personality: DealerPersonality
var _taunts_used: Array[String] = []

func take_turn() -> void:
	# Phase 1: Consider items
	await _consider_items()

	# Phase 2: Make shot decision
	await _make_decision()

func _consider_items() -> void:
	var items: Array[ChanceItemConfig] = ItemManager.get_dealer_items()
	if items.is_empty():
		return

	# Should we use an item?
	if randf() > personality.item_usage_rate:
		return

	# Prioritize peek items first
	for i: int in items.size():
		if items[i].effect_type == "peek" and not LoadoutManager.is_current_known():
			ItemManager.use_dealer_item(i)
			dealer_action.emit("item_used", items[i].display_name)
			await get_tree().create_timer(1.0).timeout
			return

	# Use eject if current is known blank (waste) or known live aimed at self
	if LoadoutManager.is_current_known():
		# Known items don't need ejecting if we know optimal play
		return

	# Use double damage if live probability > 60%
	for i: int in items.size():
		if items[i].effect_type == "double_damage" and LoadoutManager.get_live_probability() > 0.6:
			ItemManager.use_dealer_item(i)
			dealer_action.emit("item_used", items[i].display_name)
			await get_tree().create_timer(1.0).timeout
			return

	# Use handcuffs/lock_turn when advantageous
	for i: int in items.size():
		if items[i].effect_type == "lock_turn":
			ItemManager.use_dealer_item(i)
			dealer_action.emit("item_used", items[i].display_name)
			await get_tree().create_timer(1.0).timeout
			return

func _make_decision() -> void:
	var live_prob: float = LoadoutManager.get_live_probability()
	var shoot_player: bool = true

	# If we know the current round
	if LoadoutManager.is_current_known():
		var is_live: bool = LoadoutManager.peek_current()
		shoot_player = is_live
	else:
		# Probability-based decision with personality modifier
		var threshold: float = 0.5 - (personality.aggression * 0.15)
		shoot_player = live_prob > threshold

		# Bluff: occasionally make the "wrong" choice
		if randf() < personality.bluff_tendency:
			shoot_player = not shoot_player

	# Maybe taunt
	if randf() < personality.taunt_frequency:
		_taunt()

	var target: String = "player" if shoot_player else "dealer"
	dealer_action.emit("shoot", target)
	await get_tree().create_timer(0.8).timeout

	RoundManager._resolve_shot("dealer", target)

func _taunt() -> void:
	var taunts: Array[String] = [
		"Feeling lucky?",
		"This one's for you.",
		"I like these odds.",
		"Your move was... interesting.",
	]
	var available: Array[String] = taunts.filter(func(t: String) -> bool: return t not in _taunts_used)
	if available.is_empty():
		_taunts_used.clear()
		available = taunts
	var taunt: String = available[randi() % available.size()]
	_taunts_used.append(taunt)
	dealer_taunt.emit(taunt)
```

### 7. Table Presentation

```gdscript
# TablePresenter.gd
extends Node3D

signal shot_animation_complete
signal item_animation_complete

@onready var camera: Camera3D = $Camera3D
@onready var player_side: Node3D = $PlayerSide
@onready var dealer_side: Node3D = $DealerSide
@onready var weapon_model: Node3D = $Weapon
@onready var item_slots_player: Node3D = $PlayerSide/ItemSlots
@onready var item_slots_dealer: Node3D = $DealerSide/ItemSlots
@onready var round_indicator: Node3D = $RoundIndicator

var _camera_default_pos: Vector3
var _camera_default_rot: Vector3

func _ready() -> void:
	_camera_default_pos = camera.global_position
	_camera_default_rot = camera.global_rotation

func animate_shot(target: String, is_live: bool) -> void:
	# Dramatic camera movement
	var tween: Tween = create_tween()
	var target_node: Node3D = player_side if target == "player" else dealer_side

	# Zoom toward target
	tween.tween_property(camera, "global_position",
		target_node.global_position + Vector3(0, 1.5, 2.0), 0.4).set_ease(Tween.EASE_IN)

	# Weapon animation
	tween.tween_callback(func() -> void:
		if is_live:
			_flash_effect()
			_screen_shake(0.3, 0.05)
		else:
			# Click sound, no flash
			AudioManager.play("click")
	)

	# Return camera
	tween.tween_interval(0.5)
	tween.tween_property(camera, "global_position", _camera_default_pos, 0.3)
	tween.tween_callback(func() -> void:
		shot_animation_complete.emit()
	)

func animate_item_use(item_id: String, user: String) -> void:
	var tween: Tween = create_tween()
	var side: Node3D = player_side if user == "player" else dealer_side

	# Lift item from table
	tween.tween_property(side, "position:y", side.position.y + 0.3, 0.2)
	tween.tween_interval(0.3)
	tween.tween_property(side, "position:y", side.position.y, 0.2)
	tween.tween_callback(func() -> void:
		item_animation_complete.emit()
	)

func update_round_indicator(live: int, blank: int) -> void:
	# Visual representation of known/unknown rounds
	# Implementation depends on visual style (shells on table, cards face-down, etc.)
	pass

func _flash_effect() -> void:
	var flash: OmniLight3D = OmniLight3D.new()
	flash.light_energy = 5.0
	flash.light_color = Color(1.0, 0.9, 0.7)
	add_child(flash)
	flash.global_position = weapon_model.global_position

	var tween: Tween = create_tween()
	tween.tween_property(flash, "light_energy", 0.0, 0.2)
	tween.tween_callback(func() -> void: flash.queue_free())
	AudioManager.play("gunshot")

func _screen_shake(duration: float, intensity: float) -> void:
	var original_pos: Vector3 = camera.global_position
	var tween: Tween = create_tween()
	var steps: int = int(duration / 0.03)
	for i: int in steps:
		var offset: Vector3 = Vector3(
			randf_range(-intensity, intensity),
			randf_range(-intensity, intensity),
			0.0
		)
		tween.tween_property(camera, "global_position", original_pos + offset, 0.03)
	tween.tween_property(camera, "global_position", original_pos, 0.05)
```

### 8. Main Game Scene

```gdscript
# Main.gd
extends Node3D

@onready var table: Node3D = $Table
@onready var hud: Control = $HUD
@onready var probability_display: Control = $HUD/ProbabilityDisplay
@onready var item_bar: Control = $HUD/ItemBar
@onready var health_player: Control = $HUD/HealthPlayer
@onready var health_dealer: Control = $HUD/HealthDealer
@onready var turn_label: Label = $HUD/TurnLabel
@onready var round_label: Label = $HUD/RoundLabel
@onready var action_buttons: Control = $HUD/ActionButtons
@onready var shoot_player_btn: Button = $HUD/ActionButtons/ShootSelf
@onready var shoot_dealer_btn: Button = $HUD/ActionButtons/ShootDealer

var _dealer_ai: DealerAI

func _ready() -> void:
	# Set up dealer personality
	_dealer_ai = $DealerAI
	_dealer_ai.personality = preload("res://config/dealers/dealer_calm.tres")

	# Connect UI
	shoot_player_btn.pressed.connect(func() -> void: RoundManager.player_shoot("player"))
	shoot_dealer_btn.pressed.connect(func() -> void: RoundManager.player_shoot("dealer"))

	# Connect signals
	RoundManager.round_started.connect(_on_round_started)
	RoundManager.turn_started.connect(_on_turn_started)
	RoundManager.turn_ended.connect(_on_turn_ended)
	RoundManager.game_over.connect(_on_game_over)
	LoadoutManager.loadout_generated.connect(_on_loadout_generated)
	StakeManager.health_changed.connect(_on_health_changed)
	StakeManager.damage_dealt.connect(_on_damage_dealt)
	ItemManager.item_used.connect(_on_item_used)
	ItemManager.item_effect_resolved.connect(_on_item_effect)
	_dealer_ai.dealer_taunt.connect(_on_dealer_taunt)

	RoundManager.start_game()

func _on_round_started(round_num: int) -> void:
	round_label.text = "Round %d" % round_num

func _on_turn_started(who: String) -> void:
	turn_label.text = "%s's Turn" % who.capitalize()
	action_buttons.visible = (who == "player")
	item_bar.visible = (who == "player")
	_update_item_bar()

func _on_turn_ended(who: String) -> void:
	action_buttons.visible = false

func _on_loadout_generated(live: int, blank: int) -> void:
	probability_display.update_display(live, blank)

func _on_health_changed(who: String, current: int, max_hp: int) -> void:
	if who == "player":
		health_player.update_health(current, max_hp)
	else:
		health_dealer.update_health(current, max_hp)

func _on_damage_dealt(who: String, amount: int, is_self: bool) -> void:
	table.animate_shot(who, true)

func _on_item_used(item_id: String, user: String) -> void:
	table.animate_item_use(item_id, user)
	_update_item_bar()

func _on_item_effect(item_id: String, result: String) -> void:
	# Show effect text
	probability_display.show_info(result)

func _on_dealer_taunt(text: String) -> void:
	$HUD/DealerText.text = text
	$HUD/DealerText.visible = true
	await get_tree().create_timer(2.0).timeout
	$HUD/DealerText.visible = false

func _on_game_over(winner: String) -> void:
	action_buttons.visible = false
	if winner == "player":
		$HUD/ResultLabel.text = "YOU WIN"
	else:
		$HUD/ResultLabel.text = "GAME OVER"
	$HUD/ResultLabel.visible = true

func _update_item_bar() -> void:
	item_bar.display_items(ItemManager.get_player_items())
```

---

## Scene Tree Reference

```
Main (Node3D)
+-- WorldEnvironment (dim, moody lighting)
+-- Table (Node3D)
|   +-- TableMesh (MeshInstance3D)
|   +-- Camera3D (positioned above table, angled down)
|   +-- Weapon (Node3D, center of table)
|   +-- PlayerSide (Node3D)
|   |   +-- ItemSlots (Node3D, item models)
|   +-- DealerSide (Node3D)
|   |   +-- ItemSlots (Node3D, item models)
|   |   +-- DealerModel (Node3D / AnimatedSprite3D)
|   +-- RoundIndicator (Node3D, shell/card display)
|   +-- KeyLight (SpotLight3D, table spotlight)
+-- DealerAI (Node)
+-- HUD (CanvasLayer)
|   +-- ProbabilityDisplay (Control, shows live/blank counts)
|   +-- ItemBar (Control, player's items, clickable)
|   +-- HealthPlayer (Control, HP pips)
|   +-- HealthDealer (Control, HP pips)
|   +-- TurnLabel (Label)
|   +-- RoundLabel (Label)
|   +-- ActionButtons (Control)
|   |   +-- ShootSelf (Button)
|   |   +-- ShootDealer (Button)
|   +-- DealerText (Label, taunt display)
|   +-- ResultLabel (Label, win/lose)
```

---

## Input Actions

| Action | Key/Input | Context |
|--------|-----------|---------|
| shoot_self | Mouse Click on "Shoot Self" button | Fire at self (skip turn if blank) |
| shoot_opponent | Mouse Click on "Shoot Opponent" button | Fire at opponent |
| use_item_1-4 | 1, 2, 3, 4 | Use item from slot |
| pause | Escape | Pause menu |

---

## Testing Checklist

- [ ] Loadout generates correct number of live/blank rounds
- [ ] Probability display updates correctly after each shot and item use
- [ ] Peek item reveals current round to the user only
- [ ] Eject item removes current round without firing
- [ ] Invert item flips current round type
- [ ] Double damage applies 2 damage on next live hit
- [ ] Lock turn skips opponent's next turn
- [ ] Self-shot with blank grants extra turn
- [ ] Dealer AI uses items intelligently based on personality
- [ ] Health decrements correctly, elimination triggers round/game end
- [ ] Round escalation: more rounds, more items, more HP per round
- [ ] Camera animations play for shots and items
- [ ] Game over screen shows correct winner

---

## Common Mistakes

- **Probability display showing wrong numbers after eject/invert**: Always recalculate from LoadoutManager state, not cached values
- **Dealer AI acting instantly**: Add delays between dealer actions (1-2 seconds) for readability
- **Self-shot always beneficial with blanks**: Ensure self-shot with live actually damages the shooter
- **Items usable after decision phase**: Lock item usage once shot target is chosen
- **Round sequence not truly random**: Use `_sequence.shuffle()`, not manual swap
- **No visual difference between live/blank after firing**: Show ejected shell color during resolution
- **Dealer personality having no effect**: Ensure aggression, bluff_tendency actually modify decisions
