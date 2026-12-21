# Bingo Metagame Technical Design Document

> **Related:** See [casino__bingo.md](casino__bingo.md) for core gameplay systems, architecture, and scene tree.

## Godot 4.6 / 4.7 Implementation Specification

This document covers UI, currency, and room management systems for the bingo game.

---

## Table of Contents

1. [Currency Manager](#1-currency-manager)
2. [Room Management](#2-room-management)
3. [UI Implementation](#3-ui-implementation)

---

## 1. Currency Manager

```gdscript
# currency_manager.gd
extends Node

signal coins_changed(amount: int)
signal tickets_changed(amount: int)
signal gems_changed(amount: int)

var coins: int = 0
var tickets: int = 0
var gems: int = 0

const SAVE_PATH: String = "user://currency.save"

func _ready() -> void:
    _load_currency()

func add_coins(amount: int) -> void:
    coins += amount
    coins_changed.emit(coins)
    _save_currency()

func spend_coins(amount: int) -> bool:
    if coins >= amount:
        coins -= amount
        coins_changed.emit(coins)
        _save_currency()
        return true
    return false

func add_tickets(amount: int) -> void:
    tickets += amount
    tickets_changed.emit(tickets)
    _save_currency()

func spend_tickets(amount: int) -> bool:
    if tickets >= amount:
        tickets -= amount
        tickets_changed.emit(tickets)
        _save_currency()
        return true
    return false

func add_gems(amount: int) -> void:
    gems += amount
    gems_changed.emit(gems)
    _save_currency()

func spend_gems(amount: int) -> bool:
    if gems >= amount:
        gems -= amount
        gems_changed.emit(gems)
        _save_currency()
        return true
    return false

func _save_currency() -> void:
    var data = {
        "coins": coins,
        "tickets": tickets,
        "gems": gems
    }
    var file = FileAccess.open(SAVE_PATH, FileAccess.WRITE)
    if file:
        file.store_var(data)

func _load_currency() -> void:
    if FileAccess.file_exists(SAVE_PATH):
        var file = FileAccess.open(SAVE_PATH, FileAccess.READ)
        if file:
            var data = file.get_var()
            coins = data.get("coins", 0)
            tickets = data.get("tickets", 5)
            gems = data.get("gems", 0)
```

---

## 2. Room Management

### Room Data

```gdscript
# room_data.gd
class_name RoomData
extends Resource

@export var room_id: String
@export var room_name: String
@export var theme: String
@export var entry_cost: int = 1  # Tickets
@export var prize_pool: int = 100  # Coins
@export var max_cards: int = 4
@export var call_speed: float = 3.0
@export var win_patterns: Array[PatternData]
@export var background_texture: Texture2D
@export var is_premium: bool = false
@export var min_players: int = 2
@export var max_players: int = 50
```

### Room Manager

```gdscript
# room_manager.gd
class_name RoomManager
extends Node

signal room_joined(room: RoomData)
signal room_left
signal players_updated(count: int)

var available_rooms: Array[RoomData] = []
var current_room: RoomData = null
var players_in_room: int = 0

func _ready() -> void:
    _load_rooms()

func _load_rooms() -> void:
    var file = FileAccess.open("res://data/rooms.json", FileAccess.READ)
    if not file:
        _create_default_rooms()
        return

    var json = JSON.new()
    if json.parse(file.get_as_text()) == OK:
        for room_json in json.data["rooms"]:
            available_rooms.append(_create_room_from_json(room_json))

func _create_default_rooms() -> void:
    # Create basic rooms
    var classic = RoomData.new()
    classic.room_id = "classic"
    classic.room_name = "Classic Bingo"
    classic.theme = "casino"
    classic.entry_cost = 1
    classic.prize_pool = 100
    classic.call_speed = 3.0

    var line_pattern = PatternDetector.create_pattern("line", PatternDetector.HORIZONTAL_LINE)
    classic.win_patterns = [line_pattern]

    available_rooms.append(classic)

    # Speed room
    var speed = RoomData.new()
    speed.room_id = "speed"
    speed.room_name = "Speed Bingo"
    speed.theme = "neon"
    speed.entry_cost = 2
    speed.prize_pool = 250
    speed.call_speed = 1.5

    available_rooms.append(speed)

func _create_room_from_json(json: Dictionary) -> RoomData:
    var room = RoomData.new()
    room.room_id = json.get("id", "")
    room.room_name = json.get("name", "")
    room.theme = json.get("theme", "default")
    room.entry_cost = json.get("entry_cost", 1)
    room.prize_pool = json.get("prize_pool", 100)
    room.max_cards = json.get("max_cards", 4)
    room.call_speed = json.get("call_speed", 3.0)
    room.is_premium = json.get("premium", false)
    return room

func join_room(room: RoomData) -> bool:
    if GameManager.join_room(room):
        current_room = room
        room_joined.emit(room)
        return true
    return false

func leave_room() -> void:
    current_room = null
    room_left.emit()

func get_rooms_by_theme(theme: String) -> Array[RoomData]:
    var result: Array[RoomData] = []
    for room in available_rooms:
        if room.theme == theme:
            result.append(room)
    return result

func get_available_rooms() -> Array[RoomData]:
    var result: Array[RoomData] = []
    for room in available_rooms:
        if not room.is_premium or _has_premium_access():
            result.append(room)
    return result

func _has_premium_access() -> bool:
    # Check VIP status
    return false
```

---

## 3. UI Implementation

### Game HUD

```gdscript
# game_hud.gd
extends Control

@onready var coins_label: Label = $TopBar/Coins
@onready var tickets_label: Label = $TopBar/Tickets
@onready var current_ball: Ball = $BallDisplay/CurrentBall
@onready var called_balls_container: HBoxContainer = $BallDisplay/CalledBalls
@onready var called_count_label: Label = $BallDisplay/CalledCount
@onready var pattern_display: Control = $PatternDisplay
@onready var bingo_button: Button = $BingoButton
@onready var power_up_panel: Control = $PowerUpPanel

var called_ball_scenes: Array[Ball] = []
const MAX_DISPLAYED_BALLS: int = 5

func _ready() -> void:
    CurrencyManager.coins_changed.connect(_on_coins_changed)
    CurrencyManager.tickets_changed.connect(_on_tickets_changed)
    GameManager.ball_called.connect(_on_ball_called)
    GameManager.pattern_completed.connect(_on_pattern_completed)
    bingo_button.pressed.connect(_on_bingo_pressed)

    _update_currency_display()

func _update_currency_display() -> void:
    coins_label.text = str(CurrencyManager.coins)
    tickets_label.text = str(CurrencyManager.tickets)

func _on_coins_changed(amount: int) -> void:
    coins_label.text = str(amount)
    _animate_currency_change(coins_label)

func _on_tickets_changed(amount: int) -> void:
    tickets_label.text = str(amount)
    _animate_currency_change(tickets_label)

func _animate_currency_change(label: Label) -> void:
    var tween = create_tween()
    tween.tween_property(label, "scale", Vector2(1.2, 1.2), 0.1)
    tween.tween_property(label, "scale", Vector2.ONE, 0.1)

func _on_ball_called(number: int, letter: String) -> void:
    # Update current ball
    current_ball.set_number(number, letter)
    current_ball.animate_entry()

    # Add to called balls display
    _add_called_ball(number, letter)

    # Update count
    called_count_label.text = "%d/75" % GameManager.called_numbers.size()

func _add_called_ball(number: int, letter: String) -> void:
    var ball = preload("res://scenes/components/ball.tscn").instantiate()
    ball.set_number(number, letter)
    ball.scale = Vector2(0.6, 0.6)
    called_balls_container.add_child(ball)
    called_ball_scenes.append(ball)

    # Remove old balls if too many
    while called_ball_scenes.size() > MAX_DISPLAYED_BALLS:
        var old_ball = called_ball_scenes.pop_front()
        old_ball.animate_exit()

func _on_pattern_completed(pattern_name: String, card_index: int) -> void:
    bingo_button.disabled = false
    _flash_bingo_button()

func _flash_bingo_button() -> void:
    var tween = create_tween().set_loops()
    tween.tween_property(bingo_button, "modulate", Color.YELLOW, 0.3)
    tween.tween_property(bingo_button, "modulate", Color.WHITE, 0.3)

func _on_bingo_pressed() -> void:
    # Find which card has bingo
    for i in range(GameManager.player_cards.size()):
        if GameManager.call_bingo(i):
            _show_win_screen()
            return

    # False bingo
    _show_false_bingo()

func _show_win_screen() -> void:
    var popup = preload("res://scenes/ui/win_popup.tscn").instantiate()
    add_child(popup)

func _show_false_bingo() -> void:
    # Penalty feedback
    var tween = create_tween()
    tween.tween_property(bingo_button, "modulate", Color.RED, 0.2)
    tween.tween_property(bingo_button, "modulate", Color.WHITE, 0.2)
```

### Cards Display

```gdscript
# cards_display.gd
extends Control

@onready var cards_container: HBoxContainer = $CardsContainer

var card_scenes: Array[BingoCard] = []

func setup_cards(count: int) -> void:
    # Clear existing
    for card in card_scenes:
        card.queue_free()
    card_scenes.clear()

    # Create new cards
    for i in range(count):
        var card = preload("res://scenes/components/bingo_card.tscn").instantiate()
        cards_container.add_child(card)
        card_scenes.append(card)

        card.initialize(GameManager.player_cards[i].numbers)
        card.cell_clicked.connect(_on_cell_clicked.bind(i))

func _on_cell_clicked(row: int, col: int, card_index: int) -> void:
    if not GameManager.auto_daub_enabled:
        GameManager.daub_number(card_index, row, col)

func highlight_near_wins() -> void:
    for i in range(card_scenes.size()):
        var card = GameManager.player_cards[i]
        for pattern in GameManager.required_patterns:
            var missing = PatternDetector.get_near_wins(card, pattern)
            if missing == 1:
                _highlight_card(i)

func _highlight_card(index: int) -> void:
    var card = card_scenes[index]
    var tween = create_tween()
    tween.tween_property(card, "modulate", Color(1, 1, 0.5), 0.3)
    tween.tween_property(card, "modulate", Color.WHITE, 0.3)
```

---

*This metagame document covers currency, room management, and UI systems for the bingo game. See [casino__bingo.md](casino__bingo.md) for core gameplay mechanics.*
