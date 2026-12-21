# Beat 'em Up Technical Design Document (Godot 4.6 / 4.7)

## Overview

This document provides a complete technical specification for implementing a side-scrolling beat 'em up (brawler) in Godot 4.6 / 4.7: Streets of Rage, Final Fight and Castle Crashers style games, with optional co-op. Shoot 'em ups are a separate genre with their own document (`mid-core/action/shoot-em-up`).

**Beat 'em Up Features**:
- Side-scrolling stages with lane (Y-axis) movement and Y-sorting for pseudo-3D depth
- Melee combo state machine with light, heavy, jump and special attacks
- Hitbox/hurtbox system with a depth (lane) check
- Grabs and throws
- Enemy AI with attack-token crowd control
- Hit-stop, knockback and juggle states
- Camera-locked arenas and encounter scripting
- Weapon pickups, health pickups and boss fights

---

## Architecture

### Design Principles

1. **Object Pooling**: Reuse hit sparks, dust, thrown props and spawned enemies
2. **Data-Driven Attacks**: Startup, active and recovery times, damage and knockback live in resources
3. **State Machines**: For players, enemies and bosses; one state owns input and animation at a time
4. **Crowd Control**: Only a few enemies attack at once (attack tokens); the rest circle and wait
5. **Depth Is Gameplay**: Attacks only connect when characters share a lane within a tolerance

### Recommended Directory Structure

```
your_brawler_project/
+-- config/
|   +-- game_config.tres
|   +-- player_config.tres
|   +-- attack_data.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- PoolManager.gd
|   |   +-- AttackTokenManager.gd
|   |   +-- HitStop.gd
|   |   +-- ScoreManager.gd
|   +-- player/
|   |   +-- PlayerFighter.gd
|   |   +-- PlayerCombat.gd
|   +-- enemies/
|   |   +-- BrawlerEnemy.gd
|   |   +-- Boss.gd
|   |   +-- BossStateMachine.gd
|   +-- combat/
|   |   +-- Hitbox.gd
|   |   +-- Hurtbox.gd
|   +-- objects/
|   |   +-- Pickup.gd
|   |   +-- WeaponPickup.gd
|   +-- systems/
|       +-- EncounterManager.gd
|       +-- CameraLock.gd
|       +-- StageScroller.gd
+-- scenes/
|   +-- Main.tscn
|   +-- Player.tscn
|   +-- enemies/
|   +-- stages/
|   +-- effects/
+-- assets/
    +-- sprites/
    +-- audio/
```

### Autoload Order

```gdscript
PoolManager = "res://scripts/autoload/PoolManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
HitStop = "res://scripts/autoload/HitStop.gd"
AttackTokenManager = "res://scripts/autoload/AttackTokenManager.gd"
ScoreManager = "res://scripts/autoload/ScoreManager.gd"
```

---

## Data Structures

### Enums

```gdscript
class_name Enums

# Brawler Enums
enum AttackType {
    LIGHT,
    HEAVY,
    SPECIAL,
    GRAB,
    THROW,
    AIR
}

enum EnemyBehavior {
    PATROL,
    CHASE,
    ATTACK,
    DEFEND,
    STUNNED,
    DEAD
}

enum ComboState {
    NONE,
    CHAIN_1,
    CHAIN_2,
    CHAIN_3,
    FINISHER
}
```

enum PlayerState {
    IDLE,
    WALK,
    ATTACK,
    JUMP,
    GRAB,
    THROW,
    HURT,
    KNOCKED_DOWN,
    GETTING_UP,
    DEAD
}
```

### Combo Data Structure

```gdscript
# Combo definition for brawlers
{
    "name": String,
    "inputs": Array[Enums.AttackType],
    "timing_window": float,
    "damage_multiplier": float,
    "effects": {
        "knockback": float,
        "stun_duration": float,
        "popup": bool,  # Launcher
        "finisher": bool
    }
}
```

---

### Encounter Data Structure

```gdscript
# One arena encounter: the camera locks until all waves are cleared
{
    "trigger_x": float,          # Camera x that starts the encounter
    "lock_rect": Rect2,          # World rect the camera is locked to
    "waves": [
        {
            "enemies": [{"type": String, "count": int, "side": String}],  # side: "left" | "right" | "both"
            "delay": float
        }
    ],
    "go_arrow": bool             # Show the GO arrow when cleared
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
    create_pool("hit_spark", preload("res://scenes/effects/HitSpark.tscn"), 30)
    create_pool("dust", preload("res://scenes/effects/Dust.tscn"), 30)
    create_pool("thrown_prop", preload("res://scenes/objects/ThrownProp.tscn"), 10)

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

### 2. Lane Movement and Y-Sorting

Characters move on a ground plane: X is distance along the stage, Y is the lane. A fixed vertical band limits movement, and `y_sort_enabled` draws characters lower on screen in front. Jumping uses a separate height value so the ground position (used for sorting and hit checks) stays on the lane.

```gdscript
extends CharacterBody2D
class_name LaneActor

@export var lane_min_y: float = 300.0
@export var lane_max_y: float = 460.0

var height: float = 0.0        # Visual jump height above the ground
var height_velocity: float = 0.0
const GRAVITY: float = 1400.0

@onready var body_sprite: Node2D = $Visual   # Offset by -height for jumps
@onready var shadow: Sprite2D = $Shadow      # Stays on the ground

func _physics_process(delta: float) -> void:
    move_and_slide()
    global_position.y = clampf(global_position.y, lane_min_y, lane_max_y)
    _update_jump(delta)

func _update_jump(delta: float) -> void:
    if height > 0.0 or height_velocity != 0.0:
        height_velocity -= GRAVITY * delta
        height = maxf(0.0, height + height_velocity * delta)
        if height == 0.0:
            height_velocity = 0.0
    body_sprite.position.y = -height
    shadow.scale = Vector2.ONE * remap(height, 0.0, 120.0, 1.0, 0.6)

func same_lane(other: LaneActor, tolerance: float = 18.0) -> bool:
    return absf(global_position.y - other.global_position.y) <= tolerance
```

Set `y_sort_enabled = true` on the stage root and on the node that holds all actors. Use the shadow node's position, not the jumping sprite, as the sort origin.

### 3. Hitboxes, Hurtboxes and Depth Check

Hitboxes are active only during attack frames; hurtboxes are always on. Because the world is pseudo-3D, a hit also needs the lane check so punches cannot hit across lanes.

```gdscript
extends Area2D
class_name Hitbox

signal hit_landed(hurtbox: Area2D)

@export var damage: int = 10
@export var knockback: Vector2 = Vector2(80, 0)
@export var hit_stop: float = 0.05
@export var launches: bool = false
@export var lane_tolerance: float = 18.0

var owner_actor: LaneActor
var _already_hit: Array[Node] = []

func _ready() -> void:
    owner_actor = get_parent() as LaneActor
    area_entered.connect(_on_area_entered)
    monitoring = false

func begin_attack() -> void:
    _already_hit.clear()
    monitoring = true

func end_attack() -> void:
    monitoring = false

func _on_area_entered(area: Area2D) -> void:
    var target := area.get_parent() as LaneActor
    if target == null or target == owner_actor or target in _already_hit:
        return
    if not owner_actor.same_lane(target, lane_tolerance):
        return
    _already_hit.append(target)
    var dir := signf(target.global_position.x - owner_actor.global_position.x)
    target.take_damage(damage, Vector2(knockback.x * dir, knockback.y))
    HitStop.trigger(hit_stop)
    hit_landed.emit(area)
```

Collision layers: `player_hitbox` -> mask `enemy_hurtbox`; `enemy_hitbox` -> mask `player_hurtbox`. One hit per swing per target (`_already_hit`) prevents multi-hit from a single active window.

### 4. Hit-Stop and Knockback

Hit-stop freezes the attacker and victim for a few frames to sell impact. Prefer freezing the two actors (pause their animation and movement) over slowing the whole tree so the rest of the scene stays live; a short global `Engine.time_scale` dip is acceptable for finishers.

```gdscript
extends Node

var _active: bool = false

func trigger(duration: float, time_scale: float = 0.05) -> void:
    if _active or duration <= 0.0:
        return
    _active = true
    Engine.time_scale = time_scale
    # ignore_time_scale = true so the timer measures real time
    await get_tree().create_timer(duration, true, false, true).timeout
    Engine.time_scale = 1.0
    _active = false
```

Knockback: set `velocity` from the hit and decay it with friction during the HURT state; a `launches` hit sets `height_velocity` for a juggle and puts the victim into KNOCKED_DOWN, then GETTING_UP with brief invincibility so enemies cannot be chain-launched forever. Tune per-attack: light hits stagger, heavy hits push, finishers launch.

### 5. Attack Token Manager (Crowd AI)

Only `max_attackers` enemies may be in an attack at once. Others circle at a distance, taunt or approach to a waiting slot. Tokens return on attack end, stun or death.

```gdscript
extends Node
class_name AttackTokenManagerClass

@export var max_attackers: int = 2

var _holders: Array[Node] = []

func request(enemy: Node) -> bool:
    if enemy in _holders:
        return true
    if _holders.size() >= max_attackers:
        return false
    _holders.append(enemy)
    return true

func release(enemy: Node) -> void:
    _holders.erase(enemy)

func active_count() -> int:
    return _holders.size()
```

Waiting enemies pick a ring slot around the player (left/right sides alternate, distance 90 to 140 px) so the crowd surrounds without all attacking. Raise `max_attackers` with difficulty; bosses can take two tokens.

### 6. Scrolling Stage and Camera Locks

The stage scrolls horizontally as the player advances; the camera follows with a left limit that only moves forward. At an encounter trigger the camera locks to an arena rect, enemies spawn from the sides, and the lock releases when all waves are cleared (then show a GO arrow).

```gdscript
extends Camera2D
class_name CameraLock

var locked: bool = false
var _max_reached_x: float = 0.0

func _process(_delta: float) -> void:
    var player := get_tree().get_first_node_in_group("player") as Node2D
    if player == null or locked:
        return
    _max_reached_x = maxf(_max_reached_x, player.global_position.x)
    global_position.x = _max_reached_x  # Never scrolls backwards
    limit_left = int(_max_reached_x - get_viewport_rect().size.x * 0.5)

func lock_to(rect: Rect2) -> void:
    locked = true
    limit_left = int(rect.position.x)
    limit_right = int(rect.end.x)
    limit_top = int(rect.position.y)
    limit_bottom = int(rect.end.y)

func unlock() -> void:
    locked = false
    limit_right = 10000000
```

The player (and enemies) are clamped to the locked rect while the lock is active. Add a small camera smoothing (`position_smoothing_enabled`) and a screen-shake hook for heavy hits.

```gdscript
extends ParallaxBackground
class_name StageScroller

# Parallax is driven by the camera, not by time. Each layer uses motion_scale
# (far 0.2, mid 0.5, near 1.0) and motion_mirroring.x set to the tile width.
func _ready() -> void:
    for layer in get_children():
        if layer is ParallaxLayer:
            layer.motion_mirroring.x = 1920.0  # Replace with the layer texture width
```

### 7. Encounter Manager

```gdscript
extends Node
class_name EncounterManager

signal encounter_started(index: int)
signal encounter_cleared(index: int)
signal stage_completed

@export var encounters: Array[Dictionary] = []
@export var camera: CameraLock

var _index: int = 0
var _alive: int = 0

func _process(_delta: float) -> void:
    if _index >= encounters.size() or camera.locked:
        return
    if camera.global_position.x >= encounters[_index].trigger_x:
        _start(encounters[_index])

func _start(enc: Dictionary) -> void:
    camera.lock_to(enc.lock_rect)
    encounter_started.emit(_index)
    for wave in enc.waves:
        if wave.delay > 0.0:
            await get_tree().create_timer(wave.delay).timeout
        for group in wave.enemies:
            for i in range(group.count):
                _spawn(group.type, group.side, enc.lock_rect)

func _spawn(type: String, side: String, rect: Rect2) -> void:
    var enemy: LaneActor = load("res://scenes/enemies/" + type + ".tscn").instantiate()
    var left := side == "left" or (side == "both" and randf() < 0.5)
    var x := rect.position.x - 40.0 if left else rect.end.x + 40.0
    enemy.global_position = Vector2(x, randf_range(enemy.lane_min_y, enemy.lane_max_y))
    enemy.died.connect(_on_enemy_died)
    _alive += 1
    get_parent().add_child(enemy)

func _on_enemy_died() -> void:
    _alive -= 1
    if _alive <= 0:
        camera.unlock()
        encounter_cleared.emit(_index)
        _index += 1
        if _index >= encounters.size():
            stage_completed.emit()
```

---

## Beat 'em Up Systems

### 1. Player Fighter and Combo State Machine

```gdscript
extends CharacterBody2D
class_name PlayerFighter

signal health_changed(current: int, max_health: int)
signal special_changed(current: float, max_special: float)
signal died
signal combo_hit(hit_count: int)

@export var move_speed: float = 150.0
@export var max_health: int = 100
@export var max_special: float = 100.0

var current_health: int
var current_special: float = 0.0
var facing_direction: int = 1
var is_attacking: bool = false
var is_invincible: bool = false
var combo_count: int = 0
var combo_timer: float = 0.0
var current_combo_state: Enums.ComboState = Enums.ComboState.NONE

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var hitbox: Area2D = $Hitbox
@onready var hurtbox: Area2D = $Hurtbox
@onready var combat_system: PlayerCombat = $CombatSystem

func _ready() -> void:
    current_health = max_health
    hurtbox.area_entered.connect(_on_hit_received)

func _physics_process(delta: float) -> void:
    if is_attacking:
        return

    # Combo timer
    if combo_timer > 0:
        combo_timer -= delta
        if combo_timer <= 0:
            _reset_combo()

    # Movement
    var input_dir = Vector2(
        Input.get_axis("move_left", "move_right"),
        Input.get_axis("move_up", "move_down")
    )

    if input_dir.x != 0:
        facing_direction = sign(input_dir.x)
        sprite.flip_h = facing_direction < 0

    velocity = input_dir * move_speed
    move_and_slide()

    # Attack inputs
    if Input.is_action_just_pressed("attack_light"):
        _perform_attack(Enums.AttackType.LIGHT)
    elif Input.is_action_just_pressed("attack_heavy"):
        _perform_attack(Enums.AttackType.HEAVY)
    elif Input.is_action_just_pressed("special") and current_special >= 50:
        _perform_special()
    elif Input.is_action_just_pressed("grab"):
        _attempt_grab()

func _perform_attack(attack_type: Enums.AttackType) -> void:
    is_attacking = true

    var attack_data = combat_system.get_attack(attack_type, current_combo_state)

    animation_player.play(attack_data.animation)

    # Enable hitbox during active frames
    await get_tree().create_timer(attack_data.startup).timeout
    hitbox.monitoring = true
    hitbox.set_meta("damage", attack_data.damage)
    hitbox.set_meta("knockback", attack_data.knockback)

    await get_tree().create_timer(attack_data.active).timeout
    hitbox.monitoring = false

    await get_tree().create_timer(attack_data.recovery).timeout
    is_attacking = false

    # Advance combo state
    _advance_combo()

func _advance_combo() -> void:
    combo_timer = 0.5  # Combo window

    match current_combo_state:
        Enums.ComboState.NONE:
            current_combo_state = Enums.ComboState.CHAIN_1
        Enums.ComboState.CHAIN_1:
            current_combo_state = Enums.ComboState.CHAIN_2
        Enums.ComboState.CHAIN_2:
            current_combo_state = Enums.ComboState.CHAIN_3
        Enums.ComboState.CHAIN_3:
            current_combo_state = Enums.ComboState.FINISHER
        Enums.ComboState.FINISHER:
            _reset_combo()

func _reset_combo() -> void:
    current_combo_state = Enums.ComboState.NONE
    combo_count = 0

func _perform_special() -> void:
    is_attacking = true
    is_invincible = true
    current_special -= 50
    special_changed.emit(current_special, max_special)

    animation_player.play("special_attack")

    # Special attack hits all nearby enemies
    var enemies = get_tree().get_nodes_in_group("enemy")
    for enemy in enemies:
        var distance = global_position.distance_to(enemy.global_position)
        if distance < 150 and enemy.has_method("take_damage"):
            enemy.take_damage(30, Vector2(facing_direction, 0) * 200)

    await animation_player.animation_finished
    is_attacking = false
    is_invincible = false

func _attempt_grab() -> void:
    var enemies = get_tree().get_nodes_in_group("enemy")
    for enemy in enemies:
        var distance = global_position.distance_to(enemy.global_position)
        if distance < 50 and enemy.has_method("get_grabbed"):
            _grab_enemy(enemy)
            return

func _grab_enemy(enemy: Node) -> void:
    is_attacking = true
    enemy.get_grabbed()

    animation_player.play("grab")
    await animation_player.animation_finished

    # Throw direction based on input or facing
    var throw_dir = Vector2(facing_direction, -0.5).normalized()
    enemy.get_thrown(throw_dir * 400)

    is_attacking = false

func _on_hit_received(area: Area2D) -> void:
    if is_invincible:
        return

    var damage = area.get_meta("damage", 10)
    var knockback = area.get_meta("knockback", Vector2.ZERO)

    take_damage(damage, knockback)

func take_damage(amount: int, knockback: Vector2 = Vector2.ZERO) -> void:
    current_health -= amount
    health_changed.emit(current_health, max_health)

    velocity = knockback
    move_and_slide()

    _flash_damage()

    if current_health <= 0:
        _die()

func _flash_damage() -> void:
    var tween = create_tween()
    tween.tween_property(sprite, "modulate", Color.RED, 0.1)
    tween.tween_property(sprite, "modulate", Color.WHITE, 0.1)

func _die() -> void:
    died.emit()
    animation_player.play("death")
    set_physics_process(false)
    await animation_player.animation_finished

    if GameManager.lives > 0:
        GameManager.lose_life()
        _respawn()
    else:
        queue_free()

func _respawn() -> void:
    current_health = max_health
    health_changed.emit(current_health, max_health)
    global_position = GameManager.last_checkpoint
    set_physics_process(true)

func register_hit() -> void:
    combo_count += 1
    combo_hit.emit(combo_count)

    # Build special meter
    current_special = min(current_special + 5, max_special)
    special_changed.emit(current_special, max_special)
```

### 2. Combat Data (Attack Frames and Combo Modifiers)

```gdscript
extends Node
class_name PlayerCombat

var attack_data: Dictionary = {
    Enums.AttackType.LIGHT: {
        "animation": "attack_light",
        "damage": 10,
        "knockback": Vector2(50, 0),
        "startup": 0.05,
        "active": 0.1,
        "recovery": 0.1
    },
    Enums.AttackType.HEAVY: {
        "animation": "attack_heavy",
        "damage": 25,
        "knockback": Vector2(100, -50),
        "startup": 0.15,
        "active": 0.15,
        "recovery": 0.2
    },
    Enums.AttackType.AIR: {
        "animation": "attack_air",
        "damage": 15,
        "knockback": Vector2(30, 50),
        "startup": 0.1,
        "active": 0.15,
        "recovery": 0.15
    }
}

var combo_modifiers: Dictionary = {
    Enums.ComboState.CHAIN_1: {"damage_mult": 1.0},
    Enums.ComboState.CHAIN_2: {"damage_mult": 1.1},
    Enums.ComboState.CHAIN_3: {"damage_mult": 1.2},
    Enums.ComboState.FINISHER: {"damage_mult": 1.5, "knockback_mult": 2.0}
}

func get_attack(attack_type: Enums.AttackType, combo_state: Enums.ComboState) -> Dictionary:
    var base_attack = attack_data[attack_type].duplicate()

    if combo_modifiers.has(combo_state):
        var mod = combo_modifiers[combo_state]
        base_attack.damage = int(base_attack.damage * mod.get("damage_mult", 1.0))
        if mod.has("knockback_mult"):
            base_attack.knockback *= mod.knockback_mult

    # Finisher gets special animation
    if combo_state == Enums.ComboState.FINISHER:
        base_attack.animation = attack_type_to_string(attack_type) + "_finisher"

    return base_attack

func attack_type_to_string(type: Enums.AttackType) -> String:
    match type:
        Enums.AttackType.LIGHT: return "attack_light"
        Enums.AttackType.HEAVY: return "attack_heavy"
        _: return "attack_light"
```

### 3. Brawler Enemy AI (Token-Gated)

```gdscript
extends CharacterBody2D
class_name BrawlerEnemy

signal died

@export var max_health: int = 50
@export var move_speed: float = 80.0
@export var attack_damage: int = 15
@export var attack_range: float = 40.0
@export var detection_range: float = 200.0

var current_health: int
var behavior: Enums.EnemyBehavior = Enums.EnemyBehavior.PATROL
var target: Node2D = null
var attack_cooldown: float = 0.0
var is_stunned: bool = false
var stun_timer: float = 0.0

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var hitbox: Area2D = $Hitbox
@onready var nav_agent: NavigationAgent2D = $NavigationAgent2D

func _ready() -> void:
    current_health = max_health
    add_to_group("enemy")

func _physics_process(delta: float) -> void:
    if is_stunned:
        stun_timer -= delta
        if stun_timer <= 0:
            is_stunned = false
        return

    attack_cooldown = max(0, attack_cooldown - delta)

    _find_target()

    match behavior:
        Enums.EnemyBehavior.PATROL:
            _patrol()
        Enums.EnemyBehavior.CHASE:
            _chase(delta)
        Enums.EnemyBehavior.ATTACK:
            _attack()

func _find_target() -> void:
    if target != null and is_instance_valid(target):
        var distance = global_position.distance_to(target.global_position)

        if distance > detection_range * 1.5:
            target = null
            behavior = Enums.EnemyBehavior.PATROL
        elif distance < attack_range and attack_cooldown <= 0 and AttackTokenManager.request(self):
            behavior = Enums.EnemyBehavior.ATTACK
        else:
            behavior = Enums.EnemyBehavior.CHASE
        return

    # Find player
    var players = get_tree().get_nodes_in_group("player")
    for player in players:
        var distance = global_position.distance_to(player.global_position)
        if distance < detection_range:
            target = player
            behavior = Enums.EnemyBehavior.CHASE
            return

    behavior = Enums.EnemyBehavior.PATROL

func _patrol() -> void:
    # Idle or wander behavior
    animation_player.play("idle")
    velocity = Vector2.ZERO

func _chase(delta: float) -> void:
    if target == null:
        return

    var direction = (target.global_position - global_position).normalized()
    velocity = direction * move_speed

    sprite.flip_h = direction.x < 0
    animation_player.play("walk")

    move_and_slide()

func _attack() -> void:
    velocity = Vector2.ZERO
    attack_cooldown = 1.5

    animation_player.play("attack")

    # Enable hitbox during attack
    await get_tree().create_timer(0.2).timeout
    hitbox.monitoring = true
    hitbox.set_meta("damage", attack_damage)

    await get_tree().create_timer(0.1).timeout
    hitbox.monitoring = false
    AttackTokenManager.release(self)

func take_damage(amount: int, knockback: Vector2 = Vector2.ZERO) -> void:
    current_health -= amount
    AttackTokenManager.release(self)  # Interrupted attackers give the token back
    HitStop.trigger(0.06)

    # Apply knockback
    velocity = knockback
    move_and_slide()

    # Stun
    is_stunned = true
    stun_timer = 0.3

    _flash_damage()

    if current_health <= 0:
        _die()

func _flash_damage() -> void:
    var tween = create_tween()
    tween.tween_property(sprite, "modulate", Color.RED, 0.1)
    tween.tween_property(sprite, "modulate", Color.WHITE, 0.1)

func get_grabbed() -> void:
    is_stunned = true
    stun_timer = 1.0
    animation_player.play("grabbed")

func get_thrown(throw_velocity: Vector2) -> void:
    velocity = throw_velocity
    is_stunned = true
    stun_timer = 0.5
    animation_player.play("thrown")

func _die() -> void:
    died.emit()
    ScoreManager.add_score(100)

    animation_player.play("death")
    set_physics_process(false)

    # Drop pickup
    if randf() < 0.3:
        _spawn_pickup()

    await animation_player.animation_finished
    queue_free()

func _spawn_pickup() -> void:
    var pickup = preload("res://scenes/objects/HealthPickup.tscn").instantiate()
    pickup.global_position = global_position
    get_parent().add_child(pickup)
```

---

### 4. Grab and Throw Notes

- Grab is a short-range hit on a `GRAB` state: on success both actors enter linked states (victim cannot act, attacker plays grab animation). Use the lane check from the hitbox.
- Throws apply a launch velocity to the victim and can damage other enemies it hits (`launches` hitbox on the thrown body).
- Offer grab attacks (hit while holding) and throws with an invincibility window on release to avoid infinite grab loops; enemies that cannot be grabbed (bosses) play a break animation.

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

### Boss Notes

Beat 'em up bosses reuse the enemy attack-token system (give them extra tokens), add super armor during telegraphed attacks and summon adds on phase changes. The camera locks for the whole boss arena; phase changes should trigger a short cinematic pause.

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

# Combat
@export var max_attackers: int = 2
@export var hit_stop_light: float = 0.04
@export var hit_stop_heavy: float = 0.08
@export var combo_window: float = 0.5

# Scoring
@export var base_enemy_score: int = 100

# Difficulty
@export var difficulty_enemy_hp_mult: float = 1.0
@export var difficulty_enemy_damage_mult: float = 1.0

# Pickups
@export var pickup_drop_chance: float = 0.3
```

---

## Testing Checklist

- [ ] Walking and lane clamping work; characters sort correctly by Y
- [ ] Light/heavy attacks chain through the combo states and reset on timeout
- [ ] Hitboxes are active only during active frames and hit once per swing
- [ ] Attacks do not connect across lanes
- [ ] Hit-stop, knockback and knockdown/get-up feel right and cannot lock enemies forever
- [ ] Special attacks use meter and grant invincibility
- [ ] Grabs and throws work and end cleanly
- [ ] At most `max_attackers` enemies attack at once; tokens are released on stun and death
- [ ] Camera never scrolls backwards, locks at encounters and unlocks when cleared
- [ ] Pickups restore health and grant weapons
- [ ] Boss patterns are learnable and phases transition properly
- [ ] Co-op players share the camera and clamp correctly

---

## Common Pitfalls

1. **Hitbox Timing**: Enable and disable hitboxes precisely during active frames; clear the already-hit list per swing
2. **Crowd Control**: Limit simultaneous attackers with tokens to prevent stunlock and unfair damage
3. **Y-Sorting**: Sort by the ground position (shadow), not the jumping sprite
4. **Lane Checks**: Without a depth tolerance, attacks hit across lanes and feel wrong
5. **Hit-Stop**: Use real-time timers (`ignore_time_scale`) or the stop never ends
6. **Camera Locks**: Always release the lock when the last enemy dies, including enemies killed offscreen or by hazards
7. **Boss Phases**: Clear visual/audio feedback for phase changes

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |
| 2.0 | 2026-11-28 | Split from the combined shoot/beat 'em up document; brawler-specific systems added |

---

*This document provides patterns and algorithms for building beat 'em up games in Godot 4.6 / 4.7. Adapt implementations to your specific project needs.*
