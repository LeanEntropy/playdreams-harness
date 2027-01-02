# Shoot 'em Up Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document provides a complete technical specification for implementing a shoot 'em up (shmup) in Godot 4.6 / 4.7: vertical or horizontal scrollers, arcade and bullet-hell styles. Beat 'em ups are a separate genre with their own document (`mid-core/action/beat-em-up`).

**Shoot 'em Up Features**:
- Autoscrolling parallax background (vertical or horizontal)
- Player ship with a tiny hurtbox, graze detection and multiple weapon types
- Pooled bullet pattern spawner (aimed, spread, spiral, ring, random)
- Wave and formation scripting with Path2D movement
- Weapon power levels, power-ups and bombs
- Multi-phase boss battles
- Scoring with chains, graze bonus and extends

**Related MCP resources**: `recipes/bullet-tracer-effects.json` (bullet trails); `search_recipes "bullet pattern"` for any further spawner recipes this server carries.

---

## Architecture

### Design Principles

1. **Object Pooling**: Reuse bullets, enemies and effects. Hundreds of live bullets is normal; never instantiate during play
2. **Wave System**: Data-driven enemy spawning and formations on a stage timeline
3. **State Machines**: For enemies and bosses (phases = state sets)
4. **Tiny Player Hurtbox**: The visible ship is large, the lethal hitbox is a few pixels
5. **Deterministic Patterns**: Patterns are pure functions of time and seed so they stay fair and testable

### Recommended Directory Structure

```
your_shmup_project/
+-- config/
|   +-- game_config.tres
|   +-- player_config.tres
|   +-- stage_waves.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- PoolManager.gd
|   |   +-- WaveManager.gd
|   |   +-- ScoreManager.gd
|   +-- player/
|   |   +-- PlayerShip.gd
|   |   +-- PlayerWeapon.gd
|   |   +-- GrazeDetector.gd
|   +-- enemies/
|   |   +-- BaseEnemy.gd
|   |   +-- Boss.gd
|   |   +-- BossStateMachine.gd
|   +-- projectiles/
|   |   +-- Bullet.gd
|   |   +-- EnemyBullet.gd
|   |   +-- BulletPatternEmitter.gd
|   +-- objects/
|   |   +-- PowerUp.gd
|   +-- systems/
|       +-- ScrollingBackground.gd
|       +-- ScreenBounds.gd
+-- scenes/
|   +-- Main.tscn
|   +-- Player.tscn
|   +-- enemies/
|   +-- projectiles/
|   +-- effects/
+-- assets/
    +-- sprites/
    +-- audio/
```

### Autoload Order

```gdscript
PoolManager = "res://scripts/autoload/PoolManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
WaveManager = "res://scripts/autoload/WaveManager.gd"
ScoreManager = "res://scripts/autoload/ScoreManager.gd"
```

---

## Data Structures

### Enums

```gdscript
class_name Enums

# Shmup Enums
enum WeaponType {
    STRAIGHT,
    SPREAD,
    LASER,
    HOMING,
    CHARGE
}

enum PowerUpType {
    WEAPON_UPGRADE,
    WEAPON_CHANGE,
    SPEED_UP,
    SHIELD,
    BOMB,
    EXTRA_LIFE,
    SCORE
}

enum BulletPattern {
    STRAIGHT,
    AIMED,
    SPREAD,
    SPIRAL,
    CIRCLE,
    RANDOM
}

enum EnemyBehavior {
    ENTER,
    FORMATION,
    ATTACK,
    RETREAT,
    DEAD
}
```

### Wave Data Structure

```gdscript
# Enemy wave definition
{
    "wave_id": int,
    "delay_before": float,  # Seconds before wave starts
    "enemies": [
        {
            "type": String,  # Enemy scene name
            "count": int,
            "spawn_position": Vector2,  # Or "random", "left", "right", "top"
            "spawn_delay": float,  # Between each enemy
            "path": String,  # Path2D name for movement
            "behavior": Enums.EnemyBehavior,
            "formation": String  # Optional formation id (line, vee, column)
        }
    ],
    "condition": String  # "time", "all_dead", "boss_phase"
}
```

---

## Core Systems

### 1. Object Pooling (PoolManager.gd)

```gdscript
extends Node
class_name PoolManagerClass

var pools: Dictionary = {}

func _ready() -> void:
    # Pre-create pools for common objects
    create_pool("player_bullet", preload("res://scenes/projectiles/PlayerBullet.tscn"), 50)
    create_pool("enemy_bullet", preload("res://scenes/projectiles/EnemyBullet.tscn"), 200)
    create_pool("explosion", preload("res://scenes/effects/Explosion.tscn"), 30)

func create_pool(pool_name: String, scene: PackedScene, initial_size: int) -> void:
    pools[pool_name] = {
        "scene": scene,
        "available": [],
        "active": []
    }

    for i in range(initial_size):
        var instance = scene.instantiate()
        instance.set_process(false)
        instance.visible = false
        pools[pool_name]["available"].append(instance)
        add_child(instance)

func get_instance(pool_name: String) -> Node:
    if not pools.has(pool_name):
        push_error("Pool not found: " + pool_name)
        return null

    var pool = pools[pool_name]
    var instance: Node

    if pool["available"].size() > 0:
        instance = pool["available"].pop_back()
    else:
        # Expand pool
        instance = pool["scene"].instantiate()
        add_child(instance)

    instance.set_process(true)
    instance.visible = true
    pool["active"].append(instance)

    if instance.has_method("on_spawn"):
        instance.on_spawn()

    return instance

func return_instance(pool_name: String, instance: Node) -> void:
    if not pools.has(pool_name):
        return

    var pool = pools[pool_name]

    if instance.has_method("on_despawn"):
        instance.on_despawn()

    instance.set_process(false)
    instance.visible = false

    pool["active"].erase(instance)
    pool["available"].append(instance)

func return_all(pool_name: String) -> void:
    if not pools.has(pool_name):
        return

    var pool = pools[pool_name]
    for instance in pool["active"].duplicate():
        return_instance(pool_name, instance)
```

### 2. Screen Bounds Manager

```gdscript
extends Node2D
class_name ScreenBounds

@export var margin: float = 50.0
@export var destroy_margin: float = 100.0

var bounds: Rect2

func _ready() -> void:
    _update_bounds()
    get_viewport().size_changed.connect(_update_bounds)

func _update_bounds() -> void:
    var viewport_size = get_viewport_rect().size
    bounds = Rect2(-destroy_margin, -destroy_margin,
                   viewport_size.x + destroy_margin * 2,
                   viewport_size.y + destroy_margin * 2)

func is_on_screen(position: Vector2) -> bool:
    return bounds.has_point(position)

func clamp_to_screen(position: Vector2, node_size: Vector2 = Vector2.ZERO) -> Vector2:
    var half_size = node_size / 2
    var viewport_size = get_viewport_rect().size

    return Vector2(
        clamp(position.x, margin + half_size.x, viewport_size.x - margin - half_size.x),
        clamp(position.y, margin + half_size.y, viewport_size.y - margin - half_size.y)
    )

func is_outside_destroy_zone(position: Vector2) -> bool:
    return not bounds.has_point(position)
```

### 3. Wave Manager

```gdscript
extends Node
class_name WaveManagerClass

signal wave_started(wave_number: int)
signal wave_completed(wave_number: int)
signal all_waves_completed
signal boss_spawned(boss: Node)

@export var wave_data: Resource  # WaveData resource

var current_wave: int = 0
var active_enemies: Array[Node] = []
var is_boss_wave: bool = false

func start_stage(stage_id: String) -> void:
    current_wave = 0
    active_enemies.clear()
    _spawn_next_wave()

func _spawn_next_wave() -> void:
    if current_wave >= wave_data.waves.size():
        all_waves_completed.emit()
        return

    var wave = wave_data.waves[current_wave]
    wave_started.emit(current_wave)

    if wave.delay_before > 0:
        await get_tree().create_timer(wave.delay_before).timeout

    for enemy_data in wave.enemies:
        _spawn_enemy_group(enemy_data)

    current_wave += 1

func _spawn_enemy_group(data: Dictionary) -> void:
    for i in range(data.count):
        var enemy = _create_enemy(data.type)
        enemy.global_position = _get_spawn_position(data.spawn_position, i)

        if data.has("path"):
            enemy.follow_path = get_node(data.path)

        active_enemies.append(enemy)
        enemy.died.connect(_on_enemy_died.bind(enemy))

        add_child(enemy)

        if data.spawn_delay > 0 and i < data.count - 1:
            await get_tree().create_timer(data.spawn_delay).timeout

func _create_enemy(type: String) -> Node:
    var scene = load("res://scenes/enemies/" + type + ".tscn")
    return scene.instantiate()

func _get_spawn_position(position_type, index: int) -> Vector2:
    var viewport = get_viewport_rect().size

    match position_type:
        "left":
            return Vector2(-50, viewport.y * 0.3 + index * 50)
        "right":
            return Vector2(viewport.x + 50, viewport.y * 0.3 + index * 50)
        "top":
            return Vector2(viewport.x * 0.2 + index * 80, -50)
        "random":
            return Vector2(randf_range(100, viewport.x - 100), -50)
        _:
            if position_type is Vector2:
                return position_type
            return Vector2(viewport.x / 2, -50)

func _on_enemy_died(enemy: Node) -> void:
    active_enemies.erase(enemy)

    if active_enemies.is_empty():
        wave_completed.emit(current_wave - 1)
        _spawn_next_wave()

func get_active_enemy_count() -> int:
    return active_enemies.size()
```

---

---

## Shoot 'em Up Systems

### 1. Player Ship

```gdscript
extends CharacterBody2D
class_name PlayerShip

signal died
signal power_changed(level: int)
signal bomb_used

@export var move_speed: float = 300.0
@export var max_power_level: int = 5
@export var bombs: int = 3
@export var invincibility_time: float = 2.0

var power_level: int = 1
var is_invincible: bool = false
var current_weapon: Enums.WeaponType = Enums.WeaponType.STRAIGHT

@onready var weapon_system: PlayerWeapon = $WeaponSystem
@onready var hitbox: Area2D = $Hitbox
@onready var sprite: Sprite2D = $Sprite2D
@onready var shield_sprite: Sprite2D = $ShieldSprite

func _ready() -> void:
    hitbox.area_entered.connect(_on_hit)

func _physics_process(delta: float) -> void:
    # Movement
    var input_dir = Vector2(
        Input.get_axis("move_left", "move_right"),
        Input.get_axis("move_up", "move_down")
    )

    velocity = input_dir * move_speed
    move_and_slide()

    # Clamp to screen
    global_position = ScreenBounds.clamp_to_screen(global_position, Vector2(32, 32))

    # Shooting
    if Input.is_action_pressed("shoot"):
        weapon_system.fire(current_weapon, power_level)

    # Bomb
    if Input.is_action_just_pressed("bomb") and bombs > 0:
        _use_bomb()

func _on_hit(area: Area2D) -> void:
    if is_invincible:
        return

    if area.is_in_group("enemy_bullet") or area.is_in_group("enemy"):
        _take_damage()

func _take_damage() -> void:
    power_level = max(1, power_level - 2)  # Lose power
    power_changed.emit(power_level)

    GameManager.lose_life()

    if GameManager.lives <= 0:
        died.emit()
        _death_sequence()
    else:
        _start_invincibility()

func _start_invincibility() -> void:
    is_invincible = true

    # Flash effect
    var tween = create_tween().set_loops(int(invincibility_time / 0.1))
    tween.tween_property(sprite, "modulate:a", 0.3, 0.05)
    tween.tween_property(sprite, "modulate:a", 1.0, 0.05)

    await get_tree().create_timer(invincibility_time).timeout
    is_invincible = false
    sprite.modulate.a = 1.0

func _use_bomb() -> void:
    bombs -= 1
    bomb_used.emit()

    # Clear all enemy bullets
    get_tree().call_group("enemy_bullet", "queue_free")

    # Damage all enemies on screen
    for enemy in get_tree().get_nodes_in_group("enemy"):
        if enemy.has_method("take_damage"):
            enemy.take_damage(50)

    # Visual effect
    $BombEffect.play()

func _death_sequence() -> void:
    set_physics_process(false)
    weapon_system.stop_firing()
    $DeathAnimation.play()
    await $DeathAnimation.animation_finished
    queue_free()

func add_power(amount: int = 1) -> void:
    power_level = min(power_level + amount, max_power_level)
    power_changed.emit(power_level)

func set_weapon(weapon_type: Enums.WeaponType) -> void:
    current_weapon = weapon_type
```

### 2. Weapon System

```gdscript
extends Node2D
class_name PlayerWeapon

@export var fire_rate: float = 0.1
@export var bullet_speed: float = 600.0

var can_fire: bool = true
var fire_timer: float = 0.0

func _process(delta: float) -> void:
    if not can_fire:
        fire_timer -= delta
        if fire_timer <= 0:
            can_fire = true

func fire(weapon_type: Enums.WeaponType, power_level: int) -> void:
    if not can_fire:
        return

    can_fire = false
    fire_timer = fire_rate

    match weapon_type:
        Enums.WeaponType.STRAIGHT:
            _fire_straight(power_level)
        Enums.WeaponType.SPREAD:
            _fire_spread(power_level)
        Enums.WeaponType.LASER:
            _fire_laser(power_level)
        Enums.WeaponType.HOMING:
            _fire_homing(power_level)

func _fire_straight(power: int) -> void:
    var positions = _get_gun_positions(power)

    for pos in positions:
        var bullet = PoolManager.get_instance("player_bullet")
        bullet.global_position = global_position + pos
        bullet.velocity = Vector2(0, -bullet_speed)
        bullet.damage = 10

func _fire_spread(power: int) -> void:
    var angle_spread = 15.0 * (power / 2.0)
    var bullet_count = 2 + power

    for i in range(bullet_count):
        var angle = deg_to_rad(-90 + (i - bullet_count/2.0) * (angle_spread * 2 / bullet_count))
        var bullet = PoolManager.get_instance("player_bullet")
        bullet.global_position = global_position
        bullet.velocity = Vector2.from_angle(angle) * bullet_speed
        bullet.damage = 8

func _fire_laser(power: int) -> void:
    var laser = PoolManager.get_instance("player_laser")
    laser.global_position = global_position
    laser.width = 10 + power * 5
    laser.damage_per_frame = 2 * power

func _fire_homing(power: int) -> void:
    var missile_count = min(power, 4)
    var targets = _find_targets(missile_count)

    for i in range(missile_count):
        var missile = PoolManager.get_instance("homing_missile")
        missile.global_position = global_position + Vector2(i * 20 - 30, 0)
        if i < targets.size():
            missile.target = targets[i]
        missile.damage = 25

func _get_gun_positions(power: int) -> Array[Vector2]:
    match power:
        1: return [Vector2(0, -10)]
        2: return [Vector2(-10, -10), Vector2(10, -10)]
        3: return [Vector2(-10, -10), Vector2(0, -15), Vector2(10, -10)]
        4: return [Vector2(-15, -8), Vector2(-5, -12), Vector2(5, -12), Vector2(15, -8)]
        _: return [Vector2(-15, -8), Vector2(-5, -12), Vector2(0, -16), Vector2(5, -12), Vector2(15, -8)]

func _find_targets(count: int) -> Array[Node2D]:
    var enemies = get_tree().get_nodes_in_group("enemy")
    enemies.sort_custom(func(a, b): return a.global_position.y > b.global_position.y)

    var result: Array[Node2D] = []
    for i in range(min(count, enemies.size())):
        result.append(enemies[i])
    return result

func stop_firing() -> void:
    can_fire = false
```

### 3. Bullet Pattern Spawner

```gdscript
extends Node2D
class_name BulletPatternEmitter

signal pattern_complete

@export var bullet_scene: PackedScene
@export var bullets_per_wave: int = 10
@export var wave_count: int = 3
@export var fire_rate: float = 0.1
@export var bullet_speed: float = 200.0

var current_angle: float = 0.0
var pattern_type: Enums.BulletPattern = Enums.BulletPattern.STRAIGHT

func emit_pattern(type: Enums.BulletPattern, target: Vector2 = Vector2.ZERO) -> void:
    pattern_type = type

    match type:
        Enums.BulletPattern.STRAIGHT:
            _emit_straight()
        Enums.BulletPattern.AIMED:
            _emit_aimed(target)
        Enums.BulletPattern.SPREAD:
            _emit_spread()
        Enums.BulletPattern.SPIRAL:
            _emit_spiral()
        Enums.BulletPattern.CIRCLE:
            _emit_circle()
        Enums.BulletPattern.RANDOM:
            _emit_random()

func _emit_straight() -> void:
    for i in range(wave_count):
        var bullet = _create_bullet()
        bullet.velocity = Vector2(0, bullet_speed)
        await get_tree().create_timer(fire_rate).timeout
    pattern_complete.emit()

func _emit_aimed(target: Vector2) -> void:
    var direction = (target - global_position).normalized()

    for i in range(wave_count):
        var bullet = _create_bullet()
        bullet.velocity = direction * bullet_speed
        await get_tree().create_timer(fire_rate).timeout
    pattern_complete.emit()

func _emit_spread() -> void:
    var angle_step = 180.0 / (bullets_per_wave - 1)

    for wave in range(wave_count):
        for i in range(bullets_per_wave):
            var angle = deg_to_rad(-90 + i * angle_step)
            var bullet = _create_bullet()
            bullet.velocity = Vector2.from_angle(angle) * bullet_speed
        await get_tree().create_timer(fire_rate * 3).timeout
    pattern_complete.emit()

func _emit_spiral() -> void:
    var total_bullets = bullets_per_wave * wave_count
    var angle_increment = 15.0

    for i in range(total_bullets):
        var angle = deg_to_rad(current_angle)
        var bullet = _create_bullet()
        bullet.velocity = Vector2.from_angle(angle) * bullet_speed
        current_angle += angle_increment
        await get_tree().create_timer(fire_rate).timeout
    pattern_complete.emit()

func _emit_circle() -> void:
    var angle_step = 360.0 / bullets_per_wave

    for wave in range(wave_count):
        for i in range(bullets_per_wave):
            var angle = deg_to_rad(i * angle_step + wave * 10)
            var bullet = _create_bullet()
            bullet.velocity = Vector2.from_angle(angle) * bullet_speed
        await get_tree().create_timer(fire_rate * 5).timeout
    pattern_complete.emit()

func _emit_random() -> void:
    for i in range(bullets_per_wave * wave_count):
        var angle = deg_to_rad(randf_range(0, 360))
        var bullet = _create_bullet()
        bullet.velocity = Vector2.from_angle(angle) * bullet_speed * randf_range(0.8, 1.2)
        await get_tree().create_timer(fire_rate * randf_range(0.5, 1.5)).timeout
    pattern_complete.emit()

func _create_bullet() -> Node2D:
    var bullet = PoolManager.get_instance("enemy_bullet")
    bullet.global_position = global_position
    bullet.add_to_group("enemy_bullet")
    return bullet
```


#### Pattern Spawner Notes

- Pool every bullet (`PoolManager.get_instance("enemy_bullet")`); cap live bullets (for example 1500) and drop cosmetic bullets first.
- For dense patterns replace per-bullet nodes with one manager that advances bullet data arrays and renders via `MultiMeshInstance2D`; test collision with a manual circle-vs-circle check against the player's tiny hurtbox.
- Drive patterns from data (angle step, count, rotation speed, bullet speed, delay) so designers tune without code.
- `await get_tree().create_timer()` is fine for simple patterns; for dense or long patterns tick the emitter from `_physics_process` with an accumulator so pause and slow-motion stay exact.

### 4. Player Hitbox and Graze

The sprite is large; the lethal hurtbox is a tiny circle at the ship's core. A second, larger graze area awards score for near misses.

```gdscript
extends Area2D
class_name GrazeDetector

signal grazed(bullet: Node)

@export var graze_score: int = 50

var _grazed_ids: Dictionary = {}  # bullet instance_id -> true (graze once per bullet)

func _ready() -> void:
    area_entered.connect(_on_area_entered)
    area_exited.connect(_on_area_exited)

func _on_area_entered(area: Area2D) -> void:
    if not area.is_in_group("enemy_bullet"):
        return
    var id := area.get_instance_id()
    if _grazed_ids.has(id):
        return
    _grazed_ids[id] = true
    ScoreManager.add_score(graze_score)
    grazed.emit(area)

func _on_area_exited(area: Area2D) -> void:
    _grazed_ids.erase(area.get_instance_id())
```

Scene layout: `PlayerShip` > `Hurtbox` (Area2D, CircleShape2D radius 2 to 4 px, mask "enemy_bullet") and `Graze` (Area2D, CircleShape2D radius 14 to 20 px, mask "enemy_bullet"). Optional focus mode (hold a key) slows the ship and shows the hurtbox dot:

```gdscript
@export var focus_speed_mult: float = 0.45

func _current_speed() -> float:
    return move_speed * (focus_speed_mult if Input.is_action_pressed("focus") else 1.0)
```

### 5. Power-Ups and Weapon Levels

Weapon level (1 to `max_power_level`) changes gun count, spread and damage; a weapon-change item swaps `WeaponType`. Dying drops power so the game recovers fairly.

```gdscript
extends Area2D
class_name PowerUp

@export var type: Enums.PowerUpType = Enums.PowerUpType.WEAPON_UPGRADE
@export var fall_speed: float = 90.0
@export var magnet_range: float = 120.0

func _physics_process(delta: float) -> void:
    var player := get_tree().get_first_node_in_group("player") as Node2D
    if player and global_position.distance_to(player.global_position) < magnet_range:
        global_position = global_position.move_toward(player.global_position, 400.0 * delta)
    else:
        global_position.y += fall_speed * delta
    if ScreenBounds.is_outside_destroy_zone(global_position):
        PoolManager.return_instance("powerup", self)

func collect(player: PlayerShip) -> void:
    match type:
        Enums.PowerUpType.WEAPON_UPGRADE: player.add_power(1)
        Enums.PowerUpType.BOMB: player.bombs += 1
        Enums.PowerUpType.EXTRA_LIFE: GameManager.add_life()
        Enums.PowerUpType.SCORE: ScoreManager.add_score(500)
    PoolManager.return_instance("powerup", self)
```

### 6. Wave and Formation Scripting

Waves spawn groups that enter along `Path2D` curves and hold formation offsets. Use `PathFollow2D.progress` for entry, then switch to a formation offset or an attack dive.

```gdscript
extends Node2D
class_name FormationSpawner

# formation id -> offsets from the formation anchor
const FORMATIONS: Dictionary = {
    "line": [Vector2(-90, 0), Vector2(-45, 0), Vector2(0, 0), Vector2(45, 0), Vector2(90, 0)],
    "vee": [Vector2(0, 0), Vector2(-40, -30), Vector2(40, -30), Vector2(-80, -60), Vector2(80, -60)],
    "column": [Vector2(0, 0), Vector2(0, -40), Vector2(0, -80), Vector2(0, -120)]
}

func spawn_formation(enemy_type: String, formation_id: String, anchor: Vector2, stagger: float) -> void:
    var offsets: Array = FORMATIONS.get(formation_id, [Vector2.ZERO])
    for i in range(offsets.size()):
        var enemy: Node2D = load("res://scenes/enemies/" + enemy_type + ".tscn").instantiate()
        enemy.global_position = anchor + offsets[i]
        add_child(enemy)
        if stagger > 0.0 and i < offsets.size() - 1:
            await get_tree().create_timer(stagger).timeout
```

Stage scripting tips: drive waves from a timeline (`time_s` -> wave) so pacing stays constant; use "all_dead" only for mid-boss and boss gates; keep a per-stage seed for random patterns.

### 7. Scoring and Chains

```gdscript
extends Node
class_name ScoreManagerClass

signal score_changed(score: int)
signal chain_changed(chain: int, multiplier: float)

@export var chain_window: float = 1.5
@export var chain_step: float = 0.1
@export var max_multiplier: float = 4.0
@export var extend_scores: Array[int] = [100000, 300000]

var score: int = 0
var chain: int = 0
var multiplier: float = 1.0
var _chain_timer: float = 0.0
var _next_extend: int = 0

func _process(delta: float) -> void:
    if chain > 0:
        _chain_timer -= delta
        if _chain_timer <= 0.0:
            break_chain()

func add_score(base: int) -> void:
    score += int(base * multiplier)
    score_changed.emit(score)
    if _next_extend < extend_scores.size() and score >= extend_scores[_next_extend]:
        _next_extend += 1
        GameManager.add_life()

func register_kill(base: int) -> void:
    chain += 1
    multiplier = min(1.0 + chain * chain_step, max_multiplier)
    _chain_timer = chain_window
    chain_changed.emit(chain, multiplier)
    add_score(base)

func break_chain() -> void:
    chain = 0
    multiplier = 1.0
    chain_changed.emit(chain, multiplier)
```

Dying or using a bomb should call `break_chain()` (or halve it) so risk has a cost.

### 8. Autoscroll

Autoscroll is independent of the player: the world moves at a constant (or scripted) speed and spawns trigger from time or scroll distance. Parallax layers move at different speeds for depth.

```gdscript
extends ParallaxBackground
class_name ScrollingBackground

@export var scroll_speed: float = 100.0
@export var auto_scroll: bool = true
@export var vertical: bool = true  # false = horizontal shmup

var scroll_distance: float = 0.0

func _process(delta: float) -> void:
    if not auto_scroll:
        return
    var step := scroll_speed * delta
    scroll_distance += step
    if vertical:
        scroll_offset.y += step
    else:
        scroll_offset.x -= step
```

Each `ParallaxLayer` sets `motion_scale` (for example far 0.2, mid 0.5, near 1.0) and `motion_mirroring` to the tile size for seamless loops. Scripted speed changes (slow for a boss, rush for a speed section) tween `scroll_speed`.

---

## Boss System

### Boss Base Class

```gdscript
extends CharacterBody2D
class_name Boss

signal phase_changed(phase: int)
signal health_changed(current: int, max_health: int)
signal defeated

@export var max_health: int = 500
@export var phase_thresholds: Array[float] = [0.6, 0.3]  # Trigger at 60% and 30%

var current_health: int
var current_phase: int = 1
var is_invincible: bool = false
var phase_transitioning: bool = false

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var state_machine: BossStateMachine = $StateMachine

func _ready() -> void:
    current_health = max_health
    add_to_group("boss")
    add_to_group("enemy")

func take_damage(amount: int, _knockback: Vector2 = Vector2.ZERO) -> void:
    if is_invincible or phase_transitioning:
        return

    current_health -= amount
    health_changed.emit(current_health, max_health)

    _check_phase_transition()

    if current_health <= 0:
        _defeat()

func _check_phase_transition() -> void:
    var health_percent = float(current_health) / float(max_health)

    for i in range(phase_thresholds.size()):
        if health_percent <= phase_thresholds[i] and current_phase <= i + 1:
            _transition_to_phase(i + 2)
            return

func _transition_to_phase(new_phase: int) -> void:
    phase_transitioning = true
    is_invincible = true
    current_phase = new_phase

    animation_player.play("phase_transition")
    phase_changed.emit(current_phase)

    await animation_player.animation_finished

    state_machine.transition_to_phase(current_phase)

    phase_transitioning = false
    is_invincible = false

func _defeat() -> void:
    is_invincible = true
    defeated.emit()

    animation_player.play("defeat")
    ScoreManager.add_score(5000)

    await animation_player.animation_finished
    queue_free()
```

### Boss State Machine

```gdscript
extends Node
class_name BossStateMachine

var current_state: BossState
var states_by_phase: Dictionary = {}  # phase_number -> Array[BossState]

func _ready() -> void:
    # Organize states by phase
    for child in get_children():
        if child is BossState:
            var phase = child.phase
            if not states_by_phase.has(phase):
                states_by_phase[phase] = []
            states_by_phase[phase].append(child)

    transition_to_phase(1)

func _process(delta: float) -> void:
    if current_state:
        current_state.update(delta)

func transition_to_phase(phase: int) -> void:
    if current_state:
        current_state.exit()

    if states_by_phase.has(phase) and states_by_phase[phase].size() > 0:
        current_state = states_by_phase[phase][0]
        current_state.enter()

func transition_to_state(state_name: String) -> void:
    if current_state:
        current_state.exit()

    for phase_states in states_by_phase.values():
        for state in phase_states:
            if state.name == state_name:
                current_state = state
                current_state.enter()
                return
```

---

### Boss Bullet Phases

Each boss phase owns a set of `BulletPatternEmitter` configs; phase transitions clear enemy bullets (convert to score) and grant short invincibility so the player can reposition.

```gdscript
func _on_phase_changed(phase: int) -> void:
    get_tree().call_group("enemy_bullet", "convert_to_score")
    for p in PATTERNS_BY_PHASE.get(phase, []):
        $Emitter.emit_pattern(p.type, p.get("target", Vector2.ZERO))
```

Telegraph the first second of every new pattern with slower bullets; consider timed or health-gated "spell card" attacks for readability.

---

## Configuration Resources

### GameConfig

```gdscript
extends Resource
class_name GameConfig

# Lives and continues
@export var starting_lives: int = 3
@export var max_lives: int = 9
@export var continues: int = 3
@export var starting_bombs: int = 3

# Scoring
@export var base_enemy_score: int = 100
@export var chain_bonus_multiplier: float = 1.1
@export var graze_score: int = 50

# Difficulty
@export var difficulty_enemy_hp_mult: float = 1.0
@export var difficulty_bullet_speed_mult: float = 1.0
@export var difficulty_bullet_density_mult: float = 1.0

# Power-ups
@export var powerup_drop_chance: float = 0.1
@export var powerup_types_enabled: Array[Enums.PowerUpType] = []
```

### WaveData Resource

```gdscript
extends Resource
class_name WaveData

@export var stage_id: String = "stage_1"
@export var stage_name: String = "Stage 1"
@export var scroll_speed: float = 100.0
@export var waves: Array[Dictionary] = []
@export var boss_scene: PackedScene
@export var background_music: AudioStream
```

---

## Testing Checklist

- [ ] Player movement is responsive and clamped to the screen
- [ ] Hurtbox is visibly smaller than the sprite; focus mode slows the ship
- [ ] Shooting works at all power levels and weapon types
- [ ] Bombs clear bullets and damage enemies
- [ ] Graze awards score once per bullet
- [ ] Power-ups apply correctly; death reduces power
- [ ] Enemy waves and formations spawn on the timeline
- [ ] Bullet patterns are dodgeable
- [ ] Bullet count stays under the cap with stable frame time
- [ ] Boss phases transition properly and clear bullets
- [ ] Chain, score and extends are accurate
- [ ] Death and respawn work with invincibility

---

## Common Pitfalls

1. **Bullet Pooling**: Always pool bullets; instantiating causes frame spikes
2. **Hitbox Size**: A hurtbox the size of the sprite feels unfair; keep it tiny
3. **Pattern Fairness**: Test patterns for dodgeable paths and telegraph new ones
4. **Off-screen Cleanup**: Return bullets to the pool outside the destroy margin
5. **Timer-driven Patterns**: `await` timers desync under pause or slow-motion; tick from `_physics_process` for dense patterns
6. **Boss Phases**: Clear visual/audio feedback for phase changes; clear bullets on transition

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |
| 2.0 | 2026-11-28 | Split from the combined shoot/beat 'em up document; shmup-specific systems added |

---

*This document provides patterns and algorithms for building shoot 'em up games in Godot 4.6 / 4.7. Adapt implementations to your specific project needs.*
