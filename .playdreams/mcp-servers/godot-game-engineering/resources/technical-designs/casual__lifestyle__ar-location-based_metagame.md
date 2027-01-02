# AR / Location-Based Metagame Design (Godot 4.6 / 4.7)

> **Related:** See [casual__lifestyle__ar-location-based.md](casual__lifestyle__ar-location-based.md) for core gameplay systems, architecture, and scene tree.

## Overview

Metagame systems for location-based games: creature collection, pokedex tracking, evolution, and save/load.

---

## Collection Manager

```gdscript
extends Node

signal creature_added(creature: OwnedCreature)
signal creature_evolved(old: OwnedCreature, new: OwnedCreature)
signal pokedex_updated(creature_id: String)

var owned_creatures: Array[OwnedCreature] = []
var pokedex: Dictionary = {}  # creature_id -> seen/caught count

const MAX_STORAGE = 300

func _ready() -> void:
    _load_collection()

func add_creature(spawn: CreatureSpawn) -> OwnedCreature:
    if owned_creatures.size() >= MAX_STORAGE:
        push_warning("Storage full!")
        return null

    var creature_data = CreatureDatabase.get_creature(spawn.creature_id)

    var owned = OwnedCreature.new()
    owned.id = str(Time.get_unix_time_from_system())
    owned.creature_id = spawn.creature_id
    owned.nickname = creature_data.name
    owned.combat_power = spawn.combat_power
    owned.ivs = _generate_ivs()
    owned.caught_location = LocationManager.get_current_position()
    owned.caught_time = Time.get_unix_time_from_system()

    owned_creatures.append(owned)
    _update_pokedex(spawn.creature_id, true)
    creature_added.emit(owned)

    SaveManager.save_collection(owned_creatures)

    return owned

func _generate_ivs() -> Dictionary:
    return {
        "attack": randi_range(0, 15),
        "defense": randi_range(0, 15),
        "stamina": randi_range(0, 15)
    }

func _update_pokedex(creature_id: String, caught: bool) -> void:
    if not pokedex.has(creature_id):
        pokedex[creature_id] = {"seen": 0, "caught": 0}

    pokedex[creature_id].seen += 1
    if caught:
        pokedex[creature_id].caught += 1

    pokedex_updated.emit(creature_id)

func get_creature(owned_id: String) -> OwnedCreature:
    for creature in owned_creatures:
        if creature.id == owned_id:
            return creature
    return null

func transfer_creature(owned_id: String) -> Dictionary:
    var creature = get_creature(owned_id)
    if not creature:
        return {"success": false}

    owned_creatures.erase(creature)

    # Give candy
    var candy_reward = 1
    InventoryManager.add_candy(creature.creature_id, candy_reward)

    SaveManager.save_collection(owned_creatures)

    return {"success": true, "candy": candy_reward}

func evolve_creature(owned_id: String) -> OwnedCreature:
    var creature = get_creature(owned_id)
    if not creature:
        return null

    var creature_data = CreatureDatabase.get_creature(creature.creature_id)
    if not creature_data.evolution:
        return null

    var candy_cost = creature_data.evolution_cost
    if not InventoryManager.has_candy(creature.creature_id, candy_cost):
        return null

    InventoryManager.remove_candy(creature.creature_id, candy_cost)

    var evolved = OwnedCreature.new()
    evolved.id = creature.id
    evolved.creature_id = creature_data.evolution
    evolved.nickname = CreatureDatabase.get_creature(creature_data.evolution).name
    evolved.combat_power = int(creature.combat_power * 1.5)
    evolved.ivs = creature.ivs
    evolved.caught_location = creature.caught_location
    evolved.caught_time = creature.caught_time

    var index = owned_creatures.find(creature)
    owned_creatures[index] = evolved

    creature_evolved.emit(creature, evolved)
    SaveManager.save_collection(owned_creatures)

    return evolved

func get_by_species(creature_id: String) -> Array[OwnedCreature]:
    var result: Array[OwnedCreature] = []
    for creature in owned_creatures:
        if creature.creature_id == creature_id:
            result.append(creature)
    return result

func get_pokedex_completion() -> float:
    var total = CreatureDatabase.get_total_count()
    var caught = 0
    for entry in pokedex.values():
        if entry.caught > 0:
            caught += 1
    return float(caught) / total

func _load_collection() -> void:
    owned_creatures = SaveManager.load_collection()
    pokedex = SaveManager.load_pokedex()
```

---

## Testing Checklist

- [ ] Collection saves/loads
- [ ] Pokedex tracks seen/caught correctly
- [ ] Evolution consumes candy and produces correct result
- [ ] Transfer rewards candy
- [ ] Storage limit enforced

---

*This metagame document covers collection and progression systems for location-based games in Godot 4.6 / 4.7.*
