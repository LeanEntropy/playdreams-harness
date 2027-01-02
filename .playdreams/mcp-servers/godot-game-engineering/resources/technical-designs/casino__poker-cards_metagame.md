# Poker/Cards - Technical Design (Metagame Systems)

> **Related:** See [casino__poker-cards.md](casino__poker-cards.md) for core gameplay systems, architecture, and scene tree.

## Godot 4.6 / 4.7 Implementation Specification

This document covers the tournament system and UI implementation for poker and card games.

---

## Table of Contents

7. [Tournament System](#7-tournament-system)
8. [UI Implementation](#8-ui-implementation)

---

## 7. Tournament System

### Tournament Manager

```gdscript
# tournament_manager.gd
class_name TournamentManager
extends Node

signal tournament_started
signal level_changed(level: int, blinds: Dictionary)
signal player_eliminated(player: Player, position: int)
signal tournament_ended(winner: Player)

var tournament_id: String
var players: Array[Player] = []
var tables: Array[PokerTable] = []
var blind_structure: BlindStructure
var current_level: int = 0
var level_timer: Timer
var starting_stack: int = 10000
var entry_fee: int = 100

func initialize(structure: BlindStructure, buy_in: int, stack: int) -> void:
    blind_structure = structure
    entry_fee = buy_in
    starting_stack = stack

    level_timer = Timer.new()
    level_timer.timeout.connect(_on_level_timer)
    add_child(level_timer)

func register_player(player: Player) -> bool:
    if ChipManager.spend_chips(player, entry_fee):
        player.chips = starting_stack
        players.append(player)
        return true
    return false

func start() -> void:
    if players.size() < 2:
        return

    tournament_started.emit()
    _create_tables()
    _seat_players()
    _start_level(1)

    for table in tables:
        table.start_hand()

func _create_tables() -> void:
    var table_count = ceili(float(players.size()) / 9)
    for i in range(table_count):
        var config = TableConfig.new()
        config.max_players = 9
        var table = GameManager.create_table(config)
        table.hand_complete.connect(_on_hand_complete.bind(table))
        tables.append(table)

func _seat_players() -> void:
    players.shuffle()
    var table_idx = 0
    var seat = 0

    for player in players:
        tables[table_idx].seat_player(player, seat)
        seat += 1
        if seat >= 9:
            seat = 0
            table_idx += 1

func _start_level(level: int) -> void:
    current_level = level
    var blinds = blind_structure.get_level(level)

    for table in tables:
        table.config.small_blind = blinds["small"]
        table.config.big_blind = blinds["big"]
        table.config.ante = blinds.get("ante", 0)

    level_changed.emit(level, blinds)
    level_timer.start(blind_structure.level_duration)

func _on_level_timer() -> void:
    _start_level(current_level + 1)

func _on_hand_complete(winners: Array, table: PokerTable) -> void:
    _check_eliminations(table)
    _balance_tables()

    if _get_remaining_players().size() == 1:
        _end_tournament()
        return

    table.start_hand()

func _check_eliminations(table: PokerTable) -> void:
    var eliminated = table.players.filter(func(p): return p.chips == 0)
    for player in eliminated:
        table.remove_player(player)
        var position = _get_remaining_players().size() + 1
        player_eliminated.emit(player, position)
        _pay_out(player, position)

func _balance_tables() -> void:
    # Move players between tables to keep balanced
    var total_players = _get_remaining_players().size()
    var target_per_table = ceili(float(total_players) / tables.size())

    # Find overfull and underfull tables
    for table in tables:
        if table.players.size() > target_per_table:
            # Move excess players
            pass

func _get_remaining_players() -> Array[Player]:
    var remaining: Array[Player] = []
    for table in tables:
        remaining.append_array(table.players)
    return remaining

func _pay_out(player: Player, position: int) -> void:
    var payout = _calculate_payout(position)
    ChipManager.add_chips(player, payout)

func _calculate_payout(position: int) -> int:
    var prize_pool = players.size() * entry_fee
    var payout_structure = [0.25, 0.15, 0.10, 0.08, 0.06]  # Top 5

    if position <= payout_structure.size():
        return int(prize_pool * payout_structure[position - 1])
    return 0

func _end_tournament() -> void:
    level_timer.stop()
    var winner = _get_remaining_players()[0]
    tournament_ended.emit(winner)
```

### Blind Structure

```gdscript
# blind_structure.gd
class_name BlindStructure
extends Resource

@export var level_duration: float = 600.0  # 10 minutes
@export var levels: Array[Dictionary] = []

func _init() -> void:
    if levels.is_empty():
        _create_default_structure()

func _create_default_structure() -> void:
    levels = [
        {"small": 25, "big": 50},
        {"small": 50, "big": 100},
        {"small": 75, "big": 150},
        {"small": 100, "big": 200, "ante": 25},
        {"small": 150, "big": 300, "ante": 50},
        {"small": 200, "big": 400, "ante": 50},
        {"small": 300, "big": 600, "ante": 75},
        {"small": 400, "big": 800, "ante": 100},
        {"small": 500, "big": 1000, "ante": 100},
        {"small": 600, "big": 1200, "ante": 200}
    ]

func get_level(level: int) -> Dictionary:
    var idx = clampi(level - 1, 0, levels.size() - 1)
    return levels[idx]
```

---

## 8. UI Implementation

### Table UI

```gdscript
# table_ui.gd
extends Control

@onready var pot_label: Label = $PotDisplay/Amount
@onready var street_label: Label = $StreetDisplay
@onready var timer_bar: ProgressBar = $TimerBar
@onready var action_panel: Control = $ActionPanel

var current_table: PokerTable

func setup(table: PokerTable) -> void:
    current_table = table
    table.pot.pot_updated.connect(_on_pot_updated)
    table.street_changed.connect(_on_street_changed)

func _on_pot_updated(total: int) -> void:
    pot_label.text = _format_chips(total)

func _on_street_changed(street: String) -> void:
    street_label.text = street

func show_actions(valid_actions: Array) -> void:
    action_panel.visible = true
    action_panel.setup_actions(valid_actions)

func hide_actions() -> void:
    action_panel.visible = false

func _format_chips(amount: int) -> String:
    if amount >= 1000000:
        return "%.1fM" % (amount / 1000000.0)
    elif amount >= 1000:
        return "%.1fK" % (amount / 1000.0)
    return str(amount)
```

### Action Panel

```gdscript
# action_panel.gd
extends Control

signal action_selected(action: int, amount: int)

@onready var fold_btn: Button = $FoldButton
@onready var check_btn: Button = $CheckButton
@onready var call_btn: Button = $CallButton
@onready var raise_btn: Button = $RaiseButton
@onready var raise_slider: HSlider = $RaiseSlider
@onready var raise_amount: Label = $RaiseAmount
@onready var all_in_btn: Button = $AllInButton

var min_raise: int = 0
var max_raise: int = 0

func _ready() -> void:
    fold_btn.pressed.connect(func(): action_selected.emit(BettingRound.Action.FOLD, 0))
    check_btn.pressed.connect(func(): action_selected.emit(BettingRound.Action.CHECK, 0))
    call_btn.pressed.connect(_on_call)
    raise_btn.pressed.connect(_on_raise)
    all_in_btn.pressed.connect(_on_all_in)
    raise_slider.value_changed.connect(_on_slider_changed)

func setup_actions(actions: Array) -> void:
    # Reset all buttons
    fold_btn.visible = false
    check_btn.visible = false
    call_btn.visible = false
    raise_btn.visible = false
    raise_slider.visible = false
    all_in_btn.visible = false

    for action_data in actions:
        match action_data["action"]:
            BettingRound.Action.FOLD:
                fold_btn.visible = true
            BettingRound.Action.CHECK:
                check_btn.visible = true
            BettingRound.Action.CALL:
                call_btn.visible = true
                call_btn.text = "Call %d" % action_data["amount"]
            BettingRound.Action.RAISE:
                raise_btn.visible = true
                raise_slider.visible = true
                min_raise = action_data["min"]
                max_raise = action_data["max"]
                raise_slider.min_value = min_raise
                raise_slider.max_value = max_raise
                raise_slider.value = min_raise
            BettingRound.Action.ALL_IN:
                all_in_btn.visible = true
                all_in_btn.text = "All-In %d" % action_data["amount"]

func _on_call() -> void:
    action_selected.emit(BettingRound.Action.CALL, 0)

func _on_raise() -> void:
    action_selected.emit(BettingRound.Action.RAISE, int(raise_slider.value))

func _on_all_in() -> void:
    action_selected.emit(BettingRound.Action.ALL_IN, 0)

func _on_slider_changed(value: float) -> void:
    raise_amount.text = str(int(value))
```

---

*This technical design covers the metagame systems for poker games. See [casino__poker-cards.md](casino__poker-cards.md) for core gameplay, card systems, hand evaluation, betting, and game flow.*
