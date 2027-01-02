# 4X Strategy Technical Design Document

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing a 4X strategy game in Godot 4.6 / 4.7 using GDScript.

---

## Directory Structure

```
res://
├── project.godot
├── scenes/
│   ├── main/
│   │   ├── game_manager.tscn
│   │   ├── turn_controller.tscn
│   │   └── main_menu.tscn
│   ├── map/
│   │   ├── hex_map.tscn
│   │   ├── hex_tile.tscn
│   │   └── fog_of_war.tscn
│   ├── cities/
│   │   ├── city.tscn
│   │   ├── city_panel.tscn
│   │   └── district.tscn
│   ├── units/
│   │   ├── unit_base.tscn
│   │   ├── settler.tscn
│   │   └── warrior.tscn
│   ├── research/
│   │   ├── tech_tree.tscn
│   │   └── tech_node.tscn
│   └── ui/
│       ├── game_hud.tscn
│       ├── minimap.tscn
│       ├── end_turn_button.tscn
│       └── resource_bar.tscn
├── scripts/
│   ├── core/
│   │   ├── game_manager.gd
│   │   ├── turn_manager.gd
│   │   └── player_manager.gd
│   ├── map/
│   │   ├── hex_grid.gd
│   │   ├── hex_tile.gd
│   │   └── fog_manager.gd
│   ├── empire/
│   │   ├── city_manager.gd
│   │   ├── tech_manager.gd
│   │   └── resource_manager.gd
│   ├── units/
│   │   ├── unit_controller.gd
│   │   └── combat_system.gd
│   └── ai/
│       └── ai_controller.gd
├── resources/
│   ├── civilizations/
│   ├── technologies/
│   └── units/
└── data/
    ├── civilizations.json
    ├── technologies.json
    ├── units.json
    └── buildings.json
```

---

## Core Systems

### Hex Grid System

```gdscript
# scripts/map/hex_grid.gd
class_name HexGrid
extends Node3D

signal tile_clicked(tile: HexTile)
signal tile_hovered(tile: HexTile)

const HEX_SIZE: float = 1.0
const SQRT3: float = 1.732050808

@export var map_width: int = 50
@export var map_height: int = 30
@export var hex_tile_scene: PackedScene

var tiles: Dictionary = {}
var selected_tile: HexTile = null

func _ready() -> void:
    generate_map()

func generate_map() -> void:
    for q in range(-map_width / 2, map_width / 2):
        for r in range(-map_height / 2, map_height / 2):
            var tile = hex_tile_scene.instantiate()
            add_child(tile)

            var coords = Vector2i(q, r)
            tile.setup(coords, _get_world_position(coords))
            tile.clicked.connect(_on_tile_clicked.bind(tile))
            tile.hovered.connect(_on_tile_hovered.bind(tile))

            tiles[coords] = tile

func _get_world_position(coords: Vector2i) -> Vector3:
    var q = coords.x
    var r = coords.y

    var x = HEX_SIZE * (SQRT3 * q + SQRT3 / 2 * r)
    var z = HEX_SIZE * (3.0 / 2 * r)

    return Vector3(x, 0, z)

func get_tile(coords: Vector2i) -> HexTile:
    return tiles.get(coords)

func get_neighbors(coords: Vector2i) -> Array[HexTile]:
    var neighbors: Array[HexTile] = []
    var directions = [
        Vector2i(1, 0), Vector2i(1, -1), Vector2i(0, -1),
        Vector2i(-1, 0), Vector2i(-1, 1), Vector2i(0, 1)
    ]

    for dir in directions:
        var neighbor_coords = coords + dir
        if tiles.has(neighbor_coords):
            neighbors.append(tiles[neighbor_coords])

    return neighbors

func get_tiles_in_range(center: Vector2i, radius: int) -> Array[HexTile]:
    var result: Array[HexTile] = []

    for q in range(-radius, radius + 1):
        for r in range(max(-radius, -q - radius), min(radius, -q + radius) + 1):
            var coords = center + Vector2i(q, r)
            if tiles.has(coords):
                result.append(tiles[coords])

    return result

func get_distance(from: Vector2i, to: Vector2i) -> int:
    var diff = to - from
    return (abs(diff.x) + abs(diff.x + diff.y) + abs(diff.y)) / 2

func find_path(from: Vector2i, to: Vector2i, unit: Node = null) -> Array[Vector2i]:
    var open_set: Array[Vector2i] = [from]
    var came_from: Dictionary = {}
    var g_score: Dictionary = {from: 0}
    var f_score: Dictionary = {from: get_distance(from, to)}

    while not open_set.is_empty():
        var current = _get_lowest_f_score(open_set, f_score)

        if current == to:
            return _reconstruct_path(came_from, current)

        open_set.erase(current)

        for neighbor_tile in get_neighbors(current):
            var neighbor = neighbor_tile.coords

            if not _is_passable(neighbor_tile, unit):
                continue

            var tentative_g = g_score[current] + _get_movement_cost(neighbor_tile)

            if tentative_g < g_score.get(neighbor, INF):
                came_from[neighbor] = current
                g_score[neighbor] = tentative_g
                f_score[neighbor] = tentative_g + get_distance(neighbor, to)

                if neighbor not in open_set:
                    open_set.append(neighbor)

    return []

func _get_lowest_f_score(open_set: Array[Vector2i], f_score: Dictionary) -> Vector2i:
    var lowest = open_set[0]
    for coords in open_set:
        if f_score.get(coords, INF) < f_score.get(lowest, INF):
            lowest = coords
    return lowest

func _reconstruct_path(came_from: Dictionary, current: Vector2i) -> Array[Vector2i]:
    var path: Array[Vector2i] = [current]
    while current in came_from:
        current = came_from[current]
        path.push_front(current)
    return path

func _is_passable(tile: HexTile, unit: Node) -> bool:
    if tile.terrain_type == "mountain":
        return false
    if tile.terrain_type == "water" and unit and not unit.can_embark:
        return false
    return true

func _get_movement_cost(tile: HexTile) -> int:
    match tile.terrain_type:
        "plains", "grassland":
            return 1
        "forest", "jungle":
            return 2
        "hills":
            return 2
        "marsh":
            return 3
        _:
            return 1

func _on_tile_clicked(tile: HexTile) -> void:
    selected_tile = tile
    tile_clicked.emit(tile)

func _on_tile_hovered(tile: HexTile) -> void:
    tile_hovered.emit(tile)
```

### Turn Manager

```gdscript
# scripts/core/turn_manager.gd
class_name TurnManager
extends Node

signal turn_started(turn_number: int, player: Player)
signal turn_ended(turn_number: int, player: Player)
signal phase_changed(phase: TurnPhase)
signal game_year_changed(year: int)

enum TurnPhase { PRODUCTION, MOVEMENT, COMBAT, DIPLOMACY, END }

var current_turn: int = 0
var current_player_index: int = 0
var current_phase: TurnPhase = TurnPhase.PRODUCTION
var players: Array[Player] = []
var game_year: int = -4000

var phase_order: Array[TurnPhase] = [
    TurnPhase.PRODUCTION,
    TurnPhase.MOVEMENT,
    TurnPhase.COMBAT,
    TurnPhase.DIPLOMACY,
    TurnPhase.END
]

func _ready() -> void:
    pass

func start_game(player_list: Array[Player]) -> void:
    players = player_list
    current_turn = 1
    current_player_index = 0

    _start_turn()

func _start_turn() -> void:
    var current_player = players[current_player_index]
    current_phase = TurnPhase.PRODUCTION

    _process_production(current_player)

    turn_started.emit(current_turn, current_player)
    phase_changed.emit(current_phase)

func end_turn() -> void:
    var current_player = players[current_player_index]
    turn_ended.emit(current_turn, current_player)

    current_player_index += 1

    if current_player_index >= players.size():
        current_player_index = 0
        current_turn += 1
        _advance_game_year()

    _start_turn()

func _process_production(player: Player) -> void:
    for city in player.cities:
        city.process_turn()

    player.process_resources()

func _advance_game_year() -> void:
    if game_year < -1000:
        game_year += 40
    elif game_year < 1000:
        game_year += 25
    elif game_year < 1500:
        game_year += 10
    elif game_year < 1900:
        game_year += 5
    else:
        game_year += 1

    game_year_changed.emit(game_year)

func get_current_player() -> Player:
    return players[current_player_index]

func is_player_turn(player: Player) -> bool:
    return players[current_player_index] == player

func advance_phase() -> void:
    var current_index = phase_order.find(current_phase)
    current_index = (current_index + 1) % phase_order.size()
    current_phase = phase_order[current_index]
    phase_changed.emit(current_phase)
```

### City Manager

```gdscript
# scripts/empire/city_manager.gd
class_name City
extends Node3D

signal population_changed(population: int)
signal production_completed(item: Dictionary)
signal border_expanded(tile: HexTile)
signal yield_changed(yields: Dictionary)

@export var city_name: String = "City"
@export var owner: Player

var population: int = 1
var food_stored: float = 0.0
var production_stored: float = 0.0
var culture_stored: float = 0.0

var location: Vector2i
var territory: Array[Vector2i] = []
var worked_tiles: Array[Vector2i] = []
var buildings: Array[String] = []
var production_queue: Array[Dictionary] = []

var base_yields: Dictionary = {
    "food": 2,
    "production": 1,
    "gold": 0,
    "science": 0,
    "culture": 1,
    "faith": 0
}

func _ready() -> void:
    _initialize_territory()

func _initialize_territory() -> void:
    territory = [location]
    _expand_borders_initial()

func _expand_borders_initial() -> void:
    var hex_grid = get_tree().get_first_node_in_group("hex_grid")
    if not hex_grid:
        return

    var initial_tiles = hex_grid.get_tiles_in_range(location, 1)
    for tile in initial_tiles:
        if tile.coords not in territory:
            territory.append(tile.coords)
            tile.set_owner(owner)

func process_turn() -> void:
    var yields = calculate_yields()

    _process_food(yields.food)
    _process_production(yields.production)
    _process_culture(yields.culture)

    yield_changed.emit(yields)

func calculate_yields() -> Dictionary:
    var yields = base_yields.duplicate()

    for tile_coords in worked_tiles:
        var hex_grid = get_tree().get_first_node_in_group("hex_grid")
        var tile = hex_grid.get_tile(tile_coords)
        if tile:
            var tile_yields = tile.get_yields()
            for key in tile_yields:
                yields[key] += tile_yields[key]

    for building in buildings:
        var building_yields = _get_building_yields(building)
        for key in building_yields:
            yields[key] += building_yields[key]

    return yields

func _process_food(food: float) -> void:
    var food_needed = _get_food_for_growth()
    var food_consumption = population * 2

    food_stored += food - food_consumption

    if food_stored >= food_needed:
        food_stored -= food_needed
        _grow_population()
    elif food_stored < 0:
        food_stored = 0
        _starve_population()

func _process_production(production: float) -> void:
    if production_queue.is_empty():
        return

    production_stored += production
    var current_item = production_queue[0]

    if production_stored >= current_item.cost:
        production_stored -= current_item.cost
        production_queue.pop_front()
        _complete_production(current_item)

func _process_culture(culture: float) -> void:
    var culture_needed = _get_culture_for_border()
    culture_stored += culture

    if culture_stored >= culture_needed:
        culture_stored -= culture_needed
        _expand_borders()

func _grow_population() -> void:
    population += 1
    population_changed.emit(population)
    _auto_assign_citizen()

func _starve_population() -> void:
    if population > 1:
        population -= 1
        population_changed.emit(population)

func _complete_production(item: Dictionary) -> void:
    match item.type:
        "building":
            buildings.append(item.id)
        "unit":
            _spawn_unit(item.id)
        "wonder":
            buildings.append(item.id)
            owner.wonders.append(item.id)

    production_completed.emit(item)

func _spawn_unit(unit_id: String) -> void:
    var unit_manager = get_tree().get_first_node_in_group("unit_manager")
    if unit_manager:
        unit_manager.create_unit(unit_id, location, owner)

func _expand_borders() -> void:
    var hex_grid = get_tree().get_first_node_in_group("hex_grid")
    if not hex_grid:
        return

    var best_tile: HexTile = null
    var best_value = -1

    for tile_coords in territory:
        for neighbor in hex_grid.get_neighbors(tile_coords):
            if neighbor.coords in territory:
                continue
            if neighbor.owner != null:
                continue

            var value = _evaluate_tile_value(neighbor)
            if value > best_value:
                best_value = value
                best_tile = neighbor

    if best_tile:
        territory.append(best_tile.coords)
        best_tile.set_owner(owner)
        border_expanded.emit(best_tile)

func _evaluate_tile_value(tile: HexTile) -> float:
    var value = 0.0
    var yields = tile.get_yields()

    value += yields.get("food", 0) * 2
    value += yields.get("production", 0) * 1.5
    value += yields.get("gold", 0) * 1

    if tile.has_resource():
        value += 5

    return value

func _get_food_for_growth() -> float:
    return 15 + (population * 8) + pow(population, 1.5)

func _get_culture_for_border() -> float:
    return 10 + (territory.size() * 5)

func _auto_assign_citizen() -> void:
    var hex_grid = get_tree().get_first_node_in_group("hex_grid")
    if not hex_grid:
        return

    var best_tile: Vector2i = location
    var best_value = -1

    for tile_coords in territory:
        if tile_coords in worked_tiles:
            continue

        var tile = hex_grid.get_tile(tile_coords)
        var value = _evaluate_tile_value(tile)

        if value > best_value:
            best_value = value
            best_tile = tile_coords

    if best_tile != location:
        worked_tiles.append(best_tile)

func _get_building_yields(building_id: String) -> Dictionary:
    var buildings_data = _load_buildings_data()
    var building = buildings_data.get(building_id, {})
    return building.get("yields", {})

func _load_buildings_data() -> Dictionary:
    var file = FileAccess.open("res://data/buildings.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        json.parse(file.get_as_text())
        return json.data
    return {}

func add_to_queue(item: Dictionary) -> void:
    production_queue.append(item)

func get_turns_to_complete() -> int:
    if production_queue.is_empty():
        return 0

    var yields = calculate_yields()
    var remaining = production_queue[0].cost - production_stored

    if yields.production <= 0:
        return -1

    return ceili(remaining / yields.production)
```

### Technology Manager

```gdscript
# scripts/empire/tech_manager.gd
class_name TechManager
extends Node

signal tech_researched(tech_id: String)
signal research_progress(tech_id: String, progress: float)
signal tech_available(tech_id: String)

var researched_techs: Array[String] = []
var current_research: String = ""
var research_progress_stored: float = 0.0
var tech_tree: Dictionary = {}

var player: Player

func _ready() -> void:
    _load_tech_tree()

func _load_tech_tree() -> void:
    var file = FileAccess.open("res://data/technologies.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        json.parse(file.get_as_text())
        tech_tree = json.data.get("technologies", {})

func set_research(tech_id: String) -> bool:
    if tech_id in researched_techs:
        return false

    if not _are_prerequisites_met(tech_id):
        return false

    current_research = tech_id
    return true

func process_turn(science_yield: float) -> void:
    if current_research.is_empty():
        return

    research_progress_stored += science_yield

    var tech = tech_tree.get(current_research, {})
    var cost = tech.get("cost", 100)

    research_progress.emit(current_research, research_progress_stored / cost)

    if research_progress_stored >= cost:
        _complete_research()

func _complete_research() -> void:
    researched_techs.append(current_research)
    tech_researched.emit(current_research)

    _unlock_from_tech(current_research)
    _check_new_available_techs()

    research_progress_stored = 0.0
    current_research = ""

func _unlock_from_tech(tech_id: String) -> void:
    var tech = tech_tree.get(tech_id, {})
    var unlocks = tech.get("unlocks", [])

    for unlock in unlocks:
        match unlock.type:
            "unit":
                player.available_units.append(unlock.id)
            "building":
                player.available_buildings.append(unlock.id)
            "improvement":
                player.available_improvements.append(unlock.id)

func _are_prerequisites_met(tech_id: String) -> bool:
    var tech = tech_tree.get(tech_id, {})
    var prerequisites = tech.get("prerequisites", [])

    for prereq in prerequisites:
        if prereq not in researched_techs:
            return false

    return true

func _check_new_available_techs() -> void:
    for tech_id in tech_tree:
        if tech_id in researched_techs:
            continue

        if _are_prerequisites_met(tech_id):
            tech_available.emit(tech_id)

func get_available_techs() -> Array[String]:
    var available: Array[String] = []

    for tech_id in tech_tree:
        if tech_id not in researched_techs and _are_prerequisites_met(tech_id):
            available.append(tech_id)

    return available

func get_research_percentage() -> float:
    if current_research.is_empty():
        return 0.0

    var tech = tech_tree.get(current_research, {})
    var cost = tech.get("cost", 100)

    return research_progress_stored / cost

func get_turns_to_complete(science_per_turn: float) -> int:
    if current_research.is_empty() or science_per_turn <= 0:
        return -1

    var tech = tech_tree.get(current_research, {})
    var cost = tech.get("cost", 100)
    var remaining = cost - research_progress_stored

    return ceili(remaining / science_per_turn)

func has_tech(tech_id: String) -> bool:
    return tech_id in researched_techs
```

### Combat System

```gdscript
# scripts/units/combat_system.gd
class_name CombatSystem
extends Node

signal combat_started(attacker: Unit, defender: Unit)
signal combat_resolved(attacker: Unit, defender: Unit, result: Dictionary)
signal unit_destroyed(unit: Unit)

const BASE_DAMAGE: float = 30.0

func calculate_combat(attacker: Unit, defender: Unit) -> Dictionary:
    var attacker_strength = _get_effective_strength(attacker, true)
    var defender_strength = _get_effective_strength(defender, false)

    var attacker_modifiers = _get_combat_modifiers(attacker, defender, true)
    var defender_modifiers = _get_combat_modifiers(defender, attacker, false)

    attacker_strength *= attacker_modifiers
    defender_strength *= defender_modifiers

    var strength_ratio = attacker_strength / defender_strength

    var damage_to_defender = BASE_DAMAGE * strength_ratio
    var damage_to_attacker = BASE_DAMAGE / strength_ratio

    damage_to_defender = min(damage_to_defender, defender.current_hp)
    damage_to_attacker = min(damage_to_attacker, attacker.current_hp)

    return {
        "damage_to_attacker": damage_to_attacker,
        "damage_to_defender": damage_to_defender,
        "attacker_kills": damage_to_defender >= defender.current_hp,
        "defender_kills": damage_to_attacker >= attacker.current_hp
    }

func resolve_combat(attacker: Unit, defender: Unit) -> void:
    combat_started.emit(attacker, defender)

    var result = calculate_combat(attacker, defender)

    defender.take_damage(result.damage_to_defender)
    attacker.take_damage(result.damage_to_attacker)

    if result.attacker_kills:
        unit_destroyed.emit(defender)
        if attacker.current_hp > 0:
            attacker.gain_experience(defender.experience_value)

    if result.defender_kills:
        unit_destroyed.emit(attacker)
        if defender.current_hp > 0:
            defender.gain_experience(attacker.experience_value)

    combat_resolved.emit(attacker, defender, result)

func _get_effective_strength(unit: Unit, is_attacking: bool) -> float:
    var base_strength = unit.attack_strength if is_attacking else unit.defense_strength

    var hp_modifier = unit.current_hp / unit.max_hp
    base_strength *= (0.5 + hp_modifier * 0.5)

    return base_strength

func _get_combat_modifiers(unit: Unit, enemy: Unit, is_attacking: bool) -> float:
    var modifier = 1.0

    var hex_grid = get_tree().get_first_node_in_group("hex_grid")
    if hex_grid:
        var tile = hex_grid.get_tile(unit.location)
        if tile:
            modifier += tile.get_defense_bonus() if not is_attacking else 0.0

    if not is_attacking and unit.is_fortified:
        modifier += 0.25

    for promotion in unit.promotions:
        modifier += _get_promotion_modifier(promotion, enemy, is_attacking)

    if unit.great_general_nearby:
        modifier += 0.15

    return modifier

func _get_promotion_modifier(promotion: String, enemy: Unit, is_attacking: bool) -> float:
    match promotion:
        "shock":
            return 0.15 if is_attacking else 0.0
        "drill":
            return 0.15 if not is_attacking else 0.0
        "anti_cavalry":
            return 0.5 if enemy.unit_class == "cavalry" else 0.0
        "siege":
            return 0.5 if enemy.is_city else 0.0
        _:
            return 0.0

func can_attack(attacker: Unit, defender: Unit) -> bool:
    if attacker.owner == defender.owner:
        return false

    if attacker.attacks_remaining <= 0:
        return false

    var hex_grid = get_tree().get_first_node_in_group("hex_grid")
    var distance = hex_grid.get_distance(attacker.location, defender.location)

    return distance <= attacker.attack_range
```

---

## Data Formats

### Technologies (technologies.json)

```json
{
  "technologies": {
    "agriculture": {
      "name": "Agriculture",
      "era": "ancient",
      "cost": 20,
      "prerequisites": [],
      "unlocks": [
        {"type": "building", "id": "farm"},
        {"type": "unit", "id": "settler"}
      ]
    },
    "mining": {
      "name": "Mining",
      "era": "ancient",
      "cost": 20,
      "prerequisites": [],
      "unlocks": [
        {"type": "improvement", "id": "mine"}
      ]
    },
    "bronze_working": {
      "name": "Bronze Working",
      "era": "ancient",
      "cost": 40,
      "prerequisites": ["mining"],
      "unlocks": [
        {"type": "unit", "id": "spearman"},
        {"type": "building", "id": "barracks"}
      ]
    },
    "writing": {
      "name": "Writing",
      "era": "ancient",
      "cost": 50,
      "prerequisites": ["agriculture"],
      "unlocks": [
        {"type": "building", "id": "library"},
        {"type": "building", "id": "campus"}
      ]
    }
  }
}
```

### Civilizations (civilizations.json)

```json
{
  "civilizations": [
    {
      "id": "rome",
      "name": "Roman Empire",
      "leader": "Caesar",
      "unique_ability": {
        "name": "All Roads Lead to Rome",
        "description": "Trade routes generate +1 gold",
        "effects": [{"type": "trade_gold_bonus", "value": 1}]
      },
      "unique_unit": {
        "id": "legion",
        "replaces": "swordsman",
        "bonus_strength": 5
      },
      "unique_building": {
        "id": "bath",
        "replaces": "aqueduct",
        "bonus_housing": 2
      },
      "start_bias": ["hills"]
    }
  ]
}
```

---

## Testing Checklist

### Hex Grid
- [ ] Tiles generate correctly
- [ ] Pathfinding works
- [ ] Distance calculations correct
- [ ] Neighbors identified properly

### Turn System
- [ ] Turns advance correctly
- [ ] All players get turns
- [ ] Year advances properly
- [ ] Phases transition correctly

### Cities
- [ ] Population grows
- [ ] Production completes items
- [ ] Borders expand
- [ ] Yields calculate correctly

### Technology
- [ ] Research progresses
- [ ] Prerequisites enforced
- [ ] Unlocks granted
- [ ] Tech tree navigable

### Combat
- [ ] Damage calculates correctly
- [ ] Modifiers apply
- [ ] Units destroyed properly
- [ ] Experience gained

---

*This technical design provides implementation patterns for 4X strategy games in Godot 4.6 / 4.7. Adapt hex mechanics, technology trees, and combat systems to your specific requirements.*
