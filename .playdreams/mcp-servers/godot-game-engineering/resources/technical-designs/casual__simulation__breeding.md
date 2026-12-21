# Breeding Game Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__simulation__breeding_metagame.md](casual__simulation__breeding_metagame.md) for collection tracking, care/feeding, and progression systems.

## Overview

Technical specification for implementing creature breeding and genetics games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
breeding_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── GeneticsEngine.gd
│   │   ├── CreatureDatabase.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── Creature.gd
│   │   ├── Gene.gd
│   │   ├── Habitat.gd
│   │   └── BreedingPair.gd
│   ├── breeding/
│   │   ├── BreedingManager.gd
│   │   ├── HatchingManager.gd
│   │   └── MutationSystem.gd
│   └── ui/
│       ├── HabitatUI.gd
│       ├── BreedingUI.gd
│       └── CollectionUI.gd
├── scenes/
│   ├── creatures/
│   ├── habitats/
│   └── ui/
└── resources/
    ├── creatures/
    ├── elements/
    └── genes/
```

---

## Core Systems

### 1. Creature Data

```gdscript
extends Resource
class_name CreatureData

@export var id: String
@export var species_id: String
@export var display_name: String
@export var nickname: String = ""

# Genetics
@export var genotype: GenotypeData
@export var phenotype: PhenotypeData

# Stats
@export var rarity: Rarity
@export var level: int = 1
@export var experience: int = 0
@export var generation: int = 1

@export var base_stats: Dictionary = {
    "health": 100,
    "attack": 50,
    "defense": 50,
    "speed": 50
}

# State
@export var growth_stage: GrowthStage = GrowthStage.EGG
@export var happiness: float = 100.0
@export var fed_time: float = 0.0
@export var birth_time: float = 0.0

# Breeding
@export var parent_a_id: String = ""
@export var parent_b_id: String = ""
@export var breeding_cooldown: float = 0.0

enum Rarity { COMMON, UNCOMMON, RARE, EPIC, LEGENDARY }
enum GrowthStage { EGG, BABY, JUVENILE, ADULT, ELDER }

func get_production_rate() -> float:
    var base = 1.0 + (int(rarity) * 0.5)
    var happiness_mult = 0.75 + (happiness / 100.0 * 0.5)
    return base * happiness_mult * level

func can_breed() -> bool:
    return growth_stage == GrowthStage.ADULT and breeding_cooldown <= 0.0
```

### 2. Genotype System

```gdscript
extends Resource
class_name GenotypeData

@export var primary_element: String
@export var secondary_element: String = ""
@export var genes: Array[GeneData]

# Hidden genetics
@export var mutation_chance: float = 0.05
@export var rarity_boost: float = 0.0
@export var special_traits: Array[String] = []

func has_element(element: String) -> bool:
    return primary_element == element or secondary_element == element

func get_elements() -> Array[String]:
    var elements: Array[String] = [primary_element]
    if not secondary_element.is_empty():
        elements.append(secondary_element)
    return elements

func clone() -> GenotypeData:
    var copy = GenotypeData.new()
    copy.primary_element = primary_element
    copy.secondary_element = secondary_element
    copy.genes = genes.duplicate()
    copy.mutation_chance = mutation_chance
    copy.rarity_boost = rarity_boost
    copy.special_traits = special_traits.duplicate()
    return copy
```

### 3. Gene Data

```gdscript
extends Resource
class_name GeneData

@export var gene_id: String
@export var allele_a: String  # From parent A
@export var allele_b: String  # From parent B
@export var is_dominant_a: bool
@export var is_dominant_b: bool

func get_expressed_allele() -> String:
    # Dominant takes precedence
    if is_dominant_a and not is_dominant_b:
        return allele_a
    elif is_dominant_b and not is_dominant_a:
        return allele_b
    elif is_dominant_a and is_dominant_b:
        # Both dominant - random or blend
        return allele_a if randf() > 0.5 else allele_b
    else:
        # Both recessive - random
        return allele_a if randf() > 0.5 else allele_b

func get_random_allele() -> String:
    return allele_a if randf() > 0.5 else allele_b

func is_homozygous() -> bool:
    return allele_a == allele_b
```

### 4. Genetics Engine

```gdscript
extends Node

signal breeding_complete(offspring: CreatureData)
signal mutation_occurred(creature: CreatureData, mutation: String)

var element_combinations: Dictionary = {
    "fire+water": "steam",
    "fire+earth": "lava",
    "fire+air": "smoke",
    "water+earth": "mud",
    "water+air": "cloud",
    "earth+air": "dust"
}

var rarity_weights: Dictionary = {
    CreatureData.Rarity.COMMON: 70.0,
    CreatureData.Rarity.UNCOMMON: 20.0,
    CreatureData.Rarity.RARE: 8.0,
    CreatureData.Rarity.EPIC: 1.8,
    CreatureData.Rarity.LEGENDARY: 0.2
}

func breed(parent_a: CreatureData, parent_b: CreatureData) -> CreatureData:
    var offspring = CreatureData.new()
    offspring.id = _generate_uuid()
    offspring.parent_a_id = parent_a.id
    offspring.parent_b_id = parent_b.id
    offspring.generation = max(parent_a.generation, parent_b.generation) + 1

    # Inherit genotype
    offspring.genotype = _inherit_genotype(parent_a.genotype, parent_b.genotype)

    # Determine phenotype from genotype
    offspring.phenotype = _express_phenotype(offspring.genotype)

    # Calculate rarity
    offspring.rarity = _calculate_rarity(parent_a, parent_b, offspring.genotype)

    # Inherit stats
    offspring.base_stats = _inherit_stats(parent_a, parent_b)

    # Determine species
    offspring.species_id = _determine_species(offspring.genotype, offspring.phenotype)
    offspring.display_name = CreatureDatabase.get_species_name(offspring.species_id)

    # Check for mutations
    _check_mutations(offspring)

    breeding_complete.emit(offspring)
    return offspring

func _inherit_genotype(geno_a: GenotypeData, geno_b: GenotypeData) -> GenotypeData:
    var child_geno = GenotypeData.new()

    # Determine elements
    var element_pool: Array[String] = []
    element_pool.append_array(geno_a.get_elements())
    element_pool.append_array(geno_b.get_elements())
    element_pool = _unique_array(element_pool)

    # Check for hybrid combination
    if element_pool.size() >= 2:
        var combo_key = _make_combo_key(element_pool[0], element_pool[1])
        if element_combinations.has(combo_key):
            # Chance for hybrid
            if randf() < 0.3:
                child_geno.primary_element = element_combinations[combo_key]
            else:
                child_geno.primary_element = element_pool[randi() % element_pool.size()]
        else:
            child_geno.primary_element = element_pool[randi() % element_pool.size()]
    else:
        child_geno.primary_element = element_pool[0]

    # Inherit genes
    for i in range(geno_a.genes.size()):
        var gene_a = geno_a.genes[i]
        var gene_b = geno_b.genes[i] if i < geno_b.genes.size() else gene_a

        var child_gene = GeneData.new()
        child_gene.gene_id = gene_a.gene_id
        child_gene.allele_a = gene_a.get_random_allele()
        child_gene.allele_b = gene_b.get_random_allele()
        child_gene.is_dominant_a = _is_dominant(child_gene.allele_a)
        child_gene.is_dominant_b = _is_dominant(child_gene.allele_b)

        child_geno.genes.append(child_gene)

    # Inherit hidden traits
    child_geno.mutation_chance = (geno_a.mutation_chance + geno_b.mutation_chance) / 2.0
    child_geno.rarity_boost = max(geno_a.rarity_boost, geno_b.rarity_boost) * 0.5

    return child_geno

func _calculate_rarity(parent_a: CreatureData, parent_b: CreatureData, genotype: GenotypeData) -> CreatureData.Rarity:
    var weights = rarity_weights.duplicate()

    # Parent rarity boost
    var parent_rarity = max(int(parent_a.rarity), int(parent_b.rarity))
    for i in range(parent_rarity, 5):
        weights[i] *= 1.5

    # Genotype boost
    for i in range(5):
        if i >= 2:  # Rare and above
            weights[i] *= (1.0 + genotype.rarity_boost)

    # Roll
    return _weighted_random(weights)

func _inherit_stats(parent_a: CreatureData, parent_b: CreatureData) -> Dictionary:
    var stats = {}
    for stat_name in parent_a.base_stats:
        var a_val = parent_a.base_stats[stat_name]
        var b_val = parent_b.base_stats.get(stat_name, a_val)
        var variance = randf_range(-0.1, 0.1)
        stats[stat_name] = int((a_val * 0.4 + b_val * 0.4) * (1.0 + variance))
    return stats

func _check_mutations(creature: CreatureData) -> void:
    if randf() < creature.genotype.mutation_chance:
        var mutations = ["color_shift", "size_variant", "pattern_change", "stat_boost"]
        var mutation = mutations[randi() % mutations.size()]

        match mutation:
            "color_shift":
                creature.phenotype.color_variation = randi() % 10
            "size_variant":
                creature.phenotype.size_modifier = randf_range(0.8, 1.2)
            "stat_boost":
                var stat = creature.base_stats.keys()[randi() % creature.base_stats.size()]
                creature.base_stats[stat] = int(creature.base_stats[stat] * 1.2)

        mutation_occurred.emit(creature, mutation)

func _weighted_random(weights: Dictionary) -> CreatureData.Rarity:
    var total = 0.0
    for w in weights.values():
        total += w

    var roll = randf() * total
    var cumulative = 0.0

    for rarity in weights:
        cumulative += weights[rarity]
        if roll <= cumulative:
            return rarity

    return CreatureData.Rarity.COMMON

func _make_combo_key(a: String, b: String) -> String:
    if a < b:
        return a + "+" + b
    return b + "+" + a

func _unique_array(arr: Array) -> Array:
    var unique = []
    for item in arr:
        if item not in unique:
            unique.append(item)
    return unique

func _is_dominant(allele: String) -> bool:
    return allele == allele.to_upper()

func _generate_uuid() -> String:
    return str(randi()) + "_" + str(Time.get_unix_time_from_system())
```

### 5. Breeding Manager

```gdscript
extends Node
class_name BreedingManager

signal breeding_started(pair: BreedingPair)
signal breeding_ready(pair: BreedingPair)
signal egg_hatched(creature: CreatureData)

var active_breedings: Array[BreedingPair] = []
var hatching_eggs: Array[HatchingEgg] = []

func start_breeding(creature_a: CreatureData, creature_b: CreatureData, building_tier: int = 1) -> BreedingPair:
    if not creature_a.can_breed() or not creature_b.can_breed():
        return null

    var pair = BreedingPair.new()
    pair.creature_a = creature_a
    pair.creature_b = creature_b
    pair.start_time = Time.get_unix_time_from_system()
    pair.duration = _calculate_duration(creature_a, creature_b, building_tier)

    # Set cooldowns
    creature_a.breeding_cooldown = 3600.0  # 1 hour
    creature_b.breeding_cooldown = 3600.0

    active_breedings.append(pair)
    breeding_started.emit(pair)

    return pair

func _calculate_duration(a: CreatureData, b: CreatureData, tier: int) -> float:
    var base = 3600.0  # 1 hour base

    # Rarity increases time
    var rarity_mult = 1.0 + (max(int(a.rarity), int(b.rarity)) * 0.5)

    # Building tier reduces time
    var tier_mult = 1.0 / tier

    return base * rarity_mult * tier_mult

func _process(delta: float) -> void:
    var current_time = Time.get_unix_time_from_system()

    # Check breedings
    for pair in active_breedings:
        if not pair.is_ready and current_time >= pair.start_time + pair.duration:
            pair.is_ready = true
            breeding_ready.emit(pair)

    # Check hatching
    var hatched: Array[HatchingEgg] = []
    for egg in hatching_eggs:
        if current_time >= egg.start_time + egg.duration:
            hatched.append(egg)

    for egg in hatched:
        hatching_eggs.erase(egg)
        egg.creature.growth_stage = CreatureData.GrowthStage.BABY
        egg_hatched.emit(egg.creature)

func complete_breeding(pair: BreedingPair) -> CreatureData:
    if not pair.is_ready:
        return null

    var offspring = GeneticsEngine.breed(pair.creature_a, pair.creature_b)
    offspring.growth_stage = CreatureData.GrowthStage.EGG

    active_breedings.erase(pair)

    # Start hatching
    var egg = HatchingEgg.new()
    egg.creature = offspring
    egg.start_time = Time.get_unix_time_from_system()
    egg.duration = _calculate_hatch_time(offspring)
    hatching_eggs.append(egg)

    return offspring

func _calculate_hatch_time(creature: CreatureData) -> float:
    var base = 1800.0  # 30 minutes base
    return base * (1.0 + int(creature.rarity) * 0.5)

func speed_up_breeding(pair: BreedingPair, gems: int) -> bool:
    var remaining = (pair.start_time + pair.duration) - Time.get_unix_time_from_system()
    var cost = int(remaining / 600.0)  # 1 gem per 10 minutes

    if gems >= cost:
        pair.start_time -= remaining
        return true
    return false
```

### 6. Habitat System

```gdscript
extends Node2D
class_name Habitat

signal creature_added(creature: CreatureData)
signal creature_removed(creature: CreatureData)
signal gold_collected(amount: int)

@export var habitat_data: HabitatData
@export var creature_slots: Array[Marker2D]

var creatures: Array[CreatureData] = []
var accumulated_gold: float = 0.0
var max_gold: float = 1000.0

func _ready() -> void:
    _update_max_gold()

func _process(delta: float) -> void:
    # Accumulate gold from creatures
    for creature in creatures:
        if creature.growth_stage >= CreatureData.GrowthStage.JUVENILE:
            accumulated_gold += creature.get_production_rate() * delta / 60.0

    accumulated_gold = min(accumulated_gold, max_gold)

func add_creature(creature: CreatureData) -> bool:
    if creatures.size() >= habitat_data.capacity:
        return false

    if not _is_compatible(creature):
        return false

    creatures.append(creature)
    creature_added.emit(creature)
    _update_max_gold()
    return true

func remove_creature(creature: CreatureData) -> void:
    creatures.erase(creature)
    creature_removed.emit(creature)
    _update_max_gold()

func _is_compatible(creature: CreatureData) -> bool:
    for element in habitat_data.allowed_elements:
        if creature.genotype.has_element(element):
            return true
    return false

func collect_gold() -> int:
    var amount = int(accumulated_gold)
    accumulated_gold = 0.0
    gold_collected.emit(amount)
    return amount

func _update_max_gold() -> void:
    max_gold = habitat_data.base_gold_cap * (1.0 + creatures.size() * 0.2)

func get_happiness_average() -> float:
    if creatures.is_empty():
        return 100.0

    var total = 0.0
    for creature in creatures:
        total += creature.happiness
    return total / creatures.size()
```

### 7. Creature Display

```gdscript
extends Node2D
class_name CreatureDisplay

@export var creature_data: CreatureData
@export var sprite: AnimatedSprite2D
@export var happiness_bar: ProgressBar
@export var level_label: Label

var wander_timer: float = 0.0
var wander_target: Vector2

func _ready() -> void:
    _update_visuals()

func set_creature(data: CreatureData) -> void:
    creature_data = data
    _update_visuals()

func _update_visuals() -> void:
    if not creature_data:
        return

    # Load species animation
    var anim_path = "res://resources/creatures/%s.tres" % creature_data.species_id
    if ResourceLoader.exists(anim_path):
        sprite.sprite_frames = load(anim_path)

    # Apply phenotype variations
    sprite.modulate = _get_color_from_phenotype()
    sprite.scale = Vector2.ONE * creature_data.phenotype.size_modifier

    # Update UI
    happiness_bar.value = creature_data.happiness
    level_label.text = "Lv.%d" % creature_data.level

func _get_color_from_phenotype() -> Color:
    var base = Color.WHITE
    var variation = creature_data.phenotype.color_variation

    # Slight hue shift based on variation
    var hsv = base
    hsv = hsv.lightened(variation * 0.02 - 0.1)

    return hsv

func _process(delta: float) -> void:
    if creature_data.growth_stage < CreatureData.GrowthStage.JUVENILE:
        return

    # Wander behavior
    wander_timer -= delta
    if wander_timer <= 0:
        wander_target = Vector2(
            randf_range(-100, 100),
            randf_range(-50, 50)
        )
        wander_timer = randf_range(3.0, 8.0)

    # Move toward target
    var direction = (wander_target - position).normalized()
    position += direction * 20.0 * delta

    # Flip sprite based on direction
    sprite.flip_h = direction.x < 0
```

---

## Scene Structure

```
GameWorld
├── IslandView
│   ├── Background
│   ├── Habitats (Array)
│   │   └── Habitat
│   │       ├── HabitatSprite
│   │       ├── CreatureSlots
│   │       └── GoldIndicator
│   └── Buildings
│       ├── BreedingCave
│       └── Hatchery
├── UI (CanvasLayer)
│   ├── TopBar (currencies)
│   ├── BottomBar (actions)
│   ├── BreedingPanel
│   ├── CollectionPanel
│   └── CreatureInfoPanel
└── Managers
    ├── BreedingManager
    ├── CareSystem
    └── CollectionManager
```

---

## Data Formats

### Species Definition

```json
{
    "id": "fire_dragon",
    "display_name": "Fire Dragon",
    "description": "A fierce dragon with flames",
    "elements": ["fire"],
    "rarity": "rare",
    "base_stats": {
        "health": 120,
        "attack": 80,
        "defense": 50,
        "speed": 60
    },
    "breeding_recipes": [
        { "parent_a": "fire_lizard", "parent_b": "fire_lizard", "chance": 0.1 },
        { "parent_a": "flame_beast", "parent_b": "any_fire", "chance": 0.05 }
    ],
    "production_rate": 5.0
}
```

### Habitat Definition

```json
{
    "id": "fire_island",
    "display_name": "Fire Island",
    "allowed_elements": ["fire", "lava"],
    "capacity": 4,
    "base_gold_cap": 5000,
    "unlock_cost": { "gold": 10000 },
    "upgrade_costs": [
        { "gold": 25000 },
        { "gold": 50000 },
        { "gold": 100000 }
    ]
}
```

---

## Testing Checklist

- [ ] Breeding produces valid offspring
- [ ] Genetics inherit correctly
- [ ] Rarity calculations are accurate
- [ ] Mutations trigger at correct rate
- [ ] Growth stages progress properly
- [ ] Habitats enforce element compatibility
- [ ] Gold production calculates correctly

---

*This document provides core gameplay implementation patterns for breeding games in Godot 4.6 / 4.7.*
