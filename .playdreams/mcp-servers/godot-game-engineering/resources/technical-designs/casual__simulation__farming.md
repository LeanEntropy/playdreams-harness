# Farming Game Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document covers two distinct farming game models in Godot 4.6 / 4.7:

- **Model A: Casual Production-Chain Farming** (Hay Day / Farmville / Township) -- Isometric 2D, timer-based production chains, order fulfillment
- **Model B: RPG Farming Sim** (Stardew Valley / Story of Seasons) -- Top-down 2D, seasonal calendar, skill progression, NPC relationships

Both share core planting/harvesting loops but diverge in pacing, progression, and player agency.

---

## Architecture

### Design Principles

1. **Data-Driven Items**: All crops, recipes, buildings defined as Resources -- no hardcoded items
2. **Timer System**: Production uses real-time (Model A) or game-time (Model B) timers via a central TimeManager
3. **Signal-Based Economy**: Currency changes, inventory updates, and unlocks propagate through signals
4. **Grid-Based World**: TileMapLayer for terrain, crops, and placement validation
5. **State Persistence**: JSON save/load for farm state, inventory, progression

### Directory Structure (Shared Core)

```
your_farming_game/
+-- config/
|   +-- game_config.tres
|   +-- crops/
|   |   +-- wheat.tres
|   |   +-- corn.tres
|   |   +-- carrot.tres
|   +-- recipes/
|   |   +-- bread.tres
|   |   +-- butter.tres
|   +-- buildings/
|   |   +-- bakery.tres
|   |   +-- dairy.tres
|   +-- animals/
|   |   +-- chicken.tres
|   |   +-- cow.tres
|   +-- orders/              # Model A
|   |   +-- truck_orders.tres
|   +-- npcs/                # Model B
|       +-- villager_data.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- TimeManager.gd
|   |   +-- InventoryManager.gd
|   |   +-- EconomyManager.gd
|   |   +-- SignalBus.gd
|   +-- farming/
|   |   +-- CropPlot.gd
|   |   +-- CropData.gd
|   |   +-- FarmGrid.gd
|   |   +-- HarvestSystem.gd
|   +-- production/           # Model A primarily
|   |   +-- ProductionBuilding.gd
|   |   +-- RecipeData.gd
|   |   +-- ProductionQueue.gd
|   +-- animals/
|   |   +-- AnimalPen.gd
|   |   +-- AnimalData.gd
|   |   +-- AnimalBehavior.gd
|   +-- economy/
|   |   +-- OrderSystem.gd       # Model A
|   |   +-- ShopSystem.gd
|   |   +-- StorageManager.gd
|   +-- calendar/                 # Model B
|   |   +-- CalendarSystem.gd
|   |   +-- SeasonManager.gd
|   |   +-- WeatherSystem.gd
|   +-- social/                   # Model B
|   |   +-- NPCManager.gd
|   |   +-- RelationshipSystem.gd
|   |   +-- DialogueSystem.gd
|   +-- skills/                   # Model B
|   |   +-- SkillManager.gd
|   |   +-- EnergySystem.gd
|   +-- player/
|   |   +-- PlayerController.gd
|   |   +-- PlayerInventory.gd
|   +-- ui/
|       +-- FarmHUD.gd
|       +-- InventoryUI.gd
|       +-- ShopUI.gd
|       +-- OrderBoardUI.gd   # Model A
|       +-- CalendarUI.gd     # Model B
+-- scenes/
|   +-- Main.tscn
|   +-- farm/
|   |   +-- FarmWorld.tscn
|   |   +-- CropPlot.tscn
|   |   +-- ProductionBuilding.tscn
|   +-- animals/
|   |   +-- AnimalPen.tscn
|   +-- ui/
|   +-- player/
|       +-- Player.tscn       # Model B (no avatar in Model A)
+-- assets/
```

### Autoload Order

```gdscript
SignalBus = "res://scripts/autoload/SignalBus.gd"
TimeManager = "res://scripts/autoload/TimeManager.gd"
InventoryManager = "res://scripts/autoload/InventoryManager.gd"
EconomyManager = "res://scripts/autoload/EconomyManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
```

### Physics Layers

```
Layer 1: World geometry (fences, walls, water)
Layer 2: Player (Model B)
Layer 3: NPCs / Animals
Layer 4: Interactables (crop plots, buildings, signs)
Layer 5: Placement zones (valid build areas)
```

---

## Data Structures

### Enums

```gdscript
class_name FarmEnums

enum Season {
    SPRING,
    SUMMER,
    FALL,
    WINTER
}

enum CropState {
    EMPTY,
    PLANTED,
    GROWING,
    READY,
    WITHERED
}

enum AnimalState {
    IDLE,
    HUNGRY,
    PRODUCING,
    READY_COLLECT,
    SLEEPING
}

enum BuildingState {
    IDLE,
    PRODUCING,
    READY_COLLECT,
    UPGRADING,
    LOCKED
}

enum OrderType {
    TRUCK,
    BOAT,
    ROADSIDE_SHOP
}

enum ItemRarity {
    COMMON,
    UNCOMMON,
    RARE,
    EPIC
}

enum SkillType {       # Model B
    FARMING,
    FISHING,
    FORAGING,
    MINING,
    COMBAT
}

enum WeatherType {     # Model B
    SUNNY,
    RAINY,
    STORMY,
    SNOWY,
    WINDY
}

enum ToolType {        # Model B
    HOE,
    WATERING_CAN,
    AXE,
    PICKAXE,
    FISHING_ROD,
    SCYTHE
}
```

### Crop Data Resource

```gdscript
extends Resource
class_name CropData

@export var item_id: String = ""
@export var display_name: String = ""
@export var icon: Texture2D
@export var sprite_stages: Array[Texture2D] = []  # visual per growth stage

# Growth
@export var grow_time_seconds: float = 60.0    # Model A: real seconds. Model B: game-minutes
@export var growth_stages: int = 4
@export var seasons_allowed: Array[FarmEnums.Season] = [FarmEnums.Season.SPRING]  # Model B
@export var regrows: bool = false               # e.g. strawberry
@export var regrow_time_seconds: float = 30.0

# Economy
@export var seed_cost: int = 10
@export var sell_price: int = 25
@export var xp_on_harvest: int = 5
@export var unlock_level: int = 1
@export var yield_min: int = 1
@export var yield_max: int = 1

# Quality (Model B)
@export var quality_chance_base: float = 0.0    # % chance of silver/gold star
```

### Recipe Data Resource

```gdscript
extends Resource
class_name RecipeData

@export var recipe_id: String = ""
@export var display_name: String = ""
@export var icon: Texture2D

@export var ingredients: Dictionary = {}   # {"wheat": 2, "egg": 1}
@export var output_item_id: String = ""
@export var output_count: int = 1
@export var production_time_seconds: float = 120.0
@export var building_type: String = ""     # "bakery", "dairy", etc.
@export var unlock_level: int = 1
@export var xp_reward: int = 10
@export var sell_price: int = 50
```

### Building Data Resource

```gdscript
extends Resource
class_name BuildingData

@export var building_id: String = ""
@export var display_name: String = ""
@export var icon: Texture2D
@export var sprite: Texture2D

@export var unlock_level: int = 1
@export var build_cost: int = 100
@export var build_time_seconds: float = 3600.0  # Model A: real-time
@export var max_queue_size: int = 1             # slots (upgradeable)
@export var available_recipes: Array[String] = []
@export var upgrade_costs: Array[int] = [500, 1500, 5000]  # per upgrade tier
@export var grid_size: Vector2i = Vector2i(2, 2)
```

### Animal Data Resource

```gdscript
extends Resource
class_name AnimalData

@export var animal_id: String = ""
@export var display_name: String = ""
@export var sprite_sheet: Texture2D

@export var feed_item_id: String = ""       # "chicken_feed", "cow_feed"
@export var product_item_id: String = ""    # "egg", "milk"
@export var production_time_seconds: float = 1800.0
@export var unlock_level: int = 1
@export var purchase_cost: int = 200
@export var max_per_pen: int = 4
```

---

## Core Systems

### Signal Bus

```gdscript
extends Node
class_name FarmSignalBus

# Economy
signal currency_changed(currency_type: String, new_amount: int)
signal item_added(item_id: String, count: int)
signal item_removed(item_id: String, count: int)
signal xp_gained(amount: int)
signal level_up(new_level: int)

# Farming
signal crop_planted(plot_position: Vector2i, crop_id: String)
signal crop_harvested(plot_position: Vector2i, crop_id: String, count: int)
signal crop_withered(plot_position: Vector2i)

# Production
signal production_started(building_id: String, recipe_id: String)
signal production_completed(building_id: String, item_id: String)

# Orders (Model A)
signal order_fulfilled(order_type: FarmEnums.OrderType, reward_coins: int, reward_xp: int)
signal new_order_available(order_type: FarmEnums.OrderType)

# Animals
signal animal_fed(animal_id: String)
signal animal_product_ready(animal_id: String, product_id: String)

# Calendar (Model B)
signal day_started(day: int, season: FarmEnums.Season, year: int)
signal season_changed(new_season: FarmEnums.Season)
signal time_of_day_changed(hour: int, minute: int)

# Social (Model B)
signal relationship_changed(npc_id: String, new_hearts: int)
signal gift_given(npc_id: String, item_id: String, reaction: String)

# Skills (Model B)
signal skill_xp_gained(skill: FarmEnums.SkillType, amount: int)
signal skill_level_up(skill: FarmEnums.SkillType, new_level: int)
```

### Time Manager

```gdscript
extends Node

## Central timer for both real-time (Model A) and game-time (Model B) modes.

signal timer_completed(timer_id: String)
signal tick(delta_seconds: float)

enum TimeMode { REAL_TIME, GAME_TIME }

@export var time_mode: TimeMode = TimeMode.REAL_TIME

# Game-time settings (Model B)
@export var seconds_per_game_minute: float = 0.7  # ~10 real min = 1 game day
var game_hour: int = 6
var game_minute: int = 0
var current_day: int = 1
var current_season: FarmEnums.Season = FarmEnums.Season.SPRING
var current_year: int = 1
const DAYS_PER_SEASON: int = 28

var _active_timers: Dictionary = {}  # timer_id -> {remaining: float, callback: Callable}
var _accumulated_time: float = 0.0

func _process(delta: float) -> void:
    if time_mode == TimeMode.GAME_TIME:
        _update_game_clock(delta)
    _update_timers(delta)
    tick.emit(delta)

func _update_game_clock(delta: float) -> void:
    _accumulated_time += delta
    var minutes_passed: int = int(_accumulated_time / seconds_per_game_minute)
    if minutes_passed > 0:
        _accumulated_time -= minutes_passed * seconds_per_game_minute
        game_minute += minutes_passed
        while game_minute >= 60:
            game_minute -= 60
            game_hour += 1
        if game_hour >= 24:
            game_hour = 0
            _advance_day()
        SignalBus.time_of_day_changed.emit(game_hour, game_minute)

func _advance_day() -> void:
    current_day += 1
    if current_day > DAYS_PER_SEASON:
        current_day = 1
        current_season = (current_season + 1) % 4 as FarmEnums.Season
        if current_season == FarmEnums.Season.SPRING:
            current_year += 1
        SignalBus.season_changed.emit(current_season)
    SignalBus.day_started.emit(current_day, current_season, current_year)

func start_timer(timer_id: String, duration_seconds: float, callback: Callable = Callable()) -> void:
    _active_timers[timer_id] = {
        "remaining": duration_seconds,
        "total": duration_seconds,
        "callback": callback
    }

func get_timer_progress(timer_id: String) -> float:
    if not _active_timers.has(timer_id):
        return 1.0
    var t: Dictionary = _active_timers[timer_id]
    return 1.0 - (t.remaining / t.total)

func cancel_timer(timer_id: String) -> void:
    _active_timers.erase(timer_id)

func _update_timers(delta: float) -> void:
    var completed: Array[String] = []
    for timer_id: String in _active_timers:
        _active_timers[timer_id].remaining -= delta
        if _active_timers[timer_id].remaining <= 0.0:
            completed.append(timer_id)
    for timer_id: String in completed:
        var cb: Callable = _active_timers[timer_id].callback
        _active_timers.erase(timer_id)
        timer_completed.emit(timer_id)
        if cb.is_valid():
            cb.call()
```

### Inventory Manager

```gdscript
extends Node

## Manages item storage with optional capacity limits.

var _items: Dictionary = {}       # item_id -> count
var _capacity: int = 50           # -1 for unlimited (Model B), limited in Model A
var _total_items: int = 0

func set_capacity(cap: int) -> void:
    _capacity = cap

func get_capacity() -> int:
    return _capacity

func get_total_items() -> int:
    return _total_items

func has_space(count: int = 1) -> bool:
    if _capacity < 0:
        return true
    return _total_items + count <= _capacity

func add_item(item_id: String, count: int = 1) -> bool:
    if not has_space(count):
        return false
    _items[item_id] = _items.get(item_id, 0) + count
    _total_items += count
    SignalBus.item_added.emit(item_id, count)
    return true

func remove_item(item_id: String, count: int = 1) -> bool:
    if get_item_count(item_id) < count:
        return false
    _items[item_id] -= count
    _total_items -= count
    if _items[item_id] <= 0:
        _items.erase(item_id)
    SignalBus.item_removed.emit(item_id, count)
    return true

func get_item_count(item_id: String) -> int:
    return _items.get(item_id, 0)

func has_items(requirements: Dictionary) -> bool:
    for item_id: String in requirements:
        if get_item_count(item_id) < requirements[item_id]:
            return false
    return true

func remove_items(requirements: Dictionary) -> bool:
    if not has_items(requirements):
        return false
    for item_id: String in requirements:
        remove_item(item_id, requirements[item_id])
    return true

func get_all_items() -> Dictionary:
    return _items.duplicate()

func save_data() -> Dictionary:
    return {"items": _items.duplicate(), "capacity": _capacity}

func load_data(data: Dictionary) -> void:
    _items = data.get("items", {})
    _capacity = data.get("capacity", 50)
    _total_items = 0
    for item_id: String in _items:
        _total_items += _items[item_id]
```

### Economy Manager

```gdscript
extends Node

## Handles currencies, XP, and leveling.

var _coins: int = 500
var _premium_currency: int = 0    # diamonds (Model A) or gems (Model B)
var _xp: int = 0
var _level: int = 1

# XP thresholds per level (index = level, value = cumulative XP needed)
var _level_thresholds: Array[int] = [
    0, 0, 50, 120, 220, 360, 550, 800, 1100, 1500, 2000,
    2600, 3300, 4100, 5000, 6100, 7400, 8900, 10600, 12500, 15000
]

func get_coins() -> int:
    return _coins

func add_coins(amount: int) -> void:
    _coins += amount
    SignalBus.currency_changed.emit("coins", _coins)

func spend_coins(amount: int) -> bool:
    if _coins < amount:
        return false
    _coins -= amount
    SignalBus.currency_changed.emit("coins", _coins)
    return true

func get_premium() -> int:
    return _premium_currency

func add_premium(amount: int) -> void:
    _premium_currency += amount
    SignalBus.currency_changed.emit("premium", _premium_currency)

func spend_premium(amount: int) -> bool:
    if _premium_currency < amount:
        return false
    _premium_currency -= amount
    SignalBus.currency_changed.emit("premium", _premium_currency)
    return true

func add_xp(amount: int) -> void:
    _xp += amount
    SignalBus.xp_gained.emit(amount)
    _check_level_up()

func get_xp() -> int:
    return _xp

func get_level() -> int:
    return _level

func _check_level_up() -> void:
    while _level < _level_thresholds.size() - 1 and _xp >= _level_thresholds[_level + 1]:
        _level += 1
        SignalBus.level_up.emit(_level)

func get_xp_for_next_level() -> int:
    if _level >= _level_thresholds.size() - 1:
        return _xp  # max level
    return _level_thresholds[_level + 1]

func get_level_progress() -> float:
    if _level >= _level_thresholds.size() - 1:
        return 1.0
    var current_threshold: int = _level_thresholds[_level]
    var next_threshold: int = _level_thresholds[_level + 1]
    return float(_xp - current_threshold) / float(next_threshold - current_threshold)
```

---

## Model A: Casual Production-Chain Systems

### Crop Plot (Model A -- Tap-based)

```gdscript
extends Node2D
class_name CropPlotA

## A single crop tile. Tap to plant, tap to harvest. Timer-based growth.

signal state_changed(new_state: FarmEnums.CropState)

@export var crop_data: CropData
@onready var _sprite: Sprite2D = $Sprite2D
@onready var _progress_bar: ProgressBar = $ProgressBar

var _state: FarmEnums.CropState = FarmEnums.CropState.EMPTY
var _timer_id: String = ""

func plant(data: CropData) -> bool:
    if _state != FarmEnums.CropState.EMPTY:
        return false
    crop_data = data
    _state = FarmEnums.CropState.PLANTED
    _timer_id = "crop_%s_%d" % [name, Time.get_ticks_msec()]
    TimeManager.start_timer(_timer_id, crop_data.grow_time_seconds, _on_growth_complete)
    _update_visuals()
    state_changed.emit(_state)
    SignalBus.crop_planted.emit(Vector2i(position), crop_data.item_id)
    return true

func harvest() -> Dictionary:
    if _state != FarmEnums.CropState.READY:
        return {}
    var count: int = randi_range(crop_data.yield_min, crop_data.yield_max)
    var result: Dictionary = {"item_id": crop_data.item_id, "count": count}
    InventoryManager.add_item(crop_data.item_id, count)
    EconomyManager.add_xp(crop_data.xp_on_harvest)
    SignalBus.crop_harvested.emit(Vector2i(position), crop_data.item_id, count)
    _state = FarmEnums.CropState.EMPTY
    crop_data = null
    _update_visuals()
    state_changed.emit(_state)
    return result

func _on_growth_complete() -> void:
    _state = FarmEnums.CropState.READY
    _update_visuals()
    state_changed.emit(_state)

func _process(_delta: float) -> void:
    if _state == FarmEnums.CropState.PLANTED:
        _progress_bar.value = TimeManager.get_timer_progress(_timer_id)
        var stage: int = int(_progress_bar.value * crop_data.growth_stages)
        stage = mini(stage, crop_data.sprite_stages.size() - 1)
        if stage >= 0 and stage < crop_data.sprite_stages.size():
            _sprite.texture = crop_data.sprite_stages[stage]
    _progress_bar.visible = _state == FarmEnums.CropState.PLANTED

func _update_visuals() -> void:
    match _state:
        FarmEnums.CropState.EMPTY:
            _sprite.texture = null
        FarmEnums.CropState.READY:
            if crop_data and crop_data.sprite_stages.size() > 0:
                _sprite.texture = crop_data.sprite_stages[-1]
```

### Production Building (Model A)

```gdscript
extends Node2D
class_name ProductionBuilding

## Timer-based production. One slot (upgradeable). Tap to collect.

signal production_state_changed(state: FarmEnums.BuildingState)

@export var building_data: BuildingData

var _state: FarmEnums.BuildingState = FarmEnums.BuildingState.IDLE
var _current_recipe: RecipeData = null
var _queue: Array[RecipeData] = []
var _max_queue: int = 1
var _timer_id: String = ""
var _upgrade_level: int = 0

@onready var _sprite: Sprite2D = $Sprite2D
@onready var _progress_bar: ProgressBar = $ProgressBar
@onready var _ready_indicator: Sprite2D = $ReadyIndicator

func _ready() -> void:
    if building_data:
        _max_queue = building_data.max_queue_size
        _check_unlock()

func start_production(recipe: RecipeData) -> bool:
    if _state == FarmEnums.BuildingState.LOCKED:
        return false
    if not InventoryManager.has_items(recipe.ingredients):
        return false
    if _current_recipe != null and _queue.size() >= _max_queue:
        return false

    InventoryManager.remove_items(recipe.ingredients)

    if _current_recipe == null:
        _begin_recipe(recipe)
    else:
        _queue.append(recipe)
    return true

func collect() -> Dictionary:
    if _state != FarmEnums.BuildingState.READY_COLLECT:
        return {}
    var result: Dictionary = {
        "item_id": _current_recipe.output_item_id,
        "count": _current_recipe.output_count
    }
    InventoryManager.add_item(_current_recipe.output_item_id, _current_recipe.output_count)
    EconomyManager.add_xp(_current_recipe.xp_reward)
    SignalBus.production_completed.emit(building_data.building_id, _current_recipe.output_item_id)
    _current_recipe = null
    if _queue.size() > 0:
        _begin_recipe(_queue.pop_front())
    else:
        _state = FarmEnums.BuildingState.IDLE
        production_state_changed.emit(_state)
    _update_visuals()
    return result

func _begin_recipe(recipe: RecipeData) -> void:
    _current_recipe = recipe
    _state = FarmEnums.BuildingState.PRODUCING
    _timer_id = "prod_%s_%d" % [building_data.building_id, Time.get_ticks_msec()]
    TimeManager.start_timer(_timer_id, recipe.production_time_seconds, _on_production_done)
    SignalBus.production_started.emit(building_data.building_id, recipe.recipe_id)
    production_state_changed.emit(_state)

func _on_production_done() -> void:
    _state = FarmEnums.BuildingState.READY_COLLECT
    production_state_changed.emit(_state)
    _update_visuals()

func _process(_delta: float) -> void:
    if _state == FarmEnums.BuildingState.PRODUCING:
        _progress_bar.value = TimeManager.get_timer_progress(_timer_id)
    _progress_bar.visible = _state == FarmEnums.BuildingState.PRODUCING

func _update_visuals() -> void:
    _ready_indicator.visible = _state == FarmEnums.BuildingState.READY_COLLECT

func upgrade() -> bool:
    if _upgrade_level >= building_data.upgrade_costs.size():
        return false
    var cost: int = building_data.upgrade_costs[_upgrade_level]
    if not EconomyManager.spend_coins(cost):
        return false
    _upgrade_level += 1
    _max_queue += 1
    return true

func _check_unlock() -> void:
    if EconomyManager.get_level() < building_data.unlock_level:
        _state = FarmEnums.BuildingState.LOCKED
    elif _state == FarmEnums.BuildingState.LOCKED:
        _state = FarmEnums.BuildingState.IDLE
```

### Order System (Model A)

```gdscript
extends Node
class_name OrderSystem

## Truck/Boat/Roadside orders. Each order requests specific items for coin+XP rewards.

signal orders_refreshed()

var _active_orders: Array[Dictionary] = []
var _max_orders: int = 9  # truck board has 9 slots
var _refresh_timer_id: String = ""

const REFRESH_INTERVAL: float = 300.0  # 5 minutes between new orders

func _ready() -> void:
    _generate_initial_orders()
    _schedule_refresh()

func get_active_orders() -> Array[Dictionary]:
    return _active_orders

func fulfill_order(order_index: int) -> bool:
    if order_index < 0 or order_index >= _active_orders.size():
        return false
    var order: Dictionary = _active_orders[order_index]

    # Check all items available
    for item_id: String in order.requirements:
        if InventoryManager.get_item_count(item_id) < order.requirements[item_id]:
            return false

    # Remove items
    InventoryManager.remove_items(order.requirements)

    # Grant rewards
    EconomyManager.add_coins(order.reward_coins)
    EconomyManager.add_xp(order.reward_xp)
    SignalBus.order_fulfilled.emit(order.order_type, order.reward_coins, order.reward_xp)

    # Replace order
    _active_orders[order_index] = _generate_order(order.order_type)
    return true

func _generate_initial_orders() -> void:
    for i: int in range(_max_orders):
        _active_orders.append(_generate_order(FarmEnums.OrderType.TRUCK))

func _generate_order(type: FarmEnums.OrderType) -> Dictionary:
    var level: int = EconomyManager.get_level()
    var num_items: int = randi_range(1, mini(3, level))
    var requirements: Dictionary = {}
    # Placeholder: in real implementation, pull from unlocked item pool
    var available_items: Array[String] = _get_unlocked_items()
    for _i: int in range(num_items):
        if available_items.size() == 0:
            break
        var item: String = available_items[randi() % available_items.size()]
        requirements[item] = randi_range(1, 3)

    var base_value: int = num_items * 30
    var coin_mult: float = 1.0 if type == FarmEnums.OrderType.TRUCK else 0.7
    var xp_mult: float = 1.0 if type == FarmEnums.OrderType.TRUCK else 1.5

    return {
        "order_type": type,
        "requirements": requirements,
        "reward_coins": int(base_value * coin_mult),
        "reward_xp": int(base_value * xp_mult * 0.5),
        "time_limit": -1.0  # -1 = no expiry for trucks
    }

func _get_unlocked_items() -> Array[String]:
    # Override with actual unlocked item registry
    return ["wheat", "corn", "egg", "milk", "bread"]

func _schedule_refresh() -> void:
    _refresh_timer_id = "order_refresh_%d" % Time.get_ticks_msec()
    TimeManager.start_timer(_refresh_timer_id, REFRESH_INTERVAL, _on_refresh)

func _on_refresh() -> void:
    # Add one new order if space
    if _active_orders.size() < _max_orders:
        _active_orders.append(_generate_order(FarmEnums.OrderType.TRUCK))
        SignalBus.new_order_available.emit(FarmEnums.OrderType.TRUCK)
    orders_refreshed.emit()
    _schedule_refresh()
```

### Storage Manager (Model A)

```gdscript
extends Node
class_name StorageManager

## Barn (goods) and Silo (crops) with upgradeable capacity.

var _barn_capacity: int = 50
var _silo_capacity: int = 50

var _barn_item_types: Array[String] = ["egg", "milk", "wool", "bread", "butter"]
var _silo_item_types: Array[String] = ["wheat", "corn", "carrot", "soybean", "sugarcane"]

func get_barn_capacity() -> int:
    return _barn_capacity

func get_silo_capacity() -> int:
    return _silo_capacity

func upgrade_barn() -> bool:
    var cost_items: Dictionary = {
        "bolt": 1, "plank": 1, "duct_tape": 1
    }
    if not InventoryManager.has_items(cost_items):
        return false
    InventoryManager.remove_items(cost_items)
    _barn_capacity += 25
    return true

func upgrade_silo() -> bool:
    var cost_items: Dictionary = {
        "bolt": 1, "plank": 1, "duct_tape": 1
    }
    if not InventoryManager.has_items(cost_items):
        return false
    InventoryManager.remove_items(cost_items)
    _silo_capacity += 25
    return true

func get_storage_type(item_id: String) -> String:
    if item_id in _barn_item_types:
        return "barn"
    if item_id in _silo_item_types:
        return "silo"
    return "barn"  # default
```

---

## Model B: RPG Farming Sim Systems

### Calendar System (Model B)

```gdscript
extends Node
class_name CalendarSystem

## Seasonal calendar with day/night cycle and weather.

@export var day_length_real_seconds: float = 840.0  # 14 real min = 1 game day

var _weather: FarmEnums.WeatherType = FarmEnums.WeatherType.SUNNY
var _festivals: Dictionary = {}  # {season_day_key: festival_name}

func _ready() -> void:
    SignalBus.day_started.connect(_on_day_started)
    _init_festivals()

func _init_festivals() -> void:
    _festivals["spring_13"] = "Egg Festival"
    _festivals["spring_24"] = "Flower Dance"
    _festivals["summer_11"] = "Luau"
    _festivals["summer_28"] = "Dance of the Moonlight Jellies"
    _festivals["fall_16"] = "Stardew Valley Fair"
    _festivals["fall_27"] = "Spirit's Eve"
    _festivals["winter_8"] = "Festival of Ice"
    _festivals["winter_25"] = "Feast of the Winter Star"

func _on_day_started(day: int, season: FarmEnums.Season, _year: int) -> void:
    _roll_weather(season)
    _check_festival(day, season)

func _roll_weather(season: FarmEnums.Season) -> void:
    var roll: float = randf()
    match season:
        FarmEnums.Season.SPRING:
            _weather = FarmEnums.WeatherType.RAINY if roll < 0.3 else FarmEnums.WeatherType.SUNNY
        FarmEnums.Season.SUMMER:
            if roll < 0.1:
                _weather = FarmEnums.WeatherType.STORMY
            elif roll < 0.25:
                _weather = FarmEnums.WeatherType.RAINY
            else:
                _weather = FarmEnums.WeatherType.SUNNY
        FarmEnums.Season.FALL:
            _weather = FarmEnums.WeatherType.RAINY if roll < 0.35 else FarmEnums.WeatherType.SUNNY
        FarmEnums.Season.WINTER:
            _weather = FarmEnums.WeatherType.SNOWY if roll < 0.4 else FarmEnums.WeatherType.SUNNY

func get_weather() -> FarmEnums.WeatherType:
    return _weather

func is_raining() -> bool:
    return _weather == FarmEnums.WeatherType.RAINY or _weather == FarmEnums.WeatherType.STORMY

func _check_festival(day: int, season: FarmEnums.Season) -> void:
    var season_name: String = FarmEnums.Season.keys()[season].to_lower()
    var key: String = "%s_%d" % [season_name, day]
    if _festivals.has(key):
        pass  # Emit festival event, transition to festival scene

func get_festival_today() -> String:
    var season_name: String = FarmEnums.Season.keys()[TimeManager.current_season].to_lower()
    var key: String = "%s_%d" % [season_name, TimeManager.current_day]
    return _festivals.get(key, "")
```

### Energy System (Model B)

```gdscript
extends Node
class_name EnergySystem

## Limits daily actions. Restored by sleeping, eating, spa.

signal energy_changed(current: int, maximum: int)
signal exhausted()

var _current_energy: int = 270
var _max_energy: int = 270
var _exhaustion_threshold: int = 0

func get_energy() -> int:
    return _current_energy

func get_max_energy() -> int:
    return _max_energy

func use_energy(amount: int) -> bool:
    if _current_energy < amount:
        return false
    _current_energy -= amount
    energy_changed.emit(_current_energy, _max_energy)
    if _current_energy <= _exhaustion_threshold:
        exhausted.emit()
    return true

func restore_energy(amount: int) -> void:
    _current_energy = mini(_current_energy + amount, _max_energy)
    energy_changed.emit(_current_energy, _max_energy)

func full_restore() -> void:
    _current_energy = _max_energy
    energy_changed.emit(_current_energy, _max_energy)

func increase_max(amount: int) -> void:
    _max_energy += amount

func get_tool_energy_cost(tool: FarmEnums.ToolType, upgrade_level: int) -> int:
    var base_costs: Dictionary = {
        FarmEnums.ToolType.HOE: 2,
        FarmEnums.ToolType.WATERING_CAN: 2,
        FarmEnums.ToolType.AXE: 5,
        FarmEnums.ToolType.PICKAXE: 5,
        FarmEnums.ToolType.FISHING_ROD: 8,
        FarmEnums.ToolType.SCYTHE: 2
    }
    var base: int = base_costs.get(tool, 2)
    # Upgraded tools cost less energy
    return maxi(1, base - upgrade_level)
```

### Skill Manager (Model B)

```gdscript
extends Node
class_name SkillManager

## 5 skill tracks with XP, levels, and perk choices.

var _skill_xp: Dictionary = {}    # SkillType -> int
var _skill_levels: Dictionary = {} # SkillType -> int

const MAX_SKILL_LEVEL: int = 10
var _xp_per_level: Array[int] = [0, 100, 380, 770, 1300, 2150, 3300, 4800, 6900, 10000, 15000]

func _ready() -> void:
    for skill: int in FarmEnums.SkillType.values():
        _skill_xp[skill] = 0
        _skill_levels[skill] = 0

func add_skill_xp(skill: FarmEnums.SkillType, amount: int) -> void:
    _skill_xp[skill] += amount
    SignalBus.skill_xp_gained.emit(skill, amount)
    _check_skill_level_up(skill)

func get_skill_level(skill: FarmEnums.SkillType) -> int:
    return _skill_levels.get(skill, 0)

func get_skill_xp(skill: FarmEnums.SkillType) -> int:
    return _skill_xp.get(skill, 0)

func _check_skill_level_up(skill: FarmEnums.SkillType) -> void:
    var current: int = _skill_levels[skill]
    if current >= MAX_SKILL_LEVEL:
        return
    while current < MAX_SKILL_LEVEL and _skill_xp[skill] >= _xp_per_level[current + 1]:
        current += 1
        _skill_levels[skill] = current
        SignalBus.skill_level_up.emit(skill, current)

func get_quality_bonus(skill: FarmEnums.SkillType) -> float:
    ## Higher skill = higher chance of quality items.
    var level: int = _skill_levels.get(skill, 0)
    return level * 0.02  # +2% per level
```

### Crop Plot (Model B -- Tool-based)

```gdscript
extends Node2D
class_name CropPlotB

## Requires hoeing, planting, watering. Season-dependent.

signal state_changed(new_state: FarmEnums.CropState)

@export var crop_data: CropData
@onready var _sprite: Sprite2D = $Sprite2D

var _state: FarmEnums.CropState = FarmEnums.CropState.EMPTY
var _growth_days: int = 0
var _watered_today: bool = false
var _tilled: bool = false
var _quality: int = 0  # 0=normal, 1=silver, 2=gold, 3=iridium

func _ready() -> void:
    SignalBus.day_started.connect(_on_day_started)

func till() -> bool:
    if _tilled:
        return false
    _tilled = true
    _update_visuals()
    return true

func plant(data: CropData) -> bool:
    if not _tilled or _state != FarmEnums.CropState.EMPTY:
        return false
    # Season check
    if TimeManager.current_season not in data.seasons_allowed:
        return false
    crop_data = data
    _state = FarmEnums.CropState.PLANTED
    _growth_days = 0
    _watered_today = false
    _update_visuals()
    state_changed.emit(_state)
    return true

func water() -> bool:
    if _state != FarmEnums.CropState.PLANTED:
        return false
    if _watered_today:
        return false
    _watered_today = true
    _update_visuals()
    return true

func harvest() -> Dictionary:
    if _state != FarmEnums.CropState.READY:
        return {}
    var count: int = randi_range(crop_data.yield_min, crop_data.yield_max)
    _roll_quality()
    var result: Dictionary = {
        "item_id": crop_data.item_id,
        "count": count,
        "quality": _quality
    }
    InventoryManager.add_item(crop_data.item_id, count)
    EconomyManager.add_xp(crop_data.xp_on_harvest)
    SkillManager.add_skill_xp(FarmEnums.SkillType.FARMING, crop_data.xp_on_harvest)
    SignalBus.crop_harvested.emit(Vector2i(position), crop_data.item_id, count)

    if crop_data.regrows:
        _state = FarmEnums.CropState.PLANTED
        _growth_days = int(crop_data.grow_time_seconds - crop_data.regrow_time_seconds)
    else:
        _state = FarmEnums.CropState.EMPTY
        crop_data = null
    _update_visuals()
    state_changed.emit(_state)
    return result

func _on_day_started(_day: int, season: FarmEnums.Season, _year: int) -> void:
    if _state == FarmEnums.CropState.PLANTED:
        if _watered_today:
            _growth_days += 1
        _watered_today = false
        # Auto-water if raining
        if CalendarSystem.is_raining():
            _watered_today = true
            _growth_days += 1
        # Check season death
        if crop_data and season not in crop_data.seasons_allowed:
            _state = FarmEnums.CropState.WITHERED
            state_changed.emit(_state)
            return
        # Check growth complete (grow_time is in days for Model B)
        var days_needed: int = int(crop_data.grow_time_seconds)  # repurpose as days
        if _growth_days >= days_needed:
            _state = FarmEnums.CropState.READY
            state_changed.emit(_state)
    _update_visuals()

func _roll_quality() -> void:
    var bonus: float = SkillManager.get_quality_bonus(FarmEnums.SkillType.FARMING)
    var roll: float = randf()
    if roll < 0.01 + bonus * 0.5:
        _quality = 3  # iridium
    elif roll < 0.05 + bonus * 2.0:
        _quality = 2  # gold
    elif roll < 0.15 + bonus * 3.0:
        _quality = 1  # silver
    else:
        _quality = 0

func _update_visuals() -> void:
    if crop_data and crop_data.sprite_stages.size() > 0:
        var total_days: int = maxi(1, int(crop_data.grow_time_seconds))
        var progress: float = float(_growth_days) / float(total_days)
        var stage: int = int(progress * crop_data.growth_stages)
        stage = clampi(stage, 0, crop_data.sprite_stages.size() - 1)
        _sprite.texture = crop_data.sprite_stages[stage]
    elif _state == FarmEnums.CropState.EMPTY:
        _sprite.texture = null
```

### Relationship System (Model B)

```gdscript
extends Node
class_name RelationshipSystem

## NPC friendship with heart levels, gift preferences, and events.

const MAX_HEARTS: int = 10
const MAX_HEARTS_MARRIED: int = 14
const POINTS_PER_HEART: int = 250

var _relationships: Dictionary = {}  # npc_id -> {points: int, talked_today: bool, gifted_today: bool}
var _gift_preferences: Dictionary = {} # npc_id -> {loved: [], liked: [], neutral: [], disliked: [], hated: []}

func initialize_npc(npc_id: String, preferences: Dictionary) -> void:
    _relationships[npc_id] = {
        "points": 0,
        "talked_today": false,
        "gifted_today": false,
        "gifts_this_week": 0,
        "married": false
    }
    _gift_preferences[npc_id] = preferences

func talk_to(npc_id: String) -> int:
    if not _relationships.has(npc_id):
        return 0
    if _relationships[npc_id].talked_today:
        return 0
    _relationships[npc_id].talked_today = true
    var points: int = 20
    _add_points(npc_id, points)
    return points

func give_gift(npc_id: String, item_id: String) -> String:
    if not _relationships.has(npc_id):
        return "unknown"
    var rel: Dictionary = _relationships[npc_id]
    if rel.gifted_today or rel.gifts_this_week >= 2:
        return "refused"

    rel.gifted_today = true
    rel.gifts_this_week += 1

    var prefs: Dictionary = _gift_preferences.get(npc_id, {})
    var reaction: String = "neutral"
    var points: int = 20

    if item_id in prefs.get("loved", []):
        reaction = "loved"
        points = 80
    elif item_id in prefs.get("liked", []):
        reaction = "liked"
        points = 45
    elif item_id in prefs.get("disliked", []):
        reaction = "disliked"
        points = -20
    elif item_id in prefs.get("hated", []):
        reaction = "hated"
        points = -40

    _add_points(npc_id, points)
    SignalBus.gift_given.emit(npc_id, item_id, reaction)
    return reaction

func get_hearts(npc_id: String) -> int:
    if not _relationships.has(npc_id):
        return 0
    return _relationships[npc_id].points / POINTS_PER_HEART

func get_heart_progress(npc_id: String) -> float:
    if not _relationships.has(npc_id):
        return 0.0
    var points: int = _relationships[npc_id].points
    var current_heart: int = points / POINTS_PER_HEART
    var remainder: int = points % POINTS_PER_HEART
    if current_heart >= MAX_HEARTS:
        return 1.0
    return float(remainder) / float(POINTS_PER_HEART)

func _add_points(npc_id: String, amount: int) -> void:
    var old_hearts: int = get_hearts(npc_id)
    var max_pts: int = MAX_HEARTS * POINTS_PER_HEART
    if _relationships[npc_id].married:
        max_pts = MAX_HEARTS_MARRIED * POINTS_PER_HEART
    _relationships[npc_id].points = clampi(
        _relationships[npc_id].points + amount, 0, max_pts
    )
    var new_hearts: int = get_hearts(npc_id)
    if new_hearts != old_hearts:
        SignalBus.relationship_changed.emit(npc_id, new_hearts)

func on_day_started() -> void:
    for npc_id: String in _relationships:
        _relationships[npc_id].talked_today = false
        _relationships[npc_id].gifted_today = false

func on_week_started() -> void:
    for npc_id: String in _relationships:
        _relationships[npc_id].gifts_this_week = 0
```

### Player Controller (Model B)

```gdscript
extends CharacterBody2D
class_name FarmPlayer

## Top-down 8-directional movement with tool usage.

@export var walk_speed: float = 120.0
@export var run_speed: float = 200.0

@onready var _sprite: AnimatedSprite2D = $AnimatedSprite2D
@onready var _tool_area: Area2D = $ToolArea
@onready var _interaction_ray: RayCast2D = $InteractionRay

var _current_tool: FarmEnums.ToolType = FarmEnums.ToolType.HOE
var _tool_upgrade_levels: Dictionary = {}
var _facing: Vector2 = Vector2.DOWN
var _using_tool: bool = false

func _ready() -> void:
    for tool: int in FarmEnums.ToolType.values():
        _tool_upgrade_levels[tool] = 0

func _physics_process(_delta: float) -> void:
    if _using_tool:
        return
    var input_dir: Vector2 = Input.get_vector("move_left", "move_right", "move_up", "move_down")
    if input_dir.length() > 0:
        _facing = input_dir.normalized()
        _update_facing()
    var speed: float = run_speed if Input.is_action_pressed("run") else walk_speed
    velocity = input_dir * speed
    move_and_slide()

func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("use_tool"):
        _use_current_tool()
    elif event.is_action_pressed("interact"):
        _interact()
    elif event.is_action_pressed("cycle_tool"):
        _cycle_tool()

func _use_current_tool() -> void:
    var energy_cost: int = EnergySystem.get_tool_energy_cost(
        _current_tool, _tool_upgrade_levels.get(_current_tool, 0)
    )
    if not EnergySystem.use_energy(energy_cost):
        return
    _using_tool = true
    _sprite.play("tool_" + FarmEnums.ToolType.keys()[_current_tool].to_lower())
    # Tool effect applied at animation callback or after delay
    await get_tree().create_timer(0.3).timeout
    _apply_tool_effect()
    _using_tool = false

func _apply_tool_effect() -> void:
    var target_pos: Vector2 = global_position + _facing * 32.0
    match _current_tool:
        FarmEnums.ToolType.HOE:
            _till_at(target_pos)
        FarmEnums.ToolType.WATERING_CAN:
            _water_at(target_pos)
        FarmEnums.ToolType.AXE:
            _chop_at(target_pos)
        FarmEnums.ToolType.PICKAXE:
            _mine_at(target_pos)

func _till_at(pos: Vector2) -> void:
    # Find CropPlotB at position and till it
    for area: Area2D in _tool_area.get_overlapping_areas():
        var plot: CropPlotB = area.get_parent() as CropPlotB
        if plot:
            plot.till()
            SkillManager.add_skill_xp(FarmEnums.SkillType.FARMING, 1)
            break

func _water_at(_pos: Vector2) -> void:
    for area: Area2D in _tool_area.get_overlapping_areas():
        var plot: CropPlotB = area.get_parent() as CropPlotB
        if plot:
            plot.water()
            break

func _chop_at(_pos: Vector2) -> void:
    # Tree chopping -- damage tree, gain wood, foraging XP
    SkillManager.add_skill_xp(FarmEnums.SkillType.FORAGING, 5)

func _mine_at(_pos: Vector2) -> void:
    # Rock breaking -- gain stone/ore, mining XP
    SkillManager.add_skill_xp(FarmEnums.SkillType.MINING, 5)

func _interact() -> void:
    # Interact with NPCs, buildings, harvestable crops
    for area: Area2D in _tool_area.get_overlapping_areas():
        if area.has_method("interact"):
            area.interact()
            break

func _cycle_tool() -> void:
    var tools: Array = FarmEnums.ToolType.values()
    var idx: int = tools.find(_current_tool)
    _current_tool = tools[(idx + 1) % tools.size()]

func _update_facing() -> void:
    if absf(_facing.x) > absf(_facing.y):
        _sprite.flip_h = _facing.x < 0
    _interaction_ray.target_position = _facing * 32.0
```

---

## Animal System (Shared)

```gdscript
extends Node2D
class_name AnimalPen

## Manages animals in a pen. Feed -> wait -> collect product.

@export var animal_data: AnimalData
@export var max_animals: int = 4

var _animals: Array[Dictionary] = []  # [{fed: bool, timer_id: String, ready: bool}]

func add_animal() -> bool:
    if _animals.size() >= max_animals:
        return false
    if not EconomyManager.spend_coins(animal_data.purchase_cost):
        return false
    _animals.append({"fed": false, "timer_id": "", "ready": false})
    return true

func feed_animal(index: int) -> bool:
    if index < 0 or index >= _animals.size():
        return false
    if _animals[index].fed:
        return false
    if not InventoryManager.remove_item(animal_data.feed_item_id, 1):
        return false
    _animals[index].fed = true
    var timer_id: String = "animal_%s_%d_%d" % [animal_data.animal_id, index, Time.get_ticks_msec()]
    _animals[index].timer_id = timer_id
    TimeManager.start_timer(timer_id, animal_data.production_time_seconds, func() -> void:
        _animals[index].ready = true
        SignalBus.animal_product_ready.emit(animal_data.animal_id, animal_data.product_item_id)
    )
    SignalBus.animal_fed.emit(animal_data.animal_id)
    return true

func collect_product(index: int) -> bool:
    if index < 0 or index >= _animals.size():
        return false
    if not _animals[index].ready:
        return false
    InventoryManager.add_item(animal_data.product_item_id, 1)
    _animals[index].fed = false
    _animals[index].ready = false
    _animals[index].timer_id = ""
    return true

func get_animal_count() -> int:
    return _animals.size()

func get_animal_state(index: int) -> Dictionary:
    if index < 0 or index >= _animals.size():
        return {}
    return _animals[index].duplicate()
```

---

## Farm Grid System

```gdscript
extends TileMapLayer
class_name FarmGrid

## Grid-based farm layout. Validates placement, stores plot references.

const CELL_SIZE: int = 64

var _plots: Dictionary = {}          # Vector2i -> CropPlot node
var _buildings: Dictionary = {}      # Vector2i -> ProductionBuilding node
var _occupied: Dictionary = {}       # Vector2i -> bool

func can_place(grid_pos: Vector2i, size: Vector2i = Vector2i.ONE) -> bool:
    for x: int in range(size.x):
        for y: int in range(size.y):
            var check: Vector2i = grid_pos + Vector2i(x, y)
            if _occupied.has(check):
                return false
            # Check tile is valid farmland
            var tile_data: TileData = get_cell_tile_data(check)
            if tile_data == null:
                return false
    return true

func place_plot(grid_pos: Vector2i, plot_scene: PackedScene) -> Node2D:
    if not can_place(grid_pos):
        return null
    var plot: Node2D = plot_scene.instantiate()
    plot.position = Vector2(grid_pos * CELL_SIZE)
    add_child(plot)
    _plots[grid_pos] = plot
    _occupied[grid_pos] = true
    return plot

func place_building(grid_pos: Vector2i, building_scene: PackedScene, size: Vector2i) -> Node2D:
    if not can_place(grid_pos, size):
        return null
    var building: Node2D = building_scene.instantiate()
    building.position = Vector2(grid_pos * CELL_SIZE)
    add_child(building)
    _buildings[grid_pos] = building
    for x: int in range(size.x):
        for y: int in range(size.y):
            _occupied[grid_pos + Vector2i(x, y)] = true
    return building

func get_plot_at(grid_pos: Vector2i) -> Node2D:
    return _plots.get(grid_pos)

func get_building_at(grid_pos: Vector2i) -> Node2D:
    return _buildings.get(grid_pos)

func world_to_grid(world_pos: Vector2) -> Vector2i:
    return Vector2i(int(world_pos.x) / CELL_SIZE, int(world_pos.y) / CELL_SIZE)

func grid_to_world(grid_pos: Vector2i) -> Vector2:
    return Vector2(grid_pos * CELL_SIZE)
```

---

## Save/Load System

```gdscript
extends Node
class_name FarmSaveSystem

const SAVE_PATH: String = "user://farm_save.json"

func save_game() -> void:
    var data: Dictionary = {
        "version": 1,
        "economy": {
            "coins": EconomyManager.get_coins(),
            "premium": EconomyManager.get_premium(),
            "xp": EconomyManager.get_xp(),
            "level": EconomyManager.get_level()
        },
        "inventory": InventoryManager.save_data(),
        "time": {
            "mode": TimeManager.time_mode,
            "game_hour": TimeManager.game_hour,
            "game_minute": TimeManager.game_minute,
            "current_day": TimeManager.current_day,
            "current_season": TimeManager.current_season,
            "current_year": TimeManager.current_year
        },
        "timestamp": Time.get_unix_time_from_system()
    }
    var json: String = JSON.stringify(data, "  ")
    var file: FileAccess = FileAccess.open(SAVE_PATH, FileAccess.WRITE)
    if file:
        file.store_string(json)

func load_game() -> bool:
    if not FileAccess.file_exists(SAVE_PATH):
        return false
    var file: FileAccess = FileAccess.open(SAVE_PATH, FileAccess.READ)
    if not file:
        return false
    var json: String = file.get_as_text()
    var parsed: Variant = JSON.parse_string(json)
    if parsed == null or not parsed is Dictionary:
        return false
    var data: Dictionary = parsed
    # Restore state from data...
    InventoryManager.load_data(data.get("inventory", {}))
    return true
```

---

## Scene Tree Structures

### Model A (Isometric Farm)

```
Main (Node2D)
+-- Camera2D
+-- FarmGrid (TileMapLayer)
|   +-- CropPlots (Node2D) -> CropPlotA instances
|   +-- Buildings (Node2D) -> ProductionBuilding instances
|   +-- AnimalPens (Node2D) -> AnimalPen instances
|   +-- Decorations (Node2D)
+-- UI (CanvasLayer)
    +-- TopBar (HBoxContainer) -> coins, premium, level, XP bar
    +-- BottomBar (HBoxContainer) -> shop, inventory, orders buttons
    +-- OrderBoard (Panel) -> OrderBoardUI
    +-- BuildMenu (Panel) -> building placement
    +-- InventoryPopup (Panel) -> InventoryUI
```

### Model B (RPG Farm)

```
Main (Node2D)
+-- FarmWorld (Node2D)
|   +-- FarmGrid (TileMapLayer)
|   |   +-- CropPlots (Node2D) -> CropPlotB instances
|   |   +-- Trees, Rocks, etc.
|   +-- Buildings (Node2D)
|   +-- AnimalPens (Node2D)
|   +-- NPCs (Node2D) -> NPC instances with schedules
|   +-- Player (CharacterBody2D) -> FarmPlayer
|   +-- Camera2D (following player)
+-- UI (CanvasLayer)
    +-- HUD (Control)
    |   +-- EnergyBar
    |   +-- TimeDisplay (hour:minute, season, day)
    |   +-- ToolIndicator
    |   +-- CoinDisplay
    +-- InventoryScreen (Panel)
    +-- CalendarScreen (Panel)
    +-- RelationshipScreen (Panel)
    +-- ShopScreen (Panel)
```

---

## Signal Flow

### Model A: Production Chain

```
Player taps crop plot (READY)
  -> CropPlotA.harvest()
    -> InventoryManager.add_item()
      -> SignalBus.item_added
    -> EconomyManager.add_xp()
      -> SignalBus.xp_gained
      -> level_up check -> SignalBus.level_up (unlock buildings)
    -> SignalBus.crop_harvested

Player taps building -> selects recipe
  -> ProductionBuilding.start_production()
    -> InventoryManager.remove_items() (ingredients)
    -> TimeManager.start_timer()
    -> SignalBus.production_started

Timer completes
  -> ProductionBuilding._on_production_done()
    -> state = READY_COLLECT

Player taps building (READY_COLLECT)
  -> ProductionBuilding.collect()
    -> InventoryManager.add_item()
    -> EconomyManager.add_xp()
    -> SignalBus.production_completed

Player opens order board -> taps fulfill
  -> OrderSystem.fulfill_order()
    -> InventoryManager.remove_items()
    -> EconomyManager.add_coins() + add_xp()
    -> SignalBus.order_fulfilled
```

### Model B: Daily Loop

```
Day starts (TimeManager._advance_day)
  -> SignalBus.day_started
    -> CalendarSystem._on_day_started() -> roll weather
    -> CropPlotB._on_day_started() -> advance growth if watered
    -> RelationshipSystem.on_day_started() -> reset daily flags
    -> EnergySystem.full_restore()

Player uses tool
  -> FarmPlayer._use_current_tool()
    -> EnergySystem.use_energy()
    -> _apply_tool_effect() -> CropPlotB.till/water/harvest
      -> SkillManager.add_skill_xp()
        -> SignalBus.skill_xp_gained -> skill_level_up check

Player talks to NPC
  -> RelationshipSystem.talk_to()
    -> _add_points() -> SignalBus.relationship_changed
```

---

## Testing Checklist

### Model A
- [ ] Crop lifecycle: plant -> timer -> harvest -> inventory updated
- [ ] Production chain: ingredients consumed -> timer -> product collected
- [ ] Multi-step recipe: wheat -> flour (mill) -> bread (bakery)
- [ ] Order fulfillment: items removed, coins+XP granted
- [ ] Storage capacity: cannot exceed barn/silo limits
- [ ] Building unlock: locked until correct level
- [ ] Queue system: second recipe queues, starts after first collected
- [ ] Premium currency: speed-up timer with diamonds
- [ ] Save/load: farm state persists across sessions

### Model B
- [ ] Seasonal crops: die when season changes
- [ ] Watering: unwatered crops don't grow
- [ ] Rain auto-waters all crops
- [ ] Energy: depletes on tool use, blocks when empty, restores on sleep
- [ ] Skill XP: correct skill gains for each activity
- [ ] Quality: higher farming skill = more silver/gold crops
- [ ] NPC gifts: loved/liked/disliked/hated reactions with correct point values
- [ ] Gift limits: 2 per NPC per week, 1 per day
- [ ] Tool upgrades: reduce energy cost
- [ ] Calendar: 28 days per season, 4 seasons per year
- [ ] Festival detection on correct dates

### Shared
- [ ] Grid placement: buildings respect size, prevent overlap
- [ ] Animals: feed -> timer -> collect product
- [ ] Economy: level-up unlocks content
- [ ] Save/load: full round-trip without data loss

---

## Common Mistakes

1. **Not handling offline time (Model A)**: When player returns, calculate elapsed real-time and complete any timers that should have finished
2. **Forgetting season transitions kill crops (Model B)**: Crops planted in wrong season must wither on season change
3. **Storage overflow**: Always check capacity before adding items. Overflow items should be dropped or blocked
4. **Production building collecting without inventory space**: Check `has_space()` before allowing collection
5. **Timer IDs colliding**: Use unique IDs with timestamps to avoid timer conflicts
6. **NPC relationship overflow**: Clamp points to max hearts, don't let points go negative
7. **Crop regrowth not resetting growth counter properly**: Regrow crops should restart from a partial growth state, not zero
8. **Energy going negative**: Always check `use_energy()` return value before performing action
