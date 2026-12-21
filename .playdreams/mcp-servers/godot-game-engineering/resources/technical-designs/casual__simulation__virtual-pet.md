# Virtual Pet Game Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document specifies a virtual pet game in Godot 4.6 / 4.7, inspired by Tamagotchi, Pou, and modern mobile pet sims. Core systems:

- Needs-based stat decay (hunger, happiness, hygiene, energy, health)
- Care actions (feed, play, clean, sleep, heal)
- Evolution system with branching paths based on care quality
- Cosmetic customization (outfits, accessories, room decoration)
- Mini-games that tie into stat restoration
- Persistent state with real-time offline decay
- Age progression through life stages

---

## Architecture

### Design Principles

1. **Tick-Based Simulation**: Stats decay at fixed intervals (real-time), processed on return
2. **Signal-Driven UI**: All stat changes propagate via signals to update visual feedback
3. **Data-Driven Evolution**: Evolution paths defined as Resources, not hardcoded
4. **Offline Persistence**: Save timestamps, calculate decay on load
5. **Separation of Concerns**: Pet logic, UI, mini-games, and customization are independent systems

### Directory Structure

```
your_virtual_pet/
+-- config/
|   +-- pet_species/
|   |   +-- base_blob.tres
|   |   +-- evo_happy.tres
|   |   +-- evo_tough.tres
|   +-- foods/
|   |   +-- apple.tres
|   |   +-- cake.tres
|   |   +-- medicine.tres
|   +-- items/
|   |   +-- hat_red.tres
|   |   +-- glasses_cool.tres
|   +-- rooms/
|   |   +-- default_room.tres
|   |   +-- beach_room.tres
|   +-- minigames/
|       +-- catch_config.tres
+-- scripts/
|   +-- autoload/
|   |   +-- SignalBus.gd
|   |   +-- GameManager.gd
|   |   +-- SaveManager.gd
|   +-- pet/
|   |   +-- PetStats.gd
|   |   +-- PetBehavior.gd
|   |   +-- PetAnimation.gd
|   |   +-- EvolutionManager.gd
|   |   +-- NeedDecaySystem.gd
|   +-- care/
|   |   +-- FeedingSystem.gd
|   |   +-- CleaningSystem.gd
|   |   +-- PlaySystem.gd
|   |   +-- SleepSystem.gd
|   +-- customization/
|   |   +-- OutfitManager.gd
|   |   +-- RoomManager.gd
|   +-- economy/
|   |   +-- CoinManager.gd
|   |   +-- ShopSystem.gd
|   +-- minigames/
|   |   +-- MinigameBase.gd
|   |   +-- CatchGame.gd
|   |   +-- MemoryGame.gd
|   +-- ui/
|       +-- PetHUD.gd
|       +-- StatBars.gd
|       +-- ShopUI.gd
|       +-- EvolutionUI.gd
+-- scenes/
|   +-- Main.tscn
|   +-- pet/
|   |   +-- PetDisplay.tscn
|   +-- rooms/
|   |   +-- PetRoom.tscn
|   +-- minigames/
|   |   +-- CatchGame.tscn
|   |   +-- MemoryGame.tscn
|   +-- ui/
|       +-- HUD.tscn
|       +-- ShopScreen.tscn
+-- assets/
```

### Autoload Order

```gdscript
SignalBus = "res://scripts/autoload/SignalBus.gd"
SaveManager = "res://scripts/autoload/SaveManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
```

### Physics Layers

```
Layer 1: Room boundaries
Layer 2: Pet
Layer 3: Interactive objects (food, toys)
Layer 4: Mini-game elements
```

---

## Data Structures

### Enums

```gdscript
class_name PetEnums

enum LifeStage {
    EGG,
    BABY,
    CHILD,
    TEEN,
    ADULT,
    ELDER
}

enum Mood {
    ECSTATIC,
    HAPPY,
    CONTENT,
    NEUTRAL,
    SAD,
    MISERABLE,
    SICK
}

enum NeedType {
    HUNGER,
    HAPPINESS,
    HYGIENE,
    ENERGY,
    HEALTH
}

enum CareAction {
    FEED,
    PLAY,
    CLEAN,
    SLEEP,
    HEAL,
    PET
}

enum EvolutionPath {
    HAPPY,      # high happiness care
    TOUGH,      # neglect-resistant
    SMART,      # lots of mini-games
    PRETTY,     # high hygiene + customization
    DEFAULT     # balanced care
}

enum ItemType {
    FOOD,
    MEDICINE,
    TOY,
    OUTFIT,
    ACCESSORY,
    ROOM_DECOR
}

enum AnimState {
    IDLE,
    EATING,
    PLAYING,
    SLEEPING,
    BATHING,
    SICK,
    EVOLVING,
    HAPPY_BOUNCE,
    SAD_DROOP,
    WALKING
}
```

### Pet Species Resource

```gdscript
extends Resource
class_name PetSpecies

@export var species_id: String = ""
@export var display_name: String = ""
@export var life_stage: PetEnums.LifeStage = PetEnums.LifeStage.BABY

@export var sprite_sheet: SpriteFrames
@export var icon: Texture2D

# Stat decay rates (per real-time minute)
@export var hunger_decay: float = 0.5
@export var happiness_decay: float = 0.3
@export var hygiene_decay: float = 0.2
@export var energy_decay: float = 0.4
@export var health_decay: float = 0.1   # only decays when other stats are low

# Evolution
@export var evolves_to: Array[EvolutionRule] = []
@export var evolution_age_hours: float = 24.0  # real hours until next stage
```

### Evolution Rule Resource

```gdscript
extends Resource
class_name EvolutionRule

@export var target_species_id: String = ""
@export var required_path: PetEnums.EvolutionPath = PetEnums.EvolutionPath.DEFAULT
@export var min_care_score: float = 0.0   # 0.0-1.0
@export var max_care_score: float = 1.0
@export var min_games_played: int = 0
@export var min_hygiene_avg: float = 0.0
@export var priority: int = 0  # higher = checked first
```

### Food Item Resource

```gdscript
extends Resource
class_name FoodData

@export var item_id: String = ""
@export var display_name: String = ""
@export var icon: Texture2D

@export var hunger_restore: float = 20.0
@export var happiness_change: float = 5.0   # treats boost happiness
@export var health_change: float = 0.0      # junk food reduces health
@export var hygiene_change: float = -2.0    # messy foods reduce hygiene

@export var cost: int = 10
@export var is_medicine: bool = false
@export var unlock_level: int = 1
```

---

## Core Systems

### Signal Bus

```gdscript
extends Node

# Stats
signal stat_changed(need: PetEnums.NeedType, value: float, max_value: float)
signal mood_changed(new_mood: PetEnums.Mood)
signal pet_sick()
signal pet_recovered()

# Care
signal care_action(action: PetEnums.CareAction)
signal food_given(food_id: String)
signal pet_petted()

# Evolution
signal evolution_ready(options: Array[String])
signal evolution_complete(new_species_id: String)
signal life_stage_changed(stage: PetEnums.LifeStage)

# Economy
signal coins_changed(amount: int)
signal item_purchased(item_id: String)
signal item_equipped(item_id: String, slot: String)

# Mini-games
signal minigame_started(game_id: String)
signal minigame_completed(game_id: String, score: int, coins_earned: int)

# Customization
signal outfit_changed(slot: String, item_id: String)
signal room_changed(room_id: String)

# Lifecycle
signal pet_hatched()
signal pet_age_changed(age_hours: float)
```

### Pet Stats

```gdscript
extends Node
class_name PetStats

## Core needs system. Stats range 0-100. Below 20 = critical.

const MAX_STAT: float = 100.0
const CRITICAL_THRESHOLD: float = 20.0
const SICK_THRESHOLD: float = 10.0

var hunger: float = 80.0
var happiness: float = 80.0
var hygiene: float = 80.0
var energy: float = 80.0
var health: float = 100.0

var _is_sick: bool = false
var _is_sleeping: bool = false

func get_stat(need: PetEnums.NeedType) -> float:
    match need:
        PetEnums.NeedType.HUNGER: return hunger
        PetEnums.NeedType.HAPPINESS: return happiness
        PetEnums.NeedType.HYGIENE: return hygiene
        PetEnums.NeedType.ENERGY: return energy
        PetEnums.NeedType.HEALTH: return health
    return 0.0

func set_stat(need: PetEnums.NeedType, value: float) -> void:
    value = clampf(value, 0.0, MAX_STAT)
    match need:
        PetEnums.NeedType.HUNGER: hunger = value
        PetEnums.NeedType.HAPPINESS: happiness = value
        PetEnums.NeedType.HYGIENE: hygiene = value
        PetEnums.NeedType.ENERGY: energy = value
        PetEnums.NeedType.HEALTH: health = value
    SignalBus.stat_changed.emit(need, value, MAX_STAT)
    _check_health()

func modify_stat(need: PetEnums.NeedType, delta: float) -> void:
    set_stat(need, get_stat(need) + delta)

func get_overall_mood() -> PetEnums.Mood:
    var avg: float = (hunger + happiness + hygiene + energy) / 4.0
    if _is_sick:
        return PetEnums.Mood.SICK
    if avg >= 85.0:
        return PetEnums.Mood.ECSTATIC
    if avg >= 70.0:
        return PetEnums.Mood.HAPPY
    if avg >= 55.0:
        return PetEnums.Mood.CONTENT
    if avg >= 40.0:
        return PetEnums.Mood.NEUTRAL
    if avg >= 25.0:
        return PetEnums.Mood.SAD
    return PetEnums.Mood.MISERABLE

func get_care_score() -> float:
    ## 0.0 (neglected) to 1.0 (perfect care). Used for evolution.
    return (hunger + happiness + hygiene + energy + health) / (MAX_STAT * 5.0)

func _check_health() -> void:
    # Health decays faster when other stats are critically low
    var critical_count: int = 0
    if hunger < CRITICAL_THRESHOLD: critical_count += 1
    if happiness < CRITICAL_THRESHOLD: critical_count += 1
    if hygiene < CRITICAL_THRESHOLD: critical_count += 1
    if energy < CRITICAL_THRESHOLD: critical_count += 1

    if health < SICK_THRESHOLD and not _is_sick:
        _is_sick = true
        SignalBus.pet_sick.emit()
    elif health >= CRITICAL_THRESHOLD and _is_sick:
        _is_sick = false
        SignalBus.pet_recovered.emit()

func is_sick() -> bool:
    return _is_sick

func is_sleeping() -> bool:
    return _is_sleeping

func set_sleeping(sleeping: bool) -> void:
    _is_sleeping = sleeping

func save_data() -> Dictionary:
    return {
        "hunger": hunger,
        "happiness": happiness,
        "hygiene": hygiene,
        "energy": energy,
        "health": health,
        "is_sick": _is_sick,
        "is_sleeping": _is_sleeping
    }

func load_data(data: Dictionary) -> void:
    hunger = data.get("hunger", 80.0)
    happiness = data.get("happiness", 80.0)
    hygiene = data.get("hygiene", 80.0)
    energy = data.get("energy", 80.0)
    health = data.get("health", 100.0)
    _is_sick = data.get("is_sick", false)
    _is_sleeping = data.get("is_sleeping", false)
```

### Need Decay System

```gdscript
extends Node
class_name NeedDecaySystem

## Ticks stats down over real time. Processes offline time on load.

@export var pet_species: PetSpecies
var _pet_stats: PetStats
var _tick_interval: float = 60.0   # seconds between ticks
var _elapsed: float = 0.0

func initialize(stats: PetStats, species: PetSpecies) -> void:
    _pet_stats = stats
    pet_species = species

func _process(delta: float) -> void:
    if not _pet_stats or not pet_species:
        return
    _elapsed += delta
    if _elapsed >= _tick_interval:
        _elapsed -= _tick_interval
        _apply_decay()

func _apply_decay() -> void:
    if _pet_stats.is_sleeping():
        # Sleeping: energy recovers, other stats decay slower
        _pet_stats.modify_stat(PetEnums.NeedType.ENERGY, 5.0)
        _pet_stats.modify_stat(PetEnums.NeedType.HUNGER, -pet_species.hunger_decay * 0.5)
        _pet_stats.modify_stat(PetEnums.NeedType.HAPPINESS, -pet_species.happiness_decay * 0.3)
        return

    _pet_stats.modify_stat(PetEnums.NeedType.HUNGER, -pet_species.hunger_decay)
    _pet_stats.modify_stat(PetEnums.NeedType.HAPPINESS, -pet_species.happiness_decay)
    _pet_stats.modify_stat(PetEnums.NeedType.HYGIENE, -pet_species.hygiene_decay)
    _pet_stats.modify_stat(PetEnums.NeedType.ENERGY, -pet_species.energy_decay)

    # Health decays faster when other needs are critical
    var health_decay: float = pet_species.health_decay
    if _pet_stats.hunger < PetStats.CRITICAL_THRESHOLD:
        health_decay += 0.5
    if _pet_stats.hygiene < PetStats.CRITICAL_THRESHOLD:
        health_decay += 0.3
    _pet_stats.modify_stat(PetEnums.NeedType.HEALTH, -health_decay)

    SignalBus.mood_changed.emit(_pet_stats.get_overall_mood())

func process_offline_time(seconds_elapsed: float) -> void:
    ## Called on game load. Simulates decay for time away.
    var ticks: int = int(seconds_elapsed / _tick_interval)
    # Cap offline decay to prevent pet death from long absence
    ticks = mini(ticks, 480)  # max 8 hours of decay
    for _i: int in range(ticks):
        _apply_decay()
```

### Feeding System

```gdscript
extends Node
class_name FeedingSystem

var _pet_stats: PetStats

func initialize(stats: PetStats) -> void:
    _pet_stats = stats

func feed(food: FoodData) -> bool:
    if _pet_stats.is_sleeping():
        return false
    if _pet_stats.hunger >= PetStats.MAX_STAT - 5.0 and not food.is_medicine:
        return false  # not hungry enough

    _pet_stats.modify_stat(PetEnums.NeedType.HUNGER, food.hunger_restore)
    _pet_stats.modify_stat(PetEnums.NeedType.HAPPINESS, food.happiness_change)
    _pet_stats.modify_stat(PetEnums.NeedType.HEALTH, food.health_change)
    _pet_stats.modify_stat(PetEnums.NeedType.HYGIENE, food.hygiene_change)

    SignalBus.food_given.emit(food.item_id)
    SignalBus.care_action.emit(PetEnums.CareAction.FEED)
    return true

func give_medicine(medicine: FoodData) -> bool:
    if not medicine.is_medicine:
        return false
    if not _pet_stats.is_sick():
        return false
    _pet_stats.modify_stat(PetEnums.NeedType.HEALTH, medicine.health_change)
    SignalBus.care_action.emit(PetEnums.CareAction.HEAL)
    return true
```

### Play System

```gdscript
extends Node
class_name PlaySystem

var _pet_stats: PetStats
var _play_cooldown: float = 0.0
const PLAY_COOLDOWN_SECONDS: float = 30.0

func initialize(stats: PetStats) -> void:
    _pet_stats = stats

func _process(delta: float) -> void:
    if _play_cooldown > 0.0:
        _play_cooldown -= delta

func pet_the_pet() -> bool:
    if _pet_stats.is_sleeping():
        return false
    if _play_cooldown > 0.0:
        return false
    _pet_stats.modify_stat(PetEnums.NeedType.HAPPINESS, 5.0)
    _play_cooldown = PLAY_COOLDOWN_SECONDS
    SignalBus.pet_petted.emit()
    SignalBus.care_action.emit(PetEnums.CareAction.PET)
    return true

func start_minigame(game_id: String) -> bool:
    if _pet_stats.is_sleeping() or _pet_stats.is_sick():
        return false
    if _pet_stats.energy < 10.0:
        return false
    _pet_stats.modify_stat(PetEnums.NeedType.ENERGY, -10.0)
    SignalBus.minigame_started.emit(game_id)
    return true

func on_minigame_complete(score: int, coins: int) -> void:
    _pet_stats.modify_stat(PetEnums.NeedType.HAPPINESS, minf(float(score) * 0.5, 30.0))
    SignalBus.care_action.emit(PetEnums.CareAction.PLAY)
    SignalBus.minigame_completed.emit("", score, coins)
```

### Cleaning System

```gdscript
extends Node
class_name CleaningSystem

var _pet_stats: PetStats

func initialize(stats: PetStats) -> void:
    _pet_stats = stats

func bathe() -> bool:
    if _pet_stats.is_sleeping():
        return false
    if _pet_stats.hygiene >= PetStats.MAX_STAT - 5.0:
        return false
    _pet_stats.set_stat(PetEnums.NeedType.HYGIENE, PetStats.MAX_STAT)
    _pet_stats.modify_stat(PetEnums.NeedType.HAPPINESS, 5.0)
    SignalBus.care_action.emit(PetEnums.CareAction.CLEAN)
    return true

func brush() -> bool:
    if _pet_stats.is_sleeping():
        return false
    _pet_stats.modify_stat(PetEnums.NeedType.HYGIENE, 15.0)
    _pet_stats.modify_stat(PetEnums.NeedType.HAPPINESS, 3.0)
    SignalBus.care_action.emit(PetEnums.CareAction.CLEAN)
    return true
```

### Sleep System

```gdscript
extends Node
class_name SleepSystem

var _pet_stats: PetStats
var _sleep_timer: float = 0.0
const SLEEP_DURATION: float = 180.0  # 3 real minutes for full rest

func initialize(stats: PetStats) -> void:
    _pet_stats = stats

func put_to_sleep() -> bool:
    if _pet_stats.is_sleeping():
        return false
    if _pet_stats.energy >= PetStats.MAX_STAT - 10.0:
        return false
    _pet_stats.set_sleeping(true)
    _sleep_timer = SLEEP_DURATION
    SignalBus.care_action.emit(PetEnums.CareAction.SLEEP)
    return true

func wake_up() -> void:
    _pet_stats.set_sleeping(false)
    _sleep_timer = 0.0

func _process(delta: float) -> void:
    if not _pet_stats or not _pet_stats.is_sleeping():
        return
    _sleep_timer -= delta
    if _sleep_timer <= 0.0:
        _pet_stats.set_stat(PetEnums.NeedType.ENERGY, PetStats.MAX_STAT)
        wake_up()
```

### Evolution Manager

```gdscript
extends Node
class_name EvolutionManager

## Tracks care history and determines evolution path.

signal evolution_available()

var _current_species: PetSpecies
var _pet_stats: PetStats
var _age_hours: float = 0.0
var _care_history: Array[float] = []  # rolling care scores
var _games_played: int = 0
var _hygiene_samples: Array[float] = []
const HISTORY_WINDOW: int = 100  # last 100 care score samples

func initialize(stats: PetStats, species: PetSpecies) -> void:
    _pet_stats = stats
    _current_species = species

func _process(delta: float) -> void:
    _age_hours += delta / 3600.0
    SignalBus.pet_age_changed.emit(_age_hours)
    _sample_care(delta)
    _check_evolution()

var _sample_timer: float = 0.0
func _sample_care(delta: float) -> void:
    _sample_timer += delta
    if _sample_timer >= 300.0:  # sample every 5 minutes
        _sample_timer = 0.0
        _care_history.append(_pet_stats.get_care_score())
        _hygiene_samples.append(_pet_stats.hygiene / PetStats.MAX_STAT)
        if _care_history.size() > HISTORY_WINDOW:
            _care_history.pop_front()
        if _hygiene_samples.size() > HISTORY_WINDOW:
            _hygiene_samples.pop_front()

func on_minigame_played() -> void:
    _games_played += 1

func _check_evolution() -> void:
    if _age_hours < _current_species.evolution_age_hours:
        return
    if _current_species.evolves_to.is_empty():
        return
    evolution_available.emit()

func get_evolution_target() -> String:
    ## Evaluate rules and return the best matching evolution.
    var avg_care: float = _get_average_care()
    var avg_hygiene: float = _get_average_hygiene()

    # Sort rules by priority (highest first)
    var rules: Array[EvolutionRule] = _current_species.evolves_to.duplicate()
    rules.sort_custom(func(a: EvolutionRule, b: EvolutionRule) -> bool:
        return a.priority > b.priority
    )

    for rule: EvolutionRule in rules:
        if avg_care >= rule.min_care_score and avg_care <= rule.max_care_score:
            if _games_played >= rule.min_games_played:
                if avg_hygiene >= rule.min_hygiene_avg:
                    return rule.target_species_id

    # Fallback to default evolution
    for rule: EvolutionRule in rules:
        if rule.required_path == PetEnums.EvolutionPath.DEFAULT:
            return rule.target_species_id
    return ""

func evolve(new_species: PetSpecies) -> void:
    var old_stage: PetEnums.LifeStage = _current_species.life_stage
    _current_species = new_species
    _age_hours = 0.0
    _care_history.clear()
    _games_played = 0
    _hygiene_samples.clear()
    SignalBus.evolution_complete.emit(new_species.species_id)
    if new_species.life_stage != old_stage:
        SignalBus.life_stage_changed.emit(new_species.life_stage)

func _get_average_care() -> float:
    if _care_history.is_empty():
        return _pet_stats.get_care_score()
    var total: float = 0.0
    for score: float in _care_history:
        total += score
    return total / float(_care_history.size())

func _get_average_hygiene() -> float:
    if _hygiene_samples.is_empty():
        return _pet_stats.hygiene / PetStats.MAX_STAT
    var total: float = 0.0
    for h: float in _hygiene_samples:
        total += h
    return total / float(_hygiene_samples.size())

func save_data() -> Dictionary:
    return {
        "species_id": _current_species.species_id,
        "age_hours": _age_hours,
        "care_history": _care_history,
        "games_played": _games_played,
        "hygiene_samples": _hygiene_samples
    }
```

### Pet Behavior (Animation Logic)

```gdscript
extends Node2D
class_name PetBehavior

## Controls pet idle animations, reactions, and movement within the room.

@export var wander_speed: float = 30.0
@export var wander_range: Vector2 = Vector2(200, 100)

@onready var _sprite: AnimatedSprite2D = $AnimatedSprite2D
@onready var _thought_bubble: Sprite2D = $ThoughtBubble

var _pet_stats: PetStats
var _idle_timer: float = 0.0
var _wander_target: Vector2 = Vector2.ZERO
var _home_position: Vector2 = Vector2.ZERO
var _current_anim: PetEnums.AnimState = PetEnums.AnimState.IDLE

func initialize(stats: PetStats) -> void:
    _pet_stats = stats
    _home_position = position
    SignalBus.stat_changed.connect(_on_stat_changed)
    SignalBus.care_action.connect(_on_care_action)
    SignalBus.mood_changed.connect(_on_mood_changed)

func _process(delta: float) -> void:
    if not _pet_stats:
        return
    if _pet_stats.is_sleeping():
        _play_anim(PetEnums.AnimState.SLEEPING)
        return
    _idle_timer += delta
    if _idle_timer > randf_range(3.0, 8.0):
        _idle_timer = 0.0
        _idle_behavior()

func _idle_behavior() -> void:
    var mood: PetEnums.Mood = _pet_stats.get_overall_mood()
    match mood:
        PetEnums.Mood.ECSTATIC, PetEnums.Mood.HAPPY:
            _play_anim(PetEnums.AnimState.HAPPY_BOUNCE)
            _random_wander()
        PetEnums.Mood.SAD, PetEnums.Mood.MISERABLE:
            _play_anim(PetEnums.AnimState.SAD_DROOP)
        PetEnums.Mood.SICK:
            _play_anim(PetEnums.AnimState.SICK)
        _:
            if randf() < 0.4:
                _random_wander()
            else:
                _play_anim(PetEnums.AnimState.IDLE)
    _show_need_thought()

func _random_wander() -> void:
    _wander_target = _home_position + Vector2(
        randf_range(-wander_range.x, wander_range.x),
        randf_range(-wander_range.y, wander_range.y)
    )
    _play_anim(PetEnums.AnimState.WALKING)
    var tween: Tween = create_tween()
    tween.tween_property(self, "position", _wander_target, position.distance_to(_wander_target) / wander_speed)
    tween.tween_callback(func() -> void: _play_anim(PetEnums.AnimState.IDLE))

func _show_need_thought() -> void:
    ## Show thought bubble for lowest need.
    var lowest_need: PetEnums.NeedType = PetEnums.NeedType.HUNGER
    var lowest_val: float = PetStats.MAX_STAT
    for need: int in PetEnums.NeedType.values():
        var val: float = _pet_stats.get_stat(need)
        if val < lowest_val:
            lowest_val = val
            lowest_need = need
    if lowest_val < PetStats.CRITICAL_THRESHOLD:
        _thought_bubble.visible = true
        # Set thought icon based on lowest_need
    else:
        _thought_bubble.visible = false

func _play_anim(anim: PetEnums.AnimState) -> void:
    _current_anim = anim
    var anim_name: String = PetEnums.AnimState.keys()[anim].to_lower()
    if _sprite.sprite_frames and _sprite.sprite_frames.has_animation(anim_name):
        _sprite.play(anim_name)

func _on_stat_changed(_need: PetEnums.NeedType, _value: float, _max_value: float) -> void:
    _show_need_thought()

func _on_care_action(action: PetEnums.CareAction) -> void:
    match action:
        PetEnums.CareAction.FEED:
            _play_anim(PetEnums.AnimState.EATING)
        PetEnums.CareAction.CLEAN:
            _play_anim(PetEnums.AnimState.BATHING)
        PetEnums.CareAction.PLAY, PetEnums.CareAction.PET:
            _play_anim(PetEnums.AnimState.HAPPY_BOUNCE)

func _on_mood_changed(mood: PetEnums.Mood) -> void:
    if mood == PetEnums.Mood.SICK:
        _play_anim(PetEnums.AnimState.SICK)
```

### Customization System

```gdscript
extends Node
class_name OutfitManager

## Manages equipped outfits and accessories on the pet.

var _equipped: Dictionary = {}   # slot -> item_id
var _owned_items: Array[String] = []

const SLOTS: Array[String] = ["hat", "glasses", "shirt", "accessory"]

func equip(item_id: String, slot: String) -> bool:
    if item_id not in _owned_items:
        return false
    if slot not in SLOTS:
        return false
    _equipped[slot] = item_id
    SignalBus.item_equipped.emit(item_id, slot)
    SignalBus.outfit_changed.emit(slot, item_id)
    return true

func unequip(slot: String) -> void:
    _equipped.erase(slot)
    SignalBus.outfit_changed.emit(slot, "")

func add_owned(item_id: String) -> void:
    if item_id not in _owned_items:
        _owned_items.append(item_id)

func get_equipped(slot: String) -> String:
    return _equipped.get(slot, "")

func get_owned_items() -> Array[String]:
    return _owned_items

func save_data() -> Dictionary:
    return {"equipped": _equipped.duplicate(), "owned": _owned_items.duplicate()}

func load_data(data: Dictionary) -> void:
    _equipped = data.get("equipped", {})
    _owned_items = data.get("owned", [])
```

### Economy (Coin Manager)

```gdscript
extends Node
class_name CoinManager

var _coins: int = 100

func get_coins() -> int:
    return _coins

func add_coins(amount: int) -> void:
    _coins += amount
    SignalBus.coins_changed.emit(_coins)

func spend_coins(amount: int) -> bool:
    if _coins < amount:
        return false
    _coins -= amount
    SignalBus.coins_changed.emit(_coins)
    return true
```

### Save Manager

```gdscript
extends Node

const SAVE_PATH: String = "user://pet_save.json"

var _pet_stats: PetStats
var _evolution_mgr: EvolutionManager
var _outfit_mgr: OutfitManager
var _coin_mgr: CoinManager

func initialize(stats: PetStats, evo: EvolutionManager, outfit: OutfitManager, coins: CoinManager) -> void:
    _pet_stats = stats
    _evolution_mgr = evo
    _outfit_mgr = outfit
    _coin_mgr = coins

func save_game() -> void:
    var data: Dictionary = {
        "version": 1,
        "timestamp": Time.get_unix_time_from_system(),
        "stats": _pet_stats.save_data(),
        "evolution": _evolution_mgr.save_data(),
        "outfit": _outfit_mgr.save_data(),
        "coins": _coin_mgr.get_coins()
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
    var parsed: Variant = JSON.parse_string(file.get_as_text())
    if parsed == null or not parsed is Dictionary:
        return false
    var data: Dictionary = parsed
    _pet_stats.load_data(data.get("stats", {}))
    _coin_mgr._coins = data.get("coins", 100)

    # Process offline time
    var saved_time: float = data.get("timestamp", Time.get_unix_time_from_system())
    var elapsed: float = Time.get_unix_time_from_system() - saved_time
    if elapsed > 60.0:  # at least 1 minute away
        GameManager.need_decay.process_offline_time(elapsed)

    return true
```

### Mini-Game Base

```gdscript
extends Control
class_name MinigameBase

## Abstract base for mini-games. Subclass and override.

signal game_finished(score: int, coins_earned: int)

var _score: int = 0
var _time_remaining: float = 30.0
var _is_active: bool = false

func start_game() -> void:
    _score = 0
    _time_remaining = 30.0
    _is_active = true

func _process(delta: float) -> void:
    if not _is_active:
        return
    _time_remaining -= delta
    if _time_remaining <= 0.0:
        end_game()

func add_score(points: int) -> void:
    _score += points

func end_game() -> void:
    _is_active = false
    var coins: int = _score / 10  # 10 points = 1 coin
    game_finished.emit(_score, coins)
    SignalBus.minigame_completed.emit("", _score, coins)
```

---

## Scene Tree Structure

```
Main (Node2D)
+-- PetRoom (Node2D)
|   +-- Background (TextureRect)
|   +-- RoomDecor (Node2D) -> decorative items
|   +-- PetDisplay (Node2D)
|   |   +-- PetBehavior (Node2D)
|   |   |   +-- AnimatedSprite2D -> pet animations
|   |   |   +-- ThoughtBubble (Sprite2D)
|   |   +-- OutfitOverlay (Node2D) -> equipped item sprites
|   +-- InteractionZones (Node2D)
+-- UI (CanvasLayer)
|   +-- HUD (Control)
|   |   +-- StatBars (VBoxContainer)
|   |   |   +-- HungerBar, HappyBar, HygieneBar, EnergyBar, HealthBar
|   |   +-- CoinDisplay (Label)
|   |   +-- MoodIcon (TextureRect)
|   |   +-- AgeDisplay (Label)
|   +-- ActionButtons (HBoxContainer)
|   |   +-- FeedButton, PlayButton, CleanButton, SleepButton
|   +-- ShopScreen (Panel)
|   +-- MinigameContainer (Control)
|   +-- EvolutionCutscene (Control)
+-- Systems (Node)
    +-- PetStats
    +-- NeedDecaySystem
    +-- FeedingSystem
    +-- PlaySystem
    +-- CleaningSystem
    +-- SleepSystem
    +-- EvolutionManager
    +-- OutfitManager
    +-- CoinManager
```

---

## Signal Flow

```
Real-time tick (every 60s)
  -> NeedDecaySystem._apply_decay()
    -> PetStats.modify_stat() for each need
      -> SignalBus.stat_changed -> StatBars update
      -> _check_health() -> SignalBus.pet_sick (if critical)
    -> SignalBus.mood_changed -> PetBehavior._on_mood_changed()

Player taps Feed button
  -> FeedingSystem.feed(food)
    -> PetStats.modify_stat(HUNGER, +restore)
    -> SignalBus.food_given -> play eating animation
    -> SignalBus.care_action -> EvolutionManager tracks care

Evolution timer reached
  -> EvolutionManager._check_evolution()
    -> get_evolution_target() -> evaluate rules
    -> evolution_available signal
    -> UI shows evolution cutscene
    -> EvolutionManager.evolve()
      -> SignalBus.evolution_complete -> update sprites
      -> SignalBus.life_stage_changed -> unlock new content

App close/background
  -> SaveManager.save_game() -> write timestamp + state

App open
  -> SaveManager.load_game() -> read state
  -> NeedDecaySystem.process_offline_time(elapsed)
    -> Stats decayed proportionally to time away
```

---

## Testing Checklist

- [ ] Stat decay: all 5 needs decrease over time at correct rates
- [ ] Feeding: hunger increases, hygiene slightly decreases (messy food)
- [ ] Overfeeding: cannot feed when hunger is nearly full
- [ ] Cleaning: hygiene restores to max on bath
- [ ] Sleep: energy recovers during sleep, other stats decay slower
- [ ] Sickness: triggers when health < 10, only medicine cures
- [ ] Medicine: only works when sick, restores health
- [ ] Evolution: triggers after correct age + care score match
- [ ] Evolution branching: different care patterns produce different evolutions
- [ ] Offline decay: stats decrease proportionally to time away, capped at 8 hours
- [ ] Mood display: correctly reflects average stat levels
- [ ] Thought bubbles: show lowest critical need icon
- [ ] Mini-game: deducts energy, awards coins on completion
- [ ] Outfit equip: visual overlay updates on pet sprite
- [ ] Coins: earned from mini-games, spent in shop
- [ ] Save/load: full round-trip preserves all state

---

## Common Mistakes

1. **Pet dying from unlimited offline decay**: Always cap offline decay time. A pet dead after a weekend away is not fun.
2. **All stats decaying equally**: Differentiated decay rates create interesting triage decisions (do I feed or clean first?).
3. **No visual feedback for care actions**: Every action needs an animation response from the pet. Silent stat changes feel broken.
4. **Evolution being random**: Players must feel their care choices led to the evolution result. Make the logic transparent via hints.
5. **Mini-games that don't affect pet stats**: Mini-games feel pointless if they only give coins. They should restore happiness and cost energy.
6. **Sickness with no warning**: Provide visual cues (pet color change, slower movement) before the sick threshold.
7. **No reason to return after stats are full**: Add daily login bonuses, seasonal events, or evolving room decorations.
8. **Customization items with no preview**: Always show how an item looks before purchase.
