# Slots Technical Design Document

> **Related:** See [casino__slots_metagame.md](casino__slots_metagame.md) for UI, progression, economy, and metagame systems.

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing slot machine games in Godot 4.6 / 4.7 using GDScript.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Core Systems](#2-core-systems)
3. [Reel System](#3-reel-system)
4. [Symbol System](#4-symbol-system)
5. [Win Calculation](#5-win-calculation)
6. [Bonus Features](#6-bonus-features)
7. [Progressive Jackpot](#7-progressive-jackpot)

---

## 1. Architecture Overview

### Project Structure

```
res://
├── scenes/
│   ├── main_menu.tscn
│   ├── slot_machine.tscn
│   └── components/
│       ├── reel.tscn
│       ├── symbol.tscn
│       ├── payline.tscn
│       └── win_display.tscn
├── scripts/
│   ├── autoload/
│   │   ├── game_manager.gd
│   │   ├── balance_manager.gd
│   │   └── rng_manager.gd
│   ├── slots/
│   │   ├── slot_machine.gd
│   │   ├── reel.gd
│   │   ├── symbol.gd
│   │   ├── paytable.gd
│   │   └── payline_manager.gd
│   ├── bonus/
│   │   ├── free_spins.gd
│   │   ├── pick_bonus.gd
│   │   └── gamble.gd
│   └── ui/
│       ├── slot_ui.gd
│       └── win_presenter.gd
├── resources/
│   ├── symbols/
│   ├── reels/
│   └── themes/
└── data/
    ├── paytables.json
    └── reel_strips.json
```

### Scene Tree

```
SlotMachine
├── Background
├── ReelFrame
│   └── ReelContainer
│       ├── Reel1-5
│       └── ReelMask
├── PaylineOverlay
├── WinDisplay
├── BonusContainer
└── UI
    ├── TopBar
    ├── BetControls
    └── SpinButton
```

### Autoload Singletons

```gdscript
# project.godot autoloads
GameManager = "*res://scripts/autoload/game_manager.gd"
BalanceManager = "*res://scripts/autoload/balance_manager.gd"
RNGManager = "*res://scripts/autoload/rng_manager.gd"
```

---

## 2. Core Systems

### Game Manager

```gdscript
# game_manager.gd
extends Node

signal spin_started
signal spin_complete(result: SpinResult)
signal bonus_triggered(bonus_type: String)
signal jackpot_won(tier: String, amount: int)

enum GameState { IDLE, SPINNING, BONUS, GAMBLE }

var current_state: GameState = GameState.IDLE
var current_bet: int = 100
var lines_played: int = 25
var total_bet: int = 2500
var auto_spin_remaining: int = 0

func calculate_total_bet() -> void:
    total_bet = current_bet * lines_played

func can_spin() -> bool:
    return current_state == GameState.IDLE and BalanceManager.balance >= total_bet

func set_bet(amount: int) -> void:
    current_bet = clampi(amount, 1, 1000)
    calculate_total_bet()

func set_lines(count: int) -> void:
    lines_played = clampi(count, 1, 25)
    calculate_total_bet()
```

### RNG Manager

```gdscript
# rng_manager.gd
extends Node

var rng: RandomNumberGenerator

func _ready() -> void:
    rng = RandomNumberGenerator.new()
    rng.randomize()

func get_random_stop(reel_length: int) -> int:
    return rng.randi_range(0, reel_length - 1)

func get_random_float() -> float:
    return rng.randf()

func get_weighted_result(weights: Array[float]) -> int:
    var total = 0.0
    for w in weights:
        total += w

    var roll = rng.randf() * total
    var cumulative = 0.0

    for i in range(weights.size()):
        cumulative += weights[i]
        if roll <= cumulative:
            return i

    return weights.size() - 1
```

---

## 3. Reel System

### Slot Machine Controller

```gdscript
# slot_machine.gd
class_name SlotMachine
extends Control

signal reels_stopped(result: Array)
signal win_calculated(total_win: int, win_lines: Array)

const REEL_COUNT: int = 5
const ROWS_VISIBLE: int = 3

var reels: Array[Reel] = []
var reel_strips: Array[ReelStrip] = []
var paytable: Paytable
var payline_manager: PaylineManager
var is_spinning: bool = false
var final_positions: Array[int] = []

@onready var reel_container: Control = $ReelContainer
@onready var win_display: WinDisplay = $WinDisplay

func _ready() -> void:
    _load_configuration()
    _create_reels()
    paytable = Paytable.new()
    payline_manager = PaylineManager.new()

func _load_configuration() -> void:
    var file = FileAccess.open("res://data/reel_strips.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        if json.parse(file.get_as_text()) == OK:
            for strip_data in json.data["reels"]:
                var strip = ReelStrip.new()
                strip.from_array(strip_data)
                reel_strips.append(strip)

func _create_reels() -> void:
    for i in range(REEL_COUNT):
        var reel = preload("res://scenes/components/reel.tscn").instantiate()
        reel.reel_index = i
        reel.reel_strip = reel_strips[i]
        reel.stopped.connect(_on_reel_stopped.bind(i))
        reel_container.add_child(reel)
        reels.append(reel)

func spin() -> void:
    if is_spinning:
        return

    if not BalanceManager.place_bet(GameManager.total_bet):
        return

    is_spinning = true
    GameManager.spin_started.emit()

    # Generate results
    final_positions = _generate_spin_result()

    # Start spinning animation
    for i in range(REEL_COUNT):
        var delay = i * 0.15
        await get_tree().create_timer(delay).timeout
        reels[i].start_spin(final_positions[i])

func _generate_spin_result() -> Array[int]:
    var positions: Array[int] = []
    for i in range(REEL_COUNT):
        var stop = RNGManager.get_random_stop(reel_strips[i].length())
        positions.append(stop)
    return positions

func _on_reel_stopped(reel_index: int) -> void:
    # Check if all reels stopped
    var all_stopped = true
    for reel in reels:
        if reel.is_spinning:
            all_stopped = false
            break

    if all_stopped:
        _evaluate_spin()

func _evaluate_spin() -> void:
    var grid = _get_symbol_grid()
    var result = _calculate_wins(grid)

    reels_stopped.emit(final_positions)

    if result.total_win > 0:
        BalanceManager.add_win(result.total_win)
        _show_wins(result)

    # Check for bonus triggers
    _check_bonus_trigger(grid)

    is_spinning = false
    GameManager.spin_complete.emit(result)

func _get_symbol_grid() -> Array:
    var grid: Array = []
    for reel in reels:
        grid.append(reel.get_visible_symbols())
    return grid

func _calculate_wins(grid: Array) -> SpinResult:
    var result = SpinResult.new()

    # Check each payline
    for line_idx in range(GameManager.lines_played):
        var payline = payline_manager.get_payline(line_idx)
        var line_symbols = _get_symbols_on_line(grid, payline)
        var win = paytable.evaluate_line(line_symbols)

        if win > 0:
            var line_win = LineWin.new()
            line_win.line_index = line_idx
            line_win.symbols = line_symbols
            line_win.payout = win * GameManager.current_bet
            result.line_wins.append(line_win)
            result.total_win += line_win.payout

    # Check scatter wins
    var scatter_win = _check_scatter_wins(grid)
    if scatter_win > 0:
        result.total_win += scatter_win
        result.scatter_win = scatter_win

    return result

func _get_symbols_on_line(grid: Array, payline: Array[int]) -> Array[int]:
    var symbols: Array[int] = []
    for i in range(REEL_COUNT):
        var row = payline[i]
        symbols.append(grid[i][row])
    return symbols

func _check_scatter_wins(grid: Array) -> int:
    var scatter_count = 0
    for reel in grid:
        for symbol in reel:
            if symbol == Symbol.SCATTER:
                scatter_count += 1

    return paytable.get_scatter_payout(scatter_count) * GameManager.total_bet

func _check_bonus_trigger(grid: Array) -> void:
    var scatter_count = 0
    for reel in grid:
        for symbol in reel:
            if symbol == Symbol.SCATTER:
                scatter_count += 1

    if scatter_count >= 3:
        GameManager.bonus_triggered.emit("free_spins")

func _show_wins(result: SpinResult) -> void:
    win_display.show_win(result)
    await win_display.animation_complete
    payline_manager.highlight_wins(result.line_wins)
```

### Reel Component

```gdscript
# reel.gd
class_name Reel
extends Control

signal stopped

var reel_index: int = 0
var reel_strip: ReelStrip
var current_position: int = 0
var target_position: int = 0
var is_spinning: bool = false

var symbols: Array[Symbol] = []
var spin_speed: float = 0.0
var spin_duration: float = 2.0
var symbol_height: float = 100.0

const VISIBLE_SYMBOLS: int = 3
const BUFFER_SYMBOLS: int = 2
const MAX_SPIN_SPEED: float = 3000.0

@onready var symbol_container: Control = $SymbolContainer

func _ready() -> void:
    _create_symbols()

func _create_symbols() -> void:
    for i in range(VISIBLE_SYMBOLS + BUFFER_SYMBOLS * 2):
        var symbol = preload("res://scenes/components/symbol.tscn").instantiate()
        symbol_container.add_child(symbol)
        symbol.position.y = (i - BUFFER_SYMBOLS) * symbol_height
        symbols.append(symbol)

    _update_symbols_from_strip()

func _update_symbols_from_strip() -> void:
    for i in range(symbols.size()):
        var strip_pos = (current_position + i - BUFFER_SYMBOLS) % reel_strip.length()
        if strip_pos < 0:
            strip_pos += reel_strip.length()
        symbols[i].set_type(reel_strip.get_symbol(strip_pos))

func start_spin(final_position: int) -> void:
    target_position = final_position
    is_spinning = true
    spin_speed = 0.0

    # Calculate spin duration based on reel index
    var total_duration = spin_duration + reel_index * 0.3
    _animate_spin(total_duration)

func _animate_spin(duration: float) -> void:
    # Acceleration phase
    var accel_tween = create_tween()
    accel_tween.tween_property(self, "spin_speed", MAX_SPIN_SPEED, 0.3)
    await accel_tween.finished

    # Sustained spin
    await get_tree().create_timer(duration - 0.6).timeout

    # Deceleration and stop
    await _stop_at_position()

func _stop_at_position() -> void:
    # Slow down
    var decel_tween = create_tween()
    decel_tween.tween_property(self, "spin_speed", 500.0, 0.2)
    await decel_tween.finished

    # Snap to position
    current_position = target_position
    _update_symbols_from_strip()

    # Bounce effect
    var bounce_tween = create_tween()
    bounce_tween.tween_property(symbol_container, "position:y", 10, 0.1)
    bounce_tween.tween_property(symbol_container, "position:y", 0, 0.1)
    await bounce_tween.finished

    spin_speed = 0.0
    is_spinning = false
    stopped.emit()

func _process(delta: float) -> void:
    if not is_spinning or spin_speed == 0:
        return

    # Move symbols
    for symbol in symbols:
        symbol.position.y += spin_speed * delta

        # Wrap around
        if symbol.position.y > (VISIBLE_SYMBOLS + BUFFER_SYMBOLS) * symbol_height:
            symbol.position.y -= (VISIBLE_SYMBOLS + BUFFER_SYMBOLS * 2) * symbol_height
            # Update symbol type
            var new_idx = randi() % reel_strip.length()
            symbol.set_type(reel_strip.get_symbol(new_idx))

func get_visible_symbols() -> Array[int]:
    var visible: Array[int] = []
    for i in range(BUFFER_SYMBOLS, BUFFER_SYMBOLS + VISIBLE_SYMBOLS):
        var strip_pos = (current_position + i - BUFFER_SYMBOLS) % reel_strip.length()
        visible.append(reel_strip.get_symbol(strip_pos))
    return visible
```

### Reel Strip

```gdscript
# reel_strip.gd
class_name ReelStrip
extends RefCounted

var symbols: Array[int] = []

func from_array(data: Array) -> void:
    symbols.clear()
    for symbol_id in data:
        symbols.append(symbol_id)

func length() -> int:
    return symbols.size()

func get_symbol(position: int) -> int:
    return symbols[position % symbols.size()]

func get_range(start: int, count: int) -> Array[int]:
    var result: Array[int] = []
    for i in range(count):
        result.append(get_symbol(start + i))
    return result
```

---

## 4. Symbol System

### Symbol Component

```gdscript
# symbol.gd
class_name Symbol
extends Control

signal clicked

enum Type {
    LOW_1 = 0,   # 10
    LOW_2 = 1,   # J
    LOW_3 = 2,   # Q
    LOW_4 = 3,   # K
    LOW_5 = 4,   # A
    MED_1 = 5,   # Theme symbol 1
    MED_2 = 6,   # Theme symbol 2
    HIGH_1 = 7,  # Theme symbol 3
    HIGH_2 = 8,  # Theme symbol 4
    PREMIUM = 9, # Best paying
    WILD = 10,
    SCATTER = 11,
    BONUS = 12
}

const SCATTER: int = 11
const WILD: int = 10

var symbol_type: Type = Type.LOW_1
var is_highlighted: bool = false

@onready var sprite: Sprite2D = $Sprite2D
@onready var highlight_effect: Sprite2D = $HighlightEffect
@onready var animation_player: AnimationPlayer = $AnimationPlayer

func set_type(type: int) -> void:
    symbol_type = type as Type
    _update_texture()

func _update_texture() -> void:
    var texture_path = "res://assets/symbols/symbol_%d.png" % symbol_type
    if ResourceLoader.exists(texture_path):
        sprite.texture = load(texture_path)

func highlight(enable: bool) -> void:
    is_highlighted = enable
    highlight_effect.visible = enable
    if enable:
        animation_player.play("highlight")

func play_win_animation() -> void:
    animation_player.play("win")

func is_wild() -> bool:
    return symbol_type == Type.WILD

func is_scatter() -> bool:
    return symbol_type == Type.SCATTER

func matches(other: Symbol) -> bool:
    if symbol_type == Type.WILD or other.symbol_type == Type.WILD:
        return true
    return symbol_type == other.symbol_type
```

---

## 5. Win Calculation

### Paytable

```gdscript
# paytable.gd
class_name Paytable
extends RefCounted

# Payouts indexed by [symbol_type][match_count - 3]
var symbol_payouts: Dictionary = {
    Symbol.Type.LOW_1: [5, 10, 25],
    Symbol.Type.LOW_2: [5, 15, 30],
    Symbol.Type.LOW_3: [5, 15, 40],
    Symbol.Type.LOW_4: [10, 25, 50],
    Symbol.Type.LOW_5: [10, 30, 75],
    Symbol.Type.MED_1: [15, 40, 100],
    Symbol.Type.MED_2: [20, 60, 150],
    Symbol.Type.HIGH_1: [25, 100, 250],
    Symbol.Type.HIGH_2: [50, 200, 500],
    Symbol.Type.PREMIUM: [100, 500, 2000],
    Symbol.Type.WILD: [200, 1000, 5000]
}

var scatter_payouts: Dictionary = {
    3: 2,    # 2x total bet
    4: 10,   # 10x total bet
    5: 50    # 50x total bet
}

func evaluate_line(symbols: Array[int]) -> int:
    var first_symbol = _get_first_non_wild(symbols)
    if first_symbol == -1:
        # All wilds
        first_symbol = Symbol.Type.WILD

    var match_count = 0
    for symbol in symbols:
        if symbol == first_symbol or symbol == Symbol.Type.WILD:
            match_count += 1
        else:
            break

    if match_count < 3:
        return 0

    var payout_index = mini(match_count - 3, 2)
    return symbol_payouts.get(first_symbol, [0, 0, 0])[payout_index]

func _get_first_non_wild(symbols: Array[int]) -> int:
    for symbol in symbols:
        if symbol != Symbol.Type.WILD:
            return symbol
    return -1

func get_scatter_payout(count: int) -> int:
    return scatter_payouts.get(count, 0)

func get_payout_info(symbol: int, count: int) -> int:
    if count < 3:
        return 0
    return symbol_payouts.get(symbol, [0, 0, 0])[mini(count - 3, 2)]
```

### Payline Manager

```gdscript
# payline_manager.gd
class_name PaylineManager
extends RefCounted

# 25 paylines for 5x3 slot
var paylines: Array = [
    [1, 1, 1, 1, 1],  # Center line
    [0, 0, 0, 0, 0],  # Top line
    [2, 2, 2, 2, 2],  # Bottom line
    [0, 1, 2, 1, 0],  # V shape
    [2, 1, 0, 1, 2],  # Inverted V
    [0, 0, 1, 2, 2],  # Top to bottom diagonal
    [2, 2, 1, 0, 0],  # Bottom to top diagonal
    [1, 0, 0, 0, 1],  # U shape top
    [1, 2, 2, 2, 1],  # U shape bottom
    [0, 1, 1, 1, 0],  # Slight V
    [2, 1, 1, 1, 2],  # Slight inverted V
    [1, 0, 1, 2, 1],  # Zigzag up
    [1, 2, 1, 0, 1],  # Zigzag down
    [0, 1, 0, 1, 0],  # Wave top
    [2, 1, 2, 1, 2],  # Wave bottom
    [1, 1, 0, 1, 1],  # Peak up
    [1, 1, 2, 1, 1],  # Peak down
    [0, 2, 0, 2, 0],  # Extreme wave top
    [2, 0, 2, 0, 2],  # Extreme wave bottom
    [0, 0, 1, 0, 0],  # Dip
    [2, 2, 1, 2, 2],  # Bump
    [0, 2, 2, 2, 0],  # Wide V
    [2, 0, 0, 0, 2],  # Wide inverted V
    [1, 0, 2, 0, 1],  # Diamond
    [0, 1, 2, 1, 0]   # Alternate V
]

func get_payline(index: int) -> Array[int]:
    if index >= 0 and index < paylines.size():
        var line: Array[int] = []
        for pos in paylines[index]:
            line.append(pos)
        return line
    return []

func get_payline_count() -> int:
    return paylines.size()

func highlight_wins(wins: Array[LineWin]) -> void:
    for win in wins:
        _highlight_payline(win.line_index)
        await get_tree().create_timer(0.5).timeout

func _highlight_payline(index: int) -> void:
    # Visual highlight of payline
    pass
```

### Spin Result

```gdscript
# spin_result.gd
class_name SpinResult
extends RefCounted

var total_win: int = 0
var line_wins: Array[LineWin] = []
var scatter_win: int = 0
var bonus_triggered: String = ""
var final_positions: Array[int] = []

func has_wins() -> bool:
    return total_win > 0

func get_win_tier() -> String:
    var bet = GameManager.total_bet
    var multiplier = float(total_win) / float(bet)

    if multiplier >= 100:
        return "MEGA_WIN"
    elif multiplier >= 25:
        return "BIG_WIN"
    elif multiplier >= 10:
        return "GREAT_WIN"
    elif multiplier > 0:
        return "WIN"
    return "NO_WIN"

class LineWin:
    var line_index: int
    var symbols: Array[int]
    var match_count: int
    var payout: int
```

---

## 6. Bonus Features

### Free Spins Controller

```gdscript
# free_spins.gd
class_name FreeSpinsBonus
extends Control

signal bonus_started(spins: int)
signal spin_complete(win: int, remaining: int)
signal bonus_complete(total_win: int)

var total_spins: int = 0
var remaining_spins: int = 0
var total_win: int = 0
var multiplier: int = 3

var slot_machine: SlotMachine

func _ready() -> void:
    slot_machine = get_parent().get_node("SlotMachine")

func start_bonus(spins: int, mult: int = 3) -> void:
    total_spins = spins
    remaining_spins = spins
    total_win = 0
    multiplier = mult

    GameManager.current_state = GameManager.GameState.BONUS
    bonus_started.emit(spins)

    _run_free_spins()

func _run_free_spins() -> void:
    while remaining_spins > 0:
        await _run_single_spin()

    bonus_complete.emit(total_win)
    GameManager.current_state = GameManager.GameState.IDLE

func _run_single_spin() -> void:
    remaining_spins -= 1

    # Spin without deducting balance
    slot_machine.spin_free()
    await slot_machine.reels_stopped

    var result = slot_machine.last_result
    var win = result.total_win * multiplier

    if win > 0:
        total_win += win
        BalanceManager.add_win(win)

    # Check for retrigger
    if result.bonus_triggered == "free_spins":
        remaining_spins += _get_retrigger_spins()

    spin_complete.emit(win, remaining_spins)
    await get_tree().create_timer(1.0).timeout

func _get_retrigger_spins() -> int:
    return 10  # Standard retrigger amount
```

### Pick Bonus

```gdscript
# pick_bonus.gd
class_name PickBonus
extends Control

signal bonus_started
signal item_picked(value: int, remaining: int)
signal bonus_complete(total_win: int)

var items: Array[PickItem] = []
var picks_remaining: int = 3
var total_win: int = 0

@onready var items_container: Control = $ItemsContainer

func start_bonus() -> void:
    total_win = 0
    picks_remaining = 3
    _generate_items()

    GameManager.current_state = GameManager.GameState.BONUS
    bonus_started.emit()
    visible = true

func _generate_items() -> void:
    items.clear()

    # Generate prize values
    var values = [100, 200, 300, 500, 750, 1000, 1500, 2000, -1]  # -1 = end bonus
    values.shuffle()

    for i in range(9):
        var item = PickItem.new()
        item.value = values[i]
        item.picked.connect(_on_item_picked.bind(item))
        items_container.add_child(item)
        items.append(item)

func _on_item_picked(item: PickItem) -> void:
    item.reveal()

    if item.value == -1:
        # Bomb - end bonus
        _end_bonus()
    else:
        total_win += item.value * GameManager.current_bet
        picks_remaining -= 1

        item_picked.emit(item.value, picks_remaining)

        if picks_remaining <= 0:
            _end_bonus()

func _end_bonus() -> void:
    # Reveal all remaining items
    for item in items:
        if not item.is_revealed:
            item.reveal()

    await get_tree().create_timer(2.0).timeout

    BalanceManager.add_win(total_win)
    bonus_complete.emit(total_win)

    visible = false
    GameManager.current_state = GameManager.GameState.IDLE

class PickItem:
    signal picked
    var value: int = 0
    var is_revealed: bool = false

    func reveal() -> void:
        is_revealed = true
        # Show value animation
```

### Gamble Feature

```gdscript
# gamble.gd
class_name GambleFeature
extends Control

signal gamble_started(win_amount: int)
signal gamble_result(won: bool, new_amount: int)
signal gamble_ended

var current_win: int = 0
var gamble_count: int = 0
const MAX_GAMBLES: int = 5

@onready var card_display: Control = $CardDisplay
@onready var red_button: Button = $RedButton
@onready var black_button: Button = $BlackButton
@onready var collect_button: Button = $CollectButton

func _ready() -> void:
    red_button.pressed.connect(func(): _gamble("red"))
    black_button.pressed.connect(func(): _gamble("black"))
    collect_button.pressed.connect(_collect)

func start_gamble(win_amount: int) -> void:
    current_win = win_amount
    gamble_count = 0

    GameManager.current_state = GameManager.GameState.GAMBLE
    gamble_started.emit(win_amount)
    visible = true

func _gamble(choice: String) -> void:
    var result = _draw_card()
    var won = false

    if choice == "red":
        won = result in ["hearts", "diamonds"]
    else:
        won = result in ["clubs", "spades"]

    if won:
        current_win *= 2
        gamble_count += 1
        gamble_result.emit(true, current_win)

        if gamble_count >= MAX_GAMBLES:
            _collect()
    else:
        current_win = 0
        gamble_result.emit(false, 0)
        _end_gamble()

func _draw_card() -> String:
    var suits = ["hearts", "diamonds", "clubs", "spades"]
    return suits[randi() % 4]

func _collect() -> void:
    BalanceManager.add_win(current_win)
    _end_gamble()

func _end_gamble() -> void:
    visible = false
    gamble_ended.emit()
    GameManager.current_state = GameManager.GameState.IDLE
```

---

## 7. Progressive Jackpot

### Jackpot Manager

```gdscript
# jackpot_manager.gd
class_name JackpotManager
extends Node

signal jackpot_updated(tier: String, amount: int)
signal jackpot_won(tier: String, amount: int)

enum Tier { MINI, MINOR, MAJOR, GRAND }

var jackpots: Dictionary = {
    Tier.MINI: 100,
    Tier.MINOR: 1000,
    Tier.MAJOR: 10000,
    Tier.GRAND: 100000
}

var seeds: Dictionary = {
    Tier.MINI: 100,
    Tier.MINOR: 1000,
    Tier.MAJOR: 10000,
    Tier.GRAND: 100000
}

var contribution_rates: Dictionary = {
    Tier.MINI: 0.005,    # 0.5%
    Tier.MINOR: 0.003,   # 0.3%
    Tier.MAJOR: 0.001,   # 0.1%
    Tier.GRAND: 0.0005   # 0.05%
}

func contribute(bet_amount: int) -> void:
    for tier in Tier.values():
        var contribution = int(bet_amount * contribution_rates[tier])
        jackpots[tier] += contribution
        jackpot_updated.emit(_tier_name(tier), jackpots[tier])

func check_jackpot_trigger() -> Tier:
    # Random jackpot trigger based on weights
    var roll = RNGManager.get_random_float()

    if roll < 0.00001:  # 1 in 100,000
        return Tier.GRAND
    elif roll < 0.0001:  # 1 in 10,000
        return Tier.MAJOR
    elif roll < 0.001:   # 1 in 1,000
        return Tier.MINOR
    elif roll < 0.01:    # 1 in 100
        return Tier.MINI

    return -1

func award_jackpot(tier: Tier) -> int:
    var amount = jackpots[tier]
    jackpots[tier] = seeds[tier]

    jackpot_won.emit(_tier_name(tier), amount)
    BalanceManager.add_win(amount)

    return amount

func get_jackpot_amount(tier: Tier) -> int:
    return jackpots[tier]

func _tier_name(tier: Tier) -> String:
    match tier:
        Tier.MINI: return "Mini"
        Tier.MINOR: return "Minor"
        Tier.MAJOR: return "Major"
        Tier.GRAND: return "Grand"
    return ""
```

---

## Performance Guidelines

### Optimization Targets

| System | Target |
|--------|--------|
| Reel animation | 60 FPS |
| Symbol update | < 1ms |
| Win calculation | < 5ms |
| UI updates | < 16ms |

### Memory Management

```gdscript
# Symbol pooling for reels
class_name SymbolPool
extends Node

var pool: Dictionary = {}  # type -> Array[Symbol]

func get_symbol(type: int) -> Symbol:
    if not pool.has(type):
        pool[type] = []

    if pool[type].is_empty():
        return _create_symbol(type)

    return pool[type].pop_back()

func return_symbol(symbol: Symbol) -> void:
    var type = symbol.symbol_type
    if not pool.has(type):
        pool[type] = []
    symbol.visible = false
    pool[type].append(symbol)

func _create_symbol(type: int) -> Symbol:
    var symbol = preload("res://scenes/components/symbol.tscn").instantiate()
    symbol.set_type(type)
    return symbol
```

---

*This technical design provides a complete foundation for implementing slot machine games in Godot 4.6 / 4.7. Expand with additional bonus features, themes, and progressive mechanics based on your specific requirements.*
