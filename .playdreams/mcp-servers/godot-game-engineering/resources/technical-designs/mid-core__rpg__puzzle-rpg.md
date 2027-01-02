# Puzzle RPG - Technical Design (Gameplay Systems)

> **Related:** See [mid-core__rpg__puzzle-rpg_metagame.md](mid-core__rpg__puzzle-rpg_metagame.md) for gacha, stage progression, and hero collection systems.

## Overview

Technical specification for implementing puzzle RPG gameplay systems (match-3 combat with hero teams) in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
puzzle_rpg/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── HeroManager.gd
│   │   ├── StageManager.gd
│   │   └── GachaManager.gd
│   ├── core/
│   │   ├── HeroData.gd
│   │   ├── EnemyData.gd
│   │   ├── SkillData.gd
│   │   └── ElementSystem.gd
│   ├── puzzle/
│   │   ├── PuzzleGrid.gd
│   │   ├── Orb.gd
│   │   ├── MatchDetector.gd
│   │   └── CascadeController.gd
│   ├── battle/
│   │   ├── BattleController.gd
│   │   ├── TurnManager.gd
│   │   ├── DamageCalculator.gd
│   │   └── EnemyAI.gd
│   ├── progression/
│   │   ├── StageProgression.gd
│   │   ├── HeroLeveling.gd
│   │   └── EvolutionSystem.gd
│   └── ui/
│       ├── BattleUI.gd
│       ├── TeamSelectUI.gd
│       ├── HeroDetailUI.gd
│       └── GachaUI.gd
├── scenes/
│   ├── battle/
│   │   ├── Battle.tscn
│   │   └── PuzzleBoard.tscn
│   ├── heroes/
│   │   └── HeroPortrait.tscn
│   └── ui/
│       ├── MainMenu.tscn
│       └── GachaScreen.tscn
└── resources/
    ├── heroes/
    ├── enemies/
    ├── skills/
    └── stages/
```

---

## Core Systems

### 1. Hero Data

```gdscript
extends Resource
class_name HeroData

@export var id: String
@export var display_name: String
@export var portrait: Texture2D
@export var battle_sprite: Texture2D

# Base properties
@export var rarity: int = 1  # 1-6 stars
@export var element: ElementType = ElementType.FIRE
@export var hero_type: HeroType = HeroType.BALANCED
@export var team_cost: int = 10

# Base stats
@export var base_hp: int = 1000
@export var base_atk: int = 500
@export var base_rcv: int = 200

# Growth rates (per level)
@export var hp_growth: float = 0.1
@export var atk_growth: float = 0.08
@export var rcv_growth: float = 0.05

# Skills
@export var active_skill: SkillData
@export var leader_skill: LeaderSkillData
@export var awakenings: Array[AwakeningType] = []

# Evolution
@export var evolution_target: String = ""  # ID of evolved form
@export var evolution_materials: Array[String] = []

enum ElementType { FIRE, WATER, WOOD, LIGHT, DARK }
enum HeroType { PHYSICAL, MAGICAL, HEALER, BALANCED, DRAGON, GOD, DEVIL }

func get_stat_at_level(stat_name: String, level: int) -> int:
    var base = get("base_" + stat_name)
    var growth = get(stat_name + "_growth")
    return int(base * (1 + growth * (level - 1)))

func get_max_level() -> int:
    match rarity:
        1, 2: return 30
        3: return 50
        4: return 70
        5: return 99
        6: return 110
        _: return 99
```

### 2. Puzzle Grid System

```gdscript
extends Node2D
class_name PuzzleGrid

signal matches_found(matches: Array[MatchResult])
signal cascade_complete(total_combos: int)
signal orb_moved(from: Vector2i, to: Vector2i)
signal turn_ended(results: TurnResult)

@export var grid_width: int = 6
@export var grid_height: int = 5
@export var cell_size: int = 64
@export var move_time_limit: float = 5.0

var grid: Array = []  # 2D array of Orb references
var orb_scene: PackedScene = preload("res://scenes/puzzle/Orb.tscn")

var is_player_turn: bool = false
var selected_orb: Orb = null
var move_timer: float = 0.0
var swap_path: Array[Vector2i] = []

var combo_count: int = 0
var turn_matches: Array[MatchResult] = []

@onready var match_detector: MatchDetector = $MatchDetector
@onready var cascade_controller: CascadeController = $CascadeController

func _ready() -> void:
    _initialize_grid()
    _spawn_initial_orbs()

func _initialize_grid() -> void:
    grid.clear()
    for y in range(grid_height):
        var row = []
        for x in range(grid_width):
            row.append(null)
        grid.append(row)

func _spawn_initial_orbs() -> void:
    for y in range(grid_height):
        for x in range(grid_width):
            _spawn_orb_at(Vector2i(x, y))

    # Ensure no starting matches
    while match_detector.find_matches(grid).size() > 0:
        _shuffle_grid()

func _spawn_orb_at(pos: Vector2i, orb_type: int = -1) -> Orb:
    var orb = orb_scene.instantiate() as Orb

    if orb_type < 0:
        orb_type = randi() % Orb.OrbType.size()

    orb.orb_type = orb_type
    orb.grid_position = pos
    orb.position = _grid_to_world(pos)

    grid[pos.y][pos.x] = orb
    add_child(orb)

    return orb

func _grid_to_world(grid_pos: Vector2i) -> Vector2:
    return Vector2(grid_pos.x * cell_size + cell_size / 2,
                   grid_pos.y * cell_size + cell_size / 2)

func _world_to_grid(world_pos: Vector2) -> Vector2i:
    return Vector2i(int(world_pos.x / cell_size),
                    int(world_pos.y / cell_size))

func _process(delta: float) -> void:
    if is_player_turn and selected_orb:
        move_timer -= delta
        if move_timer <= 0:
            _end_player_move()

func start_player_turn() -> void:
    is_player_turn = true
    move_timer = move_time_limit
    combo_count = 0
    turn_matches.clear()
    swap_path.clear()

func _input(event: InputEvent) -> void:
    if not is_player_turn:
        return

    if event is InputEventMouseButton:
        if event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
            _on_touch_start(event.position)
        elif not event.pressed:
            _end_player_move()

    elif event is InputEventMouseMotion and selected_orb:
        _on_touch_move(event.position)

func _on_touch_start(pos: Vector2) -> void:
    var grid_pos = _world_to_grid(pos)
    if _is_valid_position(grid_pos):
        selected_orb = grid[grid_pos.y][grid_pos.x]
        swap_path.append(grid_pos)

func _on_touch_move(pos: Vector2) -> void:
    if not selected_orb:
        return

    var grid_pos = _world_to_grid(pos)
    if not _is_valid_position(grid_pos):
        return

    var current_pos = selected_orb.grid_position
    if grid_pos != current_pos and _is_adjacent(current_pos, grid_pos):
        _swap_orbs(current_pos, grid_pos)
        swap_path.append(grid_pos)

func _is_adjacent(pos1: Vector2i, pos2: Vector2i) -> bool:
    var diff = pos2 - pos1
    return abs(diff.x) + abs(diff.y) == 1

func _swap_orbs(from: Vector2i, to: Vector2i) -> void:
    var orb_from = grid[from.y][from.x]
    var orb_to = grid[to.y][to.x]

    # Swap in grid
    grid[from.y][from.x] = orb_to
    grid[to.y][to.x] = orb_from

    # Update orb positions
    orb_from.grid_position = to
    orb_to.grid_position = from

    # Animate
    var tween = create_tween()
    tween.parallel().tween_property(orb_from, "position",
                                     _grid_to_world(to), 0.05)
    tween.parallel().tween_property(orb_to, "position",
                                     _grid_to_world(from), 0.05)

    orb_moved.emit(from, to)

func _end_player_move() -> void:
    is_player_turn = false
    selected_orb = null

    # Start match resolution
    await _resolve_matches()

func _resolve_matches() -> void:
    var has_matches = true

    while has_matches:
        var matches = match_detector.find_matches(grid)

        if matches.is_empty():
            has_matches = false
            continue

        combo_count += 1
        turn_matches.append_array(matches)

        # Apply combo to each match
        for match_result in matches:
            match_result.combo_number = combo_count

        matches_found.emit(matches)

        # Clear matched orbs
        await _clear_matches(matches)

        # Drop remaining orbs
        await cascade_controller.drop_orbs(grid)

        # Fill empty spaces
        await _fill_empty_spaces()

    cascade_complete.emit(combo_count)

    # Create turn result
    var result = TurnResult.new()
    result.matches = turn_matches
    result.total_combos = combo_count
    turn_ended.emit(result)

func _clear_matches(matches: Array) -> void:
    for match_result in matches:
        for pos in match_result.positions:
            var orb = grid[pos.y][pos.x]
            if orb:
                orb.play_clear_animation()
                grid[pos.y][pos.x] = null

    await get_tree().create_timer(0.2).timeout

    # Actually remove orbs
    for match_result in matches:
        for pos in match_result.positions:
            # Orb already nulled, just ensure cleanup
            pass

func _fill_empty_spaces() -> void:
    for x in range(grid_width):
        for y in range(grid_height - 1, -1, -1):
            if grid[y][x] == null:
                _spawn_orb_at(Vector2i(x, y))
                grid[y][x].position.y = -cell_size  # Start above grid

                var tween = create_tween()
                tween.tween_property(grid[y][x], "position",
                                     _grid_to_world(Vector2i(x, y)), 0.15)

    await get_tree().create_timer(0.2).timeout

func _is_valid_position(pos: Vector2i) -> bool:
    return pos.x >= 0 and pos.x < grid_width and \
           pos.y >= 0 and pos.y < grid_height

func _shuffle_grid() -> void:
    var all_orbs: Array[Orb] = []
    for y in range(grid_height):
        for x in range(grid_width):
            all_orbs.append(grid[y][x])

    all_orbs.shuffle()

    var idx = 0
    for y in range(grid_height):
        for x in range(grid_width):
            grid[y][x] = all_orbs[idx]
            all_orbs[idx].grid_position = Vector2i(x, y)
            all_orbs[idx].position = _grid_to_world(Vector2i(x, y))
            idx += 1

func get_orb_at(pos: Vector2i) -> Orb:
    if _is_valid_position(pos):
        return grid[pos.y][pos.x]
    return null
```

### 3. Orb Component

```gdscript
extends Node2D
class_name Orb

signal clicked(orb: Orb)
signal cleared(orb: Orb)

enum OrbType { FIRE, WATER, WOOD, LIGHT, DARK, HEART }

@export var orb_type: OrbType = OrbType.FIRE
var grid_position: Vector2i
var is_enhanced: bool = false
var is_locked: bool = false

@onready var sprite: Sprite2D = $Sprite2D
@onready var glow: Sprite2D = $Glow
@onready var animation_player: AnimationPlayer = $AnimationPlayer

const ORB_COLORS = {
    OrbType.FIRE: Color(1.0, 0.3, 0.2),
    OrbType.WATER: Color(0.2, 0.5, 1.0),
    OrbType.WOOD: Color(0.2, 0.8, 0.3),
    OrbType.LIGHT: Color(1.0, 0.9, 0.3),
    OrbType.DARK: Color(0.6, 0.2, 0.8),
    OrbType.HEART: Color(1.0, 0.5, 0.7)
}

func _ready() -> void:
    _update_visuals()

func _update_visuals() -> void:
    sprite.modulate = ORB_COLORS[orb_type]
    glow.visible = is_enhanced

    if is_locked:
        sprite.modulate = sprite.modulate.darkened(0.3)

func set_type(type: OrbType) -> void:
    orb_type = type
    _update_visuals()

func set_enhanced(enhanced: bool) -> void:
    is_enhanced = enhanced
    _update_visuals()

func set_locked(locked: bool) -> void:
    is_locked = locked
    _update_visuals()

func play_clear_animation() -> void:
    animation_player.play("clear")
    cleared.emit(self)

func play_drop_animation(target_pos: Vector2, duration: float) -> void:
    var tween = create_tween()
    tween.tween_property(self, "position", target_pos, duration)
    tween.set_ease(Tween.EASE_IN)
    tween.set_trans(Tween.TRANS_BOUNCE)

func get_element() -> HeroData.ElementType:
    match orb_type:
        OrbType.FIRE: return HeroData.ElementType.FIRE
        OrbType.WATER: return HeroData.ElementType.WATER
        OrbType.WOOD: return HeroData.ElementType.WOOD
        OrbType.LIGHT: return HeroData.ElementType.LIGHT
        OrbType.DARK: return HeroData.ElementType.DARK
        _: return HeroData.ElementType.FIRE
```

### 4. Match Detector

```gdscript
extends Node
class_name MatchDetector

const MIN_MATCH_LENGTH: int = 3

func find_matches(grid: Array) -> Array[MatchResult]:
    var matches: Array[MatchResult] = []
    var height = grid.size()
    var width = grid[0].size()

    var matched_positions: Dictionary = {}

    # Find horizontal matches
    for y in range(height):
        var x = 0
        while x < width:
            var match_length = _get_horizontal_match_length(grid, x, y)
            if match_length >= MIN_MATCH_LENGTH:
                var match_result = _create_match_result(grid, x, y,
                                                         match_length, true)
                matches.append(match_result)
                for pos in match_result.positions:
                    matched_positions[pos] = true
            x += max(1, match_length)

    # Find vertical matches
    for x in range(width):
        var y = 0
        while y < height:
            var match_length = _get_vertical_match_length(grid, x, y)
            if match_length >= MIN_MATCH_LENGTH:
                var match_result = _create_match_result(grid, x, y,
                                                         match_length, false)
                # Check for overlaps (L-shapes, T-shapes)
                var has_overlap = false
                for pos in match_result.positions:
                    if matched_positions.has(pos):
                        has_overlap = true
                        break

                if not has_overlap:
                    matches.append(match_result)
                else:
                    # Merge with existing matches
                    _merge_matches(matches, match_result)

                for pos in match_result.positions:
                    matched_positions[pos] = true
            y += max(1, match_length)

    return matches

func _get_horizontal_match_length(grid: Array, start_x: int, y: int) -> int:
    var orb = grid[y][start_x]
    if orb == null:
        return 0

    var length = 1
    var x = start_x + 1

    while x < grid[0].size():
        var next_orb = grid[y][x]
        if next_orb == null or next_orb.orb_type != orb.orb_type:
            break
        length += 1
        x += 1

    return length

func _get_vertical_match_length(grid: Array, x: int, start_y: int) -> int:
    var orb = grid[start_y][x]
    if orb == null:
        return 0

    var length = 1
    var y = start_y + 1

    while y < grid.size():
        var next_orb = grid[y][x]
        if next_orb == null or next_orb.orb_type != orb.orb_type:
            break
        length += 1
        y += 1

    return length

func _create_match_result(grid: Array, start_x: int, start_y: int,
                          length: int, horizontal: bool) -> MatchResult:
    var result = MatchResult.new()
    var orb = grid[start_y][start_x]
    result.orb_type = orb.orb_type
    result.match_size = length

    for i in range(length):
        var pos: Vector2i
        if horizontal:
            pos = Vector2i(start_x + i, start_y)
        else:
            pos = Vector2i(start_x, start_y + i)
        result.positions.append(pos)

        var match_orb = grid[pos.y][pos.x]
        if match_orb.is_enhanced:
            result.enhanced_count += 1

    return result

func _merge_matches(matches: Array, new_match: MatchResult) -> void:
    for existing in matches:
        if existing.orb_type == new_match.orb_type:
            for pos in new_match.positions:
                if not existing.positions.has(pos):
                    existing.positions.append(pos)
            existing.match_size = existing.positions.size()
            return

    matches.append(new_match)
```

### 5. Match Result Data

```gdscript
extends RefCounted
class_name MatchResult

var orb_type: Orb.OrbType
var positions: Array[Vector2i] = []
var match_size: int = 0
var combo_number: int = 1
var enhanced_count: int = 0
var is_row_match: bool = false  # Full row clear
var is_cross_match: bool = false  # Cross pattern

func get_base_multiplier() -> float:
    match match_size:
        3: return 1.0
        4: return 1.25
        5: return 1.5
        6: return 2.0
        _: return 2.0 + (match_size - 6) * 0.25

func get_enhanced_multiplier() -> float:
    if enhanced_count == 0:
        return 1.0
    return 1.0 + (enhanced_count * 0.06)  # 6% per enhanced orb
```

### 6. Damage Calculator

```gdscript
extends Node
class_name DamageCalculator

var element_system: ElementSystem

func calculate_turn_damage(team: Array[BattleHero],
                           turn_result: TurnResult,
                           enemies: Array[BattleEnemy]) -> Array[DamageInstance]:
    var damages: Array[DamageInstance] = []
    var combo_multiplier = _get_combo_multiplier(turn_result.total_combos)

    # Group matches by element
    var matches_by_element: Dictionary = {}
    for match_result in turn_result.matches:
        var element = _orb_to_element(match_result.orb_type)
        if not matches_by_element.has(element):
            matches_by_element[element] = []
        matches_by_element[element].append(match_result)

    # Calculate damage for each hero based on matching orbs
    for hero in team:
        var hero_element = hero.data.element

        if not matches_by_element.has(hero_element):
            continue

        var element_matches = matches_by_element[hero_element]
        var total_match_multiplier = 0.0

        for match_result in element_matches:
            var base_mult = match_result.get_base_multiplier()
            var enhanced_mult = match_result.get_enhanced_multiplier()
            total_match_multiplier += base_mult * enhanced_mult

        # Apply hero attack and multipliers
        var base_damage = hero.get_effective_atk()
        var leader_multiplier = _get_leader_multiplier(team, hero, turn_result)

        var final_damage = base_damage * total_match_multiplier * \
                           combo_multiplier * leader_multiplier

        # Create damage instance for each enemy
        for enemy in enemies:
            if enemy.current_hp <= 0:
                continue

            var damage = DamageInstance.new()
            damage.source_hero = hero
            damage.target_enemy = enemy
            damage.element = hero_element
            damage.base_amount = int(final_damage)

            # Apply element effectiveness
            var effectiveness = element_system.get_effectiveness(
                hero_element, enemy.data.element)
            damage.final_amount = int(final_damage * effectiveness)
            damage.effectiveness = effectiveness

            damages.append(damage)

    # Handle heart orb healing
    if matches_by_element.has(-1):  # Heart orbs
        var heal_instance = _calculate_healing(team,
                                                matches_by_element[-1],
                                                combo_multiplier)
        # Add as special damage instance
        damages.append(heal_instance)

    return damages

func _get_combo_multiplier(combos: int) -> float:
    match combos:
        1: return 1.0
        2: return 1.25
        3: return 1.5
        4: return 1.75
        5: return 2.0
        6: return 2.25
        7: return 2.5
        _: return 2.5 + (combos - 7) * 0.25

func _get_leader_multiplier(team: Array, hero: BattleHero,
                            turn_result: TurnResult) -> float:
    var multiplier = 1.0

    var leader = team[0]
    var friend_leader = team[team.size() - 1]

    # Apply leader skill
    if leader.data.leader_skill:
        multiplier *= leader.data.leader_skill.get_multiplier(
            hero, team, turn_result)

    # Apply friend leader skill
    if friend_leader.data.leader_skill:
        multiplier *= friend_leader.data.leader_skill.get_multiplier(
            hero, team, turn_result)

    return multiplier

func _orb_to_element(orb_type: Orb.OrbType) -> int:
    match orb_type:
        Orb.OrbType.FIRE: return HeroData.ElementType.FIRE
        Orb.OrbType.WATER: return HeroData.ElementType.WATER
        Orb.OrbType.WOOD: return HeroData.ElementType.WOOD
        Orb.OrbType.LIGHT: return HeroData.ElementType.LIGHT
        Orb.OrbType.DARK: return HeroData.ElementType.DARK
        Orb.OrbType.HEART: return -1  # Special case for healing
        _: return -1

func _calculate_healing(team: Array, heart_matches: Array,
                        combo_mult: float) -> DamageInstance:
    var total_rcv = 0.0
    for hero in team:
        total_rcv += hero.get_effective_rcv()

    var base_heal = total_rcv
    var match_mult = 0.0

    for match_result in heart_matches:
        match_mult += match_result.get_base_multiplier()

    var heal = DamageInstance.new()
    heal.is_healing = true
    heal.final_amount = int(base_heal * match_mult * combo_mult)

    return heal
```

### 7. Element System

```gdscript
extends Node
class_name ElementSystem

const STRONG_MULTIPLIER = 2.0
const WEAK_MULTIPLIER = 0.5
const NEUTRAL_MULTIPLIER = 1.0

# Element relationships
# Fire > Wood > Water > Fire
# Light <-> Dark (mutual strong)

func get_effectiveness(attacker_element: int,
                       defender_element: int) -> float:
    match attacker_element:
        HeroData.ElementType.FIRE:
            if defender_element == HeroData.ElementType.WOOD:
                return STRONG_MULTIPLIER
            elif defender_element == HeroData.ElementType.WATER:
                return WEAK_MULTIPLIER

        HeroData.ElementType.WATER:
            if defender_element == HeroData.ElementType.FIRE:
                return STRONG_MULTIPLIER
            elif defender_element == HeroData.ElementType.WOOD:
                return WEAK_MULTIPLIER

        HeroData.ElementType.WOOD:
            if defender_element == HeroData.ElementType.WATER:
                return STRONG_MULTIPLIER
            elif defender_element == HeroData.ElementType.FIRE:
                return WEAK_MULTIPLIER

        HeroData.ElementType.LIGHT:
            if defender_element == HeroData.ElementType.DARK:
                return STRONG_MULTIPLIER

        HeroData.ElementType.DARK:
            if defender_element == HeroData.ElementType.LIGHT:
                return STRONG_MULTIPLIER

    return NEUTRAL_MULTIPLIER

func get_element_color(element: int) -> Color:
    match element:
        HeroData.ElementType.FIRE: return Color(1.0, 0.3, 0.2)
        HeroData.ElementType.WATER: return Color(0.2, 0.5, 1.0)
        HeroData.ElementType.WOOD: return Color(0.2, 0.8, 0.3)
        HeroData.ElementType.LIGHT: return Color(1.0, 0.9, 0.3)
        HeroData.ElementType.DARK: return Color(0.6, 0.2, 0.8)
        _: return Color.WHITE

func get_element_name(element: int) -> String:
    match element:
        HeroData.ElementType.FIRE: return "Fire"
        HeroData.ElementType.WATER: return "Water"
        HeroData.ElementType.WOOD: return "Wood"
        HeroData.ElementType.LIGHT: return "Light"
        HeroData.ElementType.DARK: return "Dark"
        _: return "Unknown"
```

### 8. Turn Manager

```gdscript
extends Node
class_name TurnManager

signal player_turn_started()
signal enemy_turn_started()
signal turn_completed()
signal battle_ended(victory: bool)

enum TurnPhase { PLAYER_PUZZLE, PLAYER_SKILL, DAMAGE_RESOLUTION,
                 ENEMY_ACTION, CHECK_RESULT }

var current_phase: TurnPhase = TurnPhase.PLAYER_PUZZLE
var turn_number: int = 0

var player_team: Array[BattleHero] = []
var enemies: Array[BattleEnemy] = []

@onready var puzzle_grid: PuzzleGrid = $"../PuzzleGrid"
@onready var damage_calculator: DamageCalculator = $"../DamageCalculator"

func _ready() -> void:
    puzzle_grid.turn_ended.connect(_on_puzzle_turn_ended)

func start_battle(team: Array[BattleHero], enemy_wave: Array[BattleEnemy]) -> void:
    player_team = team
    enemies = enemy_wave
    turn_number = 0

    _start_player_turn()

func _start_player_turn() -> void:
    turn_number += 1
    current_phase = TurnPhase.PLAYER_PUZZLE

    # Tick skill cooldowns
    for hero in player_team:
        hero.tick_cooldown()

    player_turn_started.emit()
    puzzle_grid.start_player_turn()

func _on_puzzle_turn_ended(turn_result: TurnResult) -> void:
    current_phase = TurnPhase.DAMAGE_RESOLUTION
    await _resolve_damage(turn_result)

    if _check_victory():
        battle_ended.emit(true)
        return

    current_phase = TurnPhase.ENEMY_ACTION
    await _execute_enemy_actions()

    if _check_defeat():
        battle_ended.emit(false)
        return

    turn_completed.emit()
    _start_player_turn()

func _resolve_damage(turn_result: TurnResult) -> void:
    var damages = damage_calculator.calculate_turn_damage(
        player_team, turn_result, enemies)

    for damage in damages:
        if damage.is_healing:
            await _apply_healing(damage)
        else:
            await _apply_damage(damage)

func _apply_damage(damage: DamageInstance) -> void:
    var enemy = damage.target_enemy
    enemy.take_damage(damage.final_amount)

    # Show damage number
    _show_damage_number(enemy.position, damage.final_amount,
                        damage.effectiveness)

    await get_tree().create_timer(0.1).timeout

func _apply_healing(heal: DamageInstance) -> void:
    var total_heal = heal.final_amount
    var heal_per_hero = total_heal / player_team.size()

    for hero in player_team:
        hero.heal(heal_per_hero)

    _show_heal_number(total_heal)
    await get_tree().create_timer(0.2).timeout

func _execute_enemy_actions() -> void:
    enemy_turn_started.emit()

    for enemy in enemies:
        if enemy.current_hp <= 0:
            continue

        enemy.tick_countdown()

        if enemy.is_ready_to_attack():
            var attack_damage = enemy.get_attack_damage()
            var target_hero = player_team.pick_random()

            await _enemy_attack(enemy, target_hero, attack_damage)
            enemy.reset_countdown()

func _enemy_attack(enemy: BattleEnemy, target: BattleHero,
                   damage: int) -> void:
    # Play attack animation
    await get_tree().create_timer(0.3).timeout

    # Apply damage to team (usually hits all)
    var total_team_hp = 0
    for hero in player_team:
        total_team_hp += hero.current_hp

    # Damage is applied to team HP pool
    var remaining_damage = damage
    for hero in player_team:
        var hero_damage = min(hero.current_hp, remaining_damage)
        hero.take_damage(hero_damage)
        remaining_damage -= hero_damage
        if remaining_damage <= 0:
            break

func _check_victory() -> bool:
    for enemy in enemies:
        if enemy.current_hp > 0:
            return false
    return true

func _check_defeat() -> bool:
    var total_hp = 0
    for hero in player_team:
        total_hp += hero.current_hp
    return total_hp <= 0

func _show_damage_number(pos: Vector2, amount: int, effectiveness: float) -> void:
    # Spawn floating damage number
    pass

func _show_heal_number(amount: int) -> void:
    # Spawn floating heal number
    pass

func use_skill(hero_index: int) -> void:
    if current_phase != TurnPhase.PLAYER_PUZZLE:
        return

    var hero = player_team[hero_index]
    if not hero.can_use_skill():
        return

    hero.use_skill(puzzle_grid, enemies, player_team)
```

### 9. Battle Hero

```gdscript
extends Node2D
class_name BattleHero

signal skill_ready()
signal skill_used()
signal hp_changed(current: int, max_val: int)

var data: HeroData
var level: int = 1

var current_hp: int
var max_hp: int
var effective_atk: int
var effective_rcv: int

var skill_cooldown: int = 0
var skill_max_cooldown: int = 8
var awakenings_active: Array[HeroData.AwakeningType] = []

func initialize(hero_data: HeroData, hero_level: int) -> void:
    data = hero_data
    level = hero_level

    max_hp = data.get_stat_at_level("hp", level)
    effective_atk = data.get_stat_at_level("atk", level)
    effective_rcv = data.get_stat_at_level("rcv", level)

    current_hp = max_hp

    if data.active_skill:
        skill_max_cooldown = data.active_skill.base_cooldown
        skill_cooldown = skill_max_cooldown

    awakenings_active = data.awakenings.duplicate()
    _apply_awakening_boosts()

func _apply_awakening_boosts() -> void:
    for awakening in awakenings_active:
        match awakening:
            HeroData.AwakeningType.ENHANCED_ATK:
                effective_atk += 100
            HeroData.AwakeningType.ENHANCED_HP:
                max_hp += 200
                current_hp += 200
            HeroData.AwakeningType.ENHANCED_RCV:
                effective_rcv += 50
            HeroData.AwakeningType.SKILL_BOOST:
                skill_cooldown = max(0, skill_cooldown - 1)

func get_effective_atk() -> int:
    return effective_atk

func get_effective_rcv() -> int:
    return effective_rcv

func take_damage(amount: int) -> void:
    current_hp = max(0, current_hp - amount)
    hp_changed.emit(current_hp, max_hp)

func heal(amount: int) -> void:
    current_hp = min(max_hp, current_hp + amount)
    hp_changed.emit(current_hp, max_hp)

func tick_cooldown() -> void:
    if skill_cooldown > 0:
        skill_cooldown -= 1
        if skill_cooldown == 0:
            skill_ready.emit()

func can_use_skill() -> bool:
    return skill_cooldown <= 0 and data.active_skill != null

func use_skill(grid: PuzzleGrid, enemies: Array, allies: Array) -> void:
    if not can_use_skill():
        return

    data.active_skill.execute(self, grid, enemies, allies)
    skill_cooldown = skill_max_cooldown
    skill_used.emit()

func get_cooldown_display() -> String:
    if skill_cooldown <= 0:
        return "READY"
    return str(skill_cooldown) + "/" + str(skill_max_cooldown)
```

---

## Scene Structure

```
BattleScene
├── Background
├── EnemyContainer
│   ├── EnemySlot1
│   ├── EnemySlot2
│   └── EnemySlot3
├── PuzzleBoard
│   ├── Grid (Node2D)
│   ├── OrbContainer
│   ├── MatchDetector
│   └── CascadeController
├── HeroDisplay
│   ├── HeroPortrait1
│   ├── HeroPortrait2
│   ├── HeroPortrait3
│   ├── HeroPortrait4
│   └── HeroPortrait5
├── BattleController
│   ├── TurnManager
│   └── DamageCalculator
└── UI (CanvasLayer)
    ├── EnemyHPBars
    ├── TeamHPBar
    ├── SkillButtons
    ├── ComboDisplay
    ├── TurnTimer
    └── PauseMenu
```

---

## Data Formats

### Hero Definition

```json
{
    "id": "hero_fire_dragon_01",
    "display_name": "Flame Dragon",
    "rarity": 5,
    "element": "FIRE",
    "hero_type": "DRAGON",
    "team_cost": 25,
    "base_hp": 3500,
    "base_atk": 1800,
    "base_rcv": 250,
    "hp_growth": 0.12,
    "atk_growth": 0.10,
    "rcv_growth": 0.05,
    "active_skill": {
        "id": "skill_fire_blast",
        "name": "Fire Blast",
        "description": "Deal 50x ATK fire damage to all enemies",
        "base_cooldown": 10,
        "min_cooldown": 5
    },
    "leader_skill": {
        "id": "ls_dragon_flame",
        "name": "Dragon's Flame",
        "description": "Dragon type ATK x3, Fire ATK x2",
        "conditions": ["type:DRAGON", "element:FIRE"],
        "multipliers": [3.0, 2.0]
    },
    "awakenings": [
        "SKILL_BOOST",
        "ENHANCED_ATK",
        "ENHANCED_ATK",
        "TWO_PRONG",
        "FIRE_ORB_ENHANCE"
    ],
    "evolution_target": "hero_fire_dragon_02",
    "evolution_materials": ["mat_dragon_gem", "mat_fire_gem", "mat_mythlit"]
}
```

### Skill Definition

```json
{
    "id": "skill_board_change_fire",
    "name": "Pyro Conversion",
    "description": "Convert all orbs to Fire and Heart orbs",
    "skill_type": "BOARD_CHANGE",
    "base_cooldown": 12,
    "min_cooldown": 7,
    "effects": [
        {
            "type": "convert_orbs",
            "from": ["WATER", "WOOD", "LIGHT", "DARK"],
            "to": ["FIRE", "HEART"],
            "distribution": [0.7, 0.3]
        }
    ]
}
```

---

## Testing Checklist

- [ ] Orb matching detects 3+ correctly
- [ ] Cascade combos count accurately
- [ ] Damage formula produces expected values
- [ ] Element effectiveness applies correctly
- [ ] Leader skills multiply properly
- [ ] Skill cooldowns tick correctly
- [ ] Enemy countdown and attacks work
- [ ] Healing from heart orbs calculates
- [ ] Team cost limit enforced
- [ ] Hero leveling stats scale correctly

---

*This document provides implementation patterns for puzzle RPG gameplay systems in Godot 4.6 / 4.7.*
