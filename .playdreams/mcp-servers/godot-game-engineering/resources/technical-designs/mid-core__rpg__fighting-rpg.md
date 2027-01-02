# Fighting RPG Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__rpg__fighting-rpg_metagame.md](mid-core__rpg__fighting-rpg_metagame.md) for matchmaking, arena tiers, rewards, and UI systems.

## Overview

Technical specification for implementing Fighting RPGs in Godot 4.6 / 4.7 with GDScript.

---

## Architecture

### Directory Structure

```
fighting_rpg/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── FighterDatabase.gd
│   │   ├── MatchManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── FighterController.gd
│   │   ├── ComboSystem.gd
│   │   ├── SpecialMeter.gd
│   │   ├── DamageCalculation.gd
│   │   └── FighterStats.gd
│   ├── systems/
│   │   ├── TagTeamManager.gd
│   │   ├── AIOpponent.gd
│   │   ├── MatchmakingSystem.gd
│   │   └── RewardSystem.gd
│   ├── entities/
│   │   ├── Fighter.gd
│   │   ├── Projectile.gd
│   │   └── Effect.gd
│   └── ui/
│       ├── BattleHUD.gd
│       ├── RosterUI.gd
│       ├── FighterDetailUI.gd
│       └── ResultsScreen.gd
├── scenes/
│   ├── fighters/
│   ├── arenas/
│   ├── effects/
│   └── ui/
└── resources/
    ├── fighters/
    ├── abilities/
    ├── arenas/
    └── synergies/
```

---

## Core Systems

### 1. Fighter Stats

```gdscript
extends Resource
class_name FighterStats

signal health_changed(current: float, maximum: float)
signal power_changed(current: float, maximum: float)
signal stat_modified(stat_name: String, new_value: float)
signal fighter_defeated()

# Identity
@export var fighter_id: String
@export var display_name: String
@export var fighter_class: FighterClass
@export var rarity: int = 3  # 1-6 stars

enum FighterClass { BRAWLER, SPEEDSTER, TANK, TECH, MYSTIC, COSMIC }

# Base Stats (at Rank 1, Level 1)
@export var base_health: float = 1000.0
@export var base_attack: float = 100.0
@export var base_armor: float = 50.0
@export var base_crit_rate: float = 0.10
@export var base_crit_damage: float = 1.5
@export var base_block_proficiency: float = 0.50

# Current State
var current_health: float
var current_power: float = 0.0
var max_power: float = 100.0

# Progression
var level: int = 1
var max_level: int = 10
var rank: int = 1
var max_rank: int = 5
var signature_level: int = 0  # 0 = not awakened

# Stat modifiers from equipment/synergies
var stat_modifiers: Dictionary = {}

# Derived stats with level/rank scaling
var health: float:
    get: return _calculate_stat(base_health, "health")
var attack: float:
    get: return _calculate_stat(base_attack, "attack")
var armor: float:
    get: return _calculate_stat(base_armor, "armor")
var crit_rate: float:
    get: return clampf(base_crit_rate + stat_modifiers.get("crit_rate", 0.0), 0.0, 0.75)
var crit_damage: float:
    get: return base_crit_damage + stat_modifiers.get("crit_damage", 0.0)
var block_proficiency: float:
    get: return clampf(base_block_proficiency + stat_modifiers.get("block_proficiency", 0.0), 0.0, 0.95)

func _calculate_stat(base: float, stat_name: String) -> float:
    var level_mult = 1.0 + (level - 1) * 0.05
    var rank_mult = 1.0 + (rank - 1) * 0.25
    var rarity_mult = 1.0 + (rarity - 1) * 0.20
    var modifier = stat_modifiers.get(stat_name, 0.0)
    return base * level_mult * rank_mult * rarity_mult + modifier

func initialize() -> void:
    current_health = health
    current_power = 0.0
    max_level = 10 + (rank - 1) * 10  # Rank 1: 10, Rank 5: 50

func take_damage(amount: float, is_blocked: bool = false) -> float:
    var actual_damage = amount

    if is_blocked:
        actual_damage *= (1.0 - block_proficiency)

    # Armor reduction
    var armor_reduction = armor / (armor + 500.0)
    actual_damage *= (1.0 - armor_reduction)

    actual_damage = maxf(actual_damage, 1.0)
    current_health -= actual_damage

    health_changed.emit(current_health, health)

    if current_health <= 0:
        current_health = 0
        fighter_defeated.emit()

    return actual_damage

func heal(amount: float) -> void:
    current_health = minf(current_health + amount, health)
    health_changed.emit(current_health, health)

func add_power(amount: float) -> void:
    current_power = minf(current_power + amount, max_power)
    power_changed.emit(current_power, max_power)

func use_power(amount: float) -> bool:
    if current_power < amount:
        return false
    current_power -= amount
    power_changed.emit(current_power, max_power)
    return true

func add_modifier(stat_name: String, value: float) -> void:
    stat_modifiers[stat_name] = stat_modifiers.get(stat_name, 0.0) + value
    stat_modified.emit(stat_name, get(stat_name))

func clear_modifiers() -> void:
    stat_modifiers.clear()

func get_power_level() -> int:
    return int(health / 10.0 + attack * 5.0 + armor * 2.0)
```

### 2. Fighter Controller

```gdscript
extends CharacterBody2D
class_name FighterController

signal attack_started(attack_type: String)
signal attack_landed(target: FighterController, damage: float, is_crit: bool)
signal combo_completed(combo_count: int)
signal special_activated(special_level: int)
signal state_changed(new_state: FighterState)
signal tagged_out()
signal tagged_in()

enum FighterState { IDLE, WALKING, ATTACKING, BLOCKING, STUNNED, KNOCKED_DOWN, SPECIAL, DEFEATED }
enum AttackType { LIGHT, MEDIUM, HEAVY, SPECIAL_1, SPECIAL_2, SPECIAL_3 }

@export var stats: FighterStats
@export var move_speed: float = 300.0
@export var dash_speed: float = 600.0

# State
var current_state: FighterState = FighterState.IDLE
var facing_right: bool = true
var is_player_controlled: bool = true
var opponent: FighterController

# Combat state
var is_attacking: bool = false
var is_blocking: bool = false
var can_act: bool = true
var invincible: bool = false

# Combo tracking
var combo_system: ComboSystem
var special_meter: SpecialMeter
var current_combo: Array[AttackType] = []
var combo_window_timer: float = 0.0
var combo_window_duration: float = 0.5

# Input buffer
var input_buffer: Array[Dictionary] = []
var buffer_duration: float = 0.15

# Hitbox/Hurtbox
@onready var sprite: AnimatedSprite2D = $AnimatedSprite2D
@onready var hitbox: Area2D = $Hitbox
@onready var hurtbox: Area2D = $Hurtbox
@onready var collision: CollisionShape2D = $CollisionShape2D

# Attack data
var attack_data: Dictionary = {
    AttackType.LIGHT: {
        "damage_mult": 1.0,
        "power_gain": 3.0,
        "startup": 0.1,
        "active": 0.1,
        "recovery": 0.15,
        "stun": 0.2,
        "hitstun": 0.15,
        "can_chain": true
    },
    AttackType.MEDIUM: {
        "damage_mult": 1.5,
        "power_gain": 5.0,
        "startup": 0.15,
        "active": 0.15,
        "recovery": 0.25,
        "stun": 0.3,
        "hitstun": 0.25,
        "can_chain": true
    },
    AttackType.HEAVY: {
        "damage_mult": 2.5,
        "power_gain": 8.0,
        "startup": 0.25,
        "active": 0.2,
        "recovery": 0.4,
        "stun": 0.5,
        "hitstun": 0.4,
        "can_chain": false
    }
}

func _ready() -> void:
    stats.initialize()
    combo_system = ComboSystem.new()
    special_meter = SpecialMeter.new()

    hitbox.monitoring = false
    hitbox.area_entered.connect(_on_hitbox_area_entered)

    stats.fighter_defeated.connect(_on_defeated)

func _physics_process(delta: float) -> void:
    if current_state == FighterState.DEFEATED:
        return

    _process_input_buffer(delta)
    _process_combo_window(delta)

    if is_player_controlled:
        _handle_player_input()

    _update_facing()
    move_and_slide()

func _handle_player_input() -> void:
    if not can_act:
        return

    # Movement
    if current_state == FighterState.IDLE or current_state == FighterState.WALKING:
        var input_dir = Input.get_axis("move_left", "move_right")
        velocity.x = input_dir * move_speed

        if input_dir != 0:
            _set_state(FighterState.WALKING)
        else:
            _set_state(FighterState.IDLE)

    # Blocking
    if Input.is_action_pressed("block"):
        _start_block()
    elif is_blocking:
        _end_block()

    # Attacks
    if Input.is_action_just_pressed("light_attack"):
        _buffer_input(AttackType.LIGHT)
    elif Input.is_action_just_pressed("medium_attack"):
        _buffer_input(AttackType.MEDIUM)
    elif Input.is_action_just_pressed("heavy_attack"):
        _buffer_input(AttackType.HEAVY)

    # Specials
    if Input.is_action_just_pressed("special_1") and stats.current_power >= 33:
        _activate_special(1)
    elif Input.is_action_just_pressed("special_2") and stats.current_power >= 66:
        _activate_special(2)
    elif Input.is_action_just_pressed("special_3") and stats.current_power >= 100:
        _activate_special(3)

    # Dash
    if Input.is_action_just_pressed("dash_forward"):
        _perform_dash(1)
    elif Input.is_action_just_pressed("dash_back"):
        _perform_dash(-1)

func _buffer_input(attack_type: AttackType) -> void:
    input_buffer.append({
        "type": attack_type,
        "time": buffer_duration
    })

func _process_input_buffer(delta: float) -> void:
    for i in range(input_buffer.size() - 1, -1, -1):
        input_buffer[i].time -= delta
        if input_buffer[i].time <= 0:
            input_buffer.remove_at(i)

    if can_act and not is_attacking and input_buffer.size() > 0:
        var next_input = input_buffer.pop_front()
        _perform_attack(next_input.type)

func _process_combo_window(delta: float) -> void:
    if combo_window_timer > 0:
        combo_window_timer -= delta
        if combo_window_timer <= 0:
            _reset_combo()

func _perform_attack(attack_type: AttackType) -> void:
    if not can_act or is_blocking:
        return

    var data = attack_data.get(attack_type)
    if data == null:
        return

    # Check if can chain from current combo
    if current_combo.size() > 0:
        var last_attack = attack_data.get(current_combo[-1])
        if not last_attack.can_chain:
            return

    is_attacking = true
    can_act = false
    _set_state(FighterState.ATTACKING)

    current_combo.append(attack_type)
    combo_window_timer = combo_window_duration

    attack_started.emit(_get_attack_name(attack_type))

    # Animation phases
    await _attack_startup(data.startup)

    hitbox.monitoring = true
    await _attack_active(data.active, attack_type)
    hitbox.monitoring = false

    await _attack_recovery(data.recovery)

    is_attacking = false
    can_act = true

    if current_combo.size() >= 5:
        combo_completed.emit(current_combo.size())
        _reset_combo()

func _attack_startup(duration: float) -> void:
    sprite.play("attack_startup")
    await get_tree().create_timer(duration).timeout

func _attack_active(duration: float, attack_type: AttackType) -> void:
    sprite.play("attack_active")
    await get_tree().create_timer(duration).timeout

func _attack_recovery(duration: float) -> void:
    sprite.play("attack_recovery")
    await get_tree().create_timer(duration).timeout
    sprite.play("idle")

func _on_hitbox_area_entered(area: Area2D) -> void:
    if area.get_parent() == self:
        return

    var target = area.get_parent() as FighterController
    if target == null or target == self:
        return

    var attack_type = current_combo[-1] if current_combo.size() > 0 else AttackType.LIGHT
    var damage_result = DamageCalculation.calculate_damage(stats, target.stats, attack_data[attack_type])

    var is_blocked = target.is_blocking and _is_facing_attacker(target)
    var actual_damage = target.receive_damage(damage_result.damage, is_blocked, damage_result.is_crit)

    # Power gain
    var power_gain = attack_data[attack_type].power_gain
    stats.add_power(power_gain)
    target.stats.add_power(power_gain * 0.33)  # Defender gains less

    attack_landed.emit(target, actual_damage, damage_result.is_crit)

    # Apply hitstun to target
    if not is_blocked:
        target.apply_hitstun(attack_data[attack_type].hitstun)

func receive_damage(amount: float, is_blocked: bool, is_crit: bool) -> float:
    if invincible:
        return 0.0

    var actual = stats.take_damage(amount, is_blocked)

    if is_blocked:
        sprite.play("block_hit")
    elif is_crit:
        sprite.play("hit_heavy")
    else:
        sprite.play("hit_light")

    return actual

func apply_hitstun(duration: float) -> void:
    if is_blocking:
        return

    can_act = false
    _set_state(FighterState.STUNNED)

    await get_tree().create_timer(duration).timeout

    if current_state == FighterState.STUNNED:
        can_act = true
        _set_state(FighterState.IDLE)

func _start_block() -> void:
    if is_attacking:
        return
    is_blocking = true
    _set_state(FighterState.BLOCKING)
    sprite.play("block")

func _end_block() -> void:
    is_blocking = false
    _set_state(FighterState.IDLE)
    sprite.play("idle")

func _perform_dash(direction: int) -> void:
    if not can_act:
        return

    can_act = false
    invincible = true

    var actual_dir = direction
    if not facing_right:
        actual_dir *= -1

    velocity.x = actual_dir * dash_speed
    sprite.play("dash")

    await get_tree().create_timer(0.2).timeout

    velocity.x = 0
    invincible = false
    can_act = true

func _activate_special(level: int) -> void:
    var power_cost = level * 33.0
    if not stats.use_power(power_cost):
        return

    can_act = false
    _set_state(FighterState.SPECIAL)
    special_activated.emit(level)

    # Special attack animation and damage
    sprite.play("special_%d" % level)

    await get_tree().create_timer(0.3).timeout  # Startup

    var damage_mult = 2.0 + level * 1.5
    var targets = _get_targets_in_range(150.0 + level * 50.0)

    for target in targets:
        var damage = stats.attack * damage_mult
        target.receive_damage(damage, false, false)
        target.apply_hitstun(0.5 + level * 0.2)

    await sprite.animation_finished

    can_act = true
    _set_state(FighterState.IDLE)

func _reset_combo() -> void:
    current_combo.clear()
    combo_system.reset()

func _set_state(new_state: FighterState) -> void:
    if current_state != new_state:
        current_state = new_state
        state_changed.emit(new_state)

func _update_facing() -> void:
    if opponent:
        facing_right = global_position.x < opponent.global_position.x
        sprite.flip_h = not facing_right

func _is_facing_attacker(attacker: FighterController) -> bool:
    var to_attacker = attacker.global_position.x - global_position.x
    return (to_attacker > 0 and facing_right) or (to_attacker < 0 and not facing_right)

func _get_targets_in_range(range: float) -> Array[FighterController]:
    var targets: Array[FighterController] = []
    if opponent and global_position.distance_to(opponent.global_position) <= range:
        targets.append(opponent)
    return targets

func _get_attack_name(attack_type: AttackType) -> String:
    match attack_type:
        AttackType.LIGHT: return "light"
        AttackType.MEDIUM: return "medium"
        AttackType.HEAVY: return "heavy"
        _: return "unknown"

func _on_defeated() -> void:
    _set_state(FighterState.DEFEATED)
    can_act = false
    sprite.play("defeat")
    collision.set_deferred("disabled", true)

func tag_out() -> void:
    tagged_out.emit()
    set_physics_process(false)
    visible = false

func tag_in(position: Vector2) -> void:
    global_position = position
    visible = true
    set_physics_process(true)
    stats.initialize()  # Partial recovery handled by TagTeamManager
    tagged_in.emit()
```

### 3. Combo System

```gdscript
extends RefCounted
class_name ComboSystem

signal combo_extended(count: int)
signal combo_dropped()
signal special_combo_triggered(combo_name: String)

# Combo definitions
const COMBO_ROUTES: Dictionary = {
    "basic_5": ["L", "L", "L", "L", "L"],
    "mlllm": ["M", "L", "L", "L", "M"],
    "launcher": ["L", "L", "M", "H"],
    "heavy_ender": ["L", "M", "H"],
    "special_cancel": ["L", "L", "L", "S1"],
}

var current_inputs: Array[String] = []
var combo_count: int = 0
var damage_scaling: float = 1.0
var hitstun_scaling: float = 1.0

# Scaling values per hit
const DAMAGE_SCALE_PER_HIT: float = 0.9  # 10% reduction per hit
const MIN_DAMAGE_SCALE: float = 0.3
const HITSTUN_SCALE_PER_HIT: float = 0.95
const MIN_HITSTUN_SCALE: float = 0.5

func add_input(input: String) -> Dictionary:
    current_inputs.append(input)
    combo_count += 1

    # Update scaling
    damage_scaling = maxf(pow(DAMAGE_SCALE_PER_HIT, combo_count - 1), MIN_DAMAGE_SCALE)
    hitstun_scaling = maxf(pow(HITSTUN_SCALE_PER_HIT, combo_count - 1), MIN_HITSTUN_SCALE)

    combo_extended.emit(combo_count)

    # Check for special combos
    var matched_combo = _check_combo_routes()

    return {
        "combo_count": combo_count,
        "damage_scale": damage_scaling,
        "hitstun_scale": hitstun_scaling,
        "special_combo": matched_combo
    }

func _check_combo_routes() -> String:
    for combo_name in COMBO_ROUTES:
        var route = COMBO_ROUTES[combo_name]
        if _matches_route(route):
            special_combo_triggered.emit(combo_name)
            return combo_name
    return ""

func _matches_route(route: Array) -> bool:
    if current_inputs.size() < route.size():
        return false

    var start_index = current_inputs.size() - route.size()
    for i in range(route.size()):
        if current_inputs[start_index + i] != route[i]:
            return false
    return true

func get_damage_multiplier() -> float:
    return damage_scaling

func get_hitstun_multiplier() -> float:
    return hitstun_scaling

func reset() -> void:
    current_inputs.clear()
    combo_count = 0
    damage_scaling = 1.0
    hitstun_scaling = 1.0
    combo_dropped.emit()

func get_combo_string() -> String:
    return " -> ".join(current_inputs)
```

### 4. Special Meter

```gdscript
extends RefCounted
class_name SpecialMeter

signal power_changed(current: float, maximum: float)
signal threshold_reached(level: int)

const MAX_POWER: float = 100.0
const THRESHOLD_1: float = 33.0
const THRESHOLD_2: float = 66.0
const THRESHOLD_3: float = 100.0

var current_power: float = 0.0
var power_gain_rate: float = 1.0  # Multiplier for power gain
var power_loss_rate: float = 0.0  # Power drain per second (for debuffs)

# Track thresholds to emit signals only once
var reached_thresholds: Array[int] = []

func add_power(amount: float) -> void:
    var old_power = current_power
    current_power = clampf(current_power + amount * power_gain_rate, 0.0, MAX_POWER)

    power_changed.emit(current_power, MAX_POWER)
    _check_thresholds(old_power, current_power)

func drain_power(amount: float) -> void:
    current_power = maxf(current_power - amount, 0.0)
    power_changed.emit(current_power, MAX_POWER)

    # Reset thresholds if we drop below them
    if current_power < THRESHOLD_1:
        reached_thresholds.erase(1)
    if current_power < THRESHOLD_2:
        reached_thresholds.erase(2)
    if current_power < THRESHOLD_3:
        reached_thresholds.erase(3)

func use_power(level: int) -> bool:
    var cost = _get_threshold_cost(level)
    if current_power < cost:
        return false

    current_power -= cost
    power_changed.emit(current_power, MAX_POWER)

    # Reset appropriate thresholds
    reached_thresholds.erase(level)
    if level >= 2:
        reached_thresholds.erase(2)
    if level >= 3:
        reached_thresholds.erase(3)

    return true

func _get_threshold_cost(level: int) -> float:
    match level:
        1: return THRESHOLD_1
        2: return THRESHOLD_2
        3: return THRESHOLD_3
    return 0.0

func _check_thresholds(old: float, new: float) -> void:
    if old < THRESHOLD_1 and new >= THRESHOLD_1 and 1 not in reached_thresholds:
        reached_thresholds.append(1)
        threshold_reached.emit(1)
    if old < THRESHOLD_2 and new >= THRESHOLD_2 and 2 not in reached_thresholds:
        reached_thresholds.append(2)
        threshold_reached.emit(2)
    if old < THRESHOLD_3 and new >= THRESHOLD_3 and 3 not in reached_thresholds:
        reached_thresholds.append(3)
        threshold_reached.emit(3)

func can_use_special(level: int) -> bool:
    return current_power >= _get_threshold_cost(level)

func get_available_specials() -> Array[int]:
    var available: Array[int] = []
    if current_power >= THRESHOLD_1:
        available.append(1)
    if current_power >= THRESHOLD_2:
        available.append(2)
    if current_power >= THRESHOLD_3:
        available.append(3)
    return available

func update(delta: float) -> void:
    if power_loss_rate > 0:
        drain_power(power_loss_rate * delta)

func reset() -> void:
    current_power = 0.0
    reached_thresholds.clear()
    power_changed.emit(current_power, MAX_POWER)

func set_power_gain_modifier(multiplier: float) -> void:
    power_gain_rate = multiplier

func set_power_loss_rate(rate: float) -> void:
    power_loss_rate = rate
```

### 5. Tag Team Manager

```gdscript
extends Node
class_name TagTeamManager

signal fighter_tagged_in(fighter: FighterController)
signal fighter_tagged_out(fighter: FighterController)
signal team_defeated(team_index: int)
signal assist_available(team_index: int)
signal assist_used(team_index: int, fighter: FighterController)

const MAX_TEAM_SIZE: int = 3
const TAG_COOLDOWN: float = 12.0
const ASSIST_COOLDOWN: float = 20.0
const BENCH_HEALTH_REGEN_RATE: float = 0.01  # 1% per second
const BENCH_POWER_REGEN_RATE: float = 0.02  # 2% per second
const MAX_BENCH_REGEN: float = 0.5  # Max 50% recovery

# Team data
var teams: Array[Array] = [[], []]  # Array of FighterController arrays
var active_fighters: Array[FighterController] = [null, null]
var tag_cooldowns: Array[float] = [0.0, 0.0]
var assist_cooldowns: Array[float] = [0.0, 0.0]

# Bench recovery tracking
var bench_health_recovered: Dictionary = {}  # fighter -> amount recovered

func _process(delta: float) -> void:
    _update_cooldowns(delta)
    _update_bench_recovery(delta)

func setup_teams(team1: Array[FighterController], team2: Array[FighterController]) -> void:
    teams[0] = team1
    teams[1] = team2

    # Set first fighters as active
    if team1.size() > 0:
        active_fighters[0] = team1[0]
        _setup_fighter(team1[0], 0)
    if team2.size() > 0:
        active_fighters[1] = team2[0]
        _setup_fighter(team2[0], 1)

    # Initialize bench tracking
    for team in teams:
        for fighter in team:
            bench_health_recovered[fighter] = 0.0

func _setup_fighter(fighter: FighterController, team_index: int) -> void:
    fighter.stats.fighter_defeated.connect(_on_fighter_defeated.bind(fighter, team_index))

func _update_cooldowns(delta: float) -> void:
    for i in range(2):
        if tag_cooldowns[i] > 0:
            tag_cooldowns[i] -= delta
        if assist_cooldowns[i] > 0:
            assist_cooldowns[i] -= delta
            if assist_cooldowns[i] <= 0:
                assist_available.emit(i)

func _update_bench_recovery(delta: float) -> void:
    for team_index in range(2):
        for fighter in teams[team_index]:
            if fighter == active_fighters[team_index]:
                continue  # Skip active fighter

            if fighter.stats.current_health <= 0:
                continue  # Skip defeated fighters

            # Health recovery
            var health_to_recover = fighter.stats.health * BENCH_HEALTH_REGEN_RATE * delta
            var max_recovery = fighter.stats.health * MAX_BENCH_REGEN

            if bench_health_recovered[fighter] < max_recovery:
                var actual_recovery = minf(health_to_recover, max_recovery - bench_health_recovered[fighter])
                fighter.stats.heal(actual_recovery)
                bench_health_recovered[fighter] += actual_recovery

            # Power recovery
            fighter.stats.add_power(BENCH_POWER_REGEN_RATE * delta * 100.0)

func can_tag(team_index: int) -> bool:
    if tag_cooldowns[team_index] > 0:
        return false

    # Check if there's a valid fighter to tag in
    for fighter in teams[team_index]:
        if fighter != active_fighters[team_index] and fighter.stats.current_health > 0:
            return true

    return false

func perform_tag(team_index: int, target_fighter: FighterController = null) -> bool:
    if not can_tag(team_index):
        return false

    var current = active_fighters[team_index]
    var next_fighter: FighterController = null

    if target_fighter and target_fighter in teams[team_index]:
        next_fighter = target_fighter
    else:
        # Auto-select next available fighter
        next_fighter = _get_next_available_fighter(team_index)

    if next_fighter == null or next_fighter.stats.current_health <= 0:
        return false

    # Perform the tag
    var tag_position = current.global_position

    current.tag_out()
    fighter_tagged_out.emit(current)

    next_fighter.tag_in(tag_position)
    active_fighters[team_index] = next_fighter
    fighter_tagged_in.emit(next_fighter)

    # Reset bench recovery for the new benched fighter
    bench_health_recovered[current] = 0.0

    # Start cooldown
    tag_cooldowns[team_index] = TAG_COOLDOWN

    return true

func _get_next_available_fighter(team_index: int) -> FighterController:
    var current_index = teams[team_index].find(active_fighters[team_index])
    var team_size = teams[team_index].size()

    for i in range(1, team_size):
        var next_index = (current_index + i) % team_size
        var fighter = teams[team_index][next_index]
        if fighter.stats.current_health > 0:
            return fighter

    return null

func can_assist(team_index: int) -> bool:
    return assist_cooldowns[team_index] <= 0

func perform_assist(team_index: int) -> bool:
    if not can_assist(team_index):
        return false

    var assist_fighter = _get_next_available_fighter(team_index)
    if assist_fighter == null:
        return false

    # Spawn assist attack
    _spawn_assist_attack(team_index, assist_fighter)
    assist_used.emit(team_index, assist_fighter)

    assist_cooldowns[team_index] = ASSIST_COOLDOWN
    return true

func _spawn_assist_attack(team_index: int, fighter: FighterController) -> void:
    # Create temporary assist attack at active fighter's position
    var active = active_fighters[team_index]
    var direction = 1 if active.facing_right else -1

    # This would spawn an assist projectile or perform assist attack
    # Implementation depends on specific assist type

func _on_fighter_defeated(fighter: FighterController, team_index: int) -> void:
    # Auto-tag if possible
    if not perform_tag(team_index):
        # Check if entire team is defeated
        var all_defeated = true
        for f in teams[team_index]:
            if f.stats.current_health > 0:
                all_defeated = false
                break

        if all_defeated:
            team_defeated.emit(team_index)

func get_team_status(team_index: int) -> Array[Dictionary]:
    var status: Array[Dictionary] = []
    for fighter in teams[team_index]:
        status.append({
            "fighter": fighter,
            "health_percent": fighter.stats.current_health / fighter.stats.health,
            "power_percent": fighter.stats.current_power / fighter.stats.max_power,
            "is_active": fighter == active_fighters[team_index],
            "is_defeated": fighter.stats.current_health <= 0
        })
    return status

func get_remaining_fighters(team_index: int) -> int:
    var count = 0
    for fighter in teams[team_index]:
        if fighter.stats.current_health > 0:
            count += 1
    return count
```

### 6. Damage Calculation

```gdscript
extends RefCounted
class_name DamageCalculation

# Damage result structure
class DamageResult:
    var damage: float
    var is_crit: bool
    var damage_type: String
    var effects: Array[String]

# Class advantage multipliers
const CLASS_ADVANTAGE: Dictionary = {
    "BRAWLER": "SPEEDSTER",
    "SPEEDSTER": "TANK",
    "TANK": "BRAWLER",
    "TECH": "MYSTIC",
    "MYSTIC": "COSMIC",
    "COSMIC": "TECH"
}
const CLASS_ADVANTAGE_MULT: float = 1.2
const CLASS_DISADVANTAGE_MULT: float = 0.8

static func calculate_damage(attacker: FighterStats, defender: FighterStats,
                             attack_data: Dictionary, combo_scaling: float = 1.0) -> DamageResult:
    var result = DamageResult.new()

    # Base damage
    var base_damage = attacker.attack * attack_data.get("damage_mult", 1.0)

    # Critical check
    result.is_crit = randf() < attacker.crit_rate
    if result.is_crit:
        base_damage *= attacker.crit_damage

    # Class advantage
    var class_mult = _get_class_multiplier(attacker.fighter_class, defender.fighter_class)
    base_damage *= class_mult

    # Combo scaling
    base_damage *= combo_scaling

    # Variance (+-10%)
    base_damage *= randf_range(0.9, 1.1)

    result.damage = maxf(base_damage, 1.0)
    result.damage_type = attack_data.get("damage_type", "physical")
    result.effects = _get_attack_effects(attack_data)

    return result

static func _get_class_multiplier(attacker_class: FighterStats.FighterClass,
                                   defender_class: FighterStats.FighterClass) -> float:
    var attacker_name = FighterStats.FighterClass.keys()[attacker_class]
    var defender_name = FighterStats.FighterClass.keys()[defender_class]

    if CLASS_ADVANTAGE.get(attacker_name) == defender_name:
        return CLASS_ADVANTAGE_MULT
    elif CLASS_ADVANTAGE.get(defender_name) == attacker_name:
        return CLASS_DISADVANTAGE_MULT

    return 1.0

static func _get_attack_effects(attack_data: Dictionary) -> Array[String]:
    var effects: Array[String] = []

    if attack_data.get("causes_bleed", false):
        effects.append("bleed")
    if attack_data.get("causes_stun", false):
        effects.append("stun")
    if attack_data.get("armor_break", false):
        effects.append("armor_break")
    if attack_data.get("power_drain", false):
        effects.append("power_drain")

    return effects

static func calculate_special_damage(attacker: FighterStats, defender: FighterStats,
                                      special_level: int) -> DamageResult:
    var result = DamageResult.new()

    # Base damage scales heavily with special level
    var level_multipliers = [2.5, 4.0, 7.0]
    var base_damage = attacker.attack * level_multipliers[special_level - 1]

    # Specials always have a chance to crit
    result.is_crit = randf() < attacker.crit_rate
    if result.is_crit:
        base_damage *= attacker.crit_damage

    # Class advantage still applies
    var class_mult = _get_class_multiplier(attacker.fighter_class, defender.fighter_class)
    base_damage *= class_mult

    result.damage = base_damage
    result.damage_type = "special"

    # Higher level specials have guaranteed effects
    if special_level >= 2:
        result.effects.append("armor_break")
    if special_level >= 3:
        result.effects.append("stun")

    return result

static func calculate_block_damage(original_damage: float, block_proficiency: float) -> float:
    return original_damage * (1.0 - block_proficiency)

static func calculate_dot_damage(attacker: FighterStats, dot_type: String, stacks: int = 1) -> float:
    var base_damage = 0.0

    match dot_type:
        "bleed":
            base_damage = attacker.attack * 0.3
        "poison":
            base_damage = attacker.attack * 0.25
        "shock":
            base_damage = attacker.attack * 0.35
        "incinerate":
            base_damage = attacker.attack * 0.4

    return base_damage * stacks
```

### 7. AI Opponent

```gdscript
extends Node
class_name AIOpponent

signal action_decided(action: String)

enum Difficulty { EASY, MEDIUM, HARD, NIGHTMARE }
enum AIState { NEUTRAL, AGGRESSIVE, DEFENSIVE, PRESSURED }

@export var difficulty: Difficulty = Difficulty.MEDIUM
@export var fighter: FighterController

var current_state: AIState = AIState.NEUTRAL
var reaction_time: float = 0.3
var decision_timer: float = 0.0
var pending_action: String = ""

# Difficulty settings
var settings: Dictionary = {
    Difficulty.EASY: {
        "reaction_time": 0.5,
        "block_chance": 0.3,
        "parry_chance": 0.05,
        "combo_length": 3,
        "special_usage": 0.3,
        "aggression": 0.4
    },
    Difficulty.MEDIUM: {
        "reaction_time": 0.3,
        "block_chance": 0.5,
        "parry_chance": 0.15,
        "combo_length": 4,
        "special_usage": 0.5,
        "aggression": 0.5
    },
    Difficulty.HARD: {
        "reaction_time": 0.15,
        "block_chance": 0.7,
        "parry_chance": 0.3,
        "combo_length": 5,
        "special_usage": 0.7,
        "aggression": 0.6
    },
    Difficulty.NIGHTMARE: {
        "reaction_time": 0.05,
        "block_chance": 0.9,
        "parry_chance": 0.5,
        "combo_length": 5,
        "special_usage": 0.9,
        "aggression": 0.7
    }
}

var opponent: FighterController
var current_combo_count: int = 0

func _ready() -> void:
    reaction_time = settings[difficulty].reaction_time

func _process(delta: float) -> void:
    if fighter == null or fighter.current_state == FighterController.FighterState.DEFEATED:
        return

    _update_ai_state()
    _process_decision(delta)

func set_opponent(target: FighterController) -> void:
    opponent = target
    fighter.opponent = target

func _update_ai_state() -> void:
    if opponent == null:
        current_state = AIState.NEUTRAL
        return

    var health_percent = fighter.stats.current_health / fighter.stats.health
    var opponent_health_percent = opponent.stats.current_health / opponent.stats.health
    var distance = fighter.global_position.distance_to(opponent.global_position)

    # State transitions based on conditions
    if health_percent < 0.3:
        current_state = AIState.DEFENSIVE
    elif opponent_health_percent < 0.3:
        current_state = AIState.AGGRESSIVE
    elif opponent.is_attacking:
        current_state = AIState.PRESSURED
    else:
        current_state = AIState.NEUTRAL

func _process_decision(delta: float) -> void:
    decision_timer -= delta

    if decision_timer <= 0:
        _make_decision()
        decision_timer = reaction_time + randf_range(-0.05, 0.1)

func _make_decision() -> void:
    if not fighter.can_act:
        return

    var config = settings[difficulty]
    var distance = _get_distance_to_opponent()

    match current_state:
        AIState.NEUTRAL:
            _decide_neutral(config, distance)
        AIState.AGGRESSIVE:
            _decide_aggressive(config, distance)
        AIState.DEFENSIVE:
            _decide_defensive(config, distance)
        AIState.PRESSURED:
            _decide_pressured(config)

func _decide_neutral(config: Dictionary, distance: float) -> void:
    if distance > 150:
        _execute_action("move_forward")
    elif randf() < config.aggression:
        _decide_attack(config)
    else:
        if randf() < 0.3:
            _execute_action("move_back")
        else:
            _execute_action("idle")

func _decide_aggressive(config: Dictionary, distance: float) -> void:
    if distance > 100:
        _execute_action("dash_forward")
    else:
        _decide_attack(config)

func _decide_defensive(config: Dictionary, distance: float) -> void:
    if distance < 100:
        _execute_action("move_back")
    elif fighter.stats.current_power >= 33 and randf() < config.special_usage:
        _use_best_special()
    else:
        _execute_action("block")

func _decide_pressured(config: Dictionary) -> void:
    var roll = randf()

    if roll < config.parry_chance:
        _execute_action("parry")
    elif roll < config.parry_chance + config.block_chance:
        _execute_action("block")
    else:
        _execute_action("evade")

func _decide_attack(config: Dictionary) -> void:
    # Check if should use special
    if fighter.stats.current_power >= 33 and randf() < config.special_usage:
        _use_best_special()
        return

    # Continue or start combo
    if current_combo_count < config.combo_length:
        var attack_roll = randf()
        if attack_roll < 0.6:
            _execute_action("light_attack")
        elif attack_roll < 0.85:
            _execute_action("medium_attack")
        else:
            _execute_action("heavy_attack")

        current_combo_count += 1
    else:
        current_combo_count = 0
        _execute_action("idle")

func _use_best_special() -> void:
    var power = fighter.stats.current_power

    if power >= 100:
        _execute_action("special_3")
    elif power >= 66:
        _execute_action("special_2")
    elif power >= 33:
        _execute_action("special_1")

func _execute_action(action: String) -> void:
    pending_action = action
    action_decided.emit(action)

    match action:
        "idle":
            pass
        "move_forward":
            fighter.velocity.x = fighter.move_speed if fighter.facing_right else -fighter.move_speed
        "move_back":
            fighter.velocity.x = -fighter.move_speed if fighter.facing_right else fighter.move_speed
        "dash_forward":
            fighter._perform_dash(1)
        "light_attack":
            fighter._perform_attack(FighterController.AttackType.LIGHT)
        "medium_attack":
            fighter._perform_attack(FighterController.AttackType.MEDIUM)
        "heavy_attack":
            fighter._perform_attack(FighterController.AttackType.HEAVY)
        "block":
            fighter._start_block()
        "evade":
            fighter._perform_dash(-1)
        "special_1":
            fighter._activate_special(1)
        "special_2":
            fighter._activate_special(2)
        "special_3":
            fighter._activate_special(3)

func _get_distance_to_opponent() -> float:
    if opponent == null:
        return 999.0
    return fighter.global_position.distance_to(opponent.global_position)

func reset_combo() -> void:
    current_combo_count = 0
```

---

## Scene Structure

```
FightingArena (Main Scene)
├── Background
│   └── ParallaxBackground
├── Stage
│   ├── Floor (StaticBody2D)
│   └── Boundaries (StaticBody2D)
├── Fighters
│   ├── Player1 (FighterController)
│   │   ├── AnimatedSprite2D
│   │   ├── CollisionShape2D
│   │   ├── Hitbox (Area2D)
│   │   │   └── CollisionShape2D
│   │   └── Hurtbox (Area2D)
│   │       └── CollisionShape2D
│   └── Player2 (FighterController)
│       └── (same structure)
├── Effects
│   ├── HitEffects (Node2D)
│   └── SpecialEffects (Node2D)
├── TagTeamManager
└── AIOpponent (if vs AI)

FighterController (Node Structure)
├── AnimatedSprite2D
├── CollisionShape2D (body)
├── Hitbox (Area2D)
│   └── CollisionShape2D (attack reach)
├── Hurtbox (Area2D)
│   └── CollisionShape2D (vulnerable area)
├── AudioStreamPlayer2D (attack sounds)
└── GPUParticles2D (hit effects)
```

---

## Data Formats

### Fighter Definition

```json
{
    "id": "iron_man_tech",
    "display_name": "Iron Man",
    "fighter_class": "TECH",
    "rarity": 5,
    "base_stats": {
        "health": 1500,
        "attack": 180,
        "armor": 75,
        "crit_rate": 0.15,
        "crit_damage": 1.6,
        "block_proficiency": 0.55
    },
    "abilities": {
        "passive": {
            "name": "Arc Reactor",
            "description": "Gain 15% more power from all sources",
            "effect": "power_gain_mult:1.15"
        },
        "special_1": {
            "name": "Repulsor Blast",
            "damage_mult": 2.5,
            "effects": ["armor_break"],
            "animation": "sp1_repulsor"
        },
        "special_2": {
            "name": "Unibeam",
            "damage_mult": 4.0,
            "effects": ["armor_break", "incinerate"],
            "animation": "sp2_unibeam"
        },
        "special_3": {
            "name": "House Party Protocol",
            "damage_mult": 7.5,
            "effects": ["stun", "power_drain"],
            "animation": "sp3_house_party"
        }
    },
    "signature_ability": {
        "name": "Armor Up",
        "description": "When below 50% health, gain Armor Up buff",
        "trigger": "health_below:0.5",
        "effect": "armor_buff:500:10"
    },
    "synergies": [
        {
            "partner": "war_machine",
            "name": "Friends",
            "bonus": "health:0.05"
        },
        {
            "partner": "captain_america",
            "name": "Rivals",
            "bonus": "attack:0.08"
        }
    ]
}
```

### Synergy Definition

```json
{
    "id": "avengers_team",
    "name": "Avengers",
    "members": ["iron_man", "captain_america", "thor", "hulk", "black_widow", "hawkeye"],
    "bonuses": [
        {
            "required": 2,
            "effect": "attack:0.05",
            "description": "+5% Attack for 2+ Avengers"
        },
        {
            "required": 3,
            "effect": "health:0.08",
            "description": "+8% Health for 3+ Avengers"
        },
        {
            "required": 5,
            "effect": "power_gain:0.15",
            "description": "+15% Power Gain for 5+ Avengers"
        }
    ]
}
```

---

## Testing Checklist

- [ ] Fighter movement and attacks respond correctly
- [ ] Combo system tracks hits and applies scaling
- [ ] Special meter fills and depletes properly
- [ ] Block and parry mechanics work with timing
- [ ] Tag system switches fighters correctly
- [ ] Bench recovery applies within limits
- [ ] AI opponent responds appropriately to difficulty
- [ ] Damage calculation includes class advantages
- [ ] Win/loss conditions trigger correctly
- [ ] All animations play and transition smoothly
- [ ] Status effects apply and expire properly
- [ ] Synergy bonuses calculate correctly

---

*This document provides gameplay implementation patterns for Fighting RPGs in Godot 4.6 / 4.7.*
