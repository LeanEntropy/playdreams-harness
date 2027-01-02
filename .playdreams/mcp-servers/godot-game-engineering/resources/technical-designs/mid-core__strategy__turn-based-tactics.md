# Turn-Based Tactics Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document provides a complete technical specification for implementing a turn-based tactics game in Godot 4.6 / 4.7. It covers:

- Grid-based movement and pathfinding
- Unit management with classes, stats, and abilities
- Combat system with hit chance, damage, and status effects
- Terrain and cover mechanics
- Fog of war and line of sight
- AI opponent with tactical decision-making
- Campaign and progression systems
- Save/load for persistent rosters

---

## Architecture

### Design Principles

1. **Grid-Centric**: All gameplay resolves on a grid coordinate system
2. **Data-Driven Units**: Unit stats, abilities, and equipment in resources
3. **Command Pattern**: Player actions are commands that can be previewed, confirmed, and undone
4. **Signal-Based Events**: Loose coupling between combat, UI, and AI systems
5. **Turn State Machine**: Strict phase management for turn flow

### Recommended Directory Structure

```
your_tactics_game/
+-- config/
|   +-- game_config.tres
|   +-- units/
|   |   +-- classes/
|   |   |   +-- warrior.tres
|   |   |   +-- archer.tres
|   |   |   +-- mage.tres
|   |   |   +-- healer.tres
|   |   |   +-- scout.tres
|   |   +-- abilities/
|   |   |   +-- power_attack.tres
|   |   |   +-- fireball.tres
|   |   |   +-- heal.tres
|   |   |   +-- overwatch.tres
|   |   +-- equipment/
|   |       +-- weapons/
|   |       +-- armour/
|   +-- maps/
|   |   +-- mission_01.tres
|   |   +-- mission_02.tres
|   +-- terrain/
|       +-- terrain_types.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- TurnManager.gd
|   |   +-- CombatManager.gd
|   +-- grid/
|   |   +-- GridManager.gd
|   |   +-- GridCell.gd
|   |   +-- PathFinder.gd
|   |   +-- LineOfSight.gd
|   |   +-- FogOfWar.gd
|   +-- units/
|   |   +-- UnitBase.gd
|   |   +-- UnitStats.gd
|   |   +-- UnitAbility.gd
|   |   +-- StatusEffect.gd
|   +-- combat/
|   |   +-- CombatResolver.gd
|   |   +-- DamageCalculator.gd
|   |   +-- HitChanceCalculator.gd
|   +-- ai/
|   |   +-- AIController.gd
|   |   +-- ThreatAssessment.gd
|   |   +-- TacticalDecision.gd
|   +-- campaign/
|   |   +-- CampaignManager.gd
|   |   +-- RosterManager.gd
|   |   +-- MissionData.gd
|   +-- ui/
|       +-- TacticalHUD.gd
|       +-- UnitInfoPanel.gd
|       +-- AttackPreview.gd
|       +-- TileInfoPanel.gd
|       +-- AbilityBar.gd
+-- scenes/
|   +-- Main.tscn
|   +-- grid/
|   |   +-- GridMap.tscn
|   |   +-- GridCell.tscn
|   +-- units/
|   |   +-- UnitBase.tscn
|   +-- ui/
|   +-- maps/
+-- assets/
```

### Autoload Order

```gdscript
GameManager = "res://scripts/autoload/GameManager.gd"
TurnManager = "res://scripts/autoload/TurnManager.gd"
CombatManager = "res://scripts/autoload/CombatManager.gd"
```

---

## Data Structures

### Enums

```gdscript
class_name Enums

enum Team {
    PLAYER,
    ENEMY,
    ALLY,
    NEUTRAL
}

enum UnitClass {
    WARRIOR,
    KNIGHT,
    ARCHER,
    MAGE,
    HEALER,
    SCOUT,
    CAVALRY,
    ENGINEER,
    SNIPER,
    BERSERKER
}

enum DamageType {
    PHYSICAL_SLASH,
    PHYSICAL_PIERCE,
    PHYSICAL_BLUNT,
    FIRE,
    ICE,
    LIGHTNING,
    HOLY,
    DARK,
    TRUE
}

enum TerrainType {
    OPEN,
    ROAD,
    FOREST,
    MOUNTAIN,
    SWAMP,
    WATER_SHALLOW,
    WATER_DEEP,
    WALL,
    RUBBLE,
    SAND,
    ICE_TERRAIN
}

enum CoverType {
    NONE,
    HALF,
    FULL,
    DESTRUCTIBLE
}

enum StatusType {
    POISONED,
    BURNING,
    FROZEN,
    STUNNED,
    BLINDED,
    SLOWED,
    WEAKENED,
    SHIELDED,
    INSPIRED,
    FEARED
}

enum AbilityTarget {
    SELF,
    SINGLE_ALLY,
    SINGLE_ENEMY,
    ALL_ALLIES,
    ALL_ENEMIES,
    AREA,
    LINE,
    CONE
}

enum TurnPhase {
    PLAYER_START,
    PLAYER_SELECT,
    PLAYER_MOVE,
    PLAYER_ACTION,
    PLAYER_END,
    ENEMY_START,
    ENEMY_THINK,
    ENEMY_ACT,
    ENEMY_END,
    ROUND_END
}

enum Facing {
    NORTH,
    SOUTH,
    EAST,
    WEST
}

enum ActionType {
    MOVE,
    ATTACK,
    ABILITY,
    ITEM,
    WAIT,
    OVERWATCH
}
```

### Unit Class Configuration

```gdscript
extends Resource
class_name UnitClassConfig

@export var class_name_id: String = "warrior"
@export var display_name: String = "Warrior"
@export var unit_class: Enums.UnitClass = Enums.UnitClass.WARRIOR

# Base stats
@export var base_hp: int = 80
@export var base_attack: int = 15
@export var base_defence: int = 10
@export var base_accuracy: int = 80
@export var base_evasion: int = 5
@export var base_movement: int = 4
@export var base_crit_chance: int = 5

# Growth rates (per level, percent of base)
@export var hp_growth: float = 0.08
@export var attack_growth: float = 0.06
@export var defence_growth: float = 0.05

# Combat
@export var attack_range_min: int = 1
@export var attack_range_max: int = 1
@export var damage_type: Enums.DamageType = Enums.DamageType.PHYSICAL_SLASH

# Abilities unlocked at levels
@export var abilities: Array[AbilityUnlock] = []

# Visuals
@export var sprite_sheet: Texture2D
@export var portrait: Texture2D

# Promotion options
@export var promotions: Array[UnitClassConfig] = []
@export var promotion_level: int = 7
```

```gdscript
extends Resource
class_name AbilityUnlock

@export var ability: AbilityConfig
@export var unlock_level: int = 1
```

### Ability Configuration

```gdscript
extends Resource
class_name AbilityConfig

@export var ability_name: String = "Attack"
@export var description: String = ""
@export var icon: Texture2D

# Targeting
@export var target_type: Enums.AbilityTarget = Enums.AbilityTarget.SINGLE_ENEMY
@export var range_min: int = 1
@export var range_max: int = 1
@export var area_size: int = 0  # For AOE abilities
@export var requires_line_of_sight: bool = true

# Cost
@export var action_cost: int = 1  # Actions consumed
@export var cooldown: int = 0  # Turns until usable again

# Effect
@export var damage_multiplier: float = 1.0
@export var damage_type: Enums.DamageType = Enums.DamageType.PHYSICAL_SLASH
@export var heal_amount: int = 0
@export var status_effect: Enums.StatusType = -1
@export var status_duration: int = 0
@export var status_chance: float = 1.0

# Modifiers
@export var accuracy_modifier: int = 0
@export var crit_modifier: int = 0
@export var pushback_tiles: int = 0
@export var self_move_after: bool = false

# Animation
@export var animation_name: String = "attack"
@export var projectile_scene: PackedScene
```

### Equipment Configuration

```gdscript
extends Resource
class_name WeaponConfig

@export var weapon_name: String = "Sword"
@export var damage_bonus: int = 0
@export var accuracy_bonus: int = 0
@export var crit_bonus: int = 0
@export var range_min: int = 1
@export var range_max: int = 1
@export var damage_type: Enums.DamageType = Enums.DamageType.PHYSICAL_SLASH

# Special properties
@export var armour_pierce: float = 0.0  # Ignore % of defence
@export var can_counterattack: bool = true
@export var overwatch_bonus: int = 0
```

```gdscript
extends Resource
class_name ArmourConfig

@export var armour_name: String = "Light Armour"
@export var defence_bonus: int = 2
@export var evasion_bonus: int = 0
@export var movement_penalty: int = 0
@export var resistances: Dictionary = {}  # DamageType -> float multiplier
```

### Terrain Configuration

```gdscript
extends Resource
class_name TerrainConfig

@export var terrain_name: String = "Open Ground"
@export var terrain_type: Enums.TerrainType = Enums.TerrainType.OPEN
@export var movement_cost: int = 1
@export var cover_type: Enums.CoverType = Enums.CoverType.NONE
@export var evasion_bonus: int = 0
@export var defence_bonus: int = 0
@export var elevation: int = 0
@export var blocks_movement: bool = false
@export var blocks_los: bool = false
@export var is_destructible: bool = false
@export var hp: int = 0  # For destructible terrain
@export var visual_tile_id: int = 0
```

### Map Configuration

```gdscript
extends Resource
class_name MapConfig

@export var map_name: String = "Mission"
@export var grid_width: int = 20
@export var grid_height: int = 15
@export var terrain_data: Array[int] = []  # Flat array: terrain_type per cell
@export var elevation_data: Array[int] = []  # Elevation per cell
@export var player_spawn_zones: Array[Vector2i] = []
@export var enemy_spawn_data: Array[EnemySpawn] = []
@export var objectives: Array[MissionObjective] = []
@export var reinforcements: Array[ReinforcementWave] = []
```

```gdscript
extends Resource
class_name EnemySpawn

@export var unit_class: UnitClassConfig
@export var level: int = 1
@export var position: Vector2i
@export var patrol_path: Array[Vector2i] = []
@export var ai_profile: String = "balanced"
```

```gdscript
extends Resource
class_name MissionObjective

@export var objective_type: String = "eliminate_all"  # eliminate_all, eliminate_boss, capture, escort, survive
@export var description: String = ""
@export var target_position: Vector2i = Vector2i.ZERO
@export var target_unit_id: String = ""
@export var turns_required: int = 0  # For survive/capture
@export var is_primary: bool = true
```

```gdscript
extends Resource
class_name ReinforcementWave

@export var trigger_type: String = "turn"  # turn, hp_threshold, objective
@export var trigger_value: int = 5
@export var spawn_data: Array[EnemySpawn] = []
```

---

## Core Systems

### 1. Grid Manager

```gdscript
extends Node2D
class_name GridManager

signal cell_hovered(cell: Vector2i)
signal cell_clicked(cell: Vector2i)
signal movement_range_calculated(cells: Array[Vector2i])
signal attack_range_calculated(cells: Array[Vector2i])

@export var map_config: MapConfig
@export var cell_size: Vector2 = Vector2(64, 64)

var cells: Dictionary = {}  # Vector2i -> GridCell
var units_on_grid: Dictionary = {}  # Vector2i -> UnitBase
var _movement_cache: Dictionary = {}
var _pathfinder: PathFinder

func _ready() -> void:
    _pathfinder = PathFinder.new()
    add_child(_pathfinder)
    _build_grid()

func _build_grid() -> void:
    for y: int in range(map_config.grid_height):
        for x: int in range(map_config.grid_width):
            var coord: Vector2i = Vector2i(x, y)
            var index: int = y * map_config.grid_width + x
            var terrain_id: int = map_config.terrain_data[index] if index < map_config.terrain_data.size() else 0
            var elevation: int = map_config.elevation_data[index] if index < map_config.elevation_data.size() else 0

            var cell: GridCell = GridCell.new()
            cell.coord = coord
            cell.terrain_type = terrain_id as Enums.TerrainType
            cell.elevation = elevation
            cell.world_position = grid_to_world(coord)
            cells[coord] = cell

    _pathfinder.initialize(cells, map_config.grid_width, map_config.grid_height)

func grid_to_world(coord: Vector2i) -> Vector2:
    return Vector2(coord.x * cell_size.x + cell_size.x * 0.5, coord.y * cell_size.y + cell_size.y * 0.5)

func world_to_grid(world_pos: Vector2) -> Vector2i:
    return Vector2i(int(world_pos.x / cell_size.x), int(world_pos.y / cell_size.y))

func is_valid_coord(coord: Vector2i) -> bool:
    return coord.x >= 0 and coord.x < map_config.grid_width and coord.y >= 0 and coord.y < map_config.grid_height

func get_cell(coord: Vector2i) -> GridCell:
    return cells.get(coord)

func is_occupied(coord: Vector2i) -> bool:
    return coord in units_on_grid

func get_unit_at(coord: Vector2i) -> UnitBase:
    return units_on_grid.get(coord)

func place_unit(unit: UnitBase, coord: Vector2i) -> void:
    units_on_grid[coord] = unit
    unit.grid_position = coord
    unit.position = grid_to_world(coord)

func remove_unit(coord: Vector2i) -> void:
    units_on_grid.erase(coord)

func move_unit(unit: UnitBase, from: Vector2i, to: Vector2i) -> void:
    remove_unit(from)
    place_unit(unit, to)

func get_movement_range(unit: UnitBase) -> Array[Vector2i]:
    var cache_key: String = str(unit.grid_position) + "_" + str(unit.stats.movement)
    if cache_key in _movement_cache:
        return _movement_cache[cache_key]

    var reachable: Array[Vector2i] = _pathfinder.get_reachable_cells(
        unit.grid_position,
        unit.stats.movement,
        unit.team
    )

    _movement_cache[cache_key] = reachable
    movement_range_calculated.emit(reachable)
    return reachable

func get_attack_range(unit: UnitBase, from_position: Vector2i = Vector2i(-1, -1)) -> Array[Vector2i]:
    var origin: Vector2i = from_position if from_position != Vector2i(-1, -1) else unit.grid_position
    var min_range: int = unit.stats.attack_range_min
    var max_range: int = unit.stats.attack_range_max
    var in_range: Array[Vector2i] = []

    for y: int in range(-max_range, max_range + 1):
        for x: int in range(-max_range, max_range + 1):
            var target: Vector2i = origin + Vector2i(x, y)
            var distance: int = absi(x) + absi(y)  # Manhattan distance
            if distance >= min_range and distance <= max_range and is_valid_coord(target):
                if target != origin:
                    in_range.append(target)

    attack_range_calculated.emit(in_range)
    return in_range

func get_path(from: Vector2i, to: Vector2i, team: Enums.Team) -> Array[Vector2i]:
    return _pathfinder.find_path(from, to, team)

func clear_movement_cache() -> void:
    _movement_cache.clear()

func get_neighbours(coord: Vector2i) -> Array[Vector2i]:
    var neighbours: Array[Vector2i] = []
    var dirs: Array[Vector2i] = [Vector2i(0, -1), Vector2i(0, 1), Vector2i(-1, 0), Vector2i(1, 0)]
    for dir: Vector2i in dirs:
        var neighbour: Vector2i = coord + dir
        if is_valid_coord(neighbour):
            neighbours.append(neighbour)
    return neighbours

func get_manhattan_distance(a: Vector2i, b: Vector2i) -> int:
    return absi(a.x - b.x) + absi(a.y - b.y)
```

### 2. Grid Cell

```gdscript
extends RefCounted
class_name GridCell

var coord: Vector2i = Vector2i.ZERO
var terrain_type: Enums.TerrainType = Enums.TerrainType.OPEN
var elevation: int = 0
var world_position: Vector2 = Vector2.ZERO
var cover_type: Enums.CoverType = Enums.CoverType.NONE
var is_destructible: bool = false
var current_hp: int = 0

func get_movement_cost() -> int:
    match terrain_type:
        Enums.TerrainType.OPEN:
            return 1
        Enums.TerrainType.ROAD:
            return 1
        Enums.TerrainType.FOREST:
            return 2
        Enums.TerrainType.MOUNTAIN:
            return 3
        Enums.TerrainType.SWAMP:
            return 3
        Enums.TerrainType.WATER_SHALLOW:
            return 2
        Enums.TerrainType.WATER_DEEP:
            return 999  # Impassable
        Enums.TerrainType.WALL:
            return 999
        Enums.TerrainType.RUBBLE:
            return 2
        Enums.TerrainType.SAND:
            return 2
        Enums.TerrainType.ICE_TERRAIN:
            return 1
    return 1

func get_evasion_bonus() -> int:
    match terrain_type:
        Enums.TerrainType.FOREST:
            return 20
        Enums.TerrainType.MOUNTAIN:
            return 30
        Enums.TerrainType.SWAMP:
            return -10
    return 0

func get_defence_bonus() -> int:
    match cover_type:
        Enums.CoverType.HALF:
            return 20
        Enums.CoverType.FULL:
            return 40
        Enums.CoverType.DESTRUCTIBLE:
            return 40 if current_hp > 0 else 0
    return 0

func blocks_movement() -> bool:
    return terrain_type in [Enums.TerrainType.WATER_DEEP, Enums.TerrainType.WALL]

func blocks_los() -> bool:
    return terrain_type in [Enums.TerrainType.WALL] or (terrain_type == Enums.TerrainType.FOREST and elevation == 0)
```

### 3. Pathfinder

```gdscript
extends Node
class_name PathFinder

var _cells: Dictionary = {}
var _width: int = 0
var _height: int = 0

func initialize(cells: Dictionary, width: int, height: int) -> void:
    _cells = cells
    _width = width
    _height = height

func get_reachable_cells(origin: Vector2i, movement_points: int, team: Enums.Team) -> Array[Vector2i]:
    var reachable: Array[Vector2i] = []
    var costs: Dictionary = {}  # Vector2i -> int (remaining movement)
    var frontier: Array[Dictionary] = [{"coord": origin, "remaining": movement_points}]
    costs[origin] = movement_points

    while not frontier.is_empty():
        # Sort by remaining movement (highest first for BFS-like behaviour)
        frontier.sort_custom(func(a: Dictionary, b: Dictionary) -> bool:
            return a["remaining"] > b["remaining"]
        )
        var current: Dictionary = frontier.pop_front()
        var coord: Vector2i = current["coord"]
        var remaining: int = current["remaining"]

        var dirs: Array[Vector2i] = [Vector2i(0, -1), Vector2i(0, 1), Vector2i(-1, 0), Vector2i(1, 0)]
        for dir: Vector2i in dirs:
            var neighbour: Vector2i = coord + dir
            if not _is_valid(neighbour):
                continue

            var cell: GridCell = _cells.get(neighbour)
            if cell == null or cell.blocks_movement():
                continue

            # Check for enemy units blocking
            var grid_manager: GridManager = _get_grid_manager()
            if grid_manager != null and grid_manager.is_occupied(neighbour):
                var occupant: UnitBase = grid_manager.get_unit_at(neighbour)
                if occupant != null and occupant.team != team:
                    continue  # Can't move through enemies

            var cost: int = cell.get_movement_cost()
            var elevation_diff: int = absi(cell.elevation - _cells[coord].elevation)
            cost += elevation_diff

            var new_remaining: int = remaining - cost
            if new_remaining < 0:
                continue

            if neighbour not in costs or new_remaining > costs[neighbour]:
                costs[neighbour] = new_remaining
                frontier.append({"coord": neighbour, "remaining": new_remaining})

                # Only add to reachable if not occupied by friendly unit
                if not (grid_manager != null and grid_manager.is_occupied(neighbour)):
                    if neighbour != origin and neighbour not in reachable:
                        reachable.append(neighbour)

    return reachable

func find_path(from: Vector2i, to: Vector2i, team: Enums.Team) -> Array[Vector2i]:
    # A* pathfinding
    var open_set: Array[Vector2i] = [from]
    var came_from: Dictionary = {}
    var g_score: Dictionary = {from: 0}
    var f_score: Dictionary = {from: _heuristic(from, to)}

    while not open_set.is_empty():
        # Find lowest f_score in open set
        open_set.sort_custom(func(a: Vector2i, b: Vector2i) -> bool:
            return f_score.get(a, INF) < f_score.get(b, INF)
        )
        var current: Vector2i = open_set[0]

        if current == to:
            return _reconstruct_path(came_from, current)

        open_set.erase(current)

        var dirs: Array[Vector2i] = [Vector2i(0, -1), Vector2i(0, 1), Vector2i(-1, 0), Vector2i(1, 0)]
        for dir: Vector2i in dirs:
            var neighbour: Vector2i = current + dir
            if not _is_valid(neighbour):
                continue

            var cell: GridCell = _cells.get(neighbour)
            if cell == null or cell.blocks_movement():
                continue

            var move_cost: int = cell.get_movement_cost()
            var elevation_diff: int = absi(cell.elevation - _cells[current].elevation)
            var tentative_g: int = g_score.get(current, 999) + move_cost + elevation_diff

            if tentative_g < g_score.get(neighbour, 999):
                came_from[neighbour] = current
                g_score[neighbour] = tentative_g
                f_score[neighbour] = tentative_g + _heuristic(neighbour, to)
                if neighbour not in open_set:
                    open_set.append(neighbour)

    return []  # No path found

func _heuristic(a: Vector2i, b: Vector2i) -> int:
    return absi(a.x - b.x) + absi(a.y - b.y)

func _reconstruct_path(came_from: Dictionary, current: Vector2i) -> Array[Vector2i]:
    var path: Array[Vector2i] = [current]
    while current in came_from:
        current = came_from[current]
        path.push_front(current)
    return path

func _is_valid(coord: Vector2i) -> bool:
    return coord.x >= 0 and coord.x < _width and coord.y >= 0 and coord.y < _height

func _get_grid_manager() -> GridManager:
    return get_parent() as GridManager
```

### 4. Line of Sight

```gdscript
extends RefCounted
class_name LineOfSight

static func has_los(grid: GridManager, from: Vector2i, to: Vector2i) -> bool:
    # Bresenham's line algorithm to check for blocking tiles
    var x0: int = from.x
    var y0: int = from.y
    var x1: int = to.x
    var y1: int = to.y

    var dx: int = absi(x1 - x0)
    var dy: int = absi(y1 - y0)
    var sx: int = 1 if x0 < x1 else -1
    var sy: int = 1 if y0 < y1 else -1
    var err: int = dx - dy

    while true:
        var coord: Vector2i = Vector2i(x0, y0)

        # Skip start and end positions
        if coord != from and coord != to:
            var cell: GridCell = grid.get_cell(coord)
            if cell != null and cell.blocks_los():
                return false

        if x0 == x1 and y0 == y1:
            break

        var e2: int = 2 * err
        if e2 > -dy:
            err -= dy
            x0 += sx
        if e2 < dx:
            err += dx
            y0 += sy

    return true

static func get_visible_cells(grid: GridManager, origin: Vector2i, vision_range: int) -> Array[Vector2i]:
    var visible: Array[Vector2i] = [origin]

    for y: int in range(-vision_range, vision_range + 1):
        for x: int in range(-vision_range, vision_range + 1):
            var target: Vector2i = origin + Vector2i(x, y)
            var distance: int = absi(x) + absi(y)
            if distance > vision_range or distance == 0:
                continue
            if not grid.is_valid_coord(target):
                continue
            if has_los(grid, origin, target):
                visible.append(target)

    return visible
```

### 5. Unit Base

```gdscript
extends Node2D
class_name UnitBase

signal damaged(amount: int, source: UnitBase)
signal healed(amount: int, source: UnitBase)
signal died(killer: UnitBase)
signal moved(from: Vector2i, to: Vector2i)
signal action_performed(action_type: Enums.ActionType)
signal status_applied(status: Enums.StatusType)
signal status_removed(status: Enums.StatusType)
signal level_up(new_level: int)

@export var unit_config: UnitClassConfig
@export var weapon: WeaponConfig
@export var armour: ArmourConfig

var unit_id: String = ""
var unit_name: String = "Unit"
var team: Enums.Team = Enums.Team.PLAYER
var grid_position: Vector2i = Vector2i.ZERO
var facing: Enums.Facing = Enums.Facing.SOUTH

# Runtime stats
var stats: UnitStats
var level: int = 1
var experience: int = 0

# Turn state
var actions_remaining: int = 2
var has_moved: bool = false
var has_acted: bool = false
var is_overwatching: bool = false
var overwatch_direction: Vector2i = Vector2i.ZERO

# Status effects
var active_statuses: Array[StatusInstance] = []

# Abilities
var abilities: Array[AbilityConfig] = []
var cooldowns: Dictionary = {}  # ability_name -> turns remaining

@onready var sprite: Sprite2D = $Sprite2D
@onready var health_bar: ProgressBar = $HealthBar
@onready var animation_player: AnimationPlayer = $AnimationPlayer

func _ready() -> void:
    if unit_config != null:
        _initialize_from_config()

func _initialize_from_config() -> void:
    stats = UnitStats.new()
    stats.calculate_from_config(unit_config, level, weapon, armour)

    # Unlock abilities for current level
    for unlock: AbilityUnlock in unit_config.abilities:
        if unlock.unlock_level <= level:
            abilities.append(unlock.ability)

func start_turn() -> void:
    actions_remaining = 2
    has_moved = false
    has_acted = false

    # Process status effects
    var to_remove: Array[StatusInstance] = []
    for status: StatusInstance in active_statuses:
        status.on_turn_start(self)
        status.remaining_turns -= 1
        if status.remaining_turns <= 0:
            to_remove.append(status)

    for status: StatusInstance in to_remove:
        _remove_status(status)

    # Reduce cooldowns
    for ability_name: String in cooldowns:
        cooldowns[ability_name] = maxi(0, cooldowns[ability_name] - 1)

func end_turn() -> void:
    if not has_acted and not is_overwatching:
        # Defence bonus for waiting
        stats.temp_evasion_bonus += 10

func can_move() -> bool:
    if _has_status(Enums.StatusType.STUNNED) or _has_status(Enums.StatusType.FROZEN):
        return false
    return actions_remaining > 0 and not has_moved

func can_act() -> bool:
    if _has_status(Enums.StatusType.STUNNED) or _has_status(Enums.StatusType.FROZEN):
        return false
    return actions_remaining > 0

func take_damage(amount: int, damage_type: Enums.DamageType, source: UnitBase) -> int:
    # Apply resistances
    var resistance: float = _get_resistance(damage_type)
    var defence: float = float(stats.defence)
    var actual_damage: int = maxi(1, int(float(amount) * (1.0 - resistance) - defence))

    # Shield absorb
    if _has_status(Enums.StatusType.SHIELDED):
        var shield: StatusInstance = _get_status(Enums.StatusType.SHIELDED)
        var absorbed: int = mini(actual_damage, shield.value)
        actual_damage -= absorbed
        shield.value -= absorbed
        if shield.value <= 0:
            _remove_status(shield)

    stats.current_hp -= actual_damage
    stats.current_hp = maxi(0, stats.current_hp)
    health_bar.value = float(stats.current_hp) / float(stats.max_hp) * 100.0
    damaged.emit(actual_damage, source)

    if stats.current_hp <= 0:
        _on_death(source)

    return actual_damage

func heal_hp(amount: int, source: UnitBase) -> int:
    var actual_heal: int = mini(amount, stats.max_hp - stats.current_hp)
    stats.current_hp += actual_heal
    health_bar.value = float(stats.current_hp) / float(stats.max_hp) * 100.0
    healed.emit(actual_heal, source)
    return actual_heal

func apply_status(status_type: Enums.StatusType, duration: int, value: int = 0) -> void:
    # Check if already has this status (refresh duration)
    for existing: StatusInstance in active_statuses:
        if existing.status_type == status_type:
            existing.remaining_turns = maxi(existing.remaining_turns, duration)
            return

    var instance: StatusInstance = StatusInstance.new()
    instance.status_type = status_type
    instance.remaining_turns = duration
    instance.value = value
    active_statuses.append(instance)
    status_applied.emit(status_type)

func gain_experience(amount: int) -> void:
    experience += amount
    var xp_needed: int = _get_xp_for_level(level + 1)
    while experience >= xp_needed and level < 10:
        experience -= xp_needed
        level += 1
        stats.calculate_from_config(unit_config, level, weapon, armour)
        level_up.emit(level)
        xp_needed = _get_xp_for_level(level + 1)

func set_overwatch(direction: Vector2i = Vector2i.ZERO) -> void:
    is_overwatching = true
    overwatch_direction = direction
    actions_remaining = 0
    has_acted = true

func trigger_overwatch(target: UnitBase) -> bool:
    if not is_overwatching:
        return false
    is_overwatching = false
    # Overwatch attack with accuracy penalty
    var hit_chance: int = HitChanceCalculator.calculate(self, target, -15)
    return randi() % 100 < hit_chance

func get_facing_from_target(target_pos: Vector2i) -> Enums.Facing:
    var diff: Vector2i = target_pos - grid_position
    if absi(diff.x) > absi(diff.y):
        return Enums.Facing.EAST if diff.x > 0 else Enums.Facing.WEST
    else:
        return Enums.Facing.SOUTH if diff.y > 0 else Enums.Facing.NORTH

func is_flanked_by(attacker_pos: Vector2i) -> bool:
    var attack_facing: Enums.Facing = get_facing_from_target(attacker_pos)
    # Flanked if attacked from the side
    match facing:
        Enums.Facing.NORTH, Enums.Facing.SOUTH:
            return attack_facing == Enums.Facing.EAST or attack_facing == Enums.Facing.WEST
        Enums.Facing.EAST, Enums.Facing.WEST:
            return attack_facing == Enums.Facing.NORTH or attack_facing == Enums.Facing.SOUTH
    return false

func is_backstabbed_by(attacker_pos: Vector2i) -> bool:
    var attack_facing: Enums.Facing = get_facing_from_target(attacker_pos)
    # Backstabbed if attacked from behind
    match facing:
        Enums.Facing.NORTH:
            return attack_facing == Enums.Facing.NORTH  # Attacker is south, hitting back
        Enums.Facing.SOUTH:
            return attack_facing == Enums.Facing.SOUTH
        Enums.Facing.EAST:
            return attack_facing == Enums.Facing.EAST
        Enums.Facing.WEST:
            return attack_facing == Enums.Facing.WEST
    return false

func _on_death(killer: UnitBase) -> void:
    died.emit(killer)

func _has_status(status_type: Enums.StatusType) -> bool:
    for status: StatusInstance in active_statuses:
        if status.status_type == status_type:
            return true
    return false

func _get_status(status_type: Enums.StatusType) -> StatusInstance:
    for status: StatusInstance in active_statuses:
        if status.status_type == status_type:
            return status
    return null

func _remove_status(status: StatusInstance) -> void:
    active_statuses.erase(status)
    status_removed.emit(status.status_type)

func _get_resistance(damage_type: Enums.DamageType) -> float:
    if armour != null and damage_type in armour.resistances:
        return armour.resistances[damage_type]
    return 0.0

func _get_xp_for_level(target_level: int) -> int:
    match target_level:
        2: return 100
        3: return 150
        4: return 200
        5: return 300
        6: return 400
        7: return 500
        8: return 650
        9: return 800
        10: return 1000
    return 9999
```

### 6. Unit Stats

```gdscript
extends RefCounted
class_name UnitStats

var max_hp: int = 80
var current_hp: int = 80
var attack: int = 15
var defence: int = 10
var accuracy: int = 80
var evasion: int = 5
var movement: int = 4
var crit_chance: int = 5
var attack_range_min: int = 1
var attack_range_max: int = 1

# Temporary bonuses (reset each turn)
var temp_evasion_bonus: int = 0
var temp_defence_bonus: int = 0
var temp_attack_bonus: int = 0

func calculate_from_config(config: UnitClassConfig, level: int, weapon: WeaponConfig, armour_item: ArmourConfig) -> void:
    var level_mult: float = 1.0 + (float(level - 1) * config.hp_growth)

    max_hp = int(float(config.base_hp) * level_mult)
    attack = int(float(config.base_attack) * (1.0 + float(level - 1) * config.attack_growth))
    defence = int(float(config.base_defence) * (1.0 + float(level - 1) * config.defence_growth))
    accuracy = config.base_accuracy
    evasion = config.base_evasion
    movement = config.base_movement
    crit_chance = config.base_crit_chance
    attack_range_min = config.attack_range_min
    attack_range_max = config.attack_range_max

    # Apply equipment
    if weapon != null:
        attack += weapon.damage_bonus
        accuracy += weapon.accuracy_bonus
        crit_chance += weapon.crit_bonus
        attack_range_min = weapon.range_min
        attack_range_max = weapon.range_max

    if armour_item != null:
        defence += armour_item.defence_bonus
        evasion += armour_item.evasion_bonus
        movement -= armour_item.movement_penalty

    current_hp = max_hp

func get_effective_evasion() -> int:
    return evasion + temp_evasion_bonus

func get_effective_defence() -> int:
    return defence + temp_defence_bonus

func get_effective_attack() -> int:
    return attack + temp_attack_bonus

func reset_temp_bonuses() -> void:
    temp_evasion_bonus = 0
    temp_defence_bonus = 0
    temp_attack_bonus = 0
```

### 7. Status Effect Instance

```gdscript
extends RefCounted
class_name StatusInstance

var status_type: Enums.StatusType
var remaining_turns: int = 0
var value: int = 0  # For shield amount, etc.

func on_turn_start(unit: UnitBase) -> void:
    match status_type:
        Enums.StatusType.POISONED:
            var damage: int = int(float(unit.stats.max_hp) * 0.1)
            unit.stats.current_hp -= damage
        Enums.StatusType.BURNING:
            var damage: int = int(float(unit.stats.max_hp) * 0.08)
            unit.stats.current_hp -= damage
        Enums.StatusType.SLOWED:
            unit.stats.movement = maxi(1, unit.stats.movement / 2)
        Enums.StatusType.WEAKENED:
            unit.stats.temp_attack_bonus -= int(float(unit.stats.attack) * 0.25)
        Enums.StatusType.INSPIRED:
            unit.stats.temp_attack_bonus += int(float(unit.stats.attack) * 0.2)
            unit.stats.temp_evasion_bonus += 10
```

### 8. Hit Chance Calculator

```gdscript
extends RefCounted
class_name HitChanceCalculator

static func calculate(attacker: UnitBase, defender: UnitBase, bonus: int = 0, grid: GridManager = null) -> int:
    var base_hit: int = attacker.stats.accuracy - defender.stats.get_effective_evasion()

    # Flanking bonuses
    if defender.is_flanked_by(attacker.grid_position):
        base_hit += 15
    elif defender.is_backstabbed_by(attacker.grid_position):
        base_hit += 25

    # Elevation
    if grid != null:
        var attacker_cell: GridCell = grid.get_cell(attacker.grid_position)
        var defender_cell: GridCell = grid.get_cell(defender.grid_position)
        if attacker_cell != null and defender_cell != null:
            var elevation_diff: int = attacker_cell.elevation - defender_cell.elevation
            if elevation_diff > 0:
                base_hit += 15  # High ground
            elif elevation_diff < 0:
                base_hit -= 10  # Low ground

    # Cover
    if grid != null:
        var defender_cell: GridCell = grid.get_cell(defender.grid_position)
        if defender_cell != null:
            base_hit -= defender_cell.get_defence_bonus()

    # Terrain evasion bonus
    if grid != null and defender_cell != null:
        base_hit -= defender_cell.get_evasion_bonus()

    # Status effects
    if attacker._has_status(Enums.StatusType.BLINDED):
        base_hit -= 40

    # Bonus (e.g., overwatch penalty)
    base_hit += bonus

    # Clamp
    return clampi(base_hit, 5, 95)

static func calculate_crit(attacker: UnitBase, defender: UnitBase) -> int:
    var base_crit: int = attacker.stats.crit_chance

    if defender.is_flanked_by(attacker.grid_position):
        base_crit += 10
    if defender.is_backstabbed_by(attacker.grid_position):
        base_crit += 15

    return clampi(base_crit, 0, 50)
```

### 9. Damage Calculator

```gdscript
extends RefCounted
class_name DamageCalculator

static func calculate(attacker: UnitBase, defender: UnitBase, ability: AbilityConfig = null, is_crit: bool = false, grid: GridManager = null) -> Dictionary:
    var base_attack: int = attacker.stats.get_effective_attack()
    var multiplier: float = 1.0

    if ability != null:
        multiplier = ability.damage_multiplier

    var raw_damage: float = float(base_attack) * multiplier
    var defence: float = float(defender.stats.get_effective_defence())

    # Armour pierce from weapon
    if attacker.weapon != null:
        defence *= (1.0 - attacker.weapon.armour_pierce)

    var damage: float = raw_damage - defence

    # Elevation bonus
    if grid != null:
        var a_cell: GridCell = grid.get_cell(attacker.grid_position)
        var d_cell: GridCell = grid.get_cell(defender.grid_position)
        if a_cell != null and d_cell != null and a_cell.elevation > d_cell.elevation:
            damage *= 1.15

    # Flanking/backstab
    if defender.is_backstabbed_by(attacker.grid_position):
        damage *= 1.4
    elif defender.is_flanked_by(attacker.grid_position):
        damage *= 1.2

    # Critical hit
    if is_crit:
        damage *= 1.5

    # Weakened debuff
    if attacker._has_status(Enums.StatusType.WEAKENED):
        damage *= 0.75

    var final_damage: int = maxi(1, int(damage))

    # Calculate damage range for preview
    var min_damage: int = maxi(1, int(damage * 0.85))
    var max_damage: int = int(damage * 1.15)

    return {
        "damage": final_damage,
        "min_damage": min_damage,
        "max_damage": max_damage,
        "is_crit": is_crit,
        "damage_type": ability.damage_type if ability != null else attacker.unit_config.damage_type
    }
```

### 10. Turn Manager (Autoload)

```gdscript
extends Node
class_name TurnManagerClass

signal turn_phase_changed(phase: Enums.TurnPhase)
signal round_started(round_number: int)
signal round_ended(round_number: int)
signal unit_selected(unit: UnitBase)
signal unit_deselected()
signal player_turn_started()
signal enemy_turn_started()

var current_phase: Enums.TurnPhase = Enums.TurnPhase.PLAYER_START
var current_round: int = 1
var selected_unit: UnitBase = null
var player_units: Array[UnitBase] = []
var enemy_units: Array[UnitBase] = []
var _units_acted_this_turn: Array[UnitBase] = []

func start_battle(p_units: Array[UnitBase], e_units: Array[UnitBase]) -> void:
    player_units = p_units
    enemy_units = e_units
    current_round = 1
    round_started.emit(current_round)
    _start_player_turn()

func _start_player_turn() -> void:
    _units_acted_this_turn.clear()
    for unit: UnitBase in player_units:
        if unit.stats.current_hp > 0:
            unit.start_turn()
            unit.stats.reset_temp_bonuses()

    current_phase = Enums.TurnPhase.PLAYER_SELECT
    turn_phase_changed.emit(current_phase)
    player_turn_started.emit()

func select_unit(unit: UnitBase) -> void:
    if unit.team != Enums.Team.PLAYER:
        return
    if unit in _units_acted_this_turn:
        return
    selected_unit = unit
    current_phase = Enums.TurnPhase.PLAYER_MOVE
    unit_selected.emit(unit)
    turn_phase_changed.emit(current_phase)

func deselect_unit() -> void:
    selected_unit = null
    current_phase = Enums.TurnPhase.PLAYER_SELECT
    unit_deselected.emit()
    turn_phase_changed.emit(current_phase)

func confirm_unit_move(unit: UnitBase, target: Vector2i, grid: GridManager) -> void:
    var from: Vector2i = unit.grid_position
    grid.move_unit(unit, from, target)
    unit.has_moved = true
    unit.actions_remaining -= 1
    unit.facing = unit.get_facing_from_target(target)
    unit.moved.emit(from, target)

    # Animate movement
    var path: Array[Vector2i] = grid.get_path(from, target, unit.team)
    await _animate_movement(unit, path, grid)

    # Check for overwatch triggers
    _check_overwatch_triggers(unit, path)

    current_phase = Enums.TurnPhase.PLAYER_ACTION
    turn_phase_changed.emit(current_phase)
    grid.clear_movement_cache()

func confirm_unit_action(unit: UnitBase, action: Enums.ActionType) -> void:
    unit.has_acted = true
    unit.actions_remaining = 0
    _units_acted_this_turn.append(unit)
    unit.end_turn()
    unit.action_performed.emit(action)

    deselect_unit()

    # Check if all player units have acted
    var all_acted: bool = true
    for p_unit: UnitBase in player_units:
        if p_unit.stats.current_hp > 0 and p_unit not in _units_acted_this_turn:
            all_acted = false
            break

    if all_acted:
        end_player_turn()

func end_player_turn() -> void:
    for unit: UnitBase in player_units:
        unit.end_turn()
    _start_enemy_turn()

func _start_enemy_turn() -> void:
    current_phase = Enums.TurnPhase.ENEMY_START
    turn_phase_changed.emit(current_phase)
    enemy_turn_started.emit()

    for unit: UnitBase in enemy_units:
        if unit.stats.current_hp > 0:
            unit.start_turn()
            unit.stats.reset_temp_bonuses()

    # AI processes each unit
    current_phase = Enums.TurnPhase.ENEMY_ACT
    turn_phase_changed.emit(current_phase)

func end_enemy_turn() -> void:
    for unit: UnitBase in enemy_units:
        unit.end_turn()

    current_phase = Enums.TurnPhase.ROUND_END
    turn_phase_changed.emit(current_phase)
    round_ended.emit(current_round)

    current_round += 1
    round_started.emit(current_round)
    _start_player_turn()

func _animate_movement(unit: UnitBase, path: Array[Vector2i], grid: GridManager) -> void:
    for i: int in range(1, path.size()):
        var target_world: Vector2 = grid.grid_to_world(path[i])
        var tween: Tween = create_tween()
        tween.tween_property(unit, "position", target_world, 0.2)
        await tween.finished

func _check_overwatch_triggers(moving_unit: UnitBase, path: Array[Vector2i]) -> void:
    var watching_team: Enums.Team = Enums.Team.ENEMY if moving_unit.team == Enums.Team.PLAYER else Enums.Team.PLAYER
    var watchers: Array[UnitBase] = player_units if watching_team == Enums.Team.PLAYER else enemy_units

    for watcher: UnitBase in watchers:
        if not watcher.is_overwatching:
            continue
        if watcher.stats.current_hp <= 0:
            continue

        for cell: Vector2i in path:
            var distance: int = GridManager.new().get_manhattan_distance(watcher.grid_position, cell)  # Simplified
            if distance <= watcher.stats.attack_range_max:
                var hit: bool = watcher.trigger_overwatch(moving_unit)
                if hit:
                    var damage_info: Dictionary = DamageCalculator.calculate(watcher, moving_unit)
                    moving_unit.take_damage(damage_info["damage"], damage_info["damage_type"], watcher)
                break  # Only trigger once per watcher
```

### 11. AI Controller

```gdscript
extends Node
class_name AIController

signal ai_action_started(unit: UnitBase)
signal ai_action_completed(unit: UnitBase)
signal ai_turn_complete()

var grid: GridManager
var _action_delay: float = 0.5

func execute_enemy_turn(units: Array[UnitBase], player_units: Array[UnitBase]) -> void:
    for unit: UnitBase in units:
        if unit.stats.current_hp <= 0:
            continue

        ai_action_started.emit(unit)
        await get_tree().create_timer(_action_delay).timeout

        var decision: Dictionary = _make_decision(unit, units, player_units)
        await _execute_decision(unit, decision)

        ai_action_completed.emit(unit)
        await get_tree().create_timer(_action_delay * 0.5).timeout

    ai_turn_complete.emit()

func _make_decision(unit: UnitBase, allies: Array[UnitBase], enemies: Array[UnitBase]) -> Dictionary:
    # Priority 1: Survive (retreat if low HP)
    if float(unit.stats.current_hp) / float(unit.stats.max_hp) < 0.25:
        var retreat_pos: Vector2i = _find_retreat_position(unit, enemies)
        if retreat_pos != unit.grid_position:
            return {"type": "retreat", "target_pos": retreat_pos}

    # Priority 2: Heal ally if healer
    if unit.unit_config.unit_class == Enums.UnitClass.HEALER:
        var wounded: UnitBase = _find_wounded_ally(unit, allies)
        if wounded != null:
            return {"type": "heal", "target_unit": wounded}

    # Priority 3: Kill opportunity (can eliminate a target this turn)
    var kill_target: UnitBase = _find_kill_opportunity(unit, enemies)
    if kill_target != null:
        return {"type": "attack", "target_unit": kill_target}

    # Priority 4: Attack highest-value target in range
    var best_target: UnitBase = _find_best_target(unit, enemies)
    if best_target != null:
        return {"type": "attack", "target_unit": best_target}

    # Priority 5: Advance toward enemies
    var advance_pos: Vector2i = _find_advance_position(unit, enemies)
    return {"type": "advance", "target_pos": advance_pos}

func _execute_decision(unit: UnitBase, decision: Dictionary) -> void:
    match decision["type"]:
        "retreat", "advance":
            var target_pos: Vector2i = decision["target_pos"]
            if target_pos != unit.grid_position:
                TurnManager.confirm_unit_move(unit, target_pos, grid)
                await get_tree().create_timer(0.3).timeout
            TurnManager.confirm_unit_action(unit, Enums.ActionType.WAIT)

        "attack":
            var target: UnitBase = decision["target_unit"]
            # Move into range if needed
            var move_pos: Vector2i = _find_attack_position(unit, target)
            if move_pos != unit.grid_position:
                TurnManager.confirm_unit_move(unit, move_pos, grid)
                await get_tree().create_timer(0.3).timeout

            # Attack
            if grid.get_manhattan_distance(unit.grid_position, target.grid_position) <= unit.stats.attack_range_max:
                CombatManager.execute_attack(unit, target)

            TurnManager.confirm_unit_action(unit, Enums.ActionType.ATTACK)

        "heal":
            var target: UnitBase = decision["target_unit"]
            var heal_pos: Vector2i = _find_heal_position(unit, target)
            if heal_pos != unit.grid_position:
                TurnManager.confirm_unit_move(unit, heal_pos, grid)
                await get_tree().create_timer(0.3).timeout

            # Use heal ability
            for ability: AbilityConfig in unit.abilities:
                if ability.heal_amount > 0:
                    target.heal_hp(ability.heal_amount, unit)
                    break

            TurnManager.confirm_unit_action(unit, Enums.ActionType.ABILITY)

func _find_kill_opportunity(unit: UnitBase, enemies: Array[UnitBase]) -> UnitBase:
    var attack_range: Array[Vector2i] = grid.get_attack_range(unit)
    for enemy: UnitBase in enemies:
        if enemy.stats.current_hp <= 0:
            continue
        if enemy.grid_position in attack_range:
            var damage_info: Dictionary = DamageCalculator.calculate(unit, enemy)
            if damage_info["max_damage"] >= enemy.stats.current_hp:
                return enemy
    return null

func _find_best_target(unit: UnitBase, enemies: Array[UnitBase]) -> UnitBase:
    var best_target: UnitBase = null
    var best_score: float = -1.0

    # Check from current position and reachable positions
    var positions: Array[Vector2i] = [unit.grid_position]
    positions.append_array(grid.get_movement_range(unit))

    for pos: Vector2i in positions:
        var attack_range: Array[Vector2i] = grid.get_attack_range(unit, pos)
        for enemy: UnitBase in enemies:
            if enemy.stats.current_hp <= 0:
                continue
            if enemy.grid_position in attack_range:
                var score: float = _calculate_threat_score(unit, enemy)
                if score > best_score:
                    best_score = score
                    best_target = enemy
    return best_target

func _calculate_threat_score(attacker: UnitBase, target: UnitBase) -> float:
    var distance: int = grid.get_manhattan_distance(attacker.grid_position, target.grid_position)
    var damage_potential: float = float(attacker.stats.attack)
    var vulnerability: float = 1.0 + (1.0 - float(target.stats.current_hp) / float(target.stats.max_hp)) * 0.5
    return (damage_potential / float(maxi(1, distance))) * vulnerability

func _find_retreat_position(unit: UnitBase, enemies: Array[UnitBase]) -> Vector2i:
    var reachable: Array[Vector2i] = grid.get_movement_range(unit)
    var best_pos: Vector2i = unit.grid_position
    var best_distance: float = 0.0

    for pos: Vector2i in reachable:
        var min_enemy_dist: float = INF
        for enemy: UnitBase in enemies:
            var dist: float = float(grid.get_manhattan_distance(pos, enemy.grid_position))
            min_enemy_dist = minf(min_enemy_dist, dist)
        if min_enemy_dist > best_distance:
            best_distance = min_enemy_dist
            best_pos = pos

    return best_pos

func _find_advance_position(unit: UnitBase, enemies: Array[UnitBase]) -> Vector2i:
    var nearest_enemy: UnitBase = null
    var nearest_dist: int = 999
    for enemy: UnitBase in enemies:
        if enemy.stats.current_hp <= 0:
            continue
        var dist: int = grid.get_manhattan_distance(unit.grid_position, enemy.grid_position)
        if dist < nearest_dist:
            nearest_dist = dist
            nearest_enemy = enemy

    if nearest_enemy == null:
        return unit.grid_position

    var reachable: Array[Vector2i] = grid.get_movement_range(unit)
    var best_pos: Vector2i = unit.grid_position
    var best_dist: int = nearest_dist

    for pos: Vector2i in reachable:
        var dist: int = grid.get_manhattan_distance(pos, nearest_enemy.grid_position)
        if dist < best_dist:
            best_dist = dist
            best_pos = pos

    return best_pos

func _find_attack_position(unit: UnitBase, target: UnitBase) -> Vector2i:
    var reachable: Array[Vector2i] = grid.get_movement_range(unit)
    var best_pos: Vector2i = unit.grid_position
    var best_score: float = -INF

    for pos: Vector2i in reachable:
        var dist: int = grid.get_manhattan_distance(pos, target.grid_position)
        if dist < unit.stats.attack_range_min or dist > unit.stats.attack_range_max:
            continue
        # Prefer positions with cover and flanking
        var cell: GridCell = grid.get_cell(pos)
        var score: float = 10.0  # Base score for being in range
        score += float(cell.get_defence_bonus()) * 0.1  # Prefer cover
        if target.is_flanked_by(pos):
            score += 5.0
        if target.is_backstabbed_by(pos):
            score += 8.0
        if score > best_score:
            best_score = score
            best_pos = pos

    return best_pos

func _find_wounded_ally(healer: UnitBase, allies: Array[UnitBase]) -> UnitBase:
    var most_wounded: UnitBase = null
    var lowest_hp_ratio: float = 1.0

    for ally: UnitBase in allies:
        if ally == healer or ally.stats.current_hp <= 0:
            continue
        var hp_ratio: float = float(ally.stats.current_hp) / float(ally.stats.max_hp)
        if hp_ratio < 0.5 and hp_ratio < lowest_hp_ratio:
            lowest_hp_ratio = hp_ratio
            most_wounded = ally

    return most_wounded

func _find_heal_position(healer: UnitBase, target: UnitBase) -> Vector2i:
    var reachable: Array[Vector2i] = grid.get_movement_range(healer)
    for pos: Vector2i in reachable:
        var dist: int = grid.get_manhattan_distance(pos, target.grid_position)
        if dist <= 3:  # Typical heal range
            return pos
    return healer.grid_position
```

### 12. Attack Preview UI

```gdscript
extends Control
class_name AttackPreviewUI

@onready var hit_label: Label = $HitChanceLabel
@onready var damage_label: Label = $DamageLabel
@onready var crit_label: Label = $CritLabel
@onready var modifiers_container: VBoxContainer = $ModifiersContainer
@onready var confirm_button: Button = $ConfirmButton
@onready var cancel_button: Button = $CancelButton

signal attack_confirmed()
signal attack_cancelled()

func _ready() -> void:
    confirm_button.pressed.connect(func() -> void: attack_confirmed.emit())
    cancel_button.pressed.connect(func() -> void: attack_cancelled.emit())
    visible = false

func show_preview(attacker: UnitBase, defender: UnitBase, grid: GridManager) -> void:
    var hit_chance: int = HitChanceCalculator.calculate(attacker, defender, 0, grid)
    var crit_chance: int = HitChanceCalculator.calculate_crit(attacker, defender)
    var damage_info: Dictionary = DamageCalculator.calculate(attacker, defender, null, false, grid)

    hit_label.text = "Hit: " + str(hit_chance) + "%"
    damage_label.text = "Damage: " + str(damage_info["min_damage"]) + "-" + str(damage_info["max_damage"])
    crit_label.text = "Crit: " + str(crit_chance) + "%"

    # Show modifiers
    _clear_modifiers()
    _add_modifier("Base Accuracy", str(attacker.stats.accuracy) + "%")

    if defender.is_flanked_by(attacker.grid_position):
        _add_modifier("Flanking", "+15%", Color.GREEN)
    if defender.is_backstabbed_by(attacker.grid_position):
        _add_modifier("Backstab", "+25%", Color.GREEN)

    var a_cell: GridCell = grid.get_cell(attacker.grid_position)
    var d_cell: GridCell = grid.get_cell(defender.grid_position)
    if a_cell != null and d_cell != null:
        if a_cell.elevation > d_cell.elevation:
            _add_modifier("High Ground", "+15%", Color.GREEN)
        elif a_cell.elevation < d_cell.elevation:
            _add_modifier("Low Ground", "-10%", Color.RED)

    var cover_bonus: int = d_cell.get_defence_bonus() if d_cell != null else 0
    if cover_bonus > 0:
        _add_modifier("Cover", "-" + str(cover_bonus) + "%", Color.RED)

    visible = true

func hide_preview() -> void:
    visible = false

func _add_modifier(label_text: String, value_text: String, color: Color = Color.WHITE) -> void:
    var hbox: HBoxContainer = HBoxContainer.new()
    var name_label: Label = Label.new()
    name_label.text = label_text
    var val_label: Label = Label.new()
    val_label.text = value_text
    val_label.modulate = color
    hbox.add_child(name_label)
    hbox.add_child(val_label)
    modifiers_container.add_child(hbox)

func _clear_modifiers() -> void:
    for child: Node in modifiers_container.get_children():
        child.queue_free()
```

---

## Scene Trees

### Main Battle Scene

```
Main (Node2D)
+-- Camera2D
+-- GridManager
|   +-- TileMapLayer (terrain visuals)
|   +-- GridOverlay (Node2D) [movement/attack highlights]
|   +-- PathFinder
|   +-- FogOfWar
+-- Units (Node2D)
|   +-- PlayerUnits (Node2D)
|   +-- EnemyUnits (Node2D)
+-- AIController
+-- UI (CanvasLayer)
|   +-- TacticalHUD
|   |   +-- TurnCounter
|   |   +-- PhaseIndicator
|   |   +-- ObjectiveTracker
|   +-- UnitInfoPanel
|   +-- TileInfoPanel
|   +-- AttackPreviewUI
|   +-- AbilityBar
|   +-- UnitRosterSidebar
|   +-- EndTurnButton
|   +-- PauseMenu
+-- AnimationLayer (Node2D)
    +-- ProjectilePool
    +-- EffectPool
```

### Unit Scene

```
UnitBase (Node2D)
+-- Sprite2D
+-- AnimationPlayer
+-- HealthBar (ProgressBar)
+-- StatusIcons (HBoxContainer)
+-- SelectionHighlight (Sprite2D) [hidden by default]
+-- FacingIndicator (Sprite2D)
```

---

## Signal Flow

```
PLAYER TURN SIGNAL FLOW:

TurnManager.player_turn_started
    -> TacticalHUD updates phase
    -> All player units: start_turn()

Player clicks unit:
    -> TurnManager.select_unit(unit)
        -> TurnManager.unit_selected
            -> GridManager.get_movement_range()
                -> GridOverlay highlights tiles (blue)
            -> AbilityBar shows available actions

Player clicks move target:
    -> TurnManager.confirm_unit_move()
        -> GridManager.move_unit()
            -> UnitBase.moved signal
                -> Camera follows unit
        -> _check_overwatch_triggers()

Player clicks attack target:
    -> AttackPreviewUI.show_preview()
        -> Player confirms
            -> CombatManager.execute_attack()
                -> HitChanceCalculator.calculate()
                -> DamageCalculator.calculate()
                -> UnitBase.take_damage()
                    -> UnitBase.damaged signal
                    -> possible UnitBase.died signal
            -> TurnManager.confirm_unit_action()

Player clicks End Turn:
    -> TurnManager.end_player_turn()
        -> TurnManager._start_enemy_turn()
            -> AIController.execute_enemy_turn()
                -> AI decisions and animations
            -> AIController.ai_turn_complete
                -> TurnManager.end_enemy_turn()
                    -> TurnManager.round_ended
                    -> TurnManager._start_player_turn()
```

---

## Performance Considerations

| System | Concern | Solution |
|--------|---------|---------|
| Pathfinding | Expensive on large grids | Cache results, clear on state change |
| Line of sight | Many rays per unit | Pre-compute visibility map per turn |
| Fog of war | Full grid update | Only update changed areas |
| AI decisions | Many evaluations per unit | Limit search depth, prune early |
| Animations | Many tweens active | Queue sequentially, pool effects |
| Grid overlay | Many tile highlights | Use TileMapLayer, batch updates |
