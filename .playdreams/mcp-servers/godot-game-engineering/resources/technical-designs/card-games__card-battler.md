# Card Battler - Technical Design (Gameplay Systems)

> **Related:** See [card-games__card-battler_metagame.md](card-games__card-battler_metagame.md) for UI implementation and meta-progression systems.

## Godot 4.6 / 4.7 Implementation Specification

This document provides technical specifications for the core gameplay systems of a card battler game in Godot 4.6 / 4.7 using GDScript.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Core Systems](#2-core-systems)
3. [Card System](#3-card-system)
4. [Deck Management](#4-deck-management)
5. [Combat System](#5-combat-system)
6. [Mana System](#6-mana-system)
7. [Board Management](#7-board-management)

---

## 1. Architecture Overview

### Project Structure

```
res://
+-- scenes/
|   +-- main_menu.tscn
|   +-- game_board.tscn
|   +-- collection.tscn
|   +-- deck_builder.tscn
|   +-- components/
|       +-- card.tscn
|       +-- minion.tscn
|       +-- hero.tscn
|       +-- hand.tscn
+-- scripts/
|   +-- autoload/
|   |   +-- game_manager.gd
|   |   +-- card_database.gd
|   |   +-- collection_manager.gd
|   +-- cards/
|   |   +-- card_base.gd
|   |   +-- minion_card.gd
|   |   +-- spell_card.gd
|   |   +-- card_effect.gd
|   +-- combat/
|   |   +-- combat_manager.gd
|   |   +-- damage_system.gd
|   |   +-- target_system.gd
|   +-- board/
|   |   +-- board_manager.gd
|   |   +-- board_slot.gd
|   |   +-- hand_manager.gd
|   +-- ui/
|       +-- card_ui.gd
|       +-- game_hud.gd
+-- resources/
|   +-- cards/
|   |   +-- card_data.gd
|   +-- effects/
|       +-- effect_data.gd
+-- data/
    +-- cards.json
```

### Scene Tree

```
GameBoard
+-- Background
+-- BoardLayout
|   +-- EnemyHero
|   +-- EnemyBoard (7 slots)
|   +-- PlayerBoard (7 slots)
|   +-- PlayerHero
+-- HandContainer
|   +-- EnemyHand
|   +-- PlayerHand
+-- ManaDisplay
+-- TurnManager
+-- CombatManager
+-- UI
    +-- EndTurnButton
    +-- HeroPowerButton
    +-- GameLog
```

### Autoload Singletons

```gdscript
# project.godot autoloads
GameManager = "*res://scripts/autoload/game_manager.gd"
CardDatabase = "*res://scripts/autoload/card_database.gd"
CollectionManager = "*res://scripts/autoload/collection_manager.gd"
```

---

## 2. Core Systems

### Game Manager

```gdscript
# game_manager.gd
extends Node

signal game_started
signal turn_started(player_id: int)
signal turn_ended(player_id: int)
signal game_ended(winner_id: int)
signal card_played(card: CardBase, player_id: int)
signal minion_died(minion: Minion)

enum GameState { MENU, MULLIGAN, PLAYING, GAME_OVER }
enum PlayerID { PLAYER = 0, ENEMY = 1 }

var current_state: GameState = GameState.MENU
var current_turn: int = 0
var active_player: int = PlayerID.PLAYER
var turn_timer: float = 90.0
var time_remaining: float = 90.0

var players: Array[Player] = []
var board: BoardManager
var combat_manager: CombatManager

func _ready() -> void:
    _initialize_managers()

func _initialize_managers() -> void:
    board = BoardManager.new()
    combat_manager = CombatManager.new()
    add_child(board)
    add_child(combat_manager)

func start_game(player_deck: Deck, enemy_deck: Deck) -> void:
    players.clear()
    players.append(Player.new(PlayerID.PLAYER, player_deck))
    players.append(Player.new(PlayerID.ENEMY, enemy_deck))

    for player in players:
        player.draw_cards(3 if player.id == PlayerID.PLAYER else 4)

    current_state = GameState.MULLIGAN
    game_started.emit()

func start_mulligan_phase() -> void:
    current_state = GameState.MULLIGAN
    # Wait for both players to mulligan

func finish_mulligan() -> void:
    current_state = GameState.PLAYING
    current_turn = 1
    _start_turn(PlayerID.PLAYER)

func _start_turn(player_id: int) -> void:
    active_player = player_id
    var player = players[player_id]

    # Gain mana crystal (max 10)
    player.max_mana = mini(player.max_mana + 1, 10)
    player.current_mana = player.max_mana

    # Draw card
    player.draw_cards(1)

    # Refresh minions
    for minion in board.get_minions(player_id):
        minion.can_attack = true
        minion.attacks_this_turn = 0

    time_remaining = turn_timer
    turn_started.emit(player_id)

func end_turn() -> void:
    turn_ended.emit(active_player)

    # End of turn effects
    _process_end_of_turn_effects()

    # Switch to other player
    var next_player = (active_player + 1) % 2
    if next_player == PlayerID.PLAYER:
        current_turn += 1

    _start_turn(next_player)

func _process_end_of_turn_effects() -> void:
    for minion in board.get_minions(active_player):
        minion.trigger_end_of_turn()

func play_card(card: CardBase, target: Variant = null) -> bool:
    var player = players[active_player]

    if not _can_play_card(card, player):
        return false

    player.current_mana -= card.mana_cost
    player.hand.remove_card(card)

    match card.card_type:
        CardBase.CardType.MINION:
            _play_minion(card as MinionCard, target)
        CardBase.CardType.SPELL:
            _play_spell(card as SpellCard, target)

    card_played.emit(card, active_player)
    return true

func _can_play_card(card: CardBase, player: Player) -> bool:
    if player.current_mana < card.mana_cost:
        return false
    if card.card_type == CardBase.CardType.MINION:
        if board.get_minion_count(player.id) >= 7:
            return false
    return true

func _play_minion(card: MinionCard, position: int) -> void:
    var minion = card.create_minion()
    board.add_minion(minion, active_player, position)
    minion.trigger_battlecry()

func _play_spell(card: SpellCard, target: Variant) -> void:
    card.execute_effect(target)

func check_win_condition() -> void:
    for i in range(players.size()):
        if players[i].hero.health <= 0:
            var winner = (i + 1) % 2
            end_game(winner)
            return

func end_game(winner_id: int) -> void:
    current_state = GameState.GAME_OVER
    game_ended.emit(winner_id)

func _process(delta: float) -> void:
    if current_state != GameState.PLAYING:
        return

    time_remaining -= delta
    if time_remaining <= 0:
        end_turn()
```

### Player Class

```gdscript
# player.gd
class_name Player
extends RefCounted

signal mana_changed(current: int, maximum: int)
signal health_changed(current: int, maximum: int)
signal card_drawn(card: CardBase)
signal fatigue_damage(amount: int)

var id: int
var hero: Hero
var deck: Deck
var hand: Hand
var max_mana: int = 0
var current_mana: int = 0
var fatigue_counter: int = 0

func _init(player_id: int, player_deck: Deck) -> void:
    id = player_id
    deck = player_deck.duplicate()
    deck.shuffle()
    hand = Hand.new()
    hero = Hero.new()

func draw_cards(count: int) -> Array[CardBase]:
    var drawn: Array[CardBase] = []

    for i in range(count):
        if deck.is_empty():
            _take_fatigue_damage()
        else:
            var card = deck.draw()
            if hand.can_add_card():
                hand.add_card(card)
                drawn.append(card)
                card_drawn.emit(card)
            # Card burned if hand full (10 cards)

    return drawn

func _take_fatigue_damage() -> void:
    fatigue_counter += 1
    hero.take_damage(fatigue_counter)
    fatigue_damage.emit(fatigue_counter)

func spend_mana(amount: int) -> bool:
    if current_mana >= amount:
        current_mana -= amount
        mana_changed.emit(current_mana, max_mana)
        return true
    return false

func restore_mana(amount: int) -> void:
    current_mana = mini(current_mana + amount, max_mana)
    mana_changed.emit(current_mana, max_mana)
```

---

## 3. Card System

### Card Data Resource

```gdscript
# card_data.gd
class_name CardData
extends Resource

@export var id: String
@export var card_name: String
@export var mana_cost: int
@export var card_type: CardBase.CardType
@export var rarity: CardBase.Rarity
@export var card_class: String = "Neutral"
@export_multiline var description: String
@export var texture: Texture2D

# Minion stats
@export var attack: int = 0
@export var health: int = 0
@export var keywords: Array[String] = []

# Effects
@export var effects: Array[EffectData] = []
```

### Card Base Class

```gdscript
# card_base.gd
class_name CardBase
extends Node2D

signal card_selected(card: CardBase)
signal card_played(card: CardBase)
signal card_hovered(card: CardBase)

enum CardType { MINION, SPELL, WEAPON, HERO }
enum Rarity { COMMON, RARE, EPIC, LEGENDARY }

@export var card_data: CardData

var card_id: String
var card_name: String
var mana_cost: int
var card_type: CardType
var rarity: Rarity
var description: String
var owner_id: int

var is_playable: bool = false
var is_dragging: bool = false
var original_position: Vector2

@onready var sprite: Sprite2D = $Sprite2D
@onready var cost_label: Label = $CostLabel
@onready var name_label: Label = $NameLabel
@onready var description_label: RichTextLabel = $DescriptionLabel

func _ready() -> void:
    if card_data:
        _load_from_data(card_data)

func _load_from_data(data: CardData) -> void:
    card_id = data.id
    card_name = data.card_name
    mana_cost = data.mana_cost
    card_type = data.card_type
    rarity = data.rarity
    description = data.description

    if data.texture:
        sprite.texture = data.texture

    _update_display()

func _update_display() -> void:
    cost_label.text = str(mana_cost)
    name_label.text = card_name
    description_label.text = description

func set_playable(playable: bool) -> void:
    is_playable = playable
    modulate = Color.WHITE if playable else Color(0.7, 0.7, 0.7)

func _input_event(viewport: Viewport, event: InputEvent, shape_idx: int) -> void:
    if event is InputEventMouseButton:
        if event.button_index == MOUSE_BUTTON_LEFT:
            if event.pressed:
                _start_drag()
            else:
                _end_drag()

func _start_drag() -> void:
    if not is_playable:
        return
    is_dragging = true
    original_position = global_position
    card_selected.emit(self)

func _end_drag() -> void:
    is_dragging = false
    # Check if dropped on valid target

func _process(delta: float) -> void:
    if is_dragging:
        global_position = get_global_mouse_position()

func get_targets() -> Array:
    # Override in subclasses
    return []

func can_play() -> bool:
    var player = GameManager.players[owner_id]
    return player.current_mana >= mana_cost
```

### Minion Card

```gdscript
# minion_card.gd
class_name MinionCard
extends CardBase

var base_attack: int
var base_health: int
var keywords: Array[String] = []
var battlecry_effects: Array[EffectData] = []
var deathrattle_effects: Array[EffectData] = []

@onready var attack_label: Label = $AttackLabel
@onready var health_label: Label = $HealthLabel

func _ready() -> void:
    super._ready()
    card_type = CardType.MINION

func _load_from_data(data: CardData) -> void:
    super._load_from_data(data)
    base_attack = data.attack
    base_health = data.health
    keywords = data.keywords.duplicate()

    for effect in data.effects:
        match effect.trigger:
            "battlecry":
                battlecry_effects.append(effect)
            "deathrattle":
                deathrattle_effects.append(effect)

    _update_stats_display()

func _update_stats_display() -> void:
    attack_label.text = str(base_attack)
    health_label.text = str(base_health)

func create_minion() -> Minion:
    var minion = preload("res://scenes/components/minion.tscn").instantiate()
    minion.initialize_from_card(self)
    return minion

func has_keyword(keyword: String) -> bool:
    return keyword in keywords
```

### Spell Card

```gdscript
# spell_card.gd
class_name SpellCard
extends CardBase

var effects: Array[EffectData] = []
var target_type: TargetSystem.TargetType = TargetSystem.TargetType.NONE

func _ready() -> void:
    super._ready()
    card_type = CardType.SPELL

func _load_from_data(data: CardData) -> void:
    super._load_from_data(data)
    effects = data.effects.duplicate()

    if effects.size() > 0:
        target_type = effects[0].target_type

func execute_effect(target: Variant) -> void:
    for effect in effects:
        EffectExecutor.execute(effect, owner_id, target)

func get_targets() -> Array:
    return TargetSystem.get_valid_targets(target_type, owner_id)

func requires_target() -> bool:
    return target_type != TargetSystem.TargetType.NONE
```

### Card Database

```gdscript
# card_database.gd
extends Node

var cards: Dictionary = {}  # id -> CardData

func _ready() -> void:
    _load_cards()

func _load_cards() -> void:
    var file = FileAccess.open("res://data/cards.json", FileAccess.READ)
    if not file:
        push_error("Failed to load cards.json")
        return

    var json = JSON.new()
    var error = json.parse(file.get_as_text())
    if error != OK:
        push_error("Failed to parse cards.json")
        return

    var data = json.data
    for card_json in data["cards"]:
        var card_data = _create_card_data(card_json)
        cards[card_data.id] = card_data

func _create_card_data(json: Dictionary) -> CardData:
    var data = CardData.new()
    data.id = json.get("id", "")
    data.card_name = json.get("name", "")
    data.mana_cost = json.get("cost", 0)
    data.card_type = _parse_card_type(json.get("type", "minion"))
    data.rarity = _parse_rarity(json.get("rarity", "common"))
    data.description = json.get("description", "")
    data.attack = json.get("attack", 0)
    data.health = json.get("health", 0)
    data.keywords = json.get("keywords", [])

    # Load texture
    var texture_path = "res://assets/cards/%s.png" % data.id
    if ResourceLoader.exists(texture_path):
        data.texture = load(texture_path)

    # Parse effects
    for effect_json in json.get("effects", []):
        data.effects.append(_parse_effect(effect_json))

    return data

func _parse_card_type(type_str: String) -> CardBase.CardType:
    match type_str.to_lower():
        "minion": return CardBase.CardType.MINION
        "spell": return CardBase.CardType.SPELL
        "weapon": return CardBase.CardType.WEAPON
        _: return CardBase.CardType.MINION

func _parse_rarity(rarity_str: String) -> CardBase.Rarity:
    match rarity_str.to_lower():
        "common": return CardBase.Rarity.COMMON
        "rare": return CardBase.Rarity.RARE
        "epic": return CardBase.Rarity.EPIC
        "legendary": return CardBase.Rarity.LEGENDARY
        _: return CardBase.Rarity.COMMON

func _parse_effect(json: Dictionary) -> EffectData:
    var effect = EffectData.new()
    effect.effect_type = json.get("type", "damage")
    effect.value = json.get("value", 0)
    effect.trigger = json.get("trigger", "immediate")
    effect.target_type = _parse_target_type(json.get("target", "none"))
    return effect

func _parse_target_type(target_str: String) -> TargetSystem.TargetType:
    match target_str.to_lower():
        "none": return TargetSystem.TargetType.NONE
        "any": return TargetSystem.TargetType.ANY
        "enemy": return TargetSystem.TargetType.ENEMY
        "friendly": return TargetSystem.TargetType.FRIENDLY
        "minion": return TargetSystem.TargetType.MINION
        "enemy_minion": return TargetSystem.TargetType.ENEMY_MINION
        "friendly_minion": return TargetSystem.TargetType.FRIENDLY_MINION
        _: return TargetSystem.TargetType.NONE

func get_card(id: String) -> CardData:
    return cards.get(id, null)

func get_cards_by_class(card_class: String) -> Array[CardData]:
    var result: Array[CardData] = []
    for card in cards.values():
        if card.card_class == card_class or card.card_class == "Neutral":
            result.append(card)
    return result
```

---

## 4. Deck Management

### Deck Class

```gdscript
# deck.gd
class_name Deck
extends RefCounted

signal card_added(card: CardData)
signal card_removed(card: CardData)
signal deck_shuffled

const MAX_DECK_SIZE: int = 30
const MAX_COPIES: int = 2
const MAX_LEGENDARY_COPIES: int = 1

var cards: Array[CardData] = []
var deck_class: String = "Neutral"

func add_card(card: CardData) -> bool:
    if cards.size() >= MAX_DECK_SIZE:
        return false

    var copy_count = get_card_count(card.id)
    var max_copies = MAX_LEGENDARY_COPIES if card.rarity == CardBase.Rarity.LEGENDARY else MAX_COPIES

    if copy_count >= max_copies:
        return false

    cards.append(card)
    card_added.emit(card)
    return true

func remove_card(card: CardData) -> bool:
    var index = cards.find(card)
    if index >= 0:
        cards.remove_at(index)
        card_removed.emit(card)
        return true
    return false

func get_card_count(card_id: String) -> int:
    var count = 0
    for card in cards:
        if card.id == card_id:
            count += 1
    return count

func shuffle() -> void:
    cards.shuffle()
    deck_shuffled.emit()

func draw() -> CardData:
    if cards.is_empty():
        return null
    return cards.pop_front()

func is_empty() -> bool:
    return cards.is_empty()

func size() -> int:
    return cards.size()

func is_valid() -> bool:
    return cards.size() == MAX_DECK_SIZE

func duplicate() -> Deck:
    var new_deck = Deck.new()
    new_deck.deck_class = deck_class
    for card in cards:
        new_deck.cards.append(card)
    return new_deck

func get_mana_curve() -> Dictionary:
    var curve: Dictionary = {}
    for card in cards:
        var cost = mini(card.mana_cost, 7)  # Group 7+ together
        curve[cost] = curve.get(cost, 0) + 1
    return curve

func serialize() -> Dictionary:
    var card_ids: Array[String] = []
    for card in cards:
        card_ids.append(card.id)
    return {
        "class": deck_class,
        "cards": card_ids
    }

static func deserialize(data: Dictionary) -> Deck:
    var deck = Deck.new()
    deck.deck_class = data.get("class", "Neutral")
    for card_id in data.get("cards", []):
        var card_data = CardDatabase.get_card(card_id)
        if card_data:
            deck.cards.append(card_data)
    return deck
```

### Hand Manager

```gdscript
# hand_manager.gd
class_name Hand
extends Node2D

signal card_added(card: CardBase)
signal card_removed(card: CardBase)

const MAX_HAND_SIZE: int = 10
const CARD_SPACING: float = 120.0
const HAND_CURVE: float = 0.1

var cards: Array[CardBase] = []

func add_card(card_data: CardData) -> CardBase:
    if cards.size() >= MAX_HAND_SIZE:
        return null  # Card burned

    var card = _create_card_instance(card_data)
    cards.append(card)
    add_child(card)
    _arrange_cards()
    card_added.emit(card)
    return card

func _create_card_instance(data: CardData) -> CardBase:
    var scene_path: String
    match data.card_type:
        CardBase.CardType.MINION:
            scene_path = "res://scenes/components/minion_card.tscn"
        CardBase.CardType.SPELL:
            scene_path = "res://scenes/components/spell_card.tscn"
        _:
            scene_path = "res://scenes/components/card.tscn"

    var card = load(scene_path).instantiate()
    card.card_data = data
    return card

func remove_card(card: CardBase) -> void:
    var index = cards.find(card)
    if index >= 0:
        cards.remove_at(index)
        card.queue_free()
        _arrange_cards()
        card_removed.emit(card)

func _arrange_cards() -> void:
    var count = cards.size()
    if count == 0:
        return

    var total_width = (count - 1) * CARD_SPACING
    var start_x = -total_width / 2

    for i in range(count):
        var card = cards[i]
        var target_x = start_x + i * CARD_SPACING
        var curve_offset = _calculate_curve(i, count)
        var target_pos = Vector2(target_x, curve_offset)
        var target_rot = _calculate_rotation(i, count)

        var tween = create_tween()
        tween.tween_property(card, "position", target_pos, 0.2)
        tween.parallel().tween_property(card, "rotation", target_rot, 0.2)

func _calculate_curve(index: int, total: int) -> float:
    if total <= 1:
        return 0
    var normalized = (float(index) / (total - 1)) * 2 - 1  # -1 to 1
    return -(1 - normalized * normalized) * 50 * HAND_CURVE

func _calculate_rotation(index: int, total: int) -> float:
    if total <= 1:
        return 0
    var normalized = (float(index) / (total - 1)) * 2 - 1
    return normalized * deg_to_rad(5)

func can_add_card() -> bool:
    return cards.size() < MAX_HAND_SIZE

func update_playable_cards(available_mana: int) -> void:
    for card in cards:
        card.set_playable(card.mana_cost <= available_mana)

func get_card_at_position(pos: Vector2) -> CardBase:
    for card in cards:
        if card.get_global_rect().has_point(pos):
            return card
    return null
```

---

## 5. Combat System

### Minion Class

```gdscript
# minion.gd
class_name Minion
extends Node2D

signal attacked(target: Variant)
signal took_damage(amount: int, source: Variant)
signal healed(amount: int)
signal died
signal stat_changed

var card_id: String
var minion_name: String
var owner_id: int

var base_attack: int
var base_health: int
var current_attack: int
var current_health: int
var max_health: int

var keywords: Dictionary = {}  # keyword -> bool
var can_attack: bool = false
var attacks_this_turn: int = 0
var max_attacks: int = 1

var battlecry_effects: Array[EffectData] = []
var deathrattle_effects: Array[EffectData] = []
var aura_effects: Array[EffectData] = []

@onready var sprite: Sprite2D = $Sprite2D
@onready var attack_label: Label = $AttackLabel
@onready var health_label: Label = $HealthLabel

func initialize_from_card(card: MinionCard) -> void:
    card_id = card.card_id
    minion_name = card.card_name
    owner_id = card.owner_id
    base_attack = card.base_attack
    base_health = card.base_health
    current_attack = base_attack
    current_health = base_health
    max_health = base_health

    for keyword in card.keywords:
        keywords[keyword] = true

    battlecry_effects = card.battlecry_effects.duplicate()
    deathrattle_effects = card.deathrattle_effects.duplicate()

    # Set initial attack state
    can_attack = has_keyword("charge") or has_keyword("rush")
    if has_keyword("windfury"):
        max_attacks = 2

    _update_display()

func _update_display() -> void:
    attack_label.text = str(current_attack)
    health_label.text = str(current_health)

    # Color based on buff/debuff
    attack_label.modulate = _get_stat_color(current_attack, base_attack)
    health_label.modulate = _get_stat_color(current_health, max_health)

func _get_stat_color(current: int, base: int) -> Color:
    if current > base:
        return Color.GREEN
    elif current < base:
        return Color.RED
    return Color.WHITE

func can_attack_target(target: Variant) -> bool:
    if not can_attack:
        return false
    if attacks_this_turn >= max_attacks:
        return false
    if current_attack <= 0:
        return false

    # Rush can't attack heroes on first turn
    if has_keyword("rush") and attacks_this_turn == 0:
        if target is Hero:
            return false

    return true

func attack_target(target: Variant) -> void:
    if not can_attack_target(target):
        return

    attacks_this_turn += 1
    if attacks_this_turn >= max_attacks:
        can_attack = false

    # Deal damage
    var damage = current_attack
    if target is Minion:
        target.take_damage(damage, self)
        # Counter-attack
        take_damage(target.current_attack, target)
    elif target is Hero:
        target.take_damage(damage)

    # Lifesteal
    if has_keyword("lifesteal"):
        var player = GameManager.players[owner_id]
        player.hero.heal(damage)

    attacked.emit(target)

func take_damage(amount: int, source: Variant = null) -> void:
    if amount <= 0:
        return

    # Divine Shield
    if has_keyword("divine_shield"):
        keywords["divine_shield"] = false
        _update_display()
        return

    current_health -= amount
    took_damage.emit(amount, source)
    _update_display()

    # Check death
    if current_health <= 0:
        _die(source)

    # Poisonous
    if source is Minion and source.has_keyword("poisonous"):
        _die(source)

func heal(amount: int) -> void:
    var actual_heal = mini(amount, max_health - current_health)
    if actual_heal > 0:
        current_health += actual_heal
        healed.emit(actual_heal)
        _update_display()

func _die(killer: Variant = null) -> void:
    trigger_deathrattle()
    died.emit()
    GameManager.minion_died.emit(self)
    queue_free()

func buff_stats(attack_buff: int, health_buff: int) -> void:
    current_attack += attack_buff
    max_health += health_buff
    current_health += health_buff
    stat_changed.emit()
    _update_display()

func set_stats(new_attack: int, new_health: int) -> void:
    current_attack = new_attack
    max_health = new_health
    current_health = new_health
    stat_changed.emit()
    _update_display()

func silence() -> void:
    keywords.clear()
    battlecry_effects.clear()
    deathrattle_effects.clear()
    aura_effects.clear()
    current_attack = base_attack
    max_health = base_health
    current_health = mini(current_health, max_health)
    _update_display()

func has_keyword(keyword: String) -> bool:
    return keywords.get(keyword, false)

func add_keyword(keyword: String) -> void:
    keywords[keyword] = true
    if keyword == "windfury":
        max_attacks = 2

func trigger_battlecry() -> void:
    for effect in battlecry_effects:
        EffectExecutor.execute(effect, owner_id, null)

func trigger_deathrattle() -> void:
    for effect in deathrattle_effects:
        EffectExecutor.execute(effect, owner_id, null)

func trigger_end_of_turn() -> void:
    # Process end of turn effects
    pass
```

### Combat Manager

```gdscript
# combat_manager.gd
class_name CombatManager
extends Node

signal attack_started(attacker: Variant, target: Variant)
signal attack_resolved(attacker: Variant, target: Variant)
signal damage_dealt(target: Variant, amount: int)

var pending_attack: Dictionary = {}

func initiate_attack(attacker: Minion, target: Variant) -> bool:
    if not _validate_attack(attacker, target):
        return false

    attack_started.emit(attacker, target)

    # Stealth check
    if target is Minion and target.has_keyword("stealth"):
        return false

    # Taunt check
    if not _check_taunt(attacker.owner_id, target):
        return false

    # Execute attack
    _resolve_attack(attacker, target)
    return true

func _validate_attack(attacker: Minion, target: Variant) -> bool:
    if attacker == null:
        return false
    if not attacker.can_attack:
        return false
    if attacker.current_attack <= 0:
        return false

    var enemy_id = (attacker.owner_id + 1) % 2

    if target is Minion:
        if target.owner_id == attacker.owner_id:
            return false  # Can't attack friendly
    elif target is Hero:
        if target != GameManager.players[enemy_id].hero:
            return false  # Can't attack own hero

    return true

func _check_taunt(attacker_owner: int, target: Variant) -> bool:
    var enemy_id = (attacker_owner + 1) % 2
    var enemy_minions = GameManager.board.get_minions(enemy_id)

    # Check if any enemy has taunt
    var taunt_minions = enemy_minions.filter(func(m): return m.has_keyword("taunt"))

    if taunt_minions.is_empty():
        return true

    # Must attack a taunt minion
    if target is Minion and target.has_keyword("taunt"):
        return true

    return false

func _resolve_attack(attacker: Minion, target: Variant) -> void:
    var damage = attacker.current_attack

    if target is Minion:
        # Simultaneous damage
        target.take_damage(damage, attacker)
        attacker.take_damage(target.current_attack, target)
        damage_dealt.emit(target, damage)
        damage_dealt.emit(attacker, target.current_attack)
    elif target is Hero:
        target.take_damage(damage)
        damage_dealt.emit(target, damage)

    attacker.attacks_this_turn += 1
    if attacker.attacks_this_turn >= attacker.max_attacks:
        attacker.can_attack = false

    # Lifesteal
    if attacker.has_keyword("lifesteal"):
        var owner_hero = GameManager.players[attacker.owner_id].hero
        owner_hero.heal(damage)

    attack_resolved.emit(attacker, target)

    # Check for deaths
    GameManager.check_win_condition()
```

### Damage System

```gdscript
# damage_system.gd
class_name DamageSystem
extends RefCounted

static func deal_damage(target: Variant, amount: int, source: Variant = null) -> int:
    if amount <= 0:
        return 0

    var actual_damage = amount

    if target is Minion:
        target.take_damage(actual_damage, source)
    elif target is Hero:
        target.take_damage(actual_damage)

    return actual_damage

static func deal_damage_to_all(targets: Array, amount: int, source: Variant = null) -> void:
    for target in targets:
        deal_damage(target, amount, source)

static func deal_damage_random(possible_targets: Array, amount: int, count: int = 1) -> void:
    for i in range(count):
        if possible_targets.is_empty():
            break
        var target = possible_targets.pick_random()
        deal_damage(target, amount)

static func heal_target(target: Variant, amount: int) -> int:
    if amount <= 0:
        return 0

    if target is Minion:
        var before = target.current_health
        target.heal(amount)
        return target.current_health - before
    elif target is Hero:
        var before = target.health
        target.heal(amount)
        return target.health - before

    return 0
```

---

## 6. Mana System

### Mana Manager

```gdscript
# mana_manager.gd
class_name ManaManager
extends Node

signal mana_changed(player_id: int, current: int, maximum: int)
signal mana_crystal_gained(player_id: int)
signal mana_crystal_destroyed(player_id: int)

const MAX_MANA: int = 10

func gain_mana_crystal(player: Player, empty: bool = false) -> void:
    if player.max_mana >= MAX_MANA:
        return

    player.max_mana += 1
    if not empty:
        player.current_mana += 1

    mana_crystal_gained.emit(player.id)
    mana_changed.emit(player.id, player.current_mana, player.max_mana)

func destroy_mana_crystal(player: Player) -> void:
    if player.max_mana <= 0:
        return

    player.max_mana -= 1
    player.current_mana = mini(player.current_mana, player.max_mana)

    mana_crystal_destroyed.emit(player.id)
    mana_changed.emit(player.id, player.current_mana, player.max_mana)

func refresh_mana(player: Player) -> void:
    player.current_mana = player.max_mana
    mana_changed.emit(player.id, player.current_mana, player.max_mana)

func spend_mana(player: Player, amount: int) -> bool:
    if player.current_mana < amount:
        return false

    player.current_mana -= amount
    mana_changed.emit(player.id, player.current_mana, player.max_mana)
    return true

func restore_mana(player: Player, amount: int) -> void:
    player.current_mana = mini(player.current_mana + amount, player.max_mana)
    mana_changed.emit(player.id, player.current_mana, player.max_mana)

func gain_temporary_mana(player: Player, amount: int) -> void:
    # Temporary mana can exceed max
    player.current_mana += amount
    mana_changed.emit(player.id, player.current_mana, player.max_mana)
```

---

## 7. Board Management

### Board Manager

```gdscript
# board_manager.gd
class_name BoardManager
extends Node2D

signal minion_added(minion: Minion, player_id: int, position: int)
signal minion_removed(minion: Minion, player_id: int)
signal board_changed(player_id: int)

const MAX_BOARD_SIZE: int = 7
const SLOT_SPACING: float = 150.0

var player_minions: Array[Array] = [[], []]  # [player_id][minions]
var board_slots: Array[Array] = [[], []]

@onready var player_board: Node2D = $PlayerBoard
@onready var enemy_board: Node2D = $EnemyBoard

func _ready() -> void:
    _create_board_slots()

func _create_board_slots() -> void:
    for player_id in range(2):
        var parent = player_board if player_id == 0 else enemy_board
        for i in range(MAX_BOARD_SIZE):
            var slot = BoardSlot.new()
            slot.position.x = (i - MAX_BOARD_SIZE / 2.0) * SLOT_SPACING
            slot.slot_index = i
            slot.owner_id = player_id
            parent.add_child(slot)
            board_slots[player_id].append(slot)

func add_minion(minion: Minion, player_id: int, position: int = -1) -> bool:
    if player_minions[player_id].size() >= MAX_BOARD_SIZE:
        return false

    if position < 0 or position > player_minions[player_id].size():
        position = player_minions[player_id].size()

    player_minions[player_id].insert(position, minion)

    var parent = player_board if player_id == 0 else enemy_board
    parent.add_child(minion)

    _arrange_minions(player_id)
    minion_added.emit(minion, player_id, position)
    board_changed.emit(player_id)

    # Connect death signal
    minion.died.connect(_on_minion_died.bind(minion, player_id))

    return true

func remove_minion(minion: Minion, player_id: int) -> void:
    var index = player_minions[player_id].find(minion)
    if index >= 0:
        player_minions[player_id].remove_at(index)
        minion_removed.emit(minion, player_id)
        board_changed.emit(player_id)
        _arrange_minions(player_id)

func _on_minion_died(minion: Minion, player_id: int) -> void:
    remove_minion(minion, player_id)

func _arrange_minions(player_id: int) -> void:
    var minions = player_minions[player_id]
    var count = minions.size()

    if count == 0:
        return

    var total_width = (count - 1) * SLOT_SPACING
    var start_x = -total_width / 2

    for i in range(count):
        var minion = minions[i]
        var target_pos = Vector2(start_x + i * SLOT_SPACING, 0)

        var tween = create_tween()
        tween.tween_property(minion, "position", target_pos, 0.2)

func get_minions(player_id: int) -> Array[Minion]:
    var result: Array[Minion] = []
    for minion in player_minions[player_id]:
        result.append(minion)
    return result

func get_all_minions() -> Array[Minion]:
    var result: Array[Minion] = []
    result.append_array(get_minions(0))
    result.append_array(get_minions(1))
    return result

func get_minion_count(player_id: int) -> int:
    return player_minions[player_id].size()

func get_adjacent_minions(minion: Minion) -> Array[Minion]:
    var player_id = minion.owner_id
    var index = player_minions[player_id].find(minion)
    var adjacent: Array[Minion] = []

    if index > 0:
        adjacent.append(player_minions[player_id][index - 1])
    if index < player_minions[player_id].size() - 1:
        adjacent.append(player_minions[player_id][index + 1])

    return adjacent

func get_minion_at_position(player_id: int, position: int) -> Minion:
    if position >= 0 and position < player_minions[player_id].size():
        return player_minions[player_id][position]
    return null

func get_slot_at_position(screen_pos: Vector2) -> Dictionary:
    for player_id in range(2):
        for i in range(board_slots[player_id].size()):
            var slot = board_slots[player_id][i]
            if slot.get_global_rect().has_point(screen_pos):
                return {"player_id": player_id, "index": i}
    return {}
```

### Board Slot

```gdscript
# board_slot.gd
class_name BoardSlot
extends Area2D

signal slot_hovered
signal slot_clicked

var slot_index: int
var owner_id: int
var is_highlighted: bool = false

@onready var highlight: ColorRect = $Highlight

func _ready() -> void:
    highlight.visible = false
    mouse_entered.connect(_on_mouse_entered)
    mouse_exited.connect(_on_mouse_exited)

func _on_mouse_entered() -> void:
    slot_hovered.emit()

func _on_mouse_exited() -> void:
    pass

func set_highlighted(highlighted: bool) -> void:
    is_highlighted = highlighted
    highlight.visible = highlighted

func _input_event(viewport: Viewport, event: InputEvent, shape_idx: int) -> void:
    if event is InputEventMouseButton:
        if event.button_index == MOUSE_BUTTON_LEFT and event.pressed:
            slot_clicked.emit()
```

---

## Performance Guidelines

### Card Pooling

```gdscript
# card_pool.gd
class_name CardPool
extends Node

var pools: Dictionary = {}

func get_card(card_type: String) -> CardBase:
    if not pools.has(card_type):
        pools[card_type] = []

    if pools[card_type].is_empty():
        return _create_card(card_type)

    return pools[card_type].pop_back()

func return_card(card: CardBase, card_type: String) -> void:
    card.visible = false
    if not pools.has(card_type):
        pools[card_type] = []
    pools[card_type].append(card)

func _create_card(card_type: String) -> CardBase:
    var scene_path = "res://scenes/components/%s.tscn" % card_type
    return load(scene_path).instantiate()
```

### Optimization Targets

| System | Target |
|--------|--------|
| Card instantiation | < 5ms |
| Hand arrangement | < 16ms |
| Combat resolution | < 10ms |
| Effect execution | < 5ms |
| UI updates | 60 FPS |

---

## 8. Target System & Effect Executor

### Target System

```gdscript
# target_system.gd
class_name TargetSystem
extends RefCounted

enum TargetType {
    NONE,
    ANY,
    ENEMY,
    FRIENDLY,
    MINION,
    ENEMY_MINION,
    FRIENDLY_MINION,
    HERO,
    ENEMY_HERO,
    FRIENDLY_HERO
}

static func get_valid_targets(target_type: TargetType, player_id: int) -> Array:
    var targets: Array = []
    var enemy_id = (player_id + 1) % 2

    match target_type:
        TargetType.NONE:
            pass
        TargetType.ANY:
            targets.append_array(GameManager.board.get_all_minions())
            targets.append(GameManager.players[0].hero)
            targets.append(GameManager.players[1].hero)
        TargetType.ENEMY:
            targets.append_array(GameManager.board.get_minions(enemy_id))
            targets.append(GameManager.players[enemy_id].hero)
        TargetType.FRIENDLY:
            targets.append_array(GameManager.board.get_minions(player_id))
            targets.append(GameManager.players[player_id].hero)
        TargetType.MINION:
            targets.append_array(GameManager.board.get_all_minions())
        TargetType.ENEMY_MINION:
            targets.append_array(GameManager.board.get_minions(enemy_id))
        TargetType.FRIENDLY_MINION:
            targets.append_array(GameManager.board.get_minions(player_id))
        TargetType.HERO:
            targets.append(GameManager.players[0].hero)
            targets.append(GameManager.players[1].hero)
        TargetType.ENEMY_HERO:
            targets.append(GameManager.players[enemy_id].hero)
        TargetType.FRIENDLY_HERO:
            targets.append(GameManager.players[player_id].hero)

    # Filter out stealth minions for enemy targets
    if target_type in [TargetType.ANY, TargetType.ENEMY, TargetType.MINION, TargetType.ENEMY_MINION]:
        targets = targets.filter(func(t):
            if t is Minion and t.owner_id != player_id:
                return not t.has_keyword("stealth")
            return true
        )

    return targets

static func get_random_target(target_type: TargetType, player_id: int) -> Variant:
    var targets = get_valid_targets(target_type, player_id)
    if targets.is_empty():
        return null
    return targets.pick_random()
```

### Effect Executor

```gdscript
# effect_executor.gd
class_name EffectExecutor
extends RefCounted

static func execute(effect: EffectData, player_id: int, target: Variant) -> void:
    match effect.effect_type:
        "damage":
            _execute_damage(effect, player_id, target)
        "heal":
            _execute_heal(effect, player_id, target)
        "draw":
            _execute_draw(effect, player_id)
        "buff":
            _execute_buff(effect, target)
        "summon":
            _execute_summon(effect, player_id)
        "destroy":
            _execute_destroy(target)
        "silence":
            _execute_silence(target)
        "add_keyword":
            _execute_add_keyword(effect, target)

static func _execute_damage(effect: EffectData, player_id: int, target: Variant) -> void:
    if target:
        DamageSystem.deal_damage(target, effect.value)
    elif effect.target_type == TargetSystem.TargetType.ENEMY:
        var targets = TargetSystem.get_valid_targets(effect.target_type, player_id)
        DamageSystem.deal_damage_to_all(targets, effect.value)

static func _execute_heal(effect: EffectData, player_id: int, target: Variant) -> void:
    if target:
        DamageSystem.heal_target(target, effect.value)

static func _execute_draw(effect: EffectData, player_id: int) -> void:
    var player = GameManager.players[player_id]
    player.draw_cards(effect.value)

static func _execute_buff(effect: EffectData, target: Variant) -> void:
    if target is Minion:
        var attack_buff = effect.extra.get("attack", 0)
        var health_buff = effect.extra.get("health", 0)
        target.buff_stats(attack_buff, health_buff)

static func _execute_summon(effect: EffectData, player_id: int) -> void:
    var card_id = effect.extra.get("card_id", "")
    var card_data = CardDatabase.get_card(card_id)
    if card_data:
        var card = MinionCard.new()
        card.card_data = card_data
        card.owner_id = player_id
        var minion = card.create_minion()
        GameManager.board.add_minion(minion, player_id)

static func _execute_destroy(target: Variant) -> void:
    if target is Minion:
        target._die(null)

static func _execute_silence(target: Variant) -> void:
    if target is Minion:
        target.silence()

static func _execute_add_keyword(effect: EffectData, target: Variant) -> void:
    if target is Minion:
        var keyword = effect.extra.get("keyword", "")
        if keyword:
            target.add_keyword(keyword)
```

---

*This technical design covers the core card battler gameplay systems. See [card-games__card-battler_metagame.md](card-games__card-battler_metagame.md) for UI implementation (HUD, card UI controller).*
