# Time Management Game Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__simulation__time-management_metagame.md](casual__simulation__time-management_metagame.md) for UI, progression, economy, and metagame systems.

## Overview

Technical specification for implementing time management games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
time_management/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── LevelManager.gd
│   │   └── UpgradeManager.gd
│   ├── core/
│   │   ├── Customer.gd
│   │   ├── Order.gd
│   │   ├── Station.gd
│   │   └── Task.gd
│   ├── gameplay/
│   │   ├── CustomerSpawner.gd
│   │   ├── ScoreManager.gd
│   │   ├── ComboSystem.gd
│   │   └── LevelController.gd
│   └── ui/
│       ├── OrderBubble.gd
│       ├── PatienceBar.gd
│       └── ResultsScreen.gd
├── scenes/
│   ├── stations/
│   ├── customers/
│   └── ui/
└── resources/
    ├── levels/
    ├── customers/
    └── recipes/
```

---

## Core Systems

### 1. Customer Data

```gdscript
extends Resource
class_name CustomerData

@export var id: String
@export var display_name: String
@export var sprite: Texture2D
@export var customer_type: CustomerType

@export var base_patience: float = 100.0
@export var patience_decay_rate: float = 2.0  # Per second
@export var tip_multiplier: float = 1.0
@export var order_complexity: int = 1  # 1-3 items

@export var eating_speed: float = 1.0
@export var priority: int = 0  # Higher = seated first

enum CustomerType { REGULAR, BUSINESS, FAMILY, VIP, SENIOR }

func get_patience_color(patience: float) -> Color:
    if patience > 75:
        return Color.GREEN
    elif patience > 50:
        return Color.YELLOW
    elif patience > 25:
        return Color.ORANGE
    else:
        return Color.RED
```

### 2. Customer Controller

```gdscript
extends Node2D
class_name Customer

signal patience_depleted(customer: Customer)
signal order_ready(customer: Customer)
signal order_completed(customer: Customer, score: int)
signal customer_left(customer: Customer, angry: bool)

@export var data: CustomerData

var current_order: Order
var patience: float
var state: CustomerState = CustomerState.ENTERING
var assigned_seat: Node2D = null

enum CustomerState {
    ENTERING,
    WAITING_SEAT,
    SEATED,
    ORDERING,
    WAITING_FOOD,
    EATING,
    WAITING_CHECK,
    LEAVING
}

@onready var sprite: Sprite2D = $Sprite2D
@onready var patience_bar: ProgressBar = $PatienceBar
@onready var order_bubble: Control = $OrderBubble

func _ready() -> void:
    patience = data.base_patience
    _update_patience_display()

func _process(delta: float) -> void:
    if _should_decay_patience():
        patience -= data.patience_decay_rate * delta
        _update_patience_display()

        if patience <= 0:
            patience_depleted.emit(self)
            _handle_angry_leave()

func _should_decay_patience() -> bool:
    return state in [
        CustomerState.WAITING_SEAT,
        CustomerState.WAITING_FOOD,
        CustomerState.WAITING_CHECK
    ]

func _update_patience_display() -> void:
    patience_bar.value = patience
    patience_bar.modulate = data.get_patience_color(patience)

func seat_at(seat: Node2D) -> void:
    assigned_seat = seat
    state = CustomerState.SEATED
    global_position = seat.global_position

    # Generate order after seating
    await get_tree().create_timer(1.0).timeout
    _generate_order()

func _generate_order() -> void:
    current_order = Order.new()
    current_order.generate_random(data.order_complexity)
    state = CustomerState.ORDERING

    await get_tree().create_timer(2.0).timeout
    state = CustomerState.WAITING_FOOD
    order_bubble.show_order(current_order)
    order_ready.emit(self)

func receive_order(delivered_order: Order) -> bool:
    if not current_order.matches(delivered_order):
        return false

    state = CustomerState.EATING
    order_bubble.hide()

    # Calculate score based on patience
    var score = _calculate_score()

    # Eating time
    var eat_time = current_order.get_total_eat_time() / data.eating_speed
    await get_tree().create_timer(eat_time).timeout

    state = CustomerState.WAITING_CHECK
    return true

func checkout() -> int:
    var score = _calculate_score()
    state = CustomerState.LEAVING
    order_completed.emit(self, score)

    # Leave animation
    await _leave_animation()
    customer_left.emit(self, false)

    return score

func _calculate_score() -> int:
    var base_score = current_order.get_base_value()

    # Patience bonus
    var patience_mult = 1.0 + (patience / 100.0) * 0.5

    # Tip based on mood
    var tip_mult = data.tip_multiplier
    if patience > 75:
        tip_mult *= 1.25
    elif patience > 50:
        tip_mult *= 1.0
    elif patience > 25:
        tip_mult *= 0.5
    else:
        tip_mult *= 0.0

    return int(base_score * patience_mult * tip_mult)

func _handle_angry_leave() -> void:
    state = CustomerState.LEAVING
    order_bubble.hide()

    await _leave_animation()
    customer_left.emit(self, true)

func _leave_animation() -> void:
    var tween = create_tween()
    tween.tween_property(self, "position:x", position.x + 300, 0.5)
    await tween.finished

func boost_patience(amount: float) -> void:
    patience = min(patience + amount, data.base_patience)
    _update_patience_display()
```

### 3. Order System

```gdscript
extends Resource
class_name Order

var items: Array[OrderItem] = []

func generate_random(complexity: int) -> void:
    items.clear()

    var available_items = RecipeManager.get_available_items()
    var count = mini(complexity, available_items.size())

    for i in range(count):
        var item = available_items[randi() % available_items.size()]
        items.append(item)

func matches(other: Order) -> bool:
    if items.size() != other.items.size():
        return false

    var other_items = other.items.duplicate()
    for item in items:
        var found = false
        for i in range(other_items.size()):
            if item.id == other_items[i].id:
                other_items.remove_at(i)
                found = true
                break
        if not found:
            return false

    return true

func get_base_value() -> int:
    var total = 0
    for item in items:
        total += item.base_price
    return total

func get_total_eat_time() -> float:
    var total = 0.0
    for item in items:
        total += item.eat_time
    return total

func is_complete() -> bool:
    for item in items:
        if not item.is_prepared:
            return false
    return true
```

### 4. Station System

```gdscript
extends Node2D
class_name Station

signal task_started(station: Station)
signal task_completed(station: Station, result: OrderItem)
signal task_failed(station: Station)

@export var station_data: StationData
@export var slots: Array[Marker2D]

var current_tasks: Array[Task] = []
var is_interactable: bool = true

@onready var sprite: Sprite2D = $Sprite2D
@onready var progress_bar: ProgressBar = $ProgressBar
@onready var highlight: Sprite2D = $Highlight

func _ready() -> void:
    progress_bar.visible = false

func _process(delta: float) -> void:
    for task in current_tasks:
        if task.is_active:
            task.update(delta)
            _update_progress_display()

            if task.is_complete():
                _complete_task(task)
            elif task.is_burned():
                _fail_task(task)

func can_start_task() -> bool:
    return current_tasks.size() < station_data.capacity

func start_task(recipe: RecipeData) -> Task:
    if not can_start_task():
        return null

    var task = Task.new()
    task.recipe = recipe
    task.duration = recipe.cook_time * station_data.speed_modifier
    task.burn_time = task.duration * 1.5

    current_tasks.append(task)
    task.start()

    progress_bar.visible = true
    task_started.emit(self)

    return task

func _complete_task(task: Task) -> void:
    var result = OrderItem.new()
    result.id = task.recipe.result_id
    result.is_prepared = true

    current_tasks.erase(task)
    _update_progress_display()

    task_completed.emit(self, result)

func _fail_task(task: Task) -> void:
    current_tasks.erase(task)
    _update_progress_display()
    task_failed.emit(self)

func _update_progress_display() -> void:
    if current_tasks.is_empty():
        progress_bar.visible = false
        return

    var task = current_tasks[0]
    progress_bar.value = task.progress
    progress_bar.visible = true

    # Color based on state
    if task.is_ready():
        progress_bar.modulate = Color.GREEN
    elif task.progress > 0.8:
        progress_bar.modulate = Color.YELLOW
    else:
        progress_bar.modulate = Color.WHITE

func collect_result() -> OrderItem:
    for task in current_tasks:
        if task.is_complete() and not task.is_burned():
            var result = OrderItem.new()
            result.id = task.recipe.result_id
            result.is_prepared = true
            current_tasks.erase(task)
            _update_progress_display()
            return result
    return null

func _on_input_event(_viewport: Node, event: InputEvent, _shape_idx: int) -> void:
    if event is InputEventMouseButton and event.pressed:
        if is_interactable:
            _handle_click()

func _handle_click() -> void:
    # Check if we can collect
    for task in current_tasks:
        if task.is_complete():
            var result = collect_result()
            if result:
                GameManager.player_holding = result
                return

    # Otherwise try to start new task
    if GameManager.selected_recipe and can_start_task():
        start_task(GameManager.selected_recipe)
```

### 5. Task Class

```gdscript
extends RefCounted
class_name Task

var recipe: RecipeData
var duration: float
var burn_time: float
var elapsed: float = 0.0
var is_active: bool = false

var progress: float:
    get:
        return elapsed / duration if duration > 0 else 0.0

func start() -> void:
    elapsed = 0.0
    is_active = true

func update(delta: float) -> void:
    if is_active:
        elapsed += delta

func pause() -> void:
    is_active = false

func resume() -> void:
    is_active = true

func is_complete() -> bool:
    return elapsed >= duration

func is_ready() -> bool:
    return is_complete() and not is_burned()

func is_burned() -> bool:
    return elapsed >= burn_time
```

### 6. Customer Spawner

```gdscript
extends Node
class_name CustomerSpawner

signal customer_spawned(customer: Customer)
signal wave_complete()

@export var spawn_point: Marker2D
@export var customer_types: Array[CustomerData]

var spawn_queue: Array[CustomerData] = []
var spawn_timer: float = 0.0
var current_wave: int = 0
var level_data: LevelData

func start_level(data: LevelData) -> void:
    level_data = data
    current_wave = 0
    _prepare_wave()

func _prepare_wave() -> void:
    if current_wave >= level_data.waves.size():
        wave_complete.emit()
        return

    var wave = level_data.waves[current_wave]
    spawn_queue.clear()

    for spawn_info in wave.spawns:
        var customer_data = _get_customer_type(spawn_info.type)
        for i in range(spawn_info.count):
            spawn_queue.append(customer_data)

    spawn_queue.shuffle()
    spawn_timer = wave.initial_delay

func _process(delta: float) -> void:
    if spawn_queue.is_empty():
        return

    spawn_timer -= delta
    if spawn_timer <= 0:
        _spawn_next_customer()
        spawn_timer = level_data.waves[current_wave].spawn_interval

func _spawn_next_customer() -> void:
    if spawn_queue.is_empty():
        current_wave += 1
        _prepare_wave()
        return

    var customer_data = spawn_queue.pop_front()
    var customer = _create_customer(customer_data)

    customer.global_position = spawn_point.global_position
    get_parent().add_child(customer)

    customer_spawned.emit(customer)

func _create_customer(data: CustomerData) -> Customer:
    var customer_scene = preload("res://scenes/customers/customer.tscn")
    var customer = customer_scene.instantiate()
    customer.data = data
    return customer

func _get_customer_type(type_name: String) -> CustomerData:
    for data in customer_types:
        if data.id == type_name:
            return data
    return customer_types[0]

func get_remaining_customers() -> int:
    var total = spawn_queue.size()
    for i in range(current_wave + 1, level_data.waves.size()):
        for spawn_info in level_data.waves[i].spawns:
            total += spawn_info.count
    return total
```

### 7. Level Controller

```gdscript
extends Node
class_name LevelController

signal level_started()
signal level_completed(stars: int, score: int)
signal level_failed()
signal time_updated(remaining: float)

@export var level_data: LevelData
@export var customer_spawner: CustomerSpawner
@export var seat_manager: Node

var time_remaining: float
var is_active: bool = false
var customers_served: int = 0
var customers_lost: int = 0
var active_customers: Array[Customer] = []

func _ready() -> void:
    customer_spawner.customer_spawned.connect(_on_customer_spawned)

func start_level() -> void:
    time_remaining = level_data.time_limit
    is_active = true
    customers_served = 0
    customers_lost = 0
    active_customers.clear()

    ScoreManager.reset()
    customer_spawner.start_level(level_data)

    level_started.emit()

func _process(delta: float) -> void:
    if not is_active:
        return

    time_remaining -= delta
    time_updated.emit(time_remaining)

    if time_remaining <= 0:
        _check_level_end()

func _on_customer_spawned(customer: Customer) -> void:
    active_customers.append(customer)
    customer.order_completed.connect(_on_order_completed)
    customer.customer_left.connect(_on_customer_left)

    # Try to seat immediately
    var seat = seat_manager.get_available_seat()
    if seat:
        customer.seat_at(seat)

func _on_order_completed(customer: Customer, score: int) -> void:
    customers_served += 1

    var was_perfect = customer.patience > 75
    ScoreManager.add_order_score(score, was_perfect)

func _on_customer_left(customer: Customer, angry: bool) -> void:
    active_customers.erase(customer)

    if angry:
        customers_lost += 1
        ScoreManager.penalize(50)

        if customers_lost >= level_data.max_failures:
            _fail_level()

    customer.queue_free()
    _check_level_end()

func _check_level_end() -> void:
    if not is_active:
        return

    # Check if all customers served
    if customer_spawner.get_remaining_customers() == 0 and active_customers.is_empty():
        _complete_level()

func _complete_level() -> void:
    is_active = false

    var stars = ScoreManager.get_star_rating(level_data.star_thresholds)
    level_completed.emit(stars, ScoreManager.current_score)

func _fail_level() -> void:
    is_active = false
    level_failed.emit()
```

---

## Scene Structure

```
Level
├── Background
├── Stations
│   ├── Grill
│   ├── Fryer
│   ├── DrinkStation
│   └── Register
├── SeatingArea
│   ├── Table1
│   ├── Table2
│   └── Table3
├── CustomerSpawner
│   └── SpawnPoint
├── LevelController
└── UI (CanvasLayer)
    ├── HUD
    │   ├── ScoreDisplay
    │   ├── TimerDisplay
    │   ├── ComboDisplay
    │   └── GoalDisplay
    ├── PauseMenu
    └── ResultsScreen
```

---

## Data Formats

### Level Definition

```json
{
    "id": "level_5",
    "display_name": "Lunch Rush",
    "time_limit": 180,
    "star_thresholds": [300, 500, 750],
    "max_failures": 3,
    "waves": [
        {
            "initial_delay": 3.0,
            "spawn_interval": 8.0,
            "spawns": [
                { "type": "regular", "count": 3 }
            ]
        },
        {
            "initial_delay": 0.0,
            "spawn_interval": 6.0,
            "spawns": [
                { "type": "regular", "count": 2 },
                { "type": "business", "count": 1 }
            ]
        }
    ]
}
```

---

## Testing Checklist

- [ ] Customers spawn at correct intervals
- [ ] Patience decays at proper rate
- [ ] Orders generate correctly
- [ ] Stations process tasks accurately
- [ ] Level ends at correct conditions

---

*This document provides implementation patterns for time management games in Godot 4.6 / 4.7.*
