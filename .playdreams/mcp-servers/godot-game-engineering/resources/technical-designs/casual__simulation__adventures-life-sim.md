# Life Simulation Technical Design (Godot 4.6 / 4.7)

## Overview

Technical specification for implementing life simulation games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
life_sim/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── TimeManager.gd
│   │   └── RelationshipManager.gd
│   ├── core/
│   │   ├── SimCharacter.gd
│   │   ├── NeedSystem.gd
│   │   ├── MoodSystem.gd
│   │   └── SkillSystem.gd
│   ├── social/
│   │   ├── Relationship.gd
│   │   ├── Interaction.gd
│   │   └── SocialManager.gd
│   ├── world/
│   │   ├── Lot.gd
│   │   ├── Room.gd
│   │   └── InteractableObject.gd
│   └── ui/
│       ├── NeedsPanel.gd
│       ├── RelationshipPanel.gd
│       └── BuildModeUI.gd
├── scenes/
│   ├── characters/
│   ├── objects/
│   └── ui/
└── resources/
    ├── traits/
    ├── careers/
    └── interactions/
```

---

## Core Systems

### 1. Character Data

```gdscript
extends Resource
class_name SimCharacterData

@export var id: String
@export var first_name: String
@export var last_name: String
@export var age: int
@export var life_stage: LifeStage
@export var traits: Array[TraitData]
@export var appearance: AppearanceData

@export var needs: Dictionary = {
    "hunger": 100.0,
    "energy": 100.0,
    "hygiene": 100.0,
    "bladder": 100.0,
    "social": 100.0,
    "fun": 100.0
}

@export var skills: Dictionary = {}
@export var career: CareerData
@export var relationships: Dictionary = {}  # sim_id -> RelationshipData

enum LifeStage { BABY, TODDLER, CHILD, TEEN, ADULT, ELDER }

func get_full_name() -> String:
    return first_name + " " + last_name

func get_mood() -> float:
    var total = 0.0
    for need in needs.values():
        total += need
    return total / needs.size()
```

### 2. Need System

```gdscript
extends Node
class_name NeedSystem

signal need_changed(need_name: String, value: float)
signal need_critical(need_name: String)
signal need_fulfilled(need_name: String)

const CRITICAL_THRESHOLD = 15.0
const LOW_THRESHOLD = 30.0

var decay_rates: Dictionary = {
    "hunger": 0.5,      # per game minute
    "energy": 0.3,
    "hygiene": 0.2,
    "bladder": 0.8,
    "social": 0.15,
    "fun": 0.25
}

var character_data: SimCharacterData

func _ready() -> void:
    # Apply trait modifiers to decay rates
    _apply_trait_modifiers()

func _apply_trait_modifiers() -> void:
    for trait in character_data.traits:
        for need_name in trait.need_modifiers:
            if decay_rates.has(need_name):
                decay_rates[need_name] *= trait.need_modifiers[need_name]

func update_needs(delta_minutes: float) -> void:
    for need_name in character_data.needs:
        var decay = decay_rates.get(need_name, 0.3) * delta_minutes
        change_need(need_name, -decay)

func change_need(need_name: String, amount: float) -> void:
    if not character_data.needs.has(need_name):
        return

    var old_value = character_data.needs[need_name]
    var new_value = clamp(old_value + amount, 0.0, 100.0)
    character_data.needs[need_name] = new_value

    need_changed.emit(need_name, new_value)

    # Check thresholds
    if new_value <= CRITICAL_THRESHOLD and old_value > CRITICAL_THRESHOLD:
        need_critical.emit(need_name)
    elif new_value >= 80.0 and old_value < 80.0:
        need_fulfilled.emit(need_name)

func get_lowest_need() -> String:
    var lowest_name = ""
    var lowest_value = 100.0

    for need_name in character_data.needs:
        if character_data.needs[need_name] < lowest_value:
            lowest_value = character_data.needs[need_name]
            lowest_name = need_name

    return lowest_name

func is_need_critical(need_name: String) -> bool:
    return character_data.needs.get(need_name, 100.0) <= CRITICAL_THRESHOLD
```

### 3. Mood System

```gdscript
extends Node
class_name MoodSystem

signal mood_changed(mood_value: float, mood_state: MoodState)
signal moodlet_added(moodlet: Moodlet)
signal moodlet_removed(moodlet: Moodlet)

enum MoodState { VERY_SAD, SAD, NEUTRAL, HAPPY, VERY_HAPPY }

var character_data: SimCharacterData
var need_system: NeedSystem
var active_moodlets: Array[Moodlet] = []
var environment_modifier: float = 0.0

func calculate_mood() -> float:
    # Base mood from needs
    var base_mood = character_data.get_mood()

    # Apply moodlets
    var moodlet_modifier = 0.0
    for moodlet in active_moodlets:
        moodlet_modifier += moodlet.mood_effect

    # Apply environment
    var total = base_mood + moodlet_modifier + environment_modifier

    return clamp(total, 0.0, 100.0)

func get_mood_state() -> MoodState:
    var mood = calculate_mood()

    if mood >= 80:
        return MoodState.VERY_HAPPY
    elif mood >= 60:
        return MoodState.HAPPY
    elif mood >= 40:
        return MoodState.NEUTRAL
    elif mood >= 20:
        return MoodState.SAD
    else:
        return MoodState.VERY_SAD

func add_moodlet(moodlet: Moodlet) -> void:
    # Check for duplicate
    for existing in active_moodlets:
        if existing.id == moodlet.id:
            existing.duration = moodlet.duration  # Refresh
            return

    active_moodlets.append(moodlet)
    moodlet_added.emit(moodlet)
    mood_changed.emit(calculate_mood(), get_mood_state())

func update_moodlets(delta_minutes: float) -> void:
    var to_remove: Array[Moodlet] = []

    for moodlet in active_moodlets:
        moodlet.duration -= delta_minutes
        if moodlet.duration <= 0:
            to_remove.append(moodlet)

    for moodlet in to_remove:
        active_moodlets.erase(moodlet)
        moodlet_removed.emit(moodlet)

    if not to_remove.is_empty():
        mood_changed.emit(calculate_mood(), get_mood_state())

func set_environment_modifier(value: float) -> void:
    environment_modifier = value
    mood_changed.emit(calculate_mood(), get_mood_state())
```

### 4. Moodlet Resource

```gdscript
extends Resource
class_name Moodlet

@export var id: String
@export var display_name: String
@export var description: String
@export var mood_effect: float  # Can be positive or negative
@export var duration: float  # In game minutes, -1 for permanent
@export var icon: Texture2D
@export var category: MoodletCategory

enum MoodletCategory { SOCIAL, ENVIRONMENT, EVENT, NEED, TRAIT }
```

### 5. Relationship System

```gdscript
extends Resource
class_name RelationshipData

@export var sim_a_id: String
@export var sim_b_id: String
@export var friendship: float = 0.0  # -100 to 100
@export var romance: float = 0.0     # 0 to 100
@export var relationship_type: RelationshipType
@export var interaction_history: Array[InteractionRecord]

enum RelationshipType {
    STRANGER, ACQUAINTANCE, FRIEND, GOOD_FRIEND, BEST_FRIEND,
    ROMANTIC_INTEREST, PARTNER, SPOUSE, ENEMY,
    PARENT, CHILD, SIBLING
}

func get_relationship_type() -> RelationshipType:
    if romance >= 100 and friendship >= 50:
        return RelationshipType.SPOUSE
    elif romance >= 50:
        return RelationshipType.PARTNER
    elif romance > 0:
        return RelationshipType.ROMANTIC_INTEREST
    elif friendship >= 75:
        return RelationshipType.BEST_FRIEND
    elif friendship >= 50:
        return RelationshipType.GOOD_FRIEND
    elif friendship >= 25:
        return RelationshipType.FRIEND
    elif friendship >= 0:
        return RelationshipType.ACQUAINTANCE
    elif friendship <= -50:
        return RelationshipType.ENEMY
    else:
        return RelationshipType.STRANGER

func modify_friendship(amount: float) -> void:
    friendship = clamp(friendship + amount, -100.0, 100.0)
    relationship_type = get_relationship_type()

func modify_romance(amount: float) -> void:
    romance = clamp(romance + amount, 0.0, 100.0)
    relationship_type = get_relationship_type()
```

### 6. Interaction System

```gdscript
extends Resource
class_name InteractionData

@export var id: String
@export var display_name: String
@export var category: InteractionCategory
@export var animation_name: String

@export var friendship_change: Vector2 = Vector2(-5, 10)  # min, max
@export var romance_change: Vector2 = Vector2(0, 0)
@export var fun_change: float = 5.0
@export var social_change: float = 10.0

@export var duration_minutes: float = 5.0
@export var requirements: InteractionRequirements

enum InteractionCategory { FRIENDLY, ROMANTIC, MEAN, FUNNY, SPECIAL }

func calculate_success(actor: SimCharacterData, target: SimCharacterData, relationship: RelationshipData) -> float:
    var base_chance = 0.7

    # Trait compatibility
    base_chance += _trait_compatibility(actor, target) * 0.2

    # Relationship level bonus
    base_chance += relationship.friendship / 500.0

    # Mood modifier
    var mood = actor.get_mood()
    base_chance += (mood - 50) / 200.0

    return clamp(base_chance, 0.1, 0.95)

func _trait_compatibility(a: SimCharacterData, b: SimCharacterData) -> float:
    var score = 0.0
    for trait_a in a.traits:
        for trait_b in b.traits:
            if trait_a.compatible_traits.has(trait_b.id):
                score += 0.2
            if trait_a.incompatible_traits.has(trait_b.id):
                score -= 0.2
    return clamp(score, -1.0, 1.0)
```

### 7. Social Manager

```gdscript
extends Node

signal interaction_started(actor: SimCharacter, target: SimCharacter, interaction: InteractionData)
signal interaction_completed(success: bool, results: Dictionary)

var relationships: Dictionary = {}  # "id_a:id_b" -> RelationshipData

func get_relationship(sim_a: String, sim_b: String) -> RelationshipData:
    var key = _make_key(sim_a, sim_b)

    if not relationships.has(key):
        var rel = RelationshipData.new()
        rel.sim_a_id = sim_a
        rel.sim_b_id = sim_b
        relationships[key] = rel

    return relationships[key]

func _make_key(id_a: String, id_b: String) -> String:
    if id_a < id_b:
        return id_a + ":" + id_b
    return id_b + ":" + id_a

func perform_interaction(actor: SimCharacter, target: SimCharacter, interaction: InteractionData) -> void:
    interaction_started.emit(actor, target, interaction)

    var relationship = get_relationship(actor.data.id, target.data.id)
    var success_chance = interaction.calculate_success(actor.data, target.data, relationship)
    var success = randf() < success_chance

    var results = {
        "success": success,
        "friendship_change": 0.0,
        "romance_change": 0.0
    }

    if success:
        results.friendship_change = randf_range(interaction.friendship_change.x, interaction.friendship_change.y)
        results.romance_change = randf_range(interaction.romance_change.x, interaction.romance_change.y)
    else:
        results.friendship_change = interaction.friendship_change.x * 0.5

    # Apply changes
    relationship.modify_friendship(results.friendship_change)
    relationship.modify_romance(results.romance_change)

    # Need changes
    actor.need_system.change_need("social", interaction.social_change)
    actor.need_system.change_need("fun", interaction.fun_change)

    interaction_completed.emit(success, results)

func decay_relationships(delta_days: float) -> void:
    for relationship in relationships.values():
        # Decay based on relationship level
        var decay = 1.0 * delta_days

        match relationship.relationship_type:
            RelationshipData.RelationshipType.BEST_FRIEND:
                decay *= 0.5
            RelationshipData.RelationshipType.SPOUSE:
                decay *= 0.25
            RelationshipData.RelationshipType.PARENT,\
            RelationshipData.RelationshipType.CHILD,\
            RelationshipData.RelationshipType.SIBLING:
                decay = 0.0

        relationship.modify_friendship(-decay)
```

### 8. Time Manager

```gdscript
extends Node

signal minute_passed(game_minute: int)
signal hour_passed(game_hour: int)
signal day_passed(game_day: int)
signal time_updated(hour: int, minute: int)

const REAL_SECONDS_PER_GAME_MINUTE = 1.0

var game_speed: float = 1.0
var paused: bool = false

var current_minute: int = 0
var current_hour: int = 6  # Start at 6 AM
var current_day: int = 1
var current_week: int = 1

var accumulated_time: float = 0.0

func _process(delta: float) -> void:
    if paused:
        return

    accumulated_time += delta * game_speed

    while accumulated_time >= REAL_SECONDS_PER_GAME_MINUTE:
        accumulated_time -= REAL_SECONDS_PER_GAME_MINUTE
        _advance_minute()

func _advance_minute() -> void:
    current_minute += 1
    minute_passed.emit(current_minute)

    if current_minute >= 60:
        current_minute = 0
        current_hour += 1
        hour_passed.emit(current_hour)

        if current_hour >= 24:
            current_hour = 0
            current_day += 1
            day_passed.emit(current_day)

            if current_day > 7:
                current_day = 1
                current_week += 1

    time_updated.emit(current_hour, current_minute)

func set_speed(speed: int) -> void:
    match speed:
        0: paused = true
        1:
            paused = false
            game_speed = 1.0
        2:
            paused = false
            game_speed = 3.0
        3:
            paused = false
            game_speed = 10.0

func get_time_string() -> String:
    var hour_12 = current_hour % 12
    if hour_12 == 0:
        hour_12 = 12
    var ampm = "AM" if current_hour < 12 else "PM"
    return "%d:%02d %s" % [hour_12, current_minute, ampm]

func get_day_name() -> String:
    var days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
    return days[(current_day - 1) % 7]
```

### 9. Interactable Object

```gdscript
extends Node3D
class_name InteractableObject

signal interaction_started(sim: SimCharacter)
signal interaction_finished(sim: SimCharacter)

@export var object_data: InteractableObjectData
@export var interaction_points: Array[Marker3D]

var current_user: SimCharacter = null
var is_in_use: bool = false

func get_available_interactions(sim: SimCharacter) -> Array[ObjectInteraction]:
    var available: Array[ObjectInteraction] = []

    for interaction in object_data.interactions:
        if _check_requirements(sim, interaction):
            available.append(interaction)

    return available

func _check_requirements(sim: SimCharacter, interaction: ObjectInteraction) -> bool:
    # Check skill requirements
    for skill_name in interaction.required_skills:
        var required_level = interaction.required_skills[skill_name]
        var current_level = sim.data.skills.get(skill_name, 0)
        if current_level < required_level:
            return false

    return true

func start_interaction(sim: SimCharacter, interaction: ObjectInteraction) -> void:
    if is_in_use:
        return

    is_in_use = true
    current_user = sim

    # Move sim to interaction point
    var point = _get_nearest_interaction_point(sim.global_position)
    sim.move_to(point.global_position)

    interaction_started.emit(sim)

    # Start interaction timer
    var timer = get_tree().create_timer(interaction.duration_minutes * TimeManager.REAL_SECONDS_PER_GAME_MINUTE / TimeManager.game_speed)
    timer.timeout.connect(_on_interaction_complete.bind(sim, interaction))

func _on_interaction_complete(sim: SimCharacter, interaction: ObjectInteraction) -> void:
    # Apply need changes
    for need_name in interaction.need_changes:
        sim.need_system.change_need(need_name, interaction.need_changes[need_name])

    # Apply skill XP
    for skill_name in interaction.skill_xp:
        sim.skill_system.add_xp(skill_name, interaction.skill_xp[skill_name])

    is_in_use = false
    current_user = null
    interaction_finished.emit(sim)

func _get_nearest_interaction_point(pos: Vector3) -> Marker3D:
    var nearest: Marker3D = interaction_points[0]
    var nearest_dist = pos.distance_to(nearest.global_position)

    for point in interaction_points:
        var dist = pos.distance_to(point.global_position)
        if dist < nearest_dist:
            nearest = point
            nearest_dist = dist

    return nearest
```

### 10. Skill System

```gdscript
extends Node
class_name SkillSystem

signal skill_xp_gained(skill_name: String, amount: int)
signal skill_level_up(skill_name: String, new_level: int)

var character_data: SimCharacterData
var skill_xp: Dictionary = {}  # skill_name -> current_xp

const XP_REQUIREMENTS = [0, 100, 250, 500, 800, 1200, 1700, 2300, 3000, 3800, 5000]

func add_xp(skill_name: String, amount: int) -> void:
    if not skill_xp.has(skill_name):
        skill_xp[skill_name] = 0
        character_data.skills[skill_name] = 0

    # Apply trait modifiers
    var modifier = 1.0
    for trait in character_data.traits:
        if trait.skill_modifiers.has(skill_name):
            modifier *= trait.skill_modifiers[skill_name]

    # Apply mood modifier
    var mood_state = character_data.get_mood()
    if mood_state >= 80:
        modifier *= 1.2
    elif mood_state <= 30:
        modifier *= 0.8

    var modified_amount = int(amount * modifier)
    skill_xp[skill_name] += modified_amount
    skill_xp_gained.emit(skill_name, modified_amount)

    # Check for level up
    var current_level = character_data.skills[skill_name]
    if current_level < 10:
        var required_xp = XP_REQUIREMENTS[current_level + 1]
        if skill_xp[skill_name] >= required_xp:
            character_data.skills[skill_name] += 1
            skill_level_up.emit(skill_name, current_level + 1)

func get_skill_progress(skill_name: String) -> float:
    var current_level = character_data.skills.get(skill_name, 0)
    if current_level >= 10:
        return 1.0

    var current_xp = skill_xp.get(skill_name, 0)
    var current_req = XP_REQUIREMENTS[current_level]
    var next_req = XP_REQUIREMENTS[current_level + 1]

    return float(current_xp - current_req) / (next_req - current_req)
```

---

## Scene Structure

```
World
├── Lot (current playable area)
│   ├── Terrain
│   ├── Rooms (Array)
│   │   └── Room
│   │       ├── Walls
│   │       ├── Floor
│   │       └── Objects (Array)
│   └── OutdoorArea
├── Characters (Array)
│   └── SimCharacter
│       ├── Model3D
│       ├── NeedSystem
│       ├── MoodSystem
│       ├── SkillSystem
│       └── AI_Controller
├── UI (CanvasLayer)
│   ├── TopBar
│   ├── NeedsPanel
│   ├── PortraitPanel
│   ├── MoodletDisplay
│   └── InteractionMenu
└── Managers
    ├── TimeManager
    ├── SocialManager
    └── BuildModeManager
```

---

## Data Formats

### Trait Definition

```json
{
    "id": "outgoing",
    "display_name": "Outgoing",
    "description": "Loves meeting new people",
    "category": "social",
    "need_modifiers": {
        "social": 1.5
    },
    "skill_modifiers": {
        "charisma": 1.2
    },
    "compatible_traits": ["cheerful", "active"],
    "incompatible_traits": ["shy", "loner"],
    "autonomous_behaviors": ["introduce_self", "throw_party"]
}
```

### Object Definition

```json
{
    "id": "stove_basic",
    "display_name": "Basic Stove",
    "category": "appliances",
    "price": 500,
    "environment_score": 1,
    "interactions": [
        {
            "id": "cook_meal",
            "display_name": "Cook Meal",
            "duration_minutes": 30,
            "need_changes": { "hunger": 50 },
            "skill_xp": { "cooking": 10 },
            "required_skills": {}
        },
        {
            "id": "cook_gourmet",
            "display_name": "Cook Gourmet Meal",
            "duration_minutes": 60,
            "need_changes": { "hunger": 80, "fun": 10 },
            "skill_xp": { "cooking": 25 },
            "required_skills": { "cooking": 5 }
        }
    ]
}
```

---

## Testing Checklist

- [ ] Needs decay at correct rates
- [ ] Mood calculates correctly from needs + moodlets
- [ ] Relationships form and decay properly
- [ ] Interactions succeed/fail based on calculations
- [ ] Skills progress with XP
- [ ] Time advances correctly at all speeds
- [ ] Objects provide correct need/skill changes
- [ ] Traits modify behavior appropriately
- [ ] Save/load preserves all character data

---

*This document provides implementation patterns for life simulation games in Godot 4.6 / 4.7.*
