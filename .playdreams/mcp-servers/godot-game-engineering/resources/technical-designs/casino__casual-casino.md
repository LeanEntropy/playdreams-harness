# Casual Casino - Technical Design (Gameplay Systems)

> **Related:** See [casino__casual-casino_metagame.md](casino__casual-casino_metagame.md) for UI, progression, economy, social, events, and meta-progression systems.

## Godot 4.6 / 4.7 Implementation Specification

This document provides technical specifications for the core gameplay systems of a casual casino game in Godot 4.6 / 4.7 using GDScript.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Core Systems](#2-core-systems)
3. [Slot Machine System](#3-slot-machine-system)

---

## 1. Architecture Overview

### Project Structure

```
res://
+-- scenes/
|   +-- main_menu.tscn
|   +-- slot_machine.tscn
|   +-- village.tscn
|   +-- friends.tscn
|   +-- components/
|       +-- reel.tscn
|       +-- symbol.tscn
|       +-- building.tscn
|       +-- card.tscn
+-- scripts/
|   +-- autoload/
|   |   +-- game_manager.gd
|   |   +-- economy_manager.gd
|   |   +-- save_manager.gd
|   |   +-- social_manager.gd
|   +-- slots/
|   |   +-- slot_machine.gd
|   |   +-- reel.gd
|   |   +-- symbol.gd
|   |   +-- paytable.gd
|   +-- village/
|   |   +-- village_manager.gd
|   |   +-- building.gd
|   |   +-- collection.gd
|   +-- ui/
|       +-- slot_ui.gd
|       +-- village_ui.gd
+-- resources/
|   +-- symbols/
|   +-- buildings/
|   +-- themes/
+-- data/
    +-- paytables.json
    +-- villages.json
    +-- events.json
```

### Scene Tree

```
Main
+-- SlotMachine
|   +-- ReelContainer
|   |   +-- Reel1-5
|   |   +-- PaylineOverlay
|   +-- WinDisplay
|   +-- Controls
+-- VillageView
|   +-- Background
|   +-- Buildings
|   +-- Decorations
+-- SocialPanel
+-- UI
    +-- TopBar
    +-- BottomNav
    +-- Popups
```

### Autoload Singletons

```gdscript
# project.godot autoloads
GameManager = "*res://scripts/autoload/game_manager.gd"
EconomyManager = "*res://scripts/autoload/economy_manager.gd"
SaveManager = "*res://scripts/autoload/save_manager.gd"
SocialManager = "*res://scripts/autoload/social_manager.gd"
```

---

## 2. Core Systems

### Game Manager

```gdscript
# game_manager.gd
extends Node

signal state_changed(new_state: GameState)
signal level_up(new_level: int)
signal daily_bonus_ready

enum GameState { LOADING, MENU, SLOTS, VILLAGE, FRIENDS, EVENT }

var current_state: GameState = GameState.LOADING
var player_level: int = 1
var player_xp: int = 0
var xp_per_level: Array[int] = [0, 100, 250, 500, 1000, 2000, 4000, 8000]

var last_login_date: String = ""
var consecutive_days: int = 0
var daily_bonus_collected: bool = false

func _ready() -> void:
    SaveManager.load_game()
    _check_daily_bonus()

func change_state(new_state: GameState) -> void:
    current_state = new_state
    state_changed.emit(new_state)

func add_xp(amount: int) -> void:
    player_xp += amount
    _check_level_up()
    SaveManager.save_game()

func _check_level_up() -> void:
    while player_level < xp_per_level.size() - 1:
        if player_xp >= xp_per_level[player_level + 1]:
            player_level += 1
            level_up.emit(player_level)
            _grant_level_rewards()
        else:
            break

func _grant_level_rewards() -> void:
    var coins = player_level * 10000
    var spins = player_level * 5
    EconomyManager.add_coins(coins)
    EconomyManager.add_spins(spins)

func _check_daily_bonus() -> void:
    var today = Time.get_date_string_from_system()
    if today != last_login_date:
        daily_bonus_collected = false
        if _is_consecutive_day():
            consecutive_days += 1
        else:
            consecutive_days = 1
        last_login_date = today
        daily_bonus_ready.emit()

func _is_consecutive_day() -> bool:
    if last_login_date.is_empty():
        return false
    var last = Time.get_unix_time_from_datetime_string(last_login_date + "T00:00:00")
    var today = Time.get_unix_time_from_datetime_string(
        Time.get_date_string_from_system() + "T00:00:00"
    )
    return (today - last) <= 86400 * 2  # Within 2 days

func collect_daily_bonus() -> Dictionary:
    if daily_bonus_collected:
        return {}

    daily_bonus_collected = true
    var bonus = _calculate_daily_bonus()
    EconomyManager.add_coins(bonus["coins"])
    EconomyManager.add_spins(bonus["spins"])
    SaveManager.save_game()
    return bonus

func _calculate_daily_bonus() -> Dictionary:
    var day = mini(consecutive_days, 7)
    return {
        "coins": day * 50000,
        "spins": day * 10,
        "day": day
    }

func get_save_data() -> Dictionary:
    return {
        "level": player_level,
        "xp": player_xp,
        "last_login": last_login_date,
        "consecutive_days": consecutive_days,
        "daily_collected": daily_bonus_collected
    }

func load_save_data(data: Dictionary) -> void:
    player_level = data.get("level", 1)
    player_xp = data.get("xp", 0)
    last_login_date = data.get("last_login", "")
    consecutive_days = data.get("consecutive_days", 0)
    daily_bonus_collected = data.get("daily_collected", false)
```

### Save Manager

```gdscript
# save_manager.gd
extends Node

const SAVE_PATH: String = "user://save_data.json"

var save_data: Dictionary = {}

func save_game() -> void:
    save_data = {
        "version": 1,
        "timestamp": Time.get_unix_time_from_system(),
        "game": GameManager.get_save_data(),
        "economy": EconomyManager.get_save_data(),
        "village": VillageManager.get_save_data() if has_node("/root/VillageManager") else {},
        "social": SocialManager.get_save_data()
    }

    var file = FileAccess.open(SAVE_PATH, FileAccess.WRITE)
    if file:
        file.store_string(JSON.stringify(save_data, "\t"))

func load_game() -> void:
    if not FileAccess.file_exists(SAVE_PATH):
        _create_new_save()
        return

    var file = FileAccess.open(SAVE_PATH, FileAccess.READ)
    if file:
        var json = JSON.new()
        if json.parse(file.get_as_text()) == OK:
            save_data = json.data
            _apply_save_data()

func _create_new_save() -> void:
    # First time player
    EconomyManager.add_coins(100000)
    EconomyManager.add_spins(50)
    save_game()

func _apply_save_data() -> void:
    if save_data.has("game"):
        GameManager.load_save_data(save_data["game"])
    if save_data.has("economy"):
        EconomyManager.load_save_data(save_data["economy"])
    if save_data.has("social"):
        SocialManager.load_save_data(save_data["social"])
```

---

## 3. Slot Machine System

### Slot Machine Controller

```gdscript
# slot_machine.gd
class_name SlotMachine
extends Control

signal spin_started
signal spin_ended(result: SpinResult)
signal bonus_triggered(bonus_type: String)

const REEL_COUNT: int = 5
const ROWS_VISIBLE: int = 3
const PAYLINES: int = 25

var reels: Array[Reel] = []
var paytable: Paytable
var is_spinning: bool = false
var auto_spin: bool = false
var turbo_mode: bool = false

var current_bet: int = 1000
var bet_levels: Array[int] = [1000, 5000, 10000, 50000, 100000]
var current_bet_index: int = 0

@onready var reel_container: Control = $ReelContainer
@onready var win_display: Label = $WinDisplay
@onready var spin_button: Button = $SpinButton

func _ready() -> void:
    _initialize_reels()
    paytable = Paytable.new()
    spin_button.pressed.connect(_on_spin_pressed)

func _initialize_reels() -> void:
    for i in range(REEL_COUNT):
        var reel = preload("res://scenes/components/reel.tscn").instantiate()
        reel_container.add_child(reel)
        reel.reel_index = i
        reels.append(reel)

func _on_spin_pressed() -> void:
    if is_spinning:
        return
    spin()

func spin() -> void:
    if not EconomyManager.spend_spins(1):
        # Not enough spins
        return

    is_spinning = true
    spin_started.emit()

    # Generate result
    var result = _generate_spin_result()

    # Animate reels
    await _animate_spin(result)

    # Process wins
    _process_result(result)

    is_spinning = false
    spin_ended.emit(result)

    if auto_spin and EconomyManager.spins > 0:
        await get_tree().create_timer(0.5).timeout
        spin()

func _generate_spin_result() -> SpinResult:
    var result = SpinResult.new()
    result.symbols = []

    for reel_idx in range(REEL_COUNT):
        var reel_symbols: Array[int] = []
        for row in range(ROWS_VISIBLE):
            reel_symbols.append(_pick_random_symbol())
        result.symbols.append(reel_symbols)

    # Calculate wins
    result.paylines = paytable.evaluate_paylines(result.symbols)
    result.total_win = 0
    for payline in result.paylines:
        result.total_win += payline.payout * current_bet

    # Check for bonus
    result.bonus_triggered = _check_bonus_trigger(result.symbols)

    return result

func _pick_random_symbol() -> int:
    # Weighted symbol selection
    var weights = [30, 25, 20, 15, 10, 5, 3, 2]  # Lower = rarer
    var total = 0
    for w in weights:
        total += w

    var roll = randi() % total
    var cumulative = 0
    for i in range(weights.size()):
        cumulative += weights[i]
        if roll < cumulative:
            return i

    return 0

func _animate_spin(result: SpinResult) -> void:
    var spin_duration = 1.0 if turbo_mode else 2.0

    # Start all reels spinning
    for i in range(REEL_COUNT):
        reels[i].start_spin()

    # Stop reels sequentially
    for i in range(REEL_COUNT):
        var delay = (spin_duration / REEL_COUNT) * i
        await get_tree().create_timer(delay).timeout
        reels[i].stop_spin(result.symbols[i])

    # Wait for last reel
    await get_tree().create_timer(0.3).timeout

func _process_result(result: SpinResult) -> void:
    if result.total_win > 0:
        EconomyManager.add_coins(result.total_win)
        _show_win(result.total_win)
        GameManager.add_xp(result.total_win / 100)

    if result.bonus_triggered:
        bonus_triggered.emit(result.bonus_triggered)

func _show_win(amount: int) -> void:
    win_display.text = "WIN: %s" % _format_number(amount)
    win_display.visible = true

    var tween = create_tween()
    tween.tween_property(win_display, "scale", Vector2(1.2, 1.2), 0.2)
    tween.tween_property(win_display, "scale", Vector2.ONE, 0.2)
    tween.tween_interval(1.0)
    tween.tween_callback(func(): win_display.visible = false)

func _check_bonus_trigger(symbols: Array) -> String:
    var scatter_count = 0
    for reel in symbols:
        for symbol in reel:
            if symbol == Symbol.SCATTER:
                scatter_count += 1

    if scatter_count >= 3:
        return "free_spins"
    return ""

func _format_number(num: int) -> String:
    if num >= 1000000:
        return "%.1fM" % (num / 1000000.0)
    elif num >= 1000:
        return "%.1fK" % (num / 1000.0)
    return str(num)

func set_bet_level(index: int) -> void:
    current_bet_index = clampi(index, 0, bet_levels.size() - 1)
    current_bet = bet_levels[current_bet_index]

func toggle_auto_spin() -> void:
    auto_spin = not auto_spin

func toggle_turbo() -> void:
    turbo_mode = not turbo_mode
```

### Reel Component

```gdscript
# reel.gd
class_name Reel
extends Control

signal stopped

var reel_index: int = 0
var symbols: Array[Symbol] = []
var is_spinning: bool = false
var spin_speed: float = 1000.0
var target_symbols: Array[int] = []

const SYMBOL_HEIGHT: float = 100.0
const VISIBLE_SYMBOLS: int = 3
const BLUR_SYMBOLS: int = 10

@onready var symbol_container: Control = $SymbolContainer

func _ready() -> void:
    _create_symbols()

func _create_symbols() -> void:
    for i in range(VISIBLE_SYMBOLS + BLUR_SYMBOLS):
        var symbol = preload("res://scenes/components/symbol.tscn").instantiate()
        symbol_container.add_child(symbol)
        symbol.position.y = i * SYMBOL_HEIGHT
        symbols.append(symbol)
        symbol.set_symbol_type(randi() % 8)

func start_spin() -> void:
    is_spinning = true
    _start_blur_animation()

func _start_blur_animation() -> void:
    for symbol in symbols:
        symbol.set_blur(true)

func stop_spin(final_symbols: Array[int]) -> void:
    target_symbols = final_symbols
    await _stop_animation()
    is_spinning = false
    stopped.emit()

func _stop_animation() -> void:
    # Slow down effect
    var tween = create_tween()
    tween.tween_property(self, "spin_speed", 0, 0.5)\
        .set_ease(Tween.EASE_OUT)
    await tween.finished

    # Set final symbols
    for i in range(VISIBLE_SYMBOLS):
        symbols[i].set_symbol_type(target_symbols[i])
        symbols[i].set_blur(false)

    # Bounce effect
    var bounce_tween = create_tween()
    bounce_tween.tween_property(symbol_container, "position:y", 10, 0.1)
    bounce_tween.tween_property(symbol_container, "position:y", 0, 0.1)

func _process(delta: float) -> void:
    if not is_spinning:
        return

    # Move symbols down
    for symbol in symbols:
        symbol.position.y += spin_speed * delta
        if symbol.position.y > (VISIBLE_SYMBOLS + 1) * SYMBOL_HEIGHT:
            symbol.position.y -= (VISIBLE_SYMBOLS + BLUR_SYMBOLS) * SYMBOL_HEIGHT
            symbol.set_symbol_type(randi() % 8)
```

### Paytable

```gdscript
# paytable.gd
class_name Paytable
extends RefCounted

# Symbol payouts: [3 match, 4 match, 5 match]
var symbol_payouts: Dictionary = {
    Symbol.LOW_1: [5, 15, 50],
    Symbol.LOW_2: [5, 15, 50],
    Symbol.LOW_3: [10, 25, 75],
    Symbol.LOW_4: [10, 25, 75],
    Symbol.HIGH_1: [25, 75, 200],
    Symbol.HIGH_2: [50, 150, 400],
    Symbol.HIGH_3: [100, 300, 750],
    Symbol.WILD: [200, 500, 2000]
}

# Payline definitions (row indices for each reel)
var paylines: Array = [
    [1, 1, 1, 1, 1],  # Middle line
    [0, 0, 0, 0, 0],  # Top line
    [2, 2, 2, 2, 2],  # Bottom line
    [0, 1, 2, 1, 0],  # V shape
    [2, 1, 0, 1, 2],  # Inverted V
    # ... more paylines
]

func evaluate_paylines(symbols: Array) -> Array[PaylineResult]:
    var results: Array[PaylineResult] = []

    for line_idx in range(paylines.size()):
        var line = paylines[line_idx]
        var line_symbols: Array[int] = []

        for reel in range(5):
            line_symbols.append(symbols[reel][line[reel]])

        var result = _evaluate_line(line_symbols, line_idx)
        if result:
            results.append(result)

    return results

func _evaluate_line(line_symbols: Array[int], line_index: int) -> PaylineResult:
    var first_symbol = line_symbols[0]
    var match_count = 1

    # Count matching symbols (wilds match anything)
    for i in range(1, 5):
        var symbol = line_symbols[i]
        if symbol == first_symbol or symbol == Symbol.WILD or first_symbol == Symbol.WILD:
            match_count += 1
            if first_symbol == Symbol.WILD and symbol != Symbol.WILD:
                first_symbol = symbol
        else:
            break

    if match_count < 3:
        return null

    var payout_index = match_count - 3
    var payout = symbol_payouts[first_symbol][payout_index]

    var result = PaylineResult.new()
    result.line_index = line_index
    result.symbol_type = first_symbol
    result.match_count = match_count
    result.payout = payout
    return result

class PaylineResult:
    var line_index: int
    var symbol_type: int
    var match_count: int
    var payout: int
```

### Spin Result

```gdscript
# spin_result.gd
class_name SpinResult
extends RefCounted

var symbols: Array = []  # 5 reels x 3 rows
var paylines: Array[Paytable.PaylineResult] = []
var total_win: int = 0
var bonus_triggered: String = ""
var is_big_win: bool = false
var is_mega_win: bool = false

func get_win_tier() -> String:
    var bet_multiplier = total_win / 1000  # Assuming base bet
    if bet_multiplier >= 100:
        is_mega_win = true
        return "MEGA WIN"
    elif bet_multiplier >= 25:
        is_big_win = true
        return "BIG WIN"
    elif bet_multiplier >= 10:
        return "GREAT WIN"
    elif total_win > 0:
        return "WIN"
    return ""
```

---

## Performance Guidelines

### Optimization Targets

| System | Target |
|--------|--------|
| Reel spin | 60 FPS |
| Symbol change | < 5ms |
| Win calculation | < 10ms |
| Save/Load | < 100ms |

### Memory Management

```gdscript
# Symbol pooling
class_name SymbolPool
extends Node

var pool: Array[Symbol] = []

func get_symbol() -> Symbol:
    for s in pool:
        if not s.visible:
            s.visible = true
            return s
    var new_symbol = preload("res://scenes/components/symbol.tscn").instantiate()
    add_child(new_symbol)
    pool.append(new_symbol)
    return new_symbol

func return_symbol(symbol: Symbol) -> void:
    symbol.visible = false
```

---

*This technical design covers the core slot machine gameplay systems. See [casino__casual-casino_metagame.md](casino__casual-casino_metagame.md) for village/meta, social, economy, events, and UI systems.*
