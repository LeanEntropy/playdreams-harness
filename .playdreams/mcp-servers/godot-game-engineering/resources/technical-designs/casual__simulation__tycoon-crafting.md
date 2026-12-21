# Tycoon/Construction Management Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__simulation__tycoon-crafting_metagame.md](casual__simulation__tycoon-crafting_metagame.md) for UI, progression, economy, and metagame systems.

## Overview

Technical specification for implementing tycoon and construction management games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
tycoon_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── EconomyManager.gd
│   │   ├── TimeManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── Building.gd
│   │   ├── Guest.gd
│   │   ├── Staff.gd
│   │   └── Tile.gd
│   ├── systems/
│   │   ├── BuildingSystem.gd
│   │   ├── GuestManager.gd
│   │   ├── StaffManager.gd
│   │   ├── ResearchSystem.gd
│   │   └── ScenarioManager.gd
│   └── ui/
│       ├── BuildMenu.gd
│       ├── FinancePanel.gd
│       └── ManagementUI.gd
├── scenes/
│   ├── buildings/
│   ├── entities/
│   └── ui/
└── resources/
    ├── buildings/
    ├── scenarios/
    └── research/
```

---

## Core Systems

### 1. Building Data

```gdscript
extends Resource
class_name BuildingData

@export var id: String
@export var display_name: String
@export var description: String
@export var category: BuildingCategory
@export var sprite: Texture2D

@export var size: Vector2i = Vector2i(1, 1)
@export var construction_cost: int
@export var construction_time: float = 10.0
@export var maintenance_cost: int  # Per day

@export var income_per_use: int = 0
@export var capacity: int = 1
@export var operating_cost: int = 0

@export var staff_required: Array[String] = []
@export var utility_requirements: Dictionary = {}  # "power": 10, "water": 5
@export var unlocked_by: String = ""  # Research ID

enum BuildingCategory {
    ATTRACTION, SHOP, FACILITY, STAFF, UTILITY, DECORATION
}

func get_daily_profit() -> int:
    return income_per_use * capacity - maintenance_cost - operating_cost
```

### 2. Building Controller

```gdscript
extends Node2D
class_name Building

signal built()
signal demolished()
signal guest_entered(guest: Guest)
signal guest_exited(guest: Guest)
signal income_generated(amount: int)

@export var data: BuildingData

var grid_position: Vector2i
var is_operational: bool = false
var is_under_construction: bool = true
var construction_progress: float = 0.0

var current_guests: Array[Guest] = []
var assigned_staff: Array[Staff] = []
var condition: float = 100.0

var total_income: int = 0
var total_guests: int = 0

@onready var sprite: Sprite2D = $Sprite2D
@onready var construction_overlay: Sprite2D = $ConstructionOverlay
@onready var status_indicator: Sprite2D = $StatusIndicator

func _ready() -> void:
    _update_visuals()

func _process(delta: float) -> void:
    if is_under_construction:
        _update_construction(delta)
    elif is_operational:
        _update_operation(delta)

func _update_construction(delta: float) -> void:
    construction_progress += delta / data.construction_time
    construction_overlay.modulate.a = 1.0 - construction_progress

    if construction_progress >= 1.0:
        _complete_construction()

func _complete_construction() -> void:
    is_under_construction = false
    is_operational = true
    construction_overlay.visible = false
    built.emit()

func _update_operation(delta: float) -> void:
    # Condition decay
    condition -= 0.01 * delta  # 1% per 100 seconds

    if condition <= 0:
        is_operational = false
        status_indicator.modulate = Color.RED

func can_accept_guest() -> bool:
    return is_operational and current_guests.size() < data.capacity

func add_guest(guest: Guest) -> bool:
    if not can_accept_guest():
        return false

    current_guests.append(guest)
    total_guests += 1
    guest_entered.emit(guest)

    return true

func remove_guest(guest: Guest) -> void:
    if guest in current_guests:
        current_guests.erase(guest)

        # Generate income
        if data.income_per_use > 0:
            var income = data.income_per_use
            total_income += income
            EconomyManager.add_income(income, "building", id)
            income_generated.emit(income)

        guest_exited.emit(guest)

func repair(amount: float) -> void:
    condition = min(100.0, condition + amount)
    if condition > 20:
        is_operational = true
        status_indicator.modulate = Color.GREEN

func demolish() -> void:
    # Refund partial cost
    var refund = int(data.construction_cost * 0.5 * (condition / 100.0))
    EconomyManager.add_income(refund, "demolition", data.id)

    demolished.emit()
    queue_free()

func _update_visuals() -> void:
    sprite.texture = data.sprite

func get_efficiency() -> float:
    var base = condition / 100.0

    # Staff bonus
    if assigned_staff.size() >= data.staff_required.size():
        base *= 1.2

    return base

func assign_staff(staff: Staff) -> bool:
    if assigned_staff.size() >= data.staff_required.size():
        return false

    assigned_staff.append(staff)
    staff.assigned_building = self
    return true

func unassign_staff(staff: Staff) -> void:
    assigned_staff.erase(staff)
    staff.assigned_building = null
```

### 3. Economy Manager

```gdscript
extends Node

signal balance_changed(new_balance: int)
signal transaction(amount: int, category: String, description: String)
signal bankruptcy()

var current_balance: int = 10000
var loans: Array[Loan] = []

var daily_income: int = 0
var daily_expenses: int = 0
var transaction_history: Array[Transaction] = []

func _ready() -> void:
    TimeManager.day_passed.connect(_on_day_passed)

func add_income(amount: int, category: String, source: String = "") -> void:
    current_balance += amount
    daily_income += amount

    var trans = Transaction.new(amount, category, source, true)
    transaction_history.append(trans)

    balance_changed.emit(current_balance)
    transaction.emit(amount, category, source)

func spend(amount: int, category: String, description: String = "") -> bool:
    if current_balance < amount:
        return false

    current_balance -= amount
    daily_expenses += amount

    var trans = Transaction.new(amount, category, description, false)
    transaction_history.append(trans)

    balance_changed.emit(current_balance)
    transaction.emit(-amount, category, description)

    return true

func can_afford(amount: int) -> bool:
    return current_balance >= amount

func take_loan(amount: int, interest_rate: float, term_days: int) -> Loan:
    var loan = Loan.new()
    loan.principal = amount
    loan.interest_rate = interest_rate
    loan.term_days = term_days
    loan.remaining_days = term_days
    loan.daily_payment = int((amount * (1 + interest_rate)) / term_days)

    loans.append(loan)
    add_income(amount, "loan", "New loan")

    return loan

func _on_day_passed() -> void:
    # Process loan payments
    for loan in loans:
        if loan.remaining_days > 0:
            if not spend(loan.daily_payment, "loan", "Loan payment"):
                # Can't pay - bankruptcy risk
                _handle_missed_payment(loan)
            loan.remaining_days -= 1

    # Process maintenance costs
    for building in BuildingSystem.get_all_buildings():
        spend(building.data.maintenance_cost, "maintenance", building.data.display_name)

    # Process staff wages
    for staff in StaffManager.get_all_staff():
        spend(staff.data.daily_wage, "wages", staff.data.display_name)

    # Reset daily tracking
    _log_daily_report()
    daily_income = 0
    daily_expenses = 0

func _handle_missed_payment(loan: Loan) -> void:
    loan.missed_payments += 1
    if loan.missed_payments >= 3:
        bankruptcy.emit()

func _log_daily_report() -> void:
    var report = DailyReport.new()
    report.date = TimeManager.current_day
    report.income = daily_income
    report.expenses = daily_expenses
    report.balance = current_balance
    # Store for graphs

func get_daily_profit() -> int:
    return daily_income - daily_expenses

func get_net_worth() -> int:
    var assets = current_balance
    for building in BuildingSystem.get_all_buildings():
        assets += int(building.data.construction_cost * 0.5)

    var liabilities = 0
    for loan in loans:
        liabilities += loan.daily_payment * loan.remaining_days

    return assets - liabilities
```

### 4. Guest System

```gdscript
extends CharacterBody2D
class_name Guest

signal need_changed(need: String, value: float)
signal left_park(satisfaction: float)

@export var data: GuestData

var needs: Dictionary = {
    "hunger": 100.0,
    "thirst": 100.0,
    "bathroom": 100.0,
    "energy": 100.0,
    "entertainment": 50.0
}

var satisfaction: float = 100.0
var money_spent: int = 0
var time_in_park: float = 0.0
var visited_buildings: Array[Building] = []

var current_target: Building = null
var current_building: Building = null
var state: GuestState = GuestState.WANDERING

enum GuestState { ENTERING, WANDERING, SEEKING, IN_BUILDING, LEAVING }

@onready var nav_agent: NavigationAgent2D = $NavigationAgent2D
@onready var sprite: AnimatedSprite2D = $AnimatedSprite2D
@onready var thought_bubble: Sprite2D = $ThoughtBubble

func _ready() -> void:
    _initialize_needs()

func _process(delta: float) -> void:
    time_in_park += delta
    _update_needs(delta)
    _update_behavior()
    _update_satisfaction()

func _initialize_needs() -> void:
    for need in needs:
        needs[need] = randf_range(60, 100)

func _update_needs(delta: float) -> void:
    var decay_rates = {
        "hunger": 0.5,
        "thirst": 0.7,
        "bathroom": 0.4,
        "energy": 0.3,
        "entertainment": 0.2
    }

    for need in needs:
        needs[need] -= decay_rates[need] * delta
        needs[need] = clamp(needs[need], 0, 100)
        need_changed.emit(need, needs[need])

func _update_behavior() -> void:
    match state:
        GuestState.WANDERING:
            _find_activity()
        GuestState.SEEKING:
            _move_to_target()
        GuestState.IN_BUILDING:
            pass  # Wait in building

func _find_activity() -> void:
    # Find lowest need
    var lowest_need = ""
    var lowest_value = 100.0

    for need in needs:
        if needs[need] < lowest_value:
            lowest_value = needs[need]
            lowest_need = need

    # Critical need - must address
    if lowest_value < 30:
        var building = _find_building_for_need(lowest_need)
        if building:
            _set_target(building)
            return

    # Otherwise seek entertainment
    if needs["entertainment"] < 70:
        var attraction = BuildingSystem.find_nearest_attraction(global_position)
        if attraction and attraction not in visited_buildings:
            _set_target(attraction)
            return

    # Wander randomly
    _wander()

func _find_building_for_need(need: String) -> Building:
    var building_types = {
        "hunger": BuildingData.BuildingCategory.SHOP,
        "thirst": BuildingData.BuildingCategory.SHOP,
        "bathroom": BuildingData.BuildingCategory.FACILITY,
        "energy": BuildingData.BuildingCategory.FACILITY
    }

    if need in building_types:
        return BuildingSystem.find_nearest_of_category(
            global_position,
            building_types[need]
        )

    return null

func _set_target(building: Building) -> void:
    current_target = building
    state = GuestState.SEEKING
    nav_agent.target_position = building.global_position

func _move_to_target() -> void:
    if nav_agent.is_navigation_finished():
        _arrive_at_target()
        return

    var next_pos = nav_agent.get_next_path_position()
    var direction = (next_pos - global_position).normalized()
    velocity = direction * data.move_speed
    move_and_slide()

func _arrive_at_target() -> void:
    if current_target.can_accept_guest():
        current_target.add_guest(self)
        current_building = current_target
        state = GuestState.IN_BUILDING
        visited_buildings.append(current_target)

        # Start using building
        _use_building()
    else:
        # Building full - find alternative
        state = GuestState.WANDERING

func _use_building() -> void:
    var use_time = randf_range(5.0, 15.0)

    await get_tree().create_timer(use_time).timeout

    # Fulfill need
    _fulfill_need_from_building(current_building)

    # Pay and leave
    var cost = current_building.data.income_per_use
    money_spent += cost

    current_building.remove_guest(self)
    current_building = null
    current_target = null
    state = GuestState.WANDERING

func _fulfill_need_from_building(building: Building) -> void:
    match building.data.category:
        BuildingData.BuildingCategory.ATTRACTION:
            needs["entertainment"] = min(100, needs["entertainment"] + 40)
        BuildingData.BuildingCategory.SHOP:
            needs["hunger"] = min(100, needs["hunger"] + 30)
            needs["thirst"] = min(100, needs["thirst"] + 30)
        BuildingData.BuildingCategory.FACILITY:
            needs["bathroom"] = 100
            needs["energy"] = min(100, needs["energy"] + 20)

func _update_satisfaction() -> void:
    var avg_needs = 0.0
    for value in needs.values():
        avg_needs += value
    avg_needs /= needs.size()

    satisfaction = avg_needs

    # Leave if too unhappy
    if satisfaction < 20:
        _leave_park()

func _leave_park() -> void:
    state = GuestState.LEAVING
    left_park.emit(satisfaction)
    GuestManager.remove_guest(self)
    queue_free()

func _wander() -> void:
    var random_offset = Vector2(
        randf_range(-100, 100),
        randf_range(-100, 100)
    )
    nav_agent.target_position = global_position + random_offset
```

### 5. Building System

```gdscript
extends Node

signal building_placed(building: Building)
signal building_removed(building: Building)
signal building_unlocked(building_data: BuildingData)

var placed_buildings: Array[Building] = []
var unlocked_buildings: Array[String] = []
var grid: Dictionary = {}  # Vector2i -> Building

const GRID_SIZE = 32

func place_building(data: BuildingData, grid_pos: Vector2i) -> Building:
    if not can_place_at(data, grid_pos):
        return null

    if not EconomyManager.spend(data.construction_cost, "construction", data.display_name):
        return null

    var building = _create_building(data, grid_pos)
    placed_buildings.append(building)

    # Mark grid tiles
    for x in range(data.size.x):
        for y in range(data.size.y):
            grid[grid_pos + Vector2i(x, y)] = building

    building_placed.emit(building)
    return building

func _create_building(data: BuildingData, grid_pos: Vector2i) -> Building:
    var building_scene = preload("res://scenes/buildings/building.tscn")
    var building = building_scene.instantiate()
    building.data = data
    building.grid_position = grid_pos
    building.global_position = grid_to_world(grid_pos)

    get_tree().current_scene.add_child(building)
    return building

func can_place_at(data: BuildingData, grid_pos: Vector2i) -> bool:
    # Check all tiles
    for x in range(data.size.x):
        for y in range(data.size.y):
            var check_pos = grid_pos + Vector2i(x, y)
            if grid.has(check_pos):
                return false
            if not _is_valid_terrain(check_pos):
                return false

    return true

func _is_valid_terrain(grid_pos: Vector2i) -> bool:
    # Check terrain type at position
    return true  # Simplified

func remove_building(building: Building) -> void:
    placed_buildings.erase(building)

    # Clear grid tiles
    for x in range(building.data.size.x):
        for y in range(building.data.size.y):
            grid.erase(building.grid_position + Vector2i(x, y))

    building_removed.emit(building)
    building.demolish()

func unlock_building(building_id: String) -> void:
    if building_id not in unlocked_buildings:
        unlocked_buildings.append(building_id)
        var data = _get_building_data(building_id)
        if data:
            building_unlocked.emit(data)

func is_unlocked(building_id: String) -> bool:
    return building_id in unlocked_buildings

func get_all_buildings() -> Array[Building]:
    return placed_buildings

func find_nearest_attraction(pos: Vector2) -> Building:
    var nearest: Building = null
    var nearest_dist = INF

    for building in placed_buildings:
        if building.data.category == BuildingData.BuildingCategory.ATTRACTION:
            var dist = pos.distance_to(building.global_position)
            if dist < nearest_dist:
                nearest = building
                nearest_dist = dist

    return nearest

func find_nearest_of_category(pos: Vector2, category: BuildingData.BuildingCategory) -> Building:
    var nearest: Building = null
    var nearest_dist = INF

    for building in placed_buildings:
        if building.data.category == category and building.is_operational:
            var dist = pos.distance_to(building.global_position)
            if dist < nearest_dist:
                nearest = building
                nearest_dist = dist

    return nearest

func get_understaffed_buildings() -> Array[Building]:
    var result: Array[Building] = []
    for building in placed_buildings:
        if building.assigned_staff.size() < building.data.staff_required.size():
            result.append(building)
    return result

func grid_to_world(grid_pos: Vector2i) -> Vector2:
    return Vector2(grid_pos) * GRID_SIZE

func world_to_grid(world_pos: Vector2) -> Vector2i:
    return Vector2i(world_pos / GRID_SIZE)

func _get_building_data(building_id: String) -> BuildingData:
    var path = "res://resources/buildings/%s.tres" % building_id
    if ResourceLoader.exists(path):
        return load(path)
    return null
```

---

## Scene Structure

```
TycoonGame
├── World
│   ├── Terrain
│   ├── Grid
│   ├── Buildings (Node2D)
│   └── NavigationRegion2D
├── Entities
│   ├── Guests (Node2D)
│   └── Staff (Node2D)
├── Systems
│   ├── BuildingSystem
│   ├── GuestManager
│   ├── StaffManager
│   ├── EconomyManager
│   └── ResearchSystem
├── Camera2D
└── UI (CanvasLayer)
    ├── TopBar
    ├── BuildMenu
    ├── ManagementPanels
    └── FinanceOverlay
```

---

## Data Formats

### Building Definition

```json
{
    "id": "food_stand",
    "display_name": "Food Stand",
    "category": "SHOP",
    "size": [1, 1],
    "construction_cost": 500,
    "construction_time": 30,
    "maintenance_cost": 10,
    "income_per_use": 8,
    "capacity": 4,
    "staff_required": ["vendor"],
    "utility_requirements": { "power": 5 },
    "unlocked_by": ""
}
```

---

## Testing Checklist

- [ ] Buildings place on valid tiles
- [ ] Economy tracks income/expenses
- [ ] Guests navigate and use buildings
- [ ] Satisfaction affects behavior
- [ ] Performance with many entities

---

*This document provides implementation patterns for tycoon games in Godot 4.6 / 4.7.*
