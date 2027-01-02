# Other Casino Technical Design Document

## Godot 4.6 / 4.7 Implementation Specification

This document provides technical specifications for implementing fish shooting, roulette, and other casino games in Godot 4.6 / 4.7 using GDScript.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Core Systems](#2-core-systems)
3. [Fish Shooting System](#3-fish-shooting-system)
4. [Roulette System](#4-roulette-system)
5. [Dice Games System](#5-dice-games-system)
6. [Wheel System](#6-wheel-system)
7. [Table Management](#7-table-management)
8. [UI Implementation](#8-ui-implementation)

---

## 1. Architecture Overview

### Project Structure

```
res://
├── scenes/
│   ├── lobby.tscn
│   ├── fish_game.tscn
│   ├── roulette.tscn
│   ├── dice_game.tscn
│   └── components/
│       ├── fish.tscn
│       ├── cannon.tscn
│       ├── roulette_wheel.tscn
│       └── dice.tscn
├── scripts/
│   ├── autoload/
│   │   ├── game_manager.gd
│   │   ├── currency_manager.gd
│   │   └── room_manager.gd
│   ├── fish/
│   │   ├── fish_game.gd
│   │   ├── fish.gd
│   │   ├── cannon.gd
│   │   └── bullet.gd
│   ├── roulette/
│   │   ├── roulette_table.gd
│   │   ├── wheel.gd
│   │   └── bet_system.gd
│   ├── dice/
│   │   ├── dice_game.gd
│   │   └── dice.gd
│   └── wheel/
│       ├── fortune_wheel.gd
│       └── wheel_segment.gd
├── resources/
│   └── fish_types/
└── data/
    ├── fish_data.json
    └── paytables.json
```

### Scene Tree - Fish Game

```
FishGame
├── Background
│   └── WaterEffect
├── FishSpawner
│   └── ActiveFish
├── PlayerArea
│   ├── Cannon1-4
│   └── BulletPool
├── EffectsLayer
│   ├── HitEffects
│   └── CoinEffects
└── UI
    ├── ScoreDisplay
    ├── AmmoDisplay
    └── Controls
```

---

## 2. Core Systems

### Game Manager

```gdscript
# game_manager.gd
extends Node

signal game_changed(game_type: String)
signal room_changed(room: RoomData)

enum GameType { FISH, ROULETTE, DICE, WHEEL }

var current_game: GameType = GameType.FISH
var current_room: RoomData
var player_balance: int = 0

func change_game(game_type: GameType) -> void:
    current_game = game_type
    game_changed.emit(_game_type_to_string(game_type))

func join_room(room: RoomData) -> bool:
    if CurrencyManager.balance >= room.min_balance:
        current_room = room
        room_changed.emit(room)
        return true
    return false

func _game_type_to_string(type: GameType) -> String:
    match type:
        GameType.FISH: return "fish"
        GameType.ROULETTE: return "roulette"
        GameType.DICE: return "dice"
        GameType.WHEEL: return "wheel"
    return ""
```

### Currency Manager

```gdscript
# currency_manager.gd
extends Node

signal balance_changed(new_balance: int)
signal transaction(amount: int, type: String)

var balance: int = 0
var bullets: int = 0

func add_balance(amount: int, source: String = "") -> void:
    balance += amount
    balance_changed.emit(balance)
    transaction.emit(amount, "win: " + source)

func spend_balance(amount: int, reason: String = "") -> bool:
    if balance >= amount:
        balance -= amount
        balance_changed.emit(balance)
        transaction.emit(-amount, "spend: " + reason)
        return true
    return false

func add_bullets(amount: int) -> void:
    bullets += amount

func spend_bullet() -> bool:
    if bullets > 0:
        bullets -= 1
        return true
    return false
```

---

## 3. Fish Shooting System

### Fish Game Controller

```gdscript
# fish_game.gd
class_name FishGame
extends Node2D

signal fish_killed(fish: Fish, reward: int)
signal wave_started(wave: int)
signal boss_spawned(boss: Fish)

var active_fish: Array[Fish] = []
var spawn_timer: Timer
var current_wave: int = 1
var fish_spawner: FishSpawner

const MAX_FISH: int = 30
const SPAWN_INTERVAL: float = 0.5

@onready var fish_container: Node2D = $FishContainer
@onready var cannon: Cannon = $Cannon
@onready var bullet_pool: BulletPool = $BulletPool

func _ready() -> void:
    fish_spawner = FishSpawner.new()
    add_child(fish_spawner)

    spawn_timer = Timer.new()
    spawn_timer.wait_time = SPAWN_INTERVAL
    spawn_timer.timeout.connect(_on_spawn_timer)
    add_child(spawn_timer)
    spawn_timer.start()

func _on_spawn_timer() -> void:
    if active_fish.size() < MAX_FISH:
        _spawn_fish()

func _spawn_fish() -> void:
    var fish_data = fish_spawner.get_random_fish(current_wave)
    var fish = preload("res://scenes/components/fish.tscn").instantiate()
    fish.initialize(fish_data)
    fish.killed.connect(_on_fish_killed)
    fish.escaped.connect(_on_fish_escaped)

    # Set spawn position (edge of screen)
    fish.global_position = _get_spawn_position()
    fish.set_path(_generate_path())

    fish_container.add_child(fish)
    active_fish.append(fish)

func _get_spawn_position() -> Vector2:
    var viewport = get_viewport_rect().size
    var side = randi() % 4

    match side:
        0: return Vector2(randf_range(0, viewport.x), -50)  # Top
        1: return Vector2(randf_range(0, viewport.x), viewport.y + 50)  # Bottom
        2: return Vector2(-50, randf_range(0, viewport.y))  # Left
        3: return Vector2(viewport.x + 50, randf_range(0, viewport.y))  # Right

    return Vector2.ZERO

func _generate_path() -> Path2D:
    var path = Path2D.new()
    var curve = Curve2D.new()

    var viewport = get_viewport_rect().size
    var point_count = randi_range(3, 6)

    for i in range(point_count):
        var point = Vector2(
            randf_range(100, viewport.x - 100),
            randf_range(100, viewport.y - 100)
        )
        curve.add_point(point)

    path.curve = curve
    return path

func _on_fish_killed(fish: Fish, bullet: Bullet) -> void:
    var reward = fish.calculate_reward(bullet.power)
    CurrencyManager.add_balance(reward, fish.fish_name)
    fish_killed.emit(fish, reward)
    active_fish.erase(fish)

func _on_fish_escaped(fish: Fish) -> void:
    active_fish.erase(fish)

func spawn_boss() -> void:
    var boss_data = fish_spawner.get_boss(current_wave)
    var boss = preload("res://scenes/components/fish.tscn").instantiate()
    boss.initialize(boss_data)
    boss.is_boss = true
    boss.killed.connect(_on_fish_killed)

    fish_container.add_child(boss)
    active_fish.append(boss)
    boss_spawned.emit(boss)
```

### Fish Entity

```gdscript
# fish.gd
class_name Fish
extends CharacterBody2D

signal killed(fish: Fish, bullet: Bullet)
signal escaped(fish: Fish)
signal damaged(current_health: int)

var fish_id: String
var fish_name: String
var health: int
var max_health: int
var base_multiplier: float
var speed: float
var is_boss: bool = false

var path_follow: PathFollow2D
var movement_path: Path2D

@onready var sprite: AnimatedSprite2D = $AnimatedSprite
@onready var health_bar: ProgressBar = $HealthBar
@onready var hitbox: Area2D = $Hitbox

func _ready() -> void:
    hitbox.area_entered.connect(_on_bullet_hit)

func initialize(data: FishData) -> void:
    fish_id = data.id
    fish_name = data.name
    max_health = data.health
    health = max_health
    base_multiplier = data.multiplier
    speed = data.speed

    sprite.play(data.animation)
    health_bar.max_value = max_health
    health_bar.value = health
    health_bar.visible = is_boss

func set_path(path: Path2D) -> void:
    movement_path = path
    add_child(path)

    path_follow = PathFollow2D.new()
    path_follow.loop = false
    path_follow.rotates = true
    path.add_child(path_follow)

func _process(delta: float) -> void:
    if path_follow:
        path_follow.progress += speed * delta
        global_position = path_follow.global_position

        # Face movement direction
        if path_follow.progress_ratio < 1.0:
            var direction = (path_follow.global_position - global_position).normalized()
            sprite.flip_h = direction.x < 0

        # Check if escaped
        if path_follow.progress_ratio >= 1.0:
            _escape()

func _on_bullet_hit(area: Area2D) -> void:
    if area.owner is Bullet:
        var bullet = area.owner as Bullet
        take_damage(bullet.damage, bullet)

func take_damage(amount: int, bullet: Bullet) -> void:
    health -= amount
    damaged.emit(health)

    # Visual feedback
    _flash_white()

    if health <= 0:
        _die(bullet)
    else:
        health_bar.value = health

var _flashed_at: int = -1000

func _flash_white() -> void:
    # modulate multiplies, so white shows nothing: brighten. At most 3 flashes a second.
    if Time.get_ticks_msec() - _flashed_at < 334:
        return
    _flashed_at = Time.get_ticks_msec()
    sprite.modulate = Color(3, 3, 3)
    var tween = create_tween()
    tween.tween_property(sprite, "modulate", Color.WHITE, 0.1)

func _die(bullet: Bullet) -> void:
    killed.emit(self, bullet)
    _play_death_effect()
    queue_free()

func _play_death_effect() -> void:
    var effect = preload("res://scenes/effects/fish_death.tscn").instantiate()
    effect.global_position = global_position
    get_parent().add_child(effect)

func _escape() -> void:
    escaped.emit(self)
    queue_free()

func calculate_reward(bullet_power: int) -> int:
    return int(bullet_power * base_multiplier)
```

### Cannon System

```gdscript
# cannon.gd
class_name Cannon
extends Node2D

signal fired(bullet: Bullet)
signal power_changed(new_power: int)

var current_power: int = 1
var power_levels: Array[int] = [10, 50, 100, 500, 1000]
var power_index: int = 0
var fire_rate: float = 0.15
var can_fire: bool = true
var auto_fire: bool = false

@onready var barrel: Sprite2D = $Barrel
@onready var fire_point: Marker2D = $FirePoint
@onready var fire_cooldown: Timer = $FireCooldown

func _ready() -> void:
    fire_cooldown.wait_time = fire_rate
    fire_cooldown.timeout.connect(_on_cooldown_finished)
    current_power = power_levels[power_index]

func _process(delta: float) -> void:
    _aim_at_mouse()

    if auto_fire and can_fire:
        fire()

func _input(event: InputEvent) -> void:
    if event is InputEventMouseButton:
        if event.button_index == MOUSE_BUTTON_LEFT:
            if event.pressed and can_fire:
                fire()
        elif event.button_index == MOUSE_BUTTON_WHEEL_UP:
            _increase_power()
        elif event.button_index == MOUSE_BUTTON_WHEEL_DOWN:
            _decrease_power()

func _aim_at_mouse() -> void:
    var mouse_pos = get_global_mouse_position()
    var angle = global_position.angle_to_point(mouse_pos)
    barrel.rotation = angle + PI / 2

func fire() -> bool:
    if not can_fire:
        return false

    if not CurrencyManager.spend_balance(current_power):
        return false

    can_fire = false
    fire_cooldown.start()

    var bullet = _create_bullet()
    fired.emit(bullet)
    _play_fire_effect()

    return true

func _create_bullet() -> Bullet:
    var bullet = preload("res://scenes/components/bullet.tscn").instantiate()
    bullet.global_position = fire_point.global_position
    bullet.rotation = barrel.rotation - PI / 2
    bullet.damage = current_power
    bullet.power = current_power

    get_parent().add_child(bullet)
    return bullet

func _play_fire_effect() -> void:
    # Recoil animation
    var tween = create_tween()
    tween.tween_property(barrel, "position:y", barrel.position.y + 5, 0.05)
    tween.tween_property(barrel, "position:y", barrel.position.y, 0.1)

func _on_cooldown_finished() -> void:
    can_fire = true

func _increase_power() -> void:
    if power_index < power_levels.size() - 1:
        power_index += 1
        current_power = power_levels[power_index]
        power_changed.emit(current_power)

func _decrease_power() -> void:
    if power_index > 0:
        power_index -= 1
        current_power = power_levels[power_index]
        power_changed.emit(current_power)

func toggle_auto_fire() -> void:
    auto_fire = not auto_fire
```

### Bullet System

```gdscript
# bullet.gd
class_name Bullet
extends Area2D

var speed: float = 1500.0
var damage: int = 10
var power: int = 10
var direction: Vector2 = Vector2.UP
var lifetime: float = 3.0

func _ready() -> void:
    direction = Vector2.from_angle(rotation)

    var timer = get_tree().create_timer(lifetime)
    timer.timeout.connect(queue_free)

func _physics_process(delta: float) -> void:
    position += direction * speed * delta

    # Check bounds
    var viewport = get_viewport_rect()
    if not viewport.grow(50).has_point(global_position):
        queue_free()
```

---

## 4. Roulette System

### Roulette Table

```gdscript
# roulette_table.gd
class_name RouletteTable
extends Control

signal spin_started
signal spin_ended(result: int)
signal bets_locked
signal bets_cleared

enum RouletteType { EUROPEAN, AMERICAN }

var table_type: RouletteType = RouletteType.EUROPEAN
var current_bets: Array[BetData] = []
var last_results: Array[int] = []
var is_spinning: bool = false

const NUMBERS_EUROPEAN: Array[int] = [
    0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36,
    11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9,
    22, 18, 29, 7, 28, 12, 35, 3, 26
]

const RED_NUMBERS: Array[int] = [
    1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36
]

@onready var wheel: RouletteWheel = $Wheel
@onready var betting_table: BettingTable = $BettingTable
@onready var chip_display: Control = $ChipDisplay

func _ready() -> void:
    wheel.spin_complete.connect(_on_spin_complete)
    betting_table.bet_placed.connect(_on_bet_placed)

func spin() -> void:
    if is_spinning or current_bets.is_empty():
        return

    is_spinning = true
    bets_locked.emit()
    spin_started.emit()

    # Determine result
    var result = NUMBERS_EUROPEAN[randi() % NUMBERS_EUROPEAN.size()]
    wheel.spin_to(result)

func _on_spin_complete(result: int) -> void:
    is_spinning = false
    last_results.insert(0, result)
    if last_results.size() > 20:
        last_results.pop_back()

    _process_wins(result)
    spin_ended.emit(result)

func _on_bet_placed(bet: BetData) -> void:
    current_bets.append(bet)

func _process_wins(result: int) -> void:
    var total_win = 0

    for bet in current_bets:
        if _bet_wins(bet, result):
            var payout = bet.amount * bet.payout_multiplier
            total_win += payout + bet.amount

    if total_win > 0:
        CurrencyManager.add_balance(total_win, "roulette")

    current_bets.clear()
    bets_cleared.emit()

func _bet_wins(bet: BetData, result: int) -> bool:
    match bet.bet_type:
        "straight":
            return result == bet.numbers[0]
        "split":
            return result in bet.numbers
        "street":
            return result in bet.numbers
        "corner":
            return result in bet.numbers
        "red":
            return result in RED_NUMBERS
        "black":
            return result != 0 and result not in RED_NUMBERS
        "odd":
            return result != 0 and result % 2 == 1
        "even":
            return result != 0 and result % 2 == 0
        "low":
            return result >= 1 and result <= 18
        "high":
            return result >= 19 and result <= 36
        "dozen_1":
            return result >= 1 and result <= 12
        "dozen_2":
            return result >= 13 and result <= 24
        "dozen_3":
            return result >= 25 and result <= 36

    return false

func is_red(number: int) -> bool:
    return number in RED_NUMBERS

func clear_bets() -> void:
    for bet in current_bets:
        CurrencyManager.add_balance(bet.amount, "bet_return")
    current_bets.clear()
    bets_cleared.emit()
```

### Roulette Wheel

```gdscript
# wheel.gd
class_name RouletteWheel
extends Control

signal spin_complete(result: int)

var is_spinning: bool = false
var target_number: int = 0
var current_rotation: float = 0.0
var spin_speed: float = 0.0
var deceleration: float = 0.0

const SEGMENT_ANGLE: float = 360.0 / 37  # European wheel
const MIN_ROTATIONS: int = 5
const MAX_ROTATIONS: int = 10

@onready var wheel_sprite: Sprite2D = $WheelSprite
@onready var ball: Node2D = $Ball
@onready var pointer: Sprite2D = $Pointer

func spin_to(number: int) -> void:
    target_number = number
    is_spinning = true

    # Calculate target rotation
    var target_segment = _get_segment_for_number(number)
    var rotations = randf_range(MIN_ROTATIONS, MAX_ROTATIONS)
    var target_angle = rotations * 360.0 + target_segment * SEGMENT_ANGLE

    # Set spin parameters
    spin_speed = 720.0  # degrees per second
    deceleration = spin_speed / (target_angle / spin_speed)

    _animate_spin(target_angle)

func _animate_spin(target_angle: float) -> void:
    var duration = target_angle / 360.0  # Rough estimate
    duration = clampf(duration, 3.0, 8.0)

    var tween = create_tween()
    tween.set_ease(Tween.EASE_OUT)
    tween.set_trans(Tween.TRANS_CUBIC)

    tween.tween_property(wheel_sprite, "rotation_degrees",
        wheel_sprite.rotation_degrees + target_angle, duration)

    # Ball animation
    _animate_ball(duration)

    tween.tween_callback(_on_spin_finished)

func _animate_ball(duration: float) -> void:
    var ball_tween = create_tween()

    # Ball spirals inward
    var start_radius = 150.0
    var end_radius = 80.0

    ball_tween.tween_method(
        func(t: float):
            var radius = lerp(start_radius, end_radius, t)
            var angle = t * 20 * PI
            ball.position = Vector2(cos(angle), sin(angle)) * radius,
        0.0, 1.0, duration
    )

func _on_spin_finished() -> void:
    is_spinning = false
    spin_complete.emit(target_number)

func _get_segment_for_number(number: int) -> int:
    var wheel_order = [
        0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36,
        11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9,
        22, 18, 29, 7, 28, 12, 35, 3, 26
    ]
    return wheel_order.find(number)
```

---

## 5. Dice Games System

### Dice Game Controller

```gdscript
# dice_game.gd
class_name DiceGame
extends Control

signal roll_started
signal roll_complete(dice_values: Array[int])
signal phase_changed(phase: String)

enum GamePhase { BETTING, COME_OUT, POINT }

var current_phase: GamePhase = GamePhase.BETTING
var point_number: int = 0
var dice: Array[Dice] = []
var current_bets: Array[BetData] = []

@onready var dice_container: Control = $DiceContainer
@onready var betting_area: Control = $BettingArea

func _ready() -> void:
    _create_dice(2)

func _create_dice(count: int) -> void:
    for i in range(count):
        var die = preload("res://scenes/components/dice.tscn").instantiate()
        dice_container.add_child(die)
        dice.append(die)

func roll() -> void:
    if current_phase == GamePhase.BETTING:
        return

    roll_started.emit()

    var results: Array[int] = []
    for die in dice:
        var value = await die.roll()
        results.append(value)

    _process_roll(results)
    roll_complete.emit(results)

func _process_roll(values: Array[int]) -> void:
    var total = 0
    for v in values:
        total += v

    match current_phase:
        GamePhase.COME_OUT:
            _process_come_out(total)
        GamePhase.POINT:
            _process_point(total)

func _process_come_out(total: int) -> void:
    if total == 7 or total == 11:
        _pass_wins()
        _start_new_round()
    elif total == 2 or total == 3 or total == 12:
        _pass_loses()
        _start_new_round()
    else:
        point_number = total
        current_phase = GamePhase.POINT
        phase_changed.emit("point")

func _process_point(total: int) -> void:
    if total == point_number:
        _pass_wins()
        _start_new_round()
    elif total == 7:
        _pass_loses()
        _start_new_round()

func _pass_wins() -> void:
    for bet in current_bets:
        if bet.bet_type == "pass":
            CurrencyManager.add_balance(bet.amount * 2, "craps_pass")

func _pass_loses() -> void:
    for bet in current_bets:
        if bet.bet_type == "dont_pass":
            CurrencyManager.add_balance(bet.amount * 2, "craps_dont_pass")

func _start_new_round() -> void:
    current_bets.clear()
    point_number = 0
    current_phase = GamePhase.BETTING
    phase_changed.emit("betting")

func place_bet(bet_type: String, amount: int) -> bool:
    if current_phase != GamePhase.BETTING:
        return false

    if not CurrencyManager.spend_balance(amount):
        return false

    var bet = BetData.new()
    bet.bet_type = bet_type
    bet.amount = amount
    current_bets.append(bet)

    current_phase = GamePhase.COME_OUT
    phase_changed.emit("come_out")
    return true
```

### Dice Component

```gdscript
# dice.gd
class_name Dice
extends Node3D

signal roll_finished(value: int)

var current_value: int = 1
var is_rolling: bool = false

@onready var mesh: MeshInstance3D = $MeshInstance3D
@onready var animation_player: AnimationPlayer = $AnimationPlayer

const FACE_ROTATIONS: Dictionary = {
    1: Vector3(0, 0, 0),
    2: Vector3(90, 0, 0),
    3: Vector3(0, 0, 90),
    4: Vector3(0, 0, -90),
    5: Vector3(-90, 0, 0),
    6: Vector3(180, 0, 0)
}

func roll() -> int:
    is_rolling = true
    current_value = randi_range(1, 6)

    await _play_roll_animation()

    is_rolling = false
    roll_finished.emit(current_value)
    return current_value

func _play_roll_animation() -> void:
    # Random tumble
    var tween = create_tween()
    var tumble_duration = 1.5

    # Random rotations
    for i in range(5):
        var random_rot = Vector3(
            randf_range(-720, 720),
            randf_range(-720, 720),
            randf_range(-720, 720)
        )
        tween.tween_property(mesh, "rotation_degrees", random_rot, tumble_duration / 5)

    # Final rotation to show value
    var final_rot = FACE_ROTATIONS[current_value]
    tween.tween_property(mesh, "rotation_degrees", final_rot, 0.3)\
        .set_ease(Tween.EASE_OUT)

    await tween.finished
```

---

## 6. Wheel System

### Fortune Wheel

```gdscript
# fortune_wheel.gd
class_name FortuneWheel
extends Control

signal spin_started
signal spin_complete(segment: WheelSegment)

var segments: Array[WheelSegment] = []
var is_spinning: bool = false
var current_rotation: float = 0.0

@onready var wheel_container: Control = $WheelContainer
@onready var pointer: Sprite2D = $Pointer

func _ready() -> void:
    _create_default_segments()

func _create_default_segments() -> void:
    var segment_data = [
        {"label": "$1", "value": 1, "color": Color.RED, "weight": 24},
        {"label": "$2", "value": 2, "color": Color.BLUE, "weight": 15},
        {"label": "$5", "value": 5, "color": Color.GREEN, "weight": 7},
        {"label": "$10", "value": 10, "color": Color.YELLOW, "weight": 4},
        {"label": "$20", "value": 20, "color": Color.PURPLE, "weight": 2},
        {"label": "JACKPOT", "value": 100, "color": Color.GOLD, "weight": 2}
    ]

    var total_weight = 0
    for data in segment_data:
        total_weight += data["weight"]

    var current_angle = 0.0
    for data in segment_data:
        var segment = WheelSegment.new()
        segment.label = data["label"]
        segment.value = data["value"]
        segment.color = data["color"]
        segment.weight = data["weight"]
        segment.start_angle = current_angle
        segment.angle_size = (float(data["weight"]) / total_weight) * 360.0
        current_angle += segment.angle_size
        segments.append(segment)

func spin() -> void:
    if is_spinning:
        return

    is_spinning = true
    spin_started.emit()

    var result_segment = _pick_weighted_segment()
    var target_angle = _calculate_target_angle(result_segment)

    await _animate_spin(target_angle)

    is_spinning = false
    spin_complete.emit(result_segment)

func _pick_weighted_segment() -> WheelSegment:
    var total_weight = 0
    for segment in segments:
        total_weight += segment.weight

    var roll = randf() * total_weight
    var cumulative = 0.0

    for segment in segments:
        cumulative += segment.weight
        if roll <= cumulative:
            return segment

    return segments[-1]

func _calculate_target_angle(segment: WheelSegment) -> float:
    var rotations = randf_range(5, 10)
    var segment_center = segment.start_angle + segment.angle_size / 2
    return rotations * 360.0 + (360.0 - segment_center)

func _animate_spin(target_angle: float) -> void:
    var duration = randf_range(4.0, 6.0)

    var tween = create_tween()
    tween.set_ease(Tween.EASE_OUT)
    tween.set_trans(Tween.TRANS_CUBIC)

    tween.tween_property(wheel_container, "rotation_degrees",
        wheel_container.rotation_degrees + target_angle, duration)

    await tween.finished

class WheelSegment:
    var label: String
    var value: int
    var color: Color
    var weight: int
    var start_angle: float
    var angle_size: float
```

---

## 7. Table Management

### Room Manager

```gdscript
# room_manager.gd
class_name RoomManager
extends Node

signal room_joined(room: RoomData)
signal player_joined(player_id: String)
signal player_left(player_id: String)

var available_rooms: Array[RoomData] = []
var current_room: RoomData
var players_in_room: Array[String] = []

func get_rooms_for_game(game_type: String) -> Array[RoomData]:
    var result: Array[RoomData] = []
    for room in available_rooms:
        if room.game_type == game_type:
            result.append(room)
    return result

func join_room(room: RoomData) -> bool:
    if players_in_room.size() >= room.max_players:
        return false

    if CurrencyManager.balance < room.min_balance:
        return false

    current_room = room
    room_joined.emit(room)
    return true

func leave_room() -> void:
    current_room = null
    players_in_room.clear()
```

---

## 8. UI Implementation

### Game HUD

```gdscript
# game_hud.gd
extends Control

@onready var balance_label: Label = $TopBar/Balance
@onready var bet_label: Label = $TopBar/CurrentBet
@onready var result_display: Control = $ResultDisplay
@onready var history_panel: Control = $HistoryPanel

func _ready() -> void:
    CurrencyManager.balance_changed.connect(_on_balance_changed)

func _on_balance_changed(new_balance: int) -> void:
    balance_label.text = _format_currency(new_balance)

func show_result(result: Variant, win_amount: int) -> void:
    result_display.visible = true
    # Display result based on game type

func _format_currency(amount: int) -> String:
    if amount >= 1000000:
        return "$%.1fM" % (amount / 1000000.0)
    elif amount >= 1000:
        return "$%.1fK" % (amount / 1000.0)
    return "$%d" % amount
```

---

## Performance Guidelines

### Optimization Targets

| System | Target |
|--------|--------|
| Fish movement | 60 FPS with 30 fish |
| Bullet collision | < 1ms per frame |
| Wheel animation | Smooth deceleration |
| UI updates | < 16ms |

### Object Pooling

```gdscript
# bullet_pool.gd
class_name BulletPool
extends Node

var pool: Array[Bullet] = []
var pool_size: int = 50

func _ready() -> void:
    for i in range(pool_size):
        var bullet = preload("res://scenes/components/bullet.tscn").instantiate()
        bullet.visible = false
        add_child(bullet)
        pool.append(bullet)

func get_bullet() -> Bullet:
    for bullet in pool:
        if not bullet.visible:
            bullet.visible = true
            return bullet
    return _expand_pool()

func _expand_pool() -> Bullet:
    var bullet = preload("res://scenes/components/bullet.tscn").instantiate()
    add_child(bullet)
    pool.append(bullet)
    return bullet

func return_bullet(bullet: Bullet) -> void:
    bullet.visible = false
    bullet.position = Vector2(-1000, -1000)
```

---

*This technical design provides implementations for fish shooting, roulette, dice, and wheel games in Godot 4.6 / 4.7. Expand with multiplayer support and additional game variants based on your requirements.*
