# Deck-Builder Roguelike Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document specifies a Slay the Spire-style deck-building roguelike in Godot 4.6 / 4.7. Core systems:

- Draw/discard/exhaust pile management with shuffle
- Energy-based card play per turn
- Turn-based combat with enemy intent display
- Relic/artifact passive modifiers
- Branching procedural map with node types (combat, elite, event, shop, rest, boss)
- Card reward selection after encounters

Entirely UI-driven -- no physics, no platforming. Cards animate via tweens.

---

## Architecture

### Design Principles

1. **Signal Bus**: All game events (card_played, turn_started, enemy_died) route through a global bus for relic/status hooking
2. **Data-Driven Cards**: Cards, relics, enemies defined as Resources -- no hardcoded content
3. **Copy-on-Play**: Relics and status effects modify card copies, never base definitions
4. **State Machine Combat**: Turn flow managed by explicit state machine (PLAYER_TURN, ENEMY_TURN, REWARD)
5. **Deterministic Shuffle**: Seeded RNG for reproducible runs

### Directory Structure

```
your_deckbuilder/
+-- config/
|   +-- cards/
|   |   +-- strike.tres
|   |   +-- defend.tres
|   |   +-- bash.tres
|   +-- relics/
|   |   +-- burning_blood.tres
|   |   +-- vajra.tres
|   +-- enemies/
|   |   +-- slime_s.tres
|   |   +-- cultist.tres
|   |   +-- boss_guardian.tres
|   +-- events/
|   |   +-- golden_shrine.tres
|   |   +-- big_fish.tres
|   +-- map/
|       +-- act1_config.tres
+-- scripts/
|   +-- autoload/
|   |   +-- SignalBus.gd
|   |   +-- RunState.gd
|   |   +-- CardDB.gd
|   +-- cards/
|   |   +-- CardData.gd
|   |   +-- CardInstance.gd
|   |   +-- DeckManager.gd
|   +-- combat/
|   |   +-- BattleManager.gd
|   |   +-- EnemyData.gd
|   |   +-- EnemyNode.gd
|   |   +-- StatusEffect.gd
|   |   +-- StatusManager.gd
|   |   +-- IntentSystem.gd
|   +-- relics/
|   |   +-- RelicData.gd
|   |   +-- RelicManager.gd
|   +-- map/
|   |   +-- MapGenerator.gd
|   |   +-- MapNode.gd
|   +-- ui/
|       +-- CardNode.gd
|       +-- HandDisplay.gd
|       +-- BattleHUD.gd
|       +-- RewardScreen.gd
|       +-- MapScreen.gd
|       +-- ShopScreen.gd
|       +-- DeckViewScreen.gd
+-- scenes/
|   +-- Main.tscn
|   +-- battle/
|   |   +-- BattleScene.tscn
|   |   +-- EnemyNode.tscn
|   +-- map/
|   |   +-- RunMap.tscn
|   |   +-- MapNode.tscn
|   +-- ui/
|       +-- CardNode.tscn
|       +-- MainMenu.tscn
|       +-- RewardScreen.tscn
|       +-- ShopScreen.tscn
+-- assets/
```

### Autoload Order

```gdscript
SignalBus = "res://scripts/autoload/SignalBus.gd"
RunState = "res://scripts/autoload/RunState.gd"
CardDB = "res://scripts/autoload/CardDB.gd"
```

### Physics Layers

None. Entirely UI/Control-based.

---

## Data Structures

### Enums

```gdscript
class_name DeckEnums

enum CardType {
    ATTACK,
    SKILL,
    POWER,
    STATUS,
    CURSE
}

enum CardRarity {
    STARTER,
    COMMON,
    UNCOMMON,
    RARE
}

enum TargetType {
    SINGLE_ENEMY,
    ALL_ENEMIES,
    SELF,
    NONE
}

enum StatusType {
    STRENGTH,
    DEXTERITY,
    BLOCK,
    VULNERABLE,
    WEAK,
    FRAIL,
    POISON,
    ARTIFACT,
    INTANGIBLE,
    DRAW_REDUCTION,
    REGEN,
    THORNS,
    PLATED_ARMOR,
    METALLICIZE
}

enum IntentType {
    ATTACK,
    ATTACK_BUFF,
    BUFF,
    DEBUFF,
    DEFEND,
    STRONG_DEBUFF,
    SLEEP,
    UNKNOWN
}

enum MapNodeType {
    COMBAT,
    ELITE,
    EVENT,
    SHOP,
    REST,
    BOSS,
    TREASURE
}

enum BattleState {
    START_OF_COMBAT,
    PLAYER_TURN_START,
    PLAYER_TURN,
    PLAYER_TURN_END,
    ENEMY_TURN_START,
    ENEMY_TURN,
    ENEMY_TURN_END,
    REWARD,
    GAME_OVER
}

enum RelicRarity {
    STARTER,
    COMMON,
    UNCOMMON,
    RARE,
    BOSS,
    EVENT,
    SHOP
}
```

### Card Data Resource

```gdscript
extends Resource
class_name CardData

@export var card_id: String = ""
@export var card_name: String = ""
@export var description: String = ""       # supports {damage}, {block} placeholders
@export var icon: Texture2D
@export var card_art: Texture2D

@export var type: DeckEnums.CardType = DeckEnums.CardType.ATTACK
@export var rarity: DeckEnums.CardRarity = DeckEnums.CardRarity.COMMON
@export var target: DeckEnums.TargetType = DeckEnums.TargetType.SINGLE_ENEMY
@export var energy_cost: int = 1
@export var archetype_tags: Array[String] = []  # ["strength", "exhaust", "block"]

@export var base_damage: int = 0
@export var base_block: int = 0
@export var hits: int = 1               # multi-hit attacks
@export var draw_cards: int = 0
@export var gain_energy: int = 0

@export var apply_status: String = ""    # StatusType name
@export var status_amount: int = 0
@export var self_status: String = ""     # status applied to self
@export var self_status_amount: int = 0

@export var exhaust: bool = false        # removed from deck for this combat
@export var ethereal: bool = false       # exhausts if still in hand at end of turn
@export var innate: bool = false         # always drawn in opening hand
@export var unplayable: bool = false     # cannot be played (curses/statuses)
@export var retain: bool = false         # stays in hand between turns

@export var upgraded: bool = false
@export var upgrade_card_id: String = "" # reference to upgraded version
```

### Relic Data Resource

```gdscript
extends Resource
class_name RelicData

@export var relic_id: String = ""
@export var relic_name: String = ""
@export var description: String = ""
@export var icon: Texture2D
@export var rarity: DeckEnums.RelicRarity = DeckEnums.RelicRarity.COMMON

@export var trigger_event: String = ""   # signal name to hook
@export var effect_type: String = ""     # "heal", "add_strength", "draw_card", etc.
@export var effect_value: int = 0
@export var per_combat: bool = false     # resets each combat
@export var counter_max: int = 0         # 0 = no counter, >0 = triggers after N events
```

### Enemy Data Resource

```gdscript
extends Resource
class_name EnemyData

@export var enemy_id: String = ""
@export var enemy_name: String = ""
@export var sprite: Texture2D

@export var hp_min: int = 40
@export var hp_max: int = 48
@export var is_elite: bool = false
@export var is_boss: bool = false

# Intent pattern: array of action dictionaries executed in sequence
@export var action_pattern: Array[Dictionary] = []
# Each: {"intent": IntentType, "damage": 0, "block": 0, "status": "", "status_amount": 0, "hits": 1}

@export var gold_reward_min: int = 10
@export var gold_reward_max: int = 15
```

---

## Core Systems

### Signal Bus

```gdscript
extends Node

# Combat flow
signal combat_started()
signal turn_started(is_player: bool)
signal turn_ended(is_player: bool)
signal combat_ended(victory: bool)

# Cards
signal card_drawn(card: CardInstance)
signal card_played(card: CardInstance, target: EnemyNode)
signal card_exhausted(card: CardInstance)
signal card_added_to_deck(card: CardData)
signal card_removed_from_deck(card: CardData)

# Damage
signal damage_dealt(source: String, target: Node, amount: int)
signal block_gained(target: Node, amount: int)
signal hp_changed(target: Node, current_hp: int, max_hp: int)
signal player_hp_changed(current_hp: int, max_hp: int)

# Status
signal status_applied(target: Node, status_type: String, amount: int)
signal status_removed(target: Node, status_type: String)

# Enemies
signal enemy_died(enemy: EnemyNode)
signal all_enemies_dead()
signal enemy_intent_changed(enemy: EnemyNode, intent: DeckEnums.IntentType)

# Relics
signal relic_triggered(relic_id: String)
signal relic_obtained(relic: RelicData)

# Run
signal run_started()
signal act_entered(act: int)
signal map_node_selected(node: MapNode)
signal gold_changed(amount: int)
signal potion_used(potion_id: String)

# Energy
signal energy_changed(current: int, maximum: int)
```

### Card Instance

```gdscript
extends RefCounted
class_name CardInstance

## Runtime copy of a CardData. Modifications happen here, not on the resource.

var base_data: CardData
var card_id: String
var card_name: String
var energy_cost: int
var base_damage: int
var base_block: int
var hits: int
var draw_cards: int
var gain_energy: int
var exhaust: bool
var ethereal: bool
var retain: bool
var upgraded: bool

func _init(data: CardData) -> void:
    base_data = data
    card_id = data.card_id
    card_name = data.card_name
    energy_cost = data.energy_cost
    base_damage = data.base_damage
    base_block = data.base_block
    hits = data.hits
    draw_cards = data.draw_cards
    gain_energy = data.gain_energy
    exhaust = data.exhaust
    ethereal = data.ethereal
    retain = data.retain
    upgraded = data.upgraded

func get_calculated_damage(strength: int, vulnerable_mult: float = 1.0) -> int:
    var dmg: int = base_damage + strength
    dmg = int(float(dmg) * vulnerable_mult)
    return maxi(0, dmg)

func get_calculated_block(dexterity: int, frail_mult: float = 1.0) -> int:
    var blk: int = base_block + dexterity
    blk = int(float(blk) * frail_mult)
    return maxi(0, blk)

func get_description() -> String:
    var desc: String = base_data.description
    desc = desc.replace("{damage}", str(base_damage))
    desc = desc.replace("{block}", str(base_block))
    desc = desc.replace("{hits}", str(hits))
    return desc
```

### Deck Manager

```gdscript
extends Node
class_name DeckManager

## Manages draw pile, hand, discard pile, exhaust pile.

signal hand_changed()
signal draw_pile_changed()
signal discard_pile_changed()

var draw_pile: Array[CardInstance] = []
var hand: Array[CardInstance] = []
var discard_pile: Array[CardInstance] = []
var exhaust_pile: Array[CardInstance] = []

var _rng: RandomNumberGenerator = RandomNumberGenerator.new()
const MAX_HAND_SIZE: int = 10
const BASE_DRAW: int = 5

func setup_combat(deck: Array[CardData], seed_val: int = -1) -> void:
    draw_pile.clear()
    hand.clear()
    discard_pile.clear()
    exhaust_pile.clear()
    if seed_val >= 0:
        _rng.seed = seed_val
    else:
        _rng.randomize()
    for card: CardData in deck:
        draw_pile.append(CardInstance.new(card))
    _shuffle_draw_pile()
    # Move innate cards to top
    var innate_cards: Array[CardInstance] = []
    for card: CardInstance in draw_pile:
        if card.base_data.innate:
            innate_cards.append(card)
    for card: CardInstance in innate_cards:
        draw_pile.erase(card)
        draw_pile.push_front(card)

func draw_cards(count: int = BASE_DRAW) -> Array[CardInstance]:
    var drawn: Array[CardInstance] = []
    for _i: int in range(count):
        if hand.size() >= MAX_HAND_SIZE:
            break
        if draw_pile.is_empty():
            _shuffle_discard_into_draw()
        if draw_pile.is_empty():
            break  # truly no cards left
        var card: CardInstance = draw_pile.pop_front()
        hand.append(card)
        drawn.append(card)
        SignalBus.card_drawn.emit(card)
    hand_changed.emit()
    draw_pile_changed.emit()
    return drawn

func play_card(card: CardInstance) -> void:
    hand.erase(card)
    if card.exhaust:
        exhaust_pile.append(card)
        SignalBus.card_exhausted.emit(card)
    else:
        discard_pile.append(card)
    hand_changed.emit()
    discard_pile_changed.emit()

func discard_hand() -> void:
    var to_discard: Array[CardInstance] = []
    for card: CardInstance in hand:
        if card.retain:
            continue
        if card.ethereal:
            exhaust_pile.append(card)
            SignalBus.card_exhausted.emit(card)
        else:
            to_discard.append(card)
    for card: CardInstance in to_discard:
        hand.erase(card)
        discard_pile.append(card)
    hand_changed.emit()
    discard_pile_changed.emit()

func add_to_draw_pile(card: CardInstance) -> void:
    draw_pile.push_front(card)
    draw_pile_changed.emit()

func add_to_discard(card: CardInstance) -> void:
    discard_pile.append(card)
    discard_pile_changed.emit()

func _shuffle_draw_pile() -> void:
    for i: int in range(draw_pile.size() - 1, 0, -1):
        var j: int = _rng.randi_range(0, i)
        var temp: CardInstance = draw_pile[i]
        draw_pile[i] = draw_pile[j]
        draw_pile[j] = temp

func _shuffle_discard_into_draw() -> void:
    draw_pile.append_array(discard_pile)
    discard_pile.clear()
    _shuffle_draw_pile()
    draw_pile_changed.emit()
    discard_pile_changed.emit()

func get_full_deck() -> Array[CardInstance]:
    var all: Array[CardInstance] = []
    all.append_array(draw_pile)
    all.append_array(hand)
    all.append_array(discard_pile)
    all.append_array(exhaust_pile)
    return all
```

### Battle Manager

```gdscript
extends Node
class_name BattleManager

## Orchestrates turn-based combat. State machine driven.

signal state_changed(new_state: DeckEnums.BattleState)

var _state: DeckEnums.BattleState = DeckEnums.BattleState.START_OF_COMBAT
var _energy: int = 3
var _max_energy: int = 3
var _player_block: int = 0
var _player_hp: int = 80
var _max_player_hp: int = 80

var _enemies: Array[EnemyNode] = []
var _deck_manager: DeckManager
var _status_manager: StatusManager

func start_combat(enemies: Array[EnemyNode], deck_manager: DeckManager, status_manager: StatusManager) -> void:
    _enemies = enemies
    _deck_manager = deck_manager
    _status_manager = status_manager
    _player_block = 0
    _transition(DeckEnums.BattleState.START_OF_COMBAT)

func _transition(new_state: DeckEnums.BattleState) -> void:
    _state = new_state
    state_changed.emit(_state)
    match _state:
        DeckEnums.BattleState.START_OF_COMBAT:
            SignalBus.combat_started.emit()
            _deck_manager.setup_combat(RunState.current_deck)
            for enemy: EnemyNode in _enemies:
                enemy.roll_intent()
            _transition(DeckEnums.BattleState.PLAYER_TURN_START)

        DeckEnums.BattleState.PLAYER_TURN_START:
            _energy = _max_energy
            _player_block = 0
            SignalBus.energy_changed.emit(_energy, _max_energy)
            SignalBus.block_gained.emit(self, 0)
            _status_manager.tick_player_start_of_turn()
            SignalBus.turn_started.emit(true)
            _deck_manager.draw_cards()
            _transition(DeckEnums.BattleState.PLAYER_TURN)

        DeckEnums.BattleState.PLAYER_TURN:
            pass  # awaiting player input

        DeckEnums.BattleState.PLAYER_TURN_END:
            _deck_manager.discard_hand()
            _status_manager.tick_player_end_of_turn()
            SignalBus.turn_ended.emit(true)
            _transition(DeckEnums.BattleState.ENEMY_TURN_START)

        DeckEnums.BattleState.ENEMY_TURN_START:
            SignalBus.turn_started.emit(false)
            _transition(DeckEnums.BattleState.ENEMY_TURN)

        DeckEnums.BattleState.ENEMY_TURN:
            await _execute_enemy_turns()
            _transition(DeckEnums.BattleState.ENEMY_TURN_END)

        DeckEnums.BattleState.ENEMY_TURN_END:
            for enemy: EnemyNode in _enemies:
                if enemy.is_alive():
                    enemy.roll_intent()
            SignalBus.turn_ended.emit(false)
            _transition(DeckEnums.BattleState.PLAYER_TURN_START)

        DeckEnums.BattleState.REWARD:
            pass  # handled by RewardScreen

        DeckEnums.BattleState.GAME_OVER:
            pass  # handled by GameOverScreen

func try_play_card(card: CardInstance, target: EnemyNode) -> bool:
    if _state != DeckEnums.BattleState.PLAYER_TURN:
        return false
    if card.energy_cost > _energy:
        return false
    if card.base_data.unplayable:
        return false
    _energy -= card.energy_cost
    _energy += card.gain_energy
    SignalBus.energy_changed.emit(_energy, _max_energy)

    # Apply card effects
    _resolve_card(card, target)
    _deck_manager.play_card(card)
    SignalBus.card_played.emit(card, target)

    # Draw cards if card says so
    if card.draw_cards > 0:
        _deck_manager.draw_cards(card.draw_cards)

    _check_enemies_dead()
    return true

func end_player_turn() -> void:
    if _state == DeckEnums.BattleState.PLAYER_TURN:
        _transition(DeckEnums.BattleState.PLAYER_TURN_END)

func _resolve_card(card: CardInstance, target: EnemyNode) -> void:
    var strength: int = _status_manager.get_player_status(DeckEnums.StatusType.STRENGTH)
    var dexterity: int = _status_manager.get_player_status(DeckEnums.StatusType.DEXTERITY)

    # Block
    if card.base_block > 0:
        var frail_mult: float = 0.75 if _status_manager.get_player_status(DeckEnums.StatusType.FRAIL) > 0 else 1.0
        var block: int = card.get_calculated_block(dexterity, frail_mult)
        _player_block += block
        SignalBus.block_gained.emit(self, _player_block)

    # Damage
    if card.base_damage > 0:
        var targets: Array[EnemyNode] = []
        if card.base_data.target == DeckEnums.TargetType.ALL_ENEMIES:
            targets = _enemies.filter(func(e: EnemyNode) -> bool: return e.is_alive())
        elif target:
            targets = [target]

        for t: EnemyNode in targets:
            var vuln_mult: float = 1.5 if _status_manager.get_enemy_status(t, DeckEnums.StatusType.VULNERABLE) > 0 else 1.0
            var weak_mod: int = 0
            if _status_manager.get_player_status(DeckEnums.StatusType.WEAK) > 0:
                weak_mod = -int(float(card.base_damage) * 0.25)
            for _h: int in range(card.hits):
                var dmg: int = card.get_calculated_damage(strength + weak_mod, vuln_mult)
                t.take_damage(dmg)
                SignalBus.damage_dealt.emit("player", t, dmg)

    # Apply status to target
    if card.base_data.apply_status != "" and target:
        _status_manager.apply_to_enemy(target, card.base_data.apply_status, card.base_data.status_amount)

    # Apply self-status
    if card.base_data.self_status != "":
        _status_manager.apply_to_player(card.base_data.self_status, card.base_data.self_status_amount)

func take_player_damage(amount: int) -> void:
    var remaining: int = amount
    if _player_block > 0:
        var blocked: int = mini(_player_block, remaining)
        _player_block -= blocked
        remaining -= blocked
    if remaining > 0:
        _player_hp -= remaining
        SignalBus.player_hp_changed.emit(_player_hp, _max_player_hp)
        if _player_hp <= 0:
            _transition(DeckEnums.BattleState.GAME_OVER)

func _execute_enemy_turns() -> void:
    for enemy: EnemyNode in _enemies:
        if not enemy.is_alive():
            continue
        await enemy.execute_action(self, _status_manager)
        await get_tree().create_timer(0.4).timeout

func _check_enemies_dead() -> void:
    var all_dead: bool = true
    for enemy: EnemyNode in _enemies:
        if enemy.is_alive():
            all_dead = false
            break
    if all_dead:
        SignalBus.all_enemies_dead.emit()
        _transition(DeckEnums.BattleState.REWARD)
```

### Status Manager

```gdscript
extends Node
class_name StatusManager

## Manages stackable status effects for player and enemies.

var _player_statuses: Dictionary = {}   # StatusType -> int (amount)
var _enemy_statuses: Dictionary = {}    # EnemyNode -> {StatusType -> int}

func clear_combat() -> void:
    _player_statuses.clear()
    _enemy_statuses.clear()

func apply_to_player(status_name: String, amount: int) -> void:
    var status: DeckEnums.StatusType = DeckEnums.StatusType.get(status_name.to_upper())
    _player_statuses[status] = _player_statuses.get(status, 0) + amount
    SignalBus.status_applied.emit(null, status_name, amount)

func apply_to_enemy(enemy: EnemyNode, status_name: String, amount: int) -> void:
    if not _enemy_statuses.has(enemy):
        _enemy_statuses[enemy] = {}
    var status: DeckEnums.StatusType = DeckEnums.StatusType.get(status_name.to_upper())
    _enemy_statuses[enemy][status] = _enemy_statuses[enemy].get(status, 0) + amount
    SignalBus.status_applied.emit(enemy, status_name, amount)

func get_player_status(status: DeckEnums.StatusType) -> int:
    return _player_statuses.get(status, 0)

func get_enemy_status(enemy: EnemyNode, status: DeckEnums.StatusType) -> int:
    if not _enemy_statuses.has(enemy):
        return 0
    return _enemy_statuses[enemy].get(status, 0)

func tick_player_start_of_turn() -> void:
    # Poison ticks at start of turn
    # (Poison handled on enemies in this genre, but player poison variants exist)
    pass

func tick_player_end_of_turn() -> void:
    _decrement_duration(DeckEnums.StatusType.VULNERABLE)
    _decrement_duration(DeckEnums.StatusType.WEAK)
    _decrement_duration(DeckEnums.StatusType.FRAIL)
    # Metallicize: gain block at end of turn
    var met: int = get_player_status(DeckEnums.StatusType.METALLICIZE)
    if met > 0:
        SignalBus.block_gained.emit(null, met)

func tick_enemy_start_of_turn(enemy: EnemyNode) -> void:
    if not _enemy_statuses.has(enemy):
        return
    # Poison damage
    var poison: int = _enemy_statuses[enemy].get(DeckEnums.StatusType.POISON, 0)
    if poison > 0:
        enemy.take_damage(poison)
        _enemy_statuses[enemy][DeckEnums.StatusType.POISON] = poison - 1
        if _enemy_statuses[enemy][DeckEnums.StatusType.POISON] <= 0:
            _enemy_statuses[enemy].erase(DeckEnums.StatusType.POISON)

func tick_enemy_end_of_turn(enemy: EnemyNode) -> void:
    if not _enemy_statuses.has(enemy):
        return
    _decrement_enemy_duration(enemy, DeckEnums.StatusType.VULNERABLE)
    _decrement_enemy_duration(enemy, DeckEnums.StatusType.WEAK)

func _decrement_duration(status: DeckEnums.StatusType) -> void:
    if _player_statuses.has(status):
        _player_statuses[status] -= 1
        if _player_statuses[status] <= 0:
            _player_statuses.erase(status)
            SignalBus.status_removed.emit(null, DeckEnums.StatusType.keys()[status])

func _decrement_enemy_duration(enemy: EnemyNode, status: DeckEnums.StatusType) -> void:
    if not _enemy_statuses.has(enemy):
        return
    if _enemy_statuses[enemy].has(status):
        _enemy_statuses[enemy][status] -= 1
        if _enemy_statuses[enemy][status] <= 0:
            _enemy_statuses[enemy].erase(status)
            SignalBus.status_removed.emit(enemy, DeckEnums.StatusType.keys()[status])
```

### Enemy Node

```gdscript
extends Control
class_name EnemyNode

## Visual enemy with HP, intent display, status icons, and action execution.

signal died()

@export var enemy_data: EnemyData

var _hp: int = 0
var _max_hp: int = 0
var _block: int = 0
var _action_index: int = 0
var _current_intent: Dictionary = {}

@onready var _sprite: TextureRect = $Sprite
@onready var _hp_bar: ProgressBar = $HPBar
@onready var _hp_label: Label = $HPBar/Label
@onready var _intent_icon: TextureRect = $IntentIcon
@onready var _intent_label: Label = $IntentLabel
@onready var _block_label: Label = $BlockLabel
@onready var _status_container: HBoxContainer = $StatusContainer

func _ready() -> void:
    if enemy_data:
        _max_hp = randi_range(enemy_data.hp_min, enemy_data.hp_max)
        _hp = _max_hp
        _sprite.texture = enemy_data.sprite
        _update_hp_display()

func roll_intent() -> void:
    if enemy_data.action_pattern.is_empty():
        return
    _current_intent = enemy_data.action_pattern[_action_index]
    _action_index = (_action_index + 1) % enemy_data.action_pattern.size()
    _update_intent_display()

func execute_action(battle: BattleManager, status_mgr: StatusManager) -> void:
    status_mgr.tick_enemy_start_of_turn(self)
    if not is_alive():
        return
    var action: Dictionary = _current_intent
    # Damage
    var dmg: int = action.get("damage", 0)
    if dmg > 0:
        var strength: int = status_mgr.get_enemy_status(self, DeckEnums.StatusType.STRENGTH)
        var weak_mod: float = 1.0
        if status_mgr.get_enemy_status(self, DeckEnums.StatusType.WEAK) > 0:
            weak_mod = 0.75
        var hits: int = action.get("hits", 1)
        for _i: int in range(hits):
            var total: int = int(float(dmg + strength) * weak_mod)
            battle.take_player_damage(maxi(0, total))
    # Block
    var blk: int = action.get("block", 0)
    if blk > 0:
        _block += blk
        _block_label.text = str(_block)
    # Status on player
    var status: String = action.get("status", "")
    if status != "":
        status_mgr.apply_to_player(status, action.get("status_amount", 1))
    # Self-buff
    var self_buff: String = action.get("self_buff", "")
    if self_buff != "":
        status_mgr.apply_to_enemy(self, self_buff, action.get("self_buff_amount", 1))

    status_mgr.tick_enemy_end_of_turn(self)

func take_damage(amount: int) -> void:
    var remaining: int = amount
    if _block > 0:
        var blocked: int = mini(_block, remaining)
        _block -= blocked
        remaining -= blocked
        _block_label.text = str(_block) if _block > 0 else ""
    _hp -= remaining
    _hp = maxi(0, _hp)
    _update_hp_display()
    SignalBus.hp_changed.emit(self, _hp, _max_hp)
    if _hp <= 0:
        _die()

func is_alive() -> bool:
    return _hp > 0

func _die() -> void:
    SignalBus.enemy_died.emit(self)
    died.emit()
    # Play death animation, then queue_free
    var tween: Tween = create_tween()
    tween.tween_property(self, "modulate:a", 0.0, 0.3)
    tween.tween_callback(queue_free)

func _update_hp_display() -> void:
    _hp_bar.max_value = _max_hp
    _hp_bar.value = _hp
    _hp_label.text = "%d/%d" % [_hp, _max_hp]

func _update_intent_display() -> void:
    var intent_type: int = _current_intent.get("intent", DeckEnums.IntentType.UNKNOWN)
    var dmg: int = _current_intent.get("damage", 0)
    var hits: int = _current_intent.get("hits", 1)
    if dmg > 0:
        _intent_label.text = "%dx%d" % [dmg, hits] if hits > 1 else str(dmg)
    else:
        _intent_label.text = ""
    # Set intent icon based on type (attack=sword, buff=arrow up, debuff=skull, etc.)
    SignalBus.enemy_intent_changed.emit(self, intent_type)
```

### Relic Manager

```gdscript
extends Node
class_name RelicManager

## Manages passive relics that hook into game events.

var _relics: Array[RelicData] = []
var _relic_counters: Dictionary = {}  # relic_id -> current counter

func add_relic(relic: RelicData) -> void:
    _relics.append(relic)
    if relic.counter_max > 0:
        _relic_counters[relic.relic_id] = 0
    _connect_relic(relic)
    SignalBus.relic_obtained.emit(relic)

func has_relic(relic_id: String) -> bool:
    for r: RelicData in _relics:
        if r.relic_id == relic_id:
            return true
    return false

func get_relics() -> Array[RelicData]:
    return _relics

func _connect_relic(relic: RelicData) -> void:
    match relic.trigger_event:
        "combat_started":
            SignalBus.combat_started.connect(func() -> void: _trigger_relic(relic))
        "turn_started":
            SignalBus.turn_started.connect(func(is_player: bool) -> void:
                if is_player: _trigger_relic(relic))
        "card_played":
            SignalBus.card_played.connect(func(_c: CardInstance, _t: EnemyNode) -> void:
                _trigger_relic(relic))
        "enemy_died":
            SignalBus.enemy_died.connect(func(_e: EnemyNode) -> void:
                _trigger_relic(relic))

func _trigger_relic(relic: RelicData) -> void:
    if relic.counter_max > 0:
        _relic_counters[relic.relic_id] += 1
        if _relic_counters[relic.relic_id] < relic.counter_max:
            return
        _relic_counters[relic.relic_id] = 0

    SignalBus.relic_triggered.emit(relic.relic_id)
    match relic.effect_type:
        "heal":
            # Heal player
            pass
        "draw_card":
            # Draw extra cards
            pass
        "add_strength":
            # Apply strength buff
            pass
        "gain_gold":
            RunState.add_gold(relic.effect_value)
```

### Map Generator

```gdscript
extends Node
class_name MapGenerator

## Generates a branching node map for one act.

const ROWS: int = 15
const MIN_PATHS: int = 3
const MAX_PATHS: int = 4

var _rng: RandomNumberGenerator = RandomNumberGenerator.new()

func generate_map(act: int, seed_val: int = -1) -> Array[Array]:
    if seed_val >= 0:
        _rng.seed = seed_val
    else:
        _rng.randomize()

    var map: Array[Array] = []  # Array of rows, each row is Array[MapNodeData]
    for _r: int in range(ROWS):
        map.append([])

    # Row 0: starting combat nodes
    for _p: int in range(randi_range(MIN_PATHS, MAX_PATHS)):
        map[0].append(_make_node(DeckEnums.MapNodeType.COMBAT, 0))

    # Rows 1-13: mixed nodes
    for r: int in range(1, ROWS - 1):
        var count: int = _rng.randi_range(2, 4)
        for _n: int in range(count):
            var node_type: DeckEnums.MapNodeType = _roll_node_type(r, act)
            map[r].append(_make_node(node_type, r))

    # Row 14: boss
    map[ROWS - 1].append(_make_node(DeckEnums.MapNodeType.BOSS, ROWS - 1))

    # Generate connections (each node connects to 1-2 nodes in next row)
    for r: int in range(ROWS - 1):
        for node: Dictionary in map[r]:
            var next_row: Array = map[r + 1]
            if next_row.is_empty():
                continue
            var target_idx: int = _rng.randi_range(0, next_row.size() - 1)
            node.connections.append(target_idx)
            # Sometimes add second connection
            if _rng.randf() < 0.3 and next_row.size() > 1:
                var alt: int = (target_idx + 1) % next_row.size()
                if alt not in node.connections:
                    node.connections.append(alt)

    _validate_all_reachable(map)
    return map

func _roll_node_type(row: int, _act: int) -> DeckEnums.MapNodeType:
    var roll: float = _rng.randf()
    # Elite at rows 5-12 only
    if row >= 5 and row <= 12 and roll < 0.08:
        return DeckEnums.MapNodeType.ELITE
    # Rest site at rows 4+ only
    if row >= 4 and roll < 0.20:
        return DeckEnums.MapNodeType.REST
    if roll < 0.35:
        return DeckEnums.MapNodeType.EVENT
    if roll < 0.50:
        return DeckEnums.MapNodeType.SHOP
    if roll < 0.55:
        return DeckEnums.MapNodeType.TREASURE
    return DeckEnums.MapNodeType.COMBAT

func _make_node(type: DeckEnums.MapNodeType, row: int) -> Dictionary:
    return {
        "type": type,
        "row": row,
        "connections": [],
        "visited": false
    }

func _validate_all_reachable(map: Array[Array]) -> void:
    # Ensure at least one path from every row-0 node to boss
    for start: Dictionary in map[0]:
        var reachable: bool = _can_reach_boss(map, start, 0)
        if not reachable:
            # Fix: add connection to first node in next row
            if map[1].size() > 0 and 0 not in start.connections:
                start.connections.append(0)

func _can_reach_boss(map: Array[Array], node: Dictionary, row: int) -> bool:
    if row == ROWS - 1:
        return true
    for conn_idx: int in node.connections:
        if conn_idx < map[row + 1].size():
            if _can_reach_boss(map, map[row + 1][conn_idx], row + 1):
                return true
    return false
```

### Run State (Autoload)

```gdscript
extends Node

## Persistent state for the current run.

var current_deck: Array[CardData] = []
var relics: Array[RelicData] = []
var player_hp: int = 80
var max_player_hp: int = 80
var gold: int = 99
var current_act: int = 1
var current_floor: int = 0
var map_data: Array[Array] = []
var potions: Array[Dictionary] = []  # [{potion_id, name, effect}]
const MAX_POTIONS: int = 3

func new_run() -> void:
    current_deck.clear()
    relics.clear()
    player_hp = 80
    max_player_hp = 80
    gold = 99
    current_act = 1
    current_floor = 0
    potions.clear()
    # Load starter deck
    _load_starter_deck()
    SignalBus.run_started.emit()

func _load_starter_deck() -> void:
    # 5 Strikes, 4 Defends, 1 Bash
    for _i: int in range(5):
        current_deck.append(CardDB.get_card("strike"))
    for _i: int in range(4):
        current_deck.append(CardDB.get_card("defend"))
    current_deck.append(CardDB.get_card("bash"))

func add_card(card: CardData) -> void:
    current_deck.append(card)
    SignalBus.card_added_to_deck.emit(card)

func remove_card(card: CardData) -> void:
    current_deck.erase(card)
    SignalBus.card_removed_from_deck.emit(card)

func add_gold(amount: int) -> void:
    gold += amount
    SignalBus.gold_changed.emit(gold)

func spend_gold(amount: int) -> bool:
    if gold < amount:
        return false
    gold -= amount
    SignalBus.gold_changed.emit(gold)
    return true

func heal(amount: int) -> void:
    player_hp = mini(player_hp + amount, max_player_hp)
    SignalBus.player_hp_changed.emit(player_hp, max_player_hp)
```

### Card DB (Autoload)

```gdscript
extends Node

## Loads and provides access to all card definitions.

var _cards: Dictionary = {}  # card_id -> CardData

func _ready() -> void:
    _load_all_cards()

func _load_all_cards() -> void:
    var dir: DirAccess = DirAccess.open("res://config/cards/")
    if not dir:
        return
    dir.list_dir_begin()
    var file_name: String = dir.get_next()
    while file_name != "":
        if file_name.ends_with(".tres"):
            var card: CardData = load("res://config/cards/" + file_name)
            if card:
                _cards[card.card_id] = card
        file_name = dir.get_next()

func get_card(card_id: String) -> CardData:
    return _cards.get(card_id)

func get_random_cards(count: int, rarity: DeckEnums.CardRarity = DeckEnums.CardRarity.COMMON, exclude: Array[String] = []) -> Array[CardData]:
    var pool: Array[CardData] = []
    for card: CardData in _cards.values():
        if card.rarity == rarity and card.card_id not in exclude:
            pool.append(card)
    pool.shuffle()
    return pool.slice(0, mini(count, pool.size()))

func get_cards_by_archetype(tag: String) -> Array[CardData]:
    var result: Array[CardData] = []
    for card: CardData in _cards.values():
        if tag in card.archetype_tags:
            result.append(card)
    return result
```

---

## Scene Tree Structure

```
Main (Node)
+-- (dynamically loaded: MainMenu, RunMap, or BattleScene)

BattleScene (Control)
+-- Background (TextureRect)
+-- EnemyRow (HBoxContainer)
|   +-- EnemyNode instances
+-- HandDisplay (Control)
|   +-- CardNode instances (fan layout, drag-to-play)
+-- PlayerPanel (Control)
|   +-- HPBar (ProgressBar)
|   +-- BlockShield (Label)
|   +-- StatusContainer (HBoxContainer)
+-- EnergyDisplay (HBoxContainer)
|   +-- Energy orb icons
+-- TopBar (HBoxContainer)
|   +-- DeckButton -> opens DeckViewScreen
|   +-- DiscardButton -> opens discard view
|   +-- MapButton -> opens map overlay
|   +-- PotionSlots
+-- EndTurnButton (Button)
+-- RewardScreen (Panel) -> card choice + gold + potion
+-- DeckManager (Node)
+-- BattleManager (Node)
+-- StatusManager (Node)
+-- RelicManager (Node)

RunMap (Control)
+-- ScrollContainer
|   +-- MapContainer (Control) -> procedural node graph
|       +-- MapNode instances (buttons with icons)
|       +-- Connection lines (Line2D)
+-- PlayerMarker
+-- ActLabel
```

---

## Signal Flow

```
Player drags card onto enemy
  -> HandDisplay detects drop target
  -> BattleManager.try_play_card(card, target)
    -> energy -= cost, SignalBus.energy_changed
    -> _resolve_card():
      -> damage calculated (strength, vulnerable, weak)
      -> EnemyNode.take_damage() -> SignalBus.damage_dealt
      -> status applied -> SignalBus.status_applied
    -> DeckManager.play_card() (-> discard or exhaust)
    -> SignalBus.card_played
      -> RelicManager listens, triggers matching relics
    -> _check_enemies_dead()
      -> if all dead: SignalBus.all_enemies_dead -> REWARD state

Player clicks End Turn
  -> BattleManager.end_player_turn()
    -> DeckManager.discard_hand() (ethereal cards exhaust)
    -> StatusManager.tick_player_end_of_turn()
    -> ENEMY_TURN_START
    -> each enemy: EnemyNode.execute_action()
      -> BattleManager.take_player_damage()
      -> StatusManager.tick_enemy_start/end_of_turn()
    -> enemies roll new intents
    -> PLAYER_TURN_START
      -> energy reset, block reset
      -> DeckManager.draw_cards(5)
```

---

## Testing Checklist

- [ ] Draw pile shuffle: when draw empty, discard reshuffled into draw
- [ ] Energy: resets each turn, cannot play cards over budget
- [ ] Card exhaust: exhausted cards never return to draw/discard
- [ ] Ethereal: cards in hand at end of turn exhaust
- [ ] Block: resets at start of player turn, absorbs damage
- [ ] Poison: ticks at start of enemy turn, decrements by 1
- [ ] Vulnerable: 50% more damage taken, decrements each turn
- [ ] Weak: 25% less damage dealt, decrements each turn
- [ ] Relic triggers: fire on correct events, counters work
- [ ] Multi-hit: attacks that hit N times apply damage N separate times (matters for thorns, block)
- [ ] Enemy intent: displayed before enemy acts, matches actual action
- [ ] Map paths: all nodes reachable from start to boss
- [ ] Card rewards: 3 choices after combat, correct rarity distribution
- [ ] Shop: buy/remove cards, buy relics/potions, gold deducted
- [ ] Rest site: heal 30% HP or upgrade a card
- [ ] Run over on HP <= 0, score displayed

---

## Common Mistakes

1. **Not shuffling discard into draw when draw pile empties** -- player runs out of cards
2. **Relics modifying base CardData instead of CardInstance copies** -- changes persist across combats
3. **Status effects not ticking at correct timing** -- poison ticks at start of enemy turn, debuffs decrement at end
4. **Energy accumulating across turns** -- energy must reset each turn start
5. **Map generating unreachable nodes** -- validate all paths lead to boss
6. **Card reward showing duplicate IDs** -- filter already-owned or be intentional about duplicates
7. **Block not resetting at turn start** -- block from previous turn should not carry over (unless relic modifies this)
8. **Innate cards not drawn first** -- innate cards must be in opening hand regardless of shuffle
