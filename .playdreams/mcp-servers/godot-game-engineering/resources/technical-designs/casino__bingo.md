# Bingo Technical Design Document

> **Related:** See [casino__bingo_metagame.md](casino__bingo_metagame.md) for UI, progression, economy, and metagame systems.

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing a bingo game in Godot 4.6 / 4.7 using GDScript.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Core Systems](#2-core-systems)
3. [Card System](#3-card-system)
4. [Ball Calling System](#4-ball-calling-system)
5. [Pattern Detection](#5-pattern-detection)
6. [Power-up System](#6-power-up-system)

---

## 1. Architecture Overview

### Project Structure

```
res://
├── scenes/
│   ├── main_menu.tscn
│   ├── room_select.tscn
│   ├── game_room.tscn
│   └── components/
│       ├── bingo_card.tscn
│       ├── ball.tscn
│       ├── number_cell.tscn
│       └── power_up_button.tscn
├── scripts/
│   ├── autoload/
│   │   ├── game_manager.gd
│   │   ├── currency_manager.gd
│   │   └── audio_manager.gd
│   ├── cards/
│   │   ├── bingo_card.gd
│   │   ├── card_generator.gd
│   │   └── number_cell.gd
│   ├── calling/
│   │   ├── ball_caller.gd
│   │   └── ball.gd
│   ├── patterns/
│   │   ├── pattern_detector.gd
│   │   └── pattern_data.gd
│   ├── power_ups/
│   │   └── power_up_manager.gd
│   └── ui/
│       ├── game_hud.gd
│       └── room_ui.gd
├── resources/
│   ├── patterns/
│   │   └── pattern_definitions.tres
│   └── rooms/
│       └── room_data.gd
└── data/
    ├── patterns.json
    └── rooms.json
```

### Scene Tree

```
GameRoom
├── Background
├── BallCaller
│   ├── CurrentBall
│   └── CalledBallsDisplay
├── CardsContainer
│   ├── Card1
│   ├── Card2
│   ├── Card3
│   └── Card4
├── PatternDisplay
├── PowerUpPanel
├── ChatPanel
└── UI
    ├── HUD
    ├── BingoButton
    └── ResultsPopup
```

### Autoload Singletons

```gdscript
# project.godot autoloads
GameManager = "*res://scripts/autoload/game_manager.gd"
CurrencyManager = "*res://scripts/autoload/currency_manager.gd"
AudioManager = "*res://scripts/autoload/audio_manager.gd"
```

---

## 2. Core Systems

### Game Manager

```gdscript
# game_manager.gd
extends Node

signal game_started
signal ball_called(number: int, letter: String)
signal number_daubed(card_index: int, row: int, col: int)
signal pattern_completed(pattern_name: String, card_index: int)
signal bingo_called(player_id: int, card_index: int)
signal game_ended(winners: Array)

enum GameState { LOBBY, STARTING, PLAYING, PAUSED, ENDED }

var current_state: GameState = GameState.LOBBY
var current_room: RoomData
var player_cards: Array[BingoCard] = []
var called_numbers: Array[int] = []
var required_patterns: Array[PatternData] = []
var ball_caller: BallCaller
var auto_daub_enabled: bool = true

const COLUMN_RANGES: Dictionary = {
    "B": {"min": 1, "max": 15},
    "I": {"min": 16, "max": 30},
    "N": {"min": 31, "max": 45},
    "G": {"min": 46, "max": 60},
    "O": {"min": 61, "max": 75}
}

func _ready() -> void:
    _initialize_systems()

func _initialize_systems() -> void:
    ball_caller = BallCaller.new()
    add_child(ball_caller)
    ball_caller.ball_called.connect(_on_ball_called)

func join_room(room: RoomData) -> bool:
    if CurrencyManager.spend_tickets(room.entry_cost):
        current_room = room
        required_patterns = room.win_patterns.duplicate()
        _generate_cards(room.max_cards)
        current_state = GameState.LOBBY
        return true
    return false

func _generate_cards(count: int) -> void:
    player_cards.clear()
    for i in range(count):
        var card = CardGenerator.generate_card()
        player_cards.append(card)

func start_game() -> void:
    called_numbers.clear()
    current_state = GameState.PLAYING
    ball_caller.start_calling(current_room.call_speed)
    game_started.emit()

func _on_ball_called(number: int) -> void:
    called_numbers.append(number)
    var letter = _get_letter_for_number(number)
    ball_called.emit(number, letter)

    if auto_daub_enabled:
        _auto_daub(number)

func _auto_daub(number: int) -> void:
    for i in range(player_cards.size()):
        var card = player_cards[i]
        var position = card.find_number(number)
        if position != Vector2i(-1, -1):
            card.daub(position.y, position.x)
            number_daubed.emit(i, position.y, position.x)
            _check_patterns(i)

func daub_number(card_index: int, row: int, col: int) -> bool:
    var card = player_cards[card_index]
    var number = card.get_number(row, col)

    if number in called_numbers and not card.is_daubed(row, col):
        card.daub(row, col)
        number_daubed.emit(card_index, row, col)
        _check_patterns(card_index)
        return true
    return false

func _check_patterns(card_index: int) -> void:
    var card = player_cards[card_index]

    for pattern in required_patterns:
        if PatternDetector.check_pattern(card, pattern):
            pattern_completed.emit(pattern.name, card_index)

func call_bingo(card_index: int) -> bool:
    var card = player_cards[card_index]

    for pattern in required_patterns:
        if PatternDetector.check_pattern(card, pattern):
            bingo_called.emit(0, card_index)  # Player ID = 0
            _end_game()
            return true

    # False bingo penalty
    return false

func _end_game() -> void:
    current_state = GameState.ENDED
    ball_caller.stop_calling()
    _calculate_rewards()

func _calculate_rewards() -> Dictionary:
    var rewards = {
        "coins": current_room.prize_pool,
        "xp": 50
    }

    # Speed bonus
    var balls_used = called_numbers.size()
    if balls_used < 30:
        rewards["coins"] = int(rewards["coins"] * 1.5)

    CurrencyManager.add_coins(rewards["coins"])
    return rewards

func _get_letter_for_number(number: int) -> String:
    for letter in COLUMN_RANGES:
        var range_data = COLUMN_RANGES[letter]
        if number >= range_data["min"] and number <= range_data["max"]:
            return letter
    return ""

func get_column_index(letter: String) -> int:
    match letter:
        "B": return 0
        "I": return 1
        "N": return 2
        "G": return 3
        "O": return 4
    return -1
```

---

## 3. Card System

### Bingo Card

```gdscript
# bingo_card.gd
class_name BingoCard
extends Control

signal cell_clicked(row: int, col: int)
signal cell_daubed(row: int, col: int)

const GRID_SIZE: int = 5
const FREE_SPACE: Vector2i = Vector2i(2, 2)

var numbers: Array = []  # 5x5 grid
var daubed: Array = []   # 5x5 bool grid
var card_id: String

@onready var grid_container: GridContainer = $GridContainer
var cells: Array = []  # NumberCell references

func _ready() -> void:
    _setup_grid()

func _setup_grid() -> void:
    grid_container.columns = GRID_SIZE
    cells.clear()

    for row in range(GRID_SIZE):
        var row_cells: Array = []
        for col in range(GRID_SIZE):
            var cell = preload("res://scenes/components/number_cell.tscn").instantiate()
            grid_container.add_child(cell)
            cell.clicked.connect(_on_cell_clicked.bind(row, col))
            row_cells.append(cell)
        cells.append(row_cells)

func initialize(card_numbers: Array) -> void:
    numbers = card_numbers.duplicate(true)
    daubed = []

    for row in range(GRID_SIZE):
        var row_daubed: Array[bool] = []
        for col in range(GRID_SIZE):
            row_daubed.append(false)
            cells[row][col].set_number(numbers[row][col])
        daubed.append(row_daubed)

    # Free space
    daub(FREE_SPACE.y, FREE_SPACE.x)
    cells[FREE_SPACE.y][FREE_SPACE.x].set_free_space()

func get_number(row: int, col: int) -> int:
    return numbers[row][col]

func is_daubed(row: int, col: int) -> bool:
    return daubed[row][col]

func daub(row: int, col: int) -> void:
    if not daubed[row][col]:
        daubed[row][col] = true
        cells[row][col].set_daubed(true)
        cell_daubed.emit(row, col)

func find_number(number: int) -> Vector2i:
    for row in range(GRID_SIZE):
        for col in range(GRID_SIZE):
            if numbers[row][col] == number:
                return Vector2i(col, row)
    return Vector2i(-1, -1)

func _on_cell_clicked(row: int, col: int) -> void:
    cell_clicked.emit(row, col)

func get_daubed_pattern() -> Array:
    return daubed.duplicate(true)

func clear() -> void:
    for row in range(GRID_SIZE):
        for col in range(GRID_SIZE):
            daubed[row][col] = false
            cells[row][col].set_daubed(false)
    # Re-daub free space
    daub(FREE_SPACE.y, FREE_SPACE.x)
```

### Card Generator

```gdscript
# card_generator.gd
class_name CardGenerator
extends RefCounted

const COLUMN_RANGES: Dictionary = {
    0: {"min": 1, "max": 15},   # B
    1: {"min": 16, "max": 30},  # I
    2: {"min": 31, "max": 45},  # N
    3: {"min": 46, "max": 60},  # G
    4: {"min": 61, "max": 75}   # O
}

static func generate_card() -> Array:
    var card: Array = []

    for row in range(5):
        var row_numbers: Array[int] = []
        for col in range(5):
            row_numbers.append(0)
        card.append(row_numbers)

    # Generate numbers for each column
    for col in range(5):
        var range_data = COLUMN_RANGES[col]
        var available = range(range_data["min"], range_data["max"] + 1)
        available.shuffle()

        for row in range(5):
            card[row][col] = available[row]

    # Set free space
    card[2][2] = 0  # Free space marker

    return card

static func generate_lucky_card() -> Array:
    # Generate card with better number distribution
    var card = generate_card()

    # Ensure good spread of numbers
    for col in range(5):
        var range_data = COLUMN_RANGES[col]
        var section_size = (range_data["max"] - range_data["min"]) / 5

        for row in range(5):
            if row == 2 and col == 2:
                continue  # Free space
            var section_min = range_data["min"] + int(row * section_size)
            var section_max = section_min + int(section_size)
            card[row][col] = randi_range(section_min, section_max)

    return card
```

### Number Cell

```gdscript
# number_cell.gd
class_name NumberCell
extends Control

signal clicked

var number: int = 0
var is_daubed: bool = false
var is_free_space: bool = false

@onready var number_label: Label = $NumberLabel
@onready var daub_sprite: Sprite2D = $DaubSprite
@onready var background: ColorRect = $Background
@onready var button: Button = $Button

func _ready() -> void:
    daub_sprite.visible = false
    button.pressed.connect(_on_pressed)

func set_number(value: int) -> void:
    number = value
    if value == 0:
        number_label.text = "FREE"
    else:
        number_label.text = str(value)

func set_daubed(daubed: bool) -> void:
    is_daubed = daubed
    daub_sprite.visible = daubed

    if daubed:
        _play_daub_animation()

func set_free_space() -> void:
    is_free_space = true
    number_label.text = "FREE"
    background.color = Color(1, 0.8, 0, 0.3)
    set_daubed(true)

func highlight_called() -> void:
    # Visual feedback when number is called
    var tween = create_tween()
    tween.tween_property(background, "color", Color.YELLOW, 0.2)
    tween.tween_property(background, "color", Color.WHITE, 0.2)

func _play_daub_animation() -> void:
    daub_sprite.scale = Vector2.ZERO
    var tween = create_tween()
    tween.tween_property(daub_sprite, "scale", Vector2.ONE, 0.2)\
        .set_ease(Tween.EASE_OUT).set_trans(Tween.TRANS_BACK)

func _on_pressed() -> void:
    clicked.emit()
```

---

## 4. Ball Calling System

### Ball Caller

```gdscript
# ball_caller.gd
class_name BallCaller
extends Node

signal ball_called(number: int)
signal all_balls_called

var ball_pool: Array[int] = []
var called_balls: Array[int] = []
var call_timer: Timer
var call_interval: float = 3.0
var is_calling: bool = false

const TOTAL_BALLS: int = 75

func _ready() -> void:
    call_timer = Timer.new()
    add_child(call_timer)
    call_timer.timeout.connect(_call_next_ball)

func start_calling(speed: float = 3.0) -> void:
    call_interval = speed
    _initialize_ball_pool()
    is_calling = true
    call_timer.start(call_interval)

func stop_calling() -> void:
    is_calling = false
    call_timer.stop()

func pause_calling() -> void:
    call_timer.paused = true

func resume_calling() -> void:
    call_timer.paused = false

func _initialize_ball_pool() -> void:
    ball_pool.clear()
    called_balls.clear()

    for i in range(1, TOTAL_BALLS + 1):
        ball_pool.append(i)
    ball_pool.shuffle()

func _call_next_ball() -> void:
    if ball_pool.is_empty():
        is_calling = false
        call_timer.stop()
        all_balls_called.emit()
        return

    var number = ball_pool.pop_front()
    called_balls.append(number)
    ball_called.emit(number)

func get_called_count() -> int:
    return called_balls.size()

func get_remaining_count() -> int:
    return ball_pool.size()

func is_number_called(number: int) -> bool:
    return number in called_balls

func get_last_called(count: int = 5) -> Array[int]:
    var result: Array[int] = []
    var start = maxi(0, called_balls.size() - count)
    for i in range(start, called_balls.size()):
        result.append(called_balls[i])
    return result
```

### Ball Display

```gdscript
# ball.gd
class_name Ball
extends Control

var number: int = 0
var letter: String = ""

@onready var ball_sprite: Sprite2D = $BallSprite
@onready var number_label: Label = $NumberLabel
@onready var letter_label: Label = $LetterLabel

const LETTER_COLORS: Dictionary = {
    "B": Color(1, 0.2, 0.2),
    "I": Color(1, 0.6, 0.2),
    "N": Color(1, 1, 0.2),
    "G": Color(0.2, 1, 0.2),
    "O": Color(0.2, 0.6, 1)
}

func set_number(value: int, ball_letter: String) -> void:
    number = value
    letter = ball_letter
    number_label.text = str(number)
    letter_label.text = letter
    ball_sprite.modulate = LETTER_COLORS.get(letter, Color.WHITE)

func animate_entry() -> void:
    scale = Vector2.ZERO
    var tween = create_tween()
    tween.tween_property(self, "scale", Vector2.ONE, 0.3)\
        .set_ease(Tween.EASE_OUT).set_trans(Tween.TRANS_ELASTIC)

func animate_exit() -> void:
    var tween = create_tween()
    tween.tween_property(self, "scale", Vector2.ZERO, 0.2)
    tween.tween_callback(queue_free)
```

---

## 5. Pattern Detection

### Pattern Data

```gdscript
# pattern_data.gd
class_name PatternData
extends Resource

@export var name: String
@export var display_name: String
@export var pattern: Array  # 5x5 bool array
@export var prize_multiplier: float = 1.0
@export var icon: Texture2D

func get_required_cells() -> Array[Vector2i]:
    var cells: Array[Vector2i] = []
    for row in range(5):
        for col in range(5):
            if pattern[row][col]:
                cells.append(Vector2i(col, row))
    return cells
```

### Pattern Detector

```gdscript
# pattern_detector.gd
class_name PatternDetector
extends RefCounted

# Standard patterns
static var HORIZONTAL_LINE: Array = [
    [true, true, true, true, true],
    [false, false, false, false, false],
    [false, false, false, false, false],
    [false, false, false, false, false],
    [false, false, false, false, false]
]

static var VERTICAL_LINE: Array = [
    [true, false, false, false, false],
    [true, false, false, false, false],
    [true, false, false, false, false],
    [true, false, false, false, false],
    [true, false, false, false, false]
]

static var DIAGONAL_LEFT: Array = [
    [true, false, false, false, false],
    [false, true, false, false, false],
    [false, false, true, false, false],
    [false, false, false, true, false],
    [false, false, false, false, true]
]

static var DIAGONAL_RIGHT: Array = [
    [false, false, false, false, true],
    [false, false, false, true, false],
    [false, false, true, false, false],
    [false, true, false, false, false],
    [true, false, false, false, false]
]

static var FOUR_CORNERS: Array = [
    [true, false, false, false, true],
    [false, false, false, false, false],
    [false, false, false, false, false],
    [false, false, false, false, false],
    [true, false, false, false, true]
]

static var BLACKOUT: Array = [
    [true, true, true, true, true],
    [true, true, true, true, true],
    [true, true, true, true, true],
    [true, true, true, true, true],
    [true, true, true, true, true]
]

static func check_pattern(card: BingoCard, pattern: PatternData) -> bool:
    var daubed = card.get_daubed_pattern()
    return _match_pattern(daubed, pattern.pattern)

static func check_any_line(card: BingoCard) -> bool:
    var daubed = card.get_daubed_pattern()

    # Check horizontal lines
    for row in range(5):
        var shifted = _shift_pattern(HORIZONTAL_LINE, row, 0)
        if _match_pattern(daubed, shifted):
            return true

    # Check vertical lines
    for col in range(5):
        var shifted = _shift_pattern(VERTICAL_LINE, 0, col)
        if _match_pattern(daubed, shifted):
            return true

    # Check diagonals
    if _match_pattern(daubed, DIAGONAL_LEFT):
        return true
    if _match_pattern(daubed, DIAGONAL_RIGHT):
        return true

    return false

static func _match_pattern(daubed: Array, pattern: Array) -> bool:
    for row in range(5):
        for col in range(5):
            if pattern[row][col] and not daubed[row][col]:
                return false
    return true

static func _shift_pattern(pattern: Array, row_shift: int, col_shift: int) -> Array:
    var shifted: Array = []
    for row in range(5):
        var row_data: Array = []
        for col in range(5):
            var src_row = row - row_shift
            var src_col = col - col_shift
            if src_row >= 0 and src_row < 5 and src_col >= 0 and src_col < 5:
                row_data.append(pattern[src_row][src_col])
            else:
                row_data.append(false)
        shifted.append(row_data)
    return shifted

static func get_near_wins(card: BingoCard, pattern: PatternData) -> int:
    var daubed = card.get_daubed_pattern()
    var missing = 0

    for row in range(5):
        for col in range(5):
            if pattern.pattern[row][col] and not daubed[row][col]:
                missing += 1

    return missing

static func create_pattern(name: String, pattern_array: Array) -> PatternData:
    var pattern = PatternData.new()
    pattern.name = name
    pattern.display_name = name.capitalize()
    pattern.pattern = pattern_array
    return pattern
```

---

## 6. Power-up System

### Power-up Manager

```gdscript
# power_up_manager.gd
class_name PowerUpManager
extends Node

signal power_up_used(power_up_type: String)
signal power_up_added(power_up_type: String, count: int)

enum PowerUpType { INSTANT_DAUB, FREE_SPACE_BOMB, NUMBER_PEEK, DOUBLE_COINS }

var power_ups: Dictionary = {}  # PowerUpType -> count

func _ready() -> void:
    _load_power_ups()

func add_power_up(type: PowerUpType, count: int = 1) -> void:
    power_ups[type] = power_ups.get(type, 0) + count
    power_up_added.emit(_type_to_string(type), power_ups[type])
    _save_power_ups()

func use_power_up(type: PowerUpType) -> bool:
    if power_ups.get(type, 0) <= 0:
        return false

    power_ups[type] -= 1
    power_up_used.emit(_type_to_string(type))
    _execute_power_up(type)
    _save_power_ups()
    return true

func _execute_power_up(type: PowerUpType) -> void:
    match type:
        PowerUpType.INSTANT_DAUB:
            _instant_daub()
        PowerUpType.FREE_SPACE_BOMB:
            _free_space_bomb()
        PowerUpType.NUMBER_PEEK:
            _number_peek()
        PowerUpType.DOUBLE_COINS:
            _double_coins()

func _instant_daub() -> void:
    var cards = GameManager.player_cards
    var called = GameManager.called_numbers

    for card in cards:
        for number in called:
            var pos = card.find_number(number)
            if pos != Vector2i(-1, -1) and not card.is_daubed(pos.y, pos.x):
                card.daub(pos.y, pos.x)
                return  # Only daub one

func _free_space_bomb() -> void:
    # Mark random undaubed cell as daubed
    var cards = GameManager.player_cards
    for card in cards:
        var undaubed: Array[Vector2i] = []
        for row in range(5):
            for col in range(5):
                if not card.is_daubed(row, col):
                    undaubed.append(Vector2i(col, row))

        if not undaubed.is_empty():
            var random_cell = undaubed.pick_random()
            card.daub(random_cell.y, random_cell.x)
            return

func _number_peek() -> void:
    var upcoming = GameManager.ball_caller.ball_pool.slice(0, 3)
    # Display upcoming numbers to player

func _double_coins() -> void:
    # Flag for double rewards
    GameManager.double_coins_active = true

func get_power_up_count(type: PowerUpType) -> int:
    return power_ups.get(type, 0)

func has_power_up(type: PowerUpType) -> bool:
    return power_ups.get(type, 0) > 0

func _type_to_string(type: PowerUpType) -> String:
    match type:
        PowerUpType.INSTANT_DAUB: return "instant_daub"
        PowerUpType.FREE_SPACE_BOMB: return "free_space_bomb"
        PowerUpType.NUMBER_PEEK: return "number_peek"
        PowerUpType.DOUBLE_COINS: return "double_coins"
    return ""

func _save_power_ups() -> void:
    var file = FileAccess.open("user://powerups.save", FileAccess.WRITE)
    if file:
        file.store_var(power_ups)

func _load_power_ups() -> void:
    if FileAccess.file_exists("user://powerups.save"):
        var file = FileAccess.open("user://powerups.save", FileAccess.READ)
        if file:
            power_ups = file.get_var()
```

---

## Performance Guidelines

### Optimization Targets

| System | Target |
|--------|--------|
| Ball call processing | < 5ms |
| Pattern detection | < 2ms |
| Card rendering | 60 FPS |
| UI updates | < 16ms |

### Memory Management

```gdscript
# Object pooling for balls
class_name BallPool
extends Node

var pool: Array[Ball] = []
var pool_size: int = 20

func _ready() -> void:
    _initialize_pool()

func _initialize_pool() -> void:
    for i in range(pool_size):
        var ball = preload("res://scenes/components/ball.tscn").instantiate()
        ball.visible = false
        add_child(ball)
        pool.append(ball)

func get_ball() -> Ball:
    for ball in pool:
        if not ball.visible:
            ball.visible = true
            return ball
    # Expand pool
    var new_ball = preload("res://scenes/components/ball.tscn").instantiate()
    add_child(new_ball)
    pool.append(new_ball)
    return new_ball

func return_ball(ball: Ball) -> void:
    ball.visible = false
```

---

*This technical design provides a complete foundation for implementing a bingo game in Godot 4.6 / 4.7. Expand with multiplayer networking, chat features, and additional room types based on your specific requirements.*
