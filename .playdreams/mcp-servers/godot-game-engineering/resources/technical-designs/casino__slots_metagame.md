# Slots Metagame Technical Design Document

> **Related:** See [casino__slots.md](casino__slots.md) for core gameplay systems, architecture, and scene tree.

## Godot 4.6 / 4.7 Implementation Specification

This document covers balance management and UI systems for slot machine games.

---

## Table of Contents

1. [Balance Manager](#1-balance-manager)
2. [UI Implementation](#2-ui-implementation)

---

## 1. Balance Manager

```gdscript
# balance_manager.gd
extends Node

signal balance_changed(new_balance: int)
signal win_added(amount: int)
signal bet_placed(amount: int)

var balance: int = 10000

func place_bet(amount: int) -> bool:
    if balance >= amount:
        balance -= amount
        balance_changed.emit(balance)
        bet_placed.emit(amount)
        return true
    return false

func add_win(amount: int) -> void:
    balance += amount
    balance_changed.emit(balance)
    win_added.emit(amount)

func set_balance(amount: int) -> void:
    balance = amount
    balance_changed.emit(balance)
```

---

## 2. UI Implementation

### Slot UI

```gdscript
# slot_ui.gd
extends Control

@onready var balance_label: Label = $TopBar/Balance
@onready var bet_label: Label = $BetControls/BetAmount
@onready var lines_label: Label = $BetControls/Lines
@onready var total_bet_label: Label = $BetControls/TotalBet
@onready var win_label: Label = $WinDisplay/Amount
@onready var spin_button: Button = $SpinButton
@onready var auto_button: Button = $AutoButton

func _ready() -> void:
    BalanceManager.balance_changed.connect(_on_balance_changed)
    GameManager.spin_started.connect(_on_spin_started)
    GameManager.spin_complete.connect(_on_spin_complete)

    spin_button.pressed.connect(_on_spin_pressed)

    _update_display()

func _update_display() -> void:
    balance_label.text = _format_currency(BalanceManager.balance)
    bet_label.text = str(GameManager.current_bet)
    lines_label.text = str(GameManager.lines_played)
    total_bet_label.text = _format_currency(GameManager.total_bet)

func _on_balance_changed(new_balance: int) -> void:
    balance_label.text = _format_currency(new_balance)

func _on_spin_started() -> void:
    spin_button.disabled = true
    win_label.visible = false

func _on_spin_complete(result: SpinResult) -> void:
    spin_button.disabled = false

    if result.total_win > 0:
        _show_win(result.total_win, result.get_win_tier())

func _show_win(amount: int, tier: String) -> void:
    win_label.text = _format_currency(amount)
    win_label.visible = true

    match tier:
        "MEGA_WIN":
            _play_mega_win_animation()
        "BIG_WIN":
            _play_big_win_animation()
        _:
            _play_normal_win_animation()

func _play_mega_win_animation() -> void:
    # Full screen celebration
    pass

func _play_big_win_animation() -> void:
    # Coin shower
    pass

func _play_normal_win_animation() -> void:
    var tween = create_tween()
    tween.tween_property(win_label, "scale", Vector2(1.2, 1.2), 0.1)
    tween.tween_property(win_label, "scale", Vector2.ONE, 0.1)

func _on_spin_pressed() -> void:
    get_parent().get_node("SlotMachine").spin()

func _format_currency(amount: int) -> String:
    if amount >= 1000000:
        return "$%.2fM" % (amount / 1000000.0)
    elif amount >= 1000:
        return "$%.2fK" % (amount / 1000.0)
    return "$%d" % amount
```

### Win Presenter

```gdscript
# win_presenter.gd
class_name WinDisplay
extends Control

signal animation_complete

@onready var win_amount: Label = $WinAmount
@onready var win_type: Label = $WinType
@onready var coin_particles: GPUParticles2D = $CoinParticles
@onready var animation_player: AnimationPlayer = $AnimationPlayer

func show_win(result: SpinResult) -> void:
    visible = true
    win_amount.text = "$%d" % result.total_win

    var tier = result.get_win_tier()
    win_type.text = tier.replace("_", " ")

    match tier:
        "MEGA_WIN":
            await _play_mega_celebration(result.total_win)
        "BIG_WIN":
            await _play_big_celebration(result.total_win)
        _:
            await _play_standard_celebration()

    animation_complete.emit()

func _play_mega_celebration(amount: int) -> void:
    animation_player.play("mega_win")
    coin_particles.emitting = true

    # Count up animation
    var count_tween = create_tween()
    count_tween.tween_method(
        func(val): win_amount.text = "$%d" % val,
        0, amount, 3.0
    )

    await animation_player.animation_finished
    coin_particles.emitting = false

func _play_big_celebration(amount: int) -> void:
    animation_player.play("big_win")
    coin_particles.emitting = true

    await animation_player.animation_finished
    coin_particles.emitting = false

func _play_standard_celebration() -> void:
    animation_player.play("win")
    await animation_player.animation_finished

func hide_win() -> void:
    visible = false
```

---

*This metagame document covers balance management and UI systems for slot machine games. See [casino__slots.md](casino__slots.md) for core gameplay mechanics.*
