# Tower Defense Technical Design Document - Gameplay Systems (Godot 4.6 / 4.7)

> **Related:** See [casual__arcade__tower-defense_metagame.md](casual__arcade__tower-defense_metagame.md) for UI, economy management, scoring, and game configuration systems.

## Overview

This document provides a complete technical specification for implementing a tower defense game in Godot 4.6 / 4.7. It covers:

- Path-based enemy navigation
- Tower placement and targeting systems
- Wave spawning and management
- Projectile and effect handling
- Tower upgrade mechanics

---

## Architecture

### Design Principles

1. **Component-Based Towers**: Targeting, shooting, effects are separate components
2. **Data-Driven Waves**: Wave definitions in resource files
3. **Object Pooling**: Reuse projectiles and effects
4. **Signal-Based Events**: Loose coupling between systems
5. **Path2D Navigation**: Clean enemy pathing

### Recommended Directory Structure

```
your_td_project/
+-- config/
|   +-- game_config.tres
|   +-- towers/
|   |   +-- dart_tower.tres
|   |   +-- bomb_tower.tres
|   +-- enemies/
|   |   +-- basic_enemy.tres
|   |   +-- fast_enemy.tres
|   +-- waves/
|       +-- map1_waves.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- WaveManager.gd
|   |   +-- EconomyManager.gd
|   |   +-- PoolManager.gd
|   +-- towers/
|   |   +-- BaseTower.gd
|   |   +-- TowerTargeting.gd
|   |   +-- TowerShooting.gd
|   |   +-- TowerUpgrade.gd
|   +-- enemies/
|   |   +-- BaseEnemy.gd
|   |   +-- EnemyHealth.gd
|   |   +-- EnemyMovement.gd
|   +-- projectiles/
|   |   +-- Projectile.gd
|   |   +-- HomingProjectile.gd
|   |   +-- AreaEffect.gd
|   +-- systems/
|   |   +-- PlacementSystem.gd
|   |   +-- PathManager.gd
|   +-- ui/
|       +-- TowerMenu.gd
|       +-- WaveUI.gd
+-- scenes/
|   +-- Main.tscn
|   +-- towers/
|   +-- enemies/
|   +-- projectiles/
|   +-- maps/
+-- assets/
```

### Autoload Order

```gdscript
PoolManager = "res://scripts/autoload/PoolManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
EconomyManager = "res://scripts/autoload/EconomyManager.gd"
WaveManager = "res://scripts/autoload/WaveManager.gd"
```

---

## Data Structures

### Enums

```gdscript
class_name Enums

enum TowerType {
    DART,
    BOMB,
    ICE,
    SNIPER,
    SUPPORT,
    FARM
}

enum TargetPriority {
    FIRST,      # Closest to exit
    LAST,       # Furthest from exit
    STRONG,     # Highest HP
    WEAK,       # Lowest HP
    CLOSE,      # Closest to tower
    RANDOM
}

enum EnemyType {
    STANDARD,
    FAST,
    TANK,
    SWARM,
    FLYING,
    ARMORED,
    STEALTH,
    BOSS
}

enum DamageType {
    PHYSICAL,
    MAGIC,
    TRUE    # Ignores all resistance
}

enum EffectType {
    SLOW,
    BURN,
    POISON,
    STUN,
    ARMOR_BREAK
}
```

### Tower Configuration Resource

```gdscript
extends Resource
class_name TowerConfig

@export var tower_name: String = "Tower"
@export var tower_type: Enums.TowerType
@export var base_cost: int = 100
@export var sell_value_percent: float = 0.75

# Combat stats
@export var damage: float = 10.0
@export var attack_speed: float = 1.0  # Attacks per second
@export var range: float = 150.0
@export var projectile_speed: float = 400.0

# Targeting
@export var target_priority: Enums.TargetPriority = Enums.TargetPriority.FIRST
@export var can_target_flying: bool = false
@export var can_target_stealth: bool = false
@export var projectile_count: int = 1

# Upgrade paths
@export var upgrade_path_1: Array[TowerUpgradeConfig] = []
@export var upgrade_path_2: Array[TowerUpgradeConfig] = []

# Visuals
@export var sprite: Texture2D
@export var projectile_scene: PackedScene
```

### Tower Upgrade Resource

```gdscript
extends Resource
class_name TowerUpgradeConfig

@export var upgrade_name: String = "Upgrade"
@export var cost: int = 100
@export var description: String = ""

# Stat modifications (additive or multiplicative)
@export var damage_bonus: float = 0.0
@export var damage_multiplier: float = 1.0
@export var range_bonus: float = 0.0
@export var attack_speed_multiplier: float = 1.0

# Special abilities unlocked
@export var special_ability: String = ""
@export var ability_params: Dictionary = {}

# Visual changes
@export var upgraded_sprite: Texture2D
```

### Enemy Configuration Resource

```gdscript
extends Resource
class_name EnemyConfig

@export var enemy_name: String = "Enemy"
@export var enemy_type: Enums.EnemyType
@export var max_health: float = 100.0
@export var move_speed: float = 100.0
@export var gold_value: int = 10
@export var damage_to_base: int = 1

# Resistances
@export var armor: float = 0.0  # Flat reduction
@export var physical_resist: float = 0.0  # Percent
@export var magic_resist: float = 0.0

# Special properties
@export var is_flying: bool = false
@export var is_stealth: bool = false
@export var children_on_death: Array[EnemyConfig] = []
@export var children_count: int = 0

# Visuals
@export var sprite: Texture2D
@export var scale: float = 1.0
```

### Wave Configuration Resource

```gdscript
extends Resource
class_name WaveConfig

@export var waves: Array[WaveData] = []
@export var spawn_interval: float = 0.5  # Between enemies in wave
@export var wave_interval: float = 10.0  # Between waves
```

```gdscript
extends Resource
class_name WaveData

@export var enemy_groups: Array[EnemyGroup] = []
@export var delay_before: float = 0.0
@export var gold_bonus: int = 50
```

```gdscript
extends Resource
class_name EnemyGroup

@export var enemy_config: EnemyConfig
@export var count: int = 10
@export var spawn_delay: float = 0.5
@export var path_index: int = 0  # For multi-path maps
```

---

## Core Systems

### 1. Tower Base Class

```gdscript
extends Node2D
class_name BaseTower

signal enemy_killed(enemy: BaseEnemy, gold: int)
signal sold
signal upgraded(path: int, tier: int)

@export var config: TowerConfig

var current_target: BaseEnemy = null
var attack_timer: float = 0.0
var upgrade_levels: Array[int] = [0, 0]  # Path 1, Path 2

# Calculated stats (after upgrades)
var effective_damage: float
var effective_range: float
var effective_attack_speed: float

@onready var targeting: TowerTargeting = $Targeting
@onready var shooting: TowerShooting = $Shooting
@onready var range_indicator: Node2D = $RangeIndicator
@onready var sprite: Sprite2D = $Sprite2D

func _ready() -> void:
    _calculate_effective_stats()
    targeting.initialize(self)
    shooting.initialize(self)
    range_indicator.scale = Vector2.ONE * (effective_range / 50.0)

func _process(delta: float) -> void:
    attack_timer += delta

    # Acquire target
    if current_target == null or not is_instance_valid(current_target):
        current_target = targeting.find_target()

    if current_target == null:
        return

    # Check if target still in range
    if global_position.distance_to(current_target.global_position) > effective_range:
        current_target = null
        return

    # Attack if ready
    if attack_timer >= (1.0 / effective_attack_speed):
        attack_timer = 0.0
        shooting.fire_at(current_target)

func _calculate_effective_stats() -> void:
    effective_damage = config.damage
    effective_range = config.range
    effective_attack_speed = config.attack_speed

    # Apply path 1 upgrades
    for i in range(upgrade_levels[0]):
        var upgrade = config.upgrade_path_1[i]
        effective_damage = (effective_damage + upgrade.damage_bonus) * upgrade.damage_multiplier
        effective_range += upgrade.range_bonus
        effective_attack_speed *= upgrade.attack_speed_multiplier

    # Apply path 2 upgrades
    for i in range(upgrade_levels[1]):
        var upgrade = config.upgrade_path_2[i]
        effective_damage = (effective_damage + upgrade.damage_bonus) * upgrade.damage_multiplier
        effective_range += upgrade.range_bonus
        effective_attack_speed *= upgrade.attack_speed_multiplier

func can_upgrade(path: int) -> bool:
    var tier = upgrade_levels[path]
    var upgrades = config.upgrade_path_1 if path == 0 else config.upgrade_path_2

    if tier >= upgrades.size():
        return false

    var cost = upgrades[tier].cost
    return EconomyManager.can_afford(cost)

func upgrade(path: int) -> bool:
    if not can_upgrade(path):
        return false

    var tier = upgrade_levels[path]
    var upgrades = config.upgrade_path_1 if path == 0 else config.upgrade_path_2
    var upgrade_config = upgrades[tier]

    EconomyManager.spend(upgrade_config.cost)
    upgrade_levels[path] += 1

    _calculate_effective_stats()
    _apply_upgrade_visuals(upgrade_config)

    upgraded.emit(path, upgrade_levels[path])
    return true

func _apply_upgrade_visuals(upgrade_config: TowerUpgradeConfig) -> void:
    if upgrade_config.upgraded_sprite:
        sprite.texture = upgrade_config.upgraded_sprite

func get_sell_value() -> int:
    var total_invested = config.base_cost

    for i in range(upgrade_levels[0]):
        total_invested += config.upgrade_path_1[i].cost
    for i in range(upgrade_levels[1]):
        total_invested += config.upgrade_path_2[i].cost

    return int(total_invested * config.sell_value_percent)

func sell() -> void:
    EconomyManager.add_gold(get_sell_value())
    sold.emit()
    queue_free()

func show_range(visible: bool) -> void:
    range_indicator.visible = visible
```

### 2. Tower Targeting Component

```gdscript
extends Node
class_name TowerTargeting

var tower: BaseTower
var enemies_in_range: Array[BaseEnemy] = []

@onready var detection_area: Area2D = $DetectionArea

func initialize(parent_tower: BaseTower) -> void:
    tower = parent_tower
    _update_detection_range()

    detection_area.body_entered.connect(_on_enemy_entered)
    detection_area.body_exited.connect(_on_enemy_exited)

func _update_detection_range() -> void:
    var collision = detection_area.get_node("CollisionShape2D")
    collision.shape.radius = tower.effective_range

func _on_enemy_entered(body: Node2D) -> void:
    if body is BaseEnemy:
        if _can_target(body):
            enemies_in_range.append(body)
            body.died.connect(_on_enemy_died.bind(body))

func _on_enemy_exited(body: Node2D) -> void:
    if body is BaseEnemy:
        enemies_in_range.erase(body)

func _on_enemy_died(enemy: BaseEnemy) -> void:
    enemies_in_range.erase(enemy)

func _can_target(enemy: BaseEnemy) -> bool:
    if enemy.config.is_flying and not tower.config.can_target_flying:
        return false
    if enemy.config.is_stealth and enemy.is_stealthed and not tower.config.can_target_stealth:
        return false
    return true

func find_target() -> BaseEnemy:
    if enemies_in_range.is_empty():
        return null

    # Filter valid targets
    var valid_targets = enemies_in_range.filter(func(e): return is_instance_valid(e) and _can_target(e))

    if valid_targets.is_empty():
        return null

    match tower.config.target_priority:
        Enums.TargetPriority.FIRST:
            return _get_first_target(valid_targets)
        Enums.TargetPriority.LAST:
            return _get_last_target(valid_targets)
        Enums.TargetPriority.STRONG:
            return _get_strongest_target(valid_targets)
        Enums.TargetPriority.WEAK:
            return _get_weakest_target(valid_targets)
        Enums.TargetPriority.CLOSE:
            return _get_closest_target(valid_targets)
        Enums.TargetPriority.RANDOM:
            return valid_targets.pick_random()

    return valid_targets[0]

func _get_first_target(targets: Array) -> BaseEnemy:
    var best: BaseEnemy = null
    var best_progress: float = 0.0

    for enemy in targets:
        if enemy.path_progress > best_progress:
            best_progress = enemy.path_progress
            best = enemy

    return best

func _get_last_target(targets: Array) -> BaseEnemy:
    var best: BaseEnemy = null
    var best_progress: float = 1.0

    for enemy in targets:
        if enemy.path_progress < best_progress:
            best_progress = enemy.path_progress
            best = enemy

    return best

func _get_strongest_target(targets: Array) -> BaseEnemy:
    var best: BaseEnemy = null
    var best_hp: float = 0.0

    for enemy in targets:
        if enemy.current_health > best_hp:
            best_hp = enemy.current_health
            best = enemy

    return best

func _get_weakest_target(targets: Array) -> BaseEnemy:
    var best: BaseEnemy = null
    var best_hp: float = INF

    for enemy in targets:
        if enemy.current_health < best_hp:
            best_hp = enemy.current_health
            best = enemy

    return best

func _get_closest_target(targets: Array) -> BaseEnemy:
    var best: BaseEnemy = null
    var best_dist: float = INF

    for enemy in targets:
        var dist = tower.global_position.distance_to(enemy.global_position)
        if dist < best_dist:
            best_dist = dist
            best = enemy

    return best
```

### 3. Tower Shooting Component

```gdscript
extends Node
class_name TowerShooting

var tower: BaseTower

func initialize(parent_tower: BaseTower) -> void:
    tower = parent_tower

func fire_at(target: BaseEnemy) -> void:
    for i in range(tower.config.projectile_count):
        _spawn_projectile(target, i)

func _spawn_projectile(target: BaseEnemy, index: int) -> void:
    var projectile: Projectile

    if tower.config.projectile_scene:
        projectile = tower.config.projectile_scene.instantiate()
    else:
        projectile = PoolManager.get_instance("default_projectile")

    projectile.global_position = tower.global_position
    projectile.initialize(
        target,
        tower.effective_damage,
        tower.config.projectile_speed
    )

    projectile.hit_enemy.connect(_on_projectile_hit)

    get_tree().current_scene.add_child(projectile)

func _on_projectile_hit(enemy: BaseEnemy, damage: float) -> void:
    if enemy.take_damage(damage):
        tower.enemy_killed.emit(enemy, enemy.config.gold_value)
```

### 4. Base Enemy Class

```gdscript
extends CharacterBody2D
class_name BaseEnemy

signal died(enemy: BaseEnemy)
signal reached_exit(damage: int)
signal health_changed(current: float, max_health: float)

@export var config: EnemyConfig

var current_health: float
var path_follow: PathFollow2D
var path_progress: float = 0.0
var is_stealthed: bool = false
var active_effects: Dictionary = {}  # EffectType -> EffectData

var speed_modifier: float = 1.0
var damage_modifier: float = 1.0

@onready var sprite: Sprite2D = $Sprite2D
@onready var health_bar: ProgressBar = $HealthBar
@onready var animation_player: AnimationPlayer = $AnimationPlayer

func _ready() -> void:
    current_health = config.max_health
    add_to_group("enemies")

    if config.sprite:
        sprite.texture = config.sprite
    sprite.scale = Vector2.ONE * config.scale

    if config.is_stealth:
        is_stealthed = true
        modulate.a = 0.3

func initialize(path: PathFollow2D) -> void:
    path_follow = path
    path_follow.progress = 0

func _physics_process(delta: float) -> void:
    _process_effects(delta)

    # Move along path
    var effective_speed = config.move_speed * speed_modifier
    path_follow.progress += effective_speed * delta
    path_progress = path_follow.progress_ratio

    global_position = path_follow.global_position

    # Check if reached end
    if path_follow.progress_ratio >= 1.0:
        _reach_exit()

func _process_effects(delta: float) -> void:
    var effects_to_remove: Array[Enums.EffectType] = []

    for effect_type in active_effects:
        var effect = active_effects[effect_type]
        effect.duration -= delta

        match effect_type:
            Enums.EffectType.SLOW:
                speed_modifier = effect.value
            Enums.EffectType.BURN:
                take_damage(effect.damage_per_second * delta, Enums.DamageType.MAGIC)
            Enums.EffectType.POISON:
                take_damage(effect.damage_per_second * delta, Enums.DamageType.TRUE)

        if effect.duration <= 0:
            effects_to_remove.append(effect_type)

    for effect_type in effects_to_remove:
        _remove_effect(effect_type)

func apply_effect(effect_type: Enums.EffectType, data: Dictionary) -> void:
    active_effects[effect_type] = data
    _update_effect_visuals()

func _remove_effect(effect_type: Enums.EffectType) -> void:
    active_effects.erase(effect_type)

    match effect_type:
        Enums.EffectType.SLOW:
            speed_modifier = 1.0

    _update_effect_visuals()

func _update_effect_visuals() -> void:
    # Visual feedback for active effects
    if active_effects.has(Enums.EffectType.SLOW):
        modulate = Color(0.5, 0.5, 1.0)
    elif active_effects.has(Enums.EffectType.BURN):
        modulate = Color(1.0, 0.5, 0.3)
    else:
        modulate = Color.WHITE

    if config.is_stealth and is_stealthed:
        modulate.a = 0.3

func take_damage(amount: float, damage_type: Enums.DamageType = Enums.DamageType.PHYSICAL) -> bool:
    var final_damage = _calculate_damage(amount, damage_type)
    current_health -= final_damage

    health_bar.value = current_health / config.max_health
    health_changed.emit(current_health, config.max_health)

    _flash_damage()

    if current_health <= 0:
        _die()
        return true

    return false

func _calculate_damage(base_damage: float, damage_type: Enums.DamageType) -> float:
    var damage = base_damage

    match damage_type:
        Enums.DamageType.PHYSICAL:
            damage -= config.armor
            damage *= (1.0 - config.physical_resist)
        Enums.DamageType.MAGIC:
            damage *= (1.0 - config.magic_resist)
        Enums.DamageType.TRUE:
            pass  # No reduction

    return max(1.0, damage)  # Minimum 1 damage

func _flash_damage() -> void:
    var original_modulate = modulate
    modulate = Color.RED
    await get_tree().create_timer(0.1).timeout
    modulate = original_modulate

func _die() -> void:
    EconomyManager.add_gold(config.gold_value)
    died.emit(self)

    # Spawn children if any
    if config.children_count > 0 and config.children_on_death.size() > 0:
        _spawn_children()

    animation_player.play("death")
    await animation_player.animation_finished
    queue_free()

func _spawn_children() -> void:
    for i in range(config.children_count):
        for child_config in config.children_on_death:
            WaveManager.spawn_enemy_at(child_config, path_follow.progress)

func _reach_exit() -> void:
    reached_exit.emit(config.damage_to_base)
    queue_free()

func reveal_stealth() -> void:
    if config.is_stealth:
        is_stealthed = false
        modulate.a = 1.0
```

### 5. Wave Manager

```gdscript
extends Node

signal wave_started(wave_number: int)
signal wave_completed(wave_number: int)
signal all_waves_completed
signal enemies_remaining_changed(count: int)

var wave_config: WaveConfig
var current_wave: int = 0
var enemies_alive: int = 0
var is_spawning: bool = false
var paths: Array[Path2D] = []

func setup(config: WaveConfig, map_paths: Array[Path2D]) -> void:
    wave_config = config
    paths = map_paths
    current_wave = 0
    enemies_alive = 0

func start_next_wave() -> void:
    if current_wave >= wave_config.waves.size():
        all_waves_completed.emit()
        return

    var wave_data = wave_config.waves[current_wave]

    if wave_data.delay_before > 0:
        await get_tree().create_timer(wave_data.delay_before).timeout

    wave_started.emit(current_wave + 1)
    is_spawning = true

    for group in wave_data.enemy_groups:
        _spawn_enemy_group(group)

    EconomyManager.add_gold(wave_data.gold_bonus)
    current_wave += 1

func _spawn_enemy_group(group: EnemyGroup) -> void:
    for i in range(group.count):
        spawn_enemy(group.enemy_config, group.path_index)

        if i < group.count - 1:
            await get_tree().create_timer(group.spawn_delay).timeout

func spawn_enemy(config: EnemyConfig, path_index: int = 0) -> BaseEnemy:
    var enemy_scene = load("res://scenes/enemies/BaseEnemy.tscn")
    var enemy: BaseEnemy = enemy_scene.instantiate()
    enemy.config = config

    # Create path follow
    var path = paths[min(path_index, paths.size() - 1)]
    var path_follow = PathFollow2D.new()
    path_follow.rotates = false
    path.add_child(path_follow)

    enemy.initialize(path_follow)

    enemy.died.connect(_on_enemy_died)
    enemy.reached_exit.connect(_on_enemy_reached_exit)

    path_follow.add_child(enemy)
    enemies_alive += 1
    enemies_remaining_changed.emit(enemies_alive)

    return enemy

func spawn_enemy_at(config: EnemyConfig, progress: float, path_index: int = 0) -> void:
    var enemy = spawn_enemy(config, path_index)
    enemy.path_follow.progress = progress

func _on_enemy_died(enemy: BaseEnemy) -> void:
    enemies_alive -= 1
    enemies_remaining_changed.emit(enemies_alive)
    _check_wave_complete()

func _on_enemy_reached_exit(damage: int) -> void:
    GameManager.take_damage(damage)
    enemies_alive -= 1
    enemies_remaining_changed.emit(enemies_alive)
    _check_wave_complete()

func _check_wave_complete() -> void:
    if enemies_alive <= 0 and not is_spawning:
        wave_completed.emit(current_wave)

func get_wave_preview(wave_index: int) -> Array[Dictionary]:
    if wave_index >= wave_config.waves.size():
        return []

    var preview: Array[Dictionary] = []
    var wave_data = wave_config.waves[wave_index]

    for group in wave_data.enemy_groups:
        preview.append({
            "enemy": group.enemy_config,
            "count": group.count
        })

    return preview

func get_total_waves() -> int:
    return wave_config.waves.size()

func is_final_wave() -> bool:
    return current_wave >= wave_config.waves.size() - 1
```

### 6. Placement System

```gdscript
extends Node2D
class_name PlacementSystem

signal tower_placed(tower: BaseTower, position: Vector2)
signal placement_cancelled

@export var valid_placement_color: Color = Color(0, 1, 0, 0.5)
@export var invalid_placement_color: Color = Color(1, 0, 0, 0.5)

var is_placing: bool = false
var current_tower_config: TowerConfig
var ghost_tower: Sprite2D
var placement_valid: bool = false

@onready var tilemap: TileMap = get_node("/root/Main/TileMap")  # Adjust path

func start_placement(tower_config: TowerConfig) -> void:
    if not EconomyManager.can_afford(tower_config.base_cost):
        return

    current_tower_config = tower_config
    is_placing = true

    # Create ghost
    ghost_tower = Sprite2D.new()
    ghost_tower.texture = tower_config.sprite
    ghost_tower.modulate = valid_placement_color
    add_child(ghost_tower)

func _process(_delta: float) -> void:
    if not is_placing:
        return

    var mouse_pos = get_global_mouse_position()
    var snapped_pos = _snap_to_grid(mouse_pos)

    ghost_tower.global_position = snapped_pos
    placement_valid = _is_valid_placement(snapped_pos)

    ghost_tower.modulate = valid_placement_color if placement_valid else invalid_placement_color

func _unhandled_input(event: InputEvent) -> void:
    if not is_placing:
        return

    if event.is_action_pressed("place_tower"):
        if placement_valid:
            _place_tower()
        get_viewport().set_input_as_handled()

    elif event.is_action_pressed("cancel_placement"):
        _cancel_placement()
        get_viewport().set_input_as_handled()

func _snap_to_grid(position: Vector2) -> Vector2:
    var cell_size = tilemap.tile_set.tile_size
    var snapped = Vector2(
        floor(position.x / cell_size.x) * cell_size.x + cell_size.x / 2,
        floor(position.y / cell_size.y) * cell_size.y + cell_size.y / 2
    )
    return snapped

func _is_valid_placement(position: Vector2) -> bool:
    # Check tilemap for buildable tile
    var cell = tilemap.local_to_map(position)
    var tile_data = tilemap.get_cell_tile_data(0, cell)

    if tile_data == null:
        return false

    if not tile_data.get_custom_data("buildable"):
        return false

    # Check for overlapping towers
    var space_state = get_world_2d().direct_space_state
    var query = PhysicsPointQueryParameters2D.new()
    query.position = position
    query.collision_mask = 2  # Tower layer

    var results = space_state.intersect_point(query)
    if results.size() > 0:
        return false

    return true

func _place_tower() -> void:
    var position = ghost_tower.global_position

    EconomyManager.spend(current_tower_config.base_cost)

    var tower_scene = load("res://scenes/towers/BaseTower.tscn")
    var tower: BaseTower = tower_scene.instantiate()
    tower.config = current_tower_config
    tower.global_position = position

    get_tree().current_scene.get_node("Towers").add_child(tower)

    tower_placed.emit(tower, position)
    _end_placement()

func _cancel_placement() -> void:
    placement_cancelled.emit()
    _end_placement()

func _end_placement() -> void:
    is_placing = false
    current_tower_config = null

    if ghost_tower:
        ghost_tower.queue_free()
        ghost_tower = null
```

### 7. Projectile System

```gdscript
extends Area2D
class_name Projectile

signal hit_enemy(enemy: BaseEnemy, damage: float)

var target: BaseEnemy
var damage: float
var speed: float
var damage_type: Enums.DamageType = Enums.DamageType.PHYSICAL

# For area damage
var splash_radius: float = 0.0
var splash_damage_falloff: float = 0.5

func initialize(enemy_target: BaseEnemy, dmg: float, spd: float) -> void:
    target = enemy_target
    damage = dmg
    speed = spd

func _physics_process(delta: float) -> void:
    if target == null or not is_instance_valid(target):
        queue_free()
        return

    var direction = (target.global_position - global_position).normalized()
    global_position += direction * speed * delta
    rotation = direction.angle()

    # Check if reached target
    if global_position.distance_to(target.global_position) < 10:
        _on_hit()

func _on_hit() -> void:
    if splash_radius > 0:
        _apply_splash_damage()
    else:
        hit_enemy.emit(target, damage)

    _play_hit_effect()
    queue_free()

func _apply_splash_damage() -> void:
    var enemies = get_tree().get_nodes_in_group("enemies")

    for enemy in enemies:
        var distance = global_position.distance_to(enemy.global_position)

        if distance <= splash_radius:
            var damage_mult = 1.0 - (distance / splash_radius) * splash_damage_falloff
            var final_damage = damage * damage_mult
            hit_enemy.emit(enemy, final_damage)

func _play_hit_effect() -> void:
    var effect = PoolManager.get_instance("hit_effect")
    effect.global_position = global_position
    effect.play()
```

---

## Map Setup

### Path2D Configuration

```gdscript
# In map scene, paths are set up as:
# - Path2D with Curve2D defining the route
# - Multiple paths for multi-lane maps

# Example path setup in editor:
# Main (Node2D)
#   +-- Paths (Node2D)
#   |   +-- Path1 (Path2D) <- Draw curve in editor
#   |   +-- Path2 (Path2D)
#   +-- TileMap
#   +-- Towers (Node2D)
```

### TileMap Custom Data

Set up tilemap with custom data layer:
1. Create custom data layer called "buildable"
2. Set type to bool
3. Mark buildable tiles as true

---

## Signal Flow

```
GameManager
  +-- lives_changed
  +-- game_over
  +-- victory

WaveManager
  +-- wave_started
  +-- wave_completed
  +-- all_waves_completed
  +-- enemies_remaining_changed

EconomyManager
  +-- gold_changed
  +-- insufficient_funds

BaseTower
  +-- enemy_killed
  +-- upgraded
  +-- sold

BaseEnemy
  +-- died
  +-- reached_exit
  +-- health_changed

PlacementSystem
  +-- tower_placed
  +-- placement_cancelled
```

---

## Testing Checklist

### Towers
- [ ] All tower types place correctly
- [ ] Targeting priorities work as expected
- [ ] Upgrades apply stat changes
- [ ] Sell returns correct gold
- [ ] Range indicators display correctly

### Enemies
- [ ] Enemies follow paths correctly
- [ ] Damage calculations account for armor/resist
- [ ] Status effects apply and expire
- [ ] Children spawn on death
- [ ] Flying enemies ignore ground towers

### Waves
- [ ] Waves spawn correctly
- [ ] Wave bonuses apply
- [ ] Wave completion detected
- [ ] Preview shows accurate info

### Economy
- [ ] Gold adds/spends correctly
- [ ] Can't place without funds
- [ ] Interest calculates (if enabled)

---

## Common Pitfalls

1. **Path Progress**: Track progress_ratio for targeting, not position
2. **Enemy Cleanup**: Ensure PathFollow2D is freed with enemy
3. **Targeting Validation**: Always check is_instance_valid()
4. **Splash Damage**: Don't double-count primary target
5. **Upgrade Stacking**: Carefully order additive vs multiplicative

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |
| 1.1 | Split | Separated metagame systems to dedicated document |

---

*This document provides patterns for building tower defense games in Godot 4.6 / 4.7. Adapt to your specific project needs.*
