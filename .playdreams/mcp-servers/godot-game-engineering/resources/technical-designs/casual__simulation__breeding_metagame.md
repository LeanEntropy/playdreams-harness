# Breeding Game Metagame Design (Godot 4.6 / 4.7)

> **Related:** See [casual__simulation__breeding.md](casual__simulation__breeding.md) for core gameplay systems, architecture, and scene tree.

## Overview

Metagame systems for breeding games: collection tracking, creature care, leveling, and progression.

---

## Collection Manager

```gdscript
extends Node

signal creature_discovered(species_id: String)
signal collection_milestone(percentage: float)

var discovered_species: Dictionary = {}  # species_id -> discovery_data
var owned_creatures: Dictionary = {}     # creature_id -> CreatureData
var total_species_count: int = 0

func _ready() -> void:
    total_species_count = CreatureDatabase.get_total_species()

func add_creature(creature: CreatureData) -> void:
    owned_creatures[creature.id] = creature

    if not discovered_species.has(creature.species_id):
        discovered_species[creature.species_id] = {
            "first_discovered": Time.get_unix_time_from_system(),
            "times_bred": 0,
            "highest_level": 1
        }
        creature_discovered.emit(creature.species_id)
        _check_milestones()

    discovered_species[creature.species_id].times_bred += 1

func remove_creature(creature_id: String) -> void:
    owned_creatures.erase(creature_id)

func get_collection_percentage() -> float:
    return float(discovered_species.size()) / total_species_count * 100.0

func _check_milestones() -> void:
    var percentage = get_collection_percentage()
    var milestones = [25.0, 50.0, 75.0, 90.0, 100.0]

    for milestone in milestones:
        if percentage >= milestone:
            collection_milestone.emit(milestone)

func get_creatures_by_element(element: String) -> Array[CreatureData]:
    var result: Array[CreatureData] = []
    for creature in owned_creatures.values():
        if creature.genotype.has_element(element):
            result.append(creature)
    return result

func get_breeding_hint(species_id: String) -> Dictionary:
    var recipe = CreatureDatabase.get_breeding_recipe(species_id)
    if recipe and discovered_species.has(recipe.parent_a) and discovered_species.has(recipe.parent_b):
        return recipe
    return {}
```

---

## Care System

```gdscript
extends Node
class_name CareSystem

signal creature_fed(creature: CreatureData)
signal creature_played(creature: CreatureData)
signal happiness_changed(creature: CreatureData, new_value: float)
signal growth_stage_changed(creature: CreatureData, new_stage: CreatureData.GrowthStage)

const HAPPINESS_DECAY_RATE = 0.1  # Per minute
const FEEDING_HAPPINESS_GAIN = 20.0
const PLAY_HAPPINESS_GAIN = 15.0

var growth_times: Dictionary = {
    CreatureData.GrowthStage.EGG: 1800.0,      # 30 min
    CreatureData.GrowthStage.BABY: 3600.0,     # 1 hour
    CreatureData.GrowthStage.JUVENILE: 7200.0  # 2 hours
}

func update_creature(creature: CreatureData, delta_minutes: float) -> void:
    # Happiness decay
    var old_happiness = creature.happiness
    creature.happiness = max(0.0, creature.happiness - HAPPINESS_DECAY_RATE * delta_minutes)

    if creature.happiness != old_happiness:
        happiness_changed.emit(creature, creature.happiness)

    # Growth progression
    _update_growth(creature, delta_minutes)

    # Breeding cooldown
    creature.breeding_cooldown = max(0.0, creature.breeding_cooldown - delta_minutes * 60.0)

func _update_growth(creature: CreatureData, delta_minutes: float) -> void:
    if creature.growth_stage >= CreatureData.GrowthStage.ADULT:
        return

    var required_time = growth_times.get(creature.growth_stage, 0.0)
    var current_time = Time.get_unix_time_from_system()
    var age_seconds = current_time - creature.birth_time

    if age_seconds >= required_time:
        var new_stage = creature.growth_stage + 1
        creature.growth_stage = new_stage
        creature.birth_time = current_time  # Reset for next stage
        growth_stage_changed.emit(creature, new_stage)

func feed_creature(creature: CreatureData, food_quality: float = 1.0) -> bool:
    if creature.growth_stage == CreatureData.GrowthStage.EGG:
        return false

    creature.happiness = min(100.0, creature.happiness + FEEDING_HAPPINESS_GAIN * food_quality)
    creature.fed_time = Time.get_unix_time_from_system()

    # XP for feeding
    creature.experience += int(10 * food_quality)
    _check_level_up(creature)

    creature_fed.emit(creature)
    happiness_changed.emit(creature, creature.happiness)
    return true

func play_with_creature(creature: CreatureData) -> bool:
    if creature.growth_stage < CreatureData.GrowthStage.JUVENILE:
        return false

    creature.happiness = min(100.0, creature.happiness + PLAY_HAPPINESS_GAIN)
    creature.experience += 15
    _check_level_up(creature)

    creature_played.emit(creature)
    happiness_changed.emit(creature, creature.happiness)
    return true

func _check_level_up(creature: CreatureData) -> void:
    var xp_needed = creature.level * 100
    while creature.experience >= xp_needed:
        creature.experience -= xp_needed
        creature.level += 1
        xp_needed = creature.level * 100
```

---

## Testing Checklist

- [ ] Collection tracking works
- [ ] Milestones trigger at correct percentages
- [ ] Breeding hints reveal known recipes
- [ ] Happiness decays and increases correctly
- [ ] Feeding gives XP and happiness
- [ ] Play interaction requires juvenile+ stage
- [ ] Level-up triggers at correct XP thresholds
- [ ] Growth stages progress on schedule
- [ ] Save/load preserves all creature data

---

*This metagame document covers collection tracking and creature care/progression for breeding games in Godot 4.6 / 4.7.*
