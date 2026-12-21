# Tactical Shooter Technical Design Document

> **Related:** See [mid-core__shooter__tactical-shooter_metagame.md](mid-core__shooter__tactical-shooter_metagame.md) for UI, progression, economy, and metagame systems.

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing a tactical shooter game in Godot 4.6 / 4.7 using GDScript.

---

## Directory Structure

```
res://
├── project.godot
├── scenes/
│   ├── main/
│   │   ├── game_manager.tscn
│   │   ├── round_controller.tscn
│   │   └── match_lobby.tscn
│   ├── player/
│   │   ├── tactical_player.tscn
│   │   ├── operator_base.tscn
│   │   └── player_camera.tscn
│   ├── weapons/
│   │   ├── weapon_base.tscn
│   │   └── weapons/
│   ├── equipment/
│   │   ├── grenade_base.tscn
│   │   ├── flashbang.tscn
│   │   ├── smoke.tscn
│   │   └── gadgets/
│   ├── objectives/
│   │   ├── bomb_objective.tscn
│   │   ├── hostage.tscn
│   │   └── secure_area.tscn
│   ├── environment/
│   │   ├── destructible_wall.tscn
│   │   ├── barricade.tscn
│   │   └── camera_system.tscn
│   └── ui/
│       ├── tactical_hud.tscn
│       ├── buy_menu.tscn
│       ├── operator_select.tscn
│       └── scoreboard.tscn
├── scripts/
│   ├── core/
│   │   ├── round_manager.gd
│   │   ├── economy_manager.gd
│   │   └── objective_controller.gd
│   ├── player/
│   │   ├── tactical_movement.gd
│   │   ├── cover_system.gd
│   │   └── operator_system.gd
│   ├── equipment/
│   │   ├── gadget_manager.gd
│   │   └── grenade_system.gd
│   └── objectives/
│       ├── bomb_defusal.gd
│       └── hostage_rescue.gd
├── resources/
│   ├── operators/
│   └── loadouts/
└── data/
    ├── operators.json
    ├── weapons.json
    └── economy.json
```

---

## Core Systems

### Tactical Movement

```gdscript
# scripts/player/tactical_movement.gd
class_name TacticalMovement
extends CharacterBody3D

signal stance_changed(stance: Stance)
signal leaning_changed(direction: int)
signal ads_changed(is_aiming: bool)

enum Stance { STANDING, CROUCHING, PRONE }
enum LeanDirection { NONE = 0, LEFT = -1, RIGHT = 1 }

@export_group("Movement Speeds")
@export var walk_speed: float = 4.0
@export var crouch_speed: float = 2.0
@export var prone_speed: float = 0.8
@export var sprint_speed: float = 6.5
@export var ads_speed_mult: float = 0.6

@export_group("Stance Settings")
@export var crouch_height: float = 1.2
@export var prone_height: float = 0.4
@export var standing_height: float = 1.8
@export var stance_transition_speed: float = 8.0

@export_group("Lean Settings")
@export var lean_angle: float = 15.0
@export var lean_offset: float = 0.3
@export var lean_speed: float = 10.0

@export_group("Camera")
@export var mouse_sensitivity: float = 0.002
@export var ads_sensitivity_mult: float = 0.7

@onready var head: Node3D = $Head
@onready var camera: Camera3D = $Head/Camera3D
@onready var standing_collision: CollisionShape3D = $StandingCollision
@onready var crouching_collision: CollisionShape3D = $CrouchingCollision
@onready var prone_collision: CollisionShape3D = $ProneCollision

var current_stance: Stance = Stance.STANDING
var target_height: float = 1.8
var current_lean: int = LeanDirection.NONE
var lean_progress: float = 0.0
var is_ads: bool = false
var is_sprinting: bool = false

var gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity")

func _ready() -> void:
    Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
    _update_collision_shapes()

func _unhandled_input(event: InputEvent) -> void:
    if event is InputEventMouseMotion:
        var sens = mouse_sensitivity
        if is_ads:
            sens *= ads_sensitivity_mult

        rotate_y(-event.relative.x * sens)
        head.rotate_x(-event.relative.y * sens)
        head.rotation.x = clamp(head.rotation.x, deg_to_rad(-89), deg_to_rad(89))

func _physics_process(delta: float) -> void:
    _apply_gravity(delta)
    _handle_stance_input()
    _handle_lean_input()
    _handle_ads_input()
    _handle_movement(delta)
    _update_stance_height(delta)
    _update_lean(delta)

    move_and_slide()

func _apply_gravity(delta: float) -> void:
    if not is_on_floor():
        velocity.y -= gravity * delta

func _handle_stance_input() -> void:
    if Input.is_action_just_pressed("crouch"):
        if current_stance == Stance.CROUCHING:
            _try_change_stance(Stance.STANDING)
        else:
            _change_stance(Stance.CROUCHING)

    if Input.is_action_just_pressed("prone"):
        if current_stance == Stance.PRONE:
            _try_change_stance(Stance.CROUCHING)
        else:
            _change_stance(Stance.PRONE)

func _try_change_stance(new_stance: Stance) -> bool:
    var target_h = standing_height if new_stance == Stance.STANDING else crouch_height

    if new_stance == Stance.STANDING and current_stance != Stance.STANDING:
        if not _can_stand(target_h):
            return false

    _change_stance(new_stance)
    return true

func _can_stand(height: float) -> bool:
    var space_state = get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(
        global_position + Vector3.UP * 0.5,
        global_position + Vector3.UP * height
    )
    query.exclude = [self]
    return not space_state.intersect_ray(query)

func _change_stance(new_stance: Stance) -> void:
    current_stance = new_stance

    match current_stance:
        Stance.STANDING:
            target_height = standing_height
        Stance.CROUCHING:
            target_height = crouch_height
        Stance.PRONE:
            target_height = prone_height

    _update_collision_shapes()
    stance_changed.emit(current_stance)

func _update_collision_shapes() -> void:
    standing_collision.disabled = current_stance != Stance.STANDING
    crouching_collision.disabled = current_stance != Stance.CROUCHING
    prone_collision.disabled = current_stance != Stance.PRONE

func _handle_lean_input() -> void:
    var new_lean = LeanDirection.NONE

    if Input.is_action_pressed("lean_left"):
        new_lean = LeanDirection.LEFT
    elif Input.is_action_pressed("lean_right"):
        new_lean = LeanDirection.RIGHT

    if new_lean != current_lean:
        current_lean = new_lean
        leaning_changed.emit(current_lean)

func _handle_ads_input() -> void:
    var was_ads = is_ads
    is_ads = Input.is_action_pressed("aim")

    if is_ads != was_ads:
        ads_changed.emit(is_ads)

func _handle_movement(delta: float) -> void:
    var input_dir = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
    var direction = (transform.basis * Vector3(input_dir.x, 0, input_dir.y)).normalized()

    is_sprinting = Input.is_action_pressed("sprint") and current_stance == Stance.STANDING and not is_ads

    var speed = _get_current_speed()

    if direction:
        velocity.x = direction.x * speed
        velocity.z = direction.z * speed
    else:
        velocity.x = move_toward(velocity.x, 0, speed * 5 * delta)
        velocity.z = move_toward(velocity.z, 0, speed * 5 * delta)

func _get_current_speed() -> float:
    var base_speed = walk_speed

    match current_stance:
        Stance.CROUCHING:
            base_speed = crouch_speed
        Stance.PRONE:
            base_speed = prone_speed

    if is_sprinting:
        base_speed = sprint_speed

    if is_ads:
        base_speed *= ads_speed_mult

    return base_speed

func _update_stance_height(delta: float) -> void:
    var current_height = head.position.y
    head.position.y = move_toward(current_height, target_height - 0.2, stance_transition_speed * delta)

func _update_lean(delta: float) -> void:
    var target_lean = float(current_lean)
    lean_progress = move_toward(lean_progress, target_lean, lean_speed * delta)

    camera.rotation.z = deg_to_rad(-lean_angle * lean_progress)
    camera.position.x = lean_offset * lean_progress

func get_movement_noise() -> float:
    var noise = 0.0
    var speed = Vector2(velocity.x, velocity.z).length()

    if speed > 0.1:
        match current_stance:
            Stance.STANDING:
                noise = 1.0 if is_sprinting else 0.6
            Stance.CROUCHING:
                noise = 0.3
            Stance.PRONE:
                noise = 0.1

    return noise
```

### Objective Controller

```gdscript
# scripts/core/objective_controller.gd
class_name ObjectiveController
extends Node

signal objective_started(objective_type: String, player: Node3D)
signal objective_progress(progress: float)
signal objective_completed(objective_type: String, player: Node3D)
signal objective_failed(objective_type: String, reason: String)

enum ObjectiveType { BOMB_DEFUSAL, HOSTAGE_RESCUE, SECURE_AREA }

@export var objective_type: ObjectiveType = ObjectiveType.BOMB_DEFUSAL
@export var interaction_time: float = 4.0
@export var objective_area: Area3D

var is_active: bool = false
var current_progress: float = 0.0
var interacting_player: Node3D = null
var bomb_planted: bool = false
var bomb_site: String = ""

func _ready() -> void:
    if objective_area:
        objective_area.body_entered.connect(_on_body_entered)
        objective_area.body_exited.connect(_on_body_exited)

func _process(delta: float) -> void:
    if not is_active or not interacting_player:
        return

    current_progress += delta / interaction_time
    objective_progress.emit(current_progress)

    if current_progress >= 1.0:
        _complete_objective()

func start_interaction(player: Node3D, action: String) -> bool:
    if is_active:
        return false

    match objective_type:
        ObjectiveType.BOMB_DEFUSAL:
            if action == "plant" and not bomb_planted:
                return _start_bomb_plant(player)
            elif action == "defuse" and bomb_planted:
                return _start_bomb_defuse(player)
        ObjectiveType.HOSTAGE_RESCUE:
            return _start_hostage_rescue(player)
        ObjectiveType.SECURE_AREA:
            return _start_area_secure(player)

    return false

func cancel_interaction() -> void:
    if not is_active:
        return

    is_active = false
    current_progress = 0.0
    interacting_player = null

func _start_bomb_plant(player: Node3D) -> bool:
    is_active = true
    current_progress = 0.0
    interacting_player = player
    objective_started.emit("bomb_plant", player)
    return true

func _start_bomb_defuse(player: Node3D) -> bool:
    is_active = true
    current_progress = 0.0
    interacting_player = player
    objective_started.emit("bomb_defuse", player)
    return true

func _start_hostage_rescue(player: Node3D) -> bool:
    is_active = true
    current_progress = 0.0
    interacting_player = player
    objective_started.emit("hostage_rescue", player)
    return true

func _start_area_secure(player: Node3D) -> bool:
    is_active = true
    current_progress = 0.0
    interacting_player = player
    objective_started.emit("area_secure", player)
    return true

func _complete_objective() -> void:
    is_active = false
    var player = interacting_player
    interacting_player = null

    match objective_type:
        ObjectiveType.BOMB_DEFUSAL:
            if not bomb_planted:
                bomb_planted = true
                objective_completed.emit("bomb_plant", player)
                _start_bomb_timer()
            else:
                objective_completed.emit("bomb_defuse", player)
        ObjectiveType.HOSTAGE_RESCUE:
            objective_completed.emit("hostage_rescue", player)
        ObjectiveType.SECURE_AREA:
            objective_completed.emit("area_secure", player)

func _start_bomb_timer() -> void:
    await get_tree().create_timer(45.0).timeout

    if bomb_planted:
        objective_completed.emit("bomb_explode", null)

func _on_body_entered(body: Node3D) -> void:
    pass

func _on_body_exited(body: Node3D) -> void:
    if body == interacting_player:
        cancel_interaction()
```

### Round Manager

```gdscript
# scripts/core/round_manager.gd
class_name RoundManager
extends Node

signal round_started(round_number: int)
signal round_ended(winning_team: String, reason: String)
signal phase_changed(phase: RoundPhase)
signal time_updated(seconds: int)
signal match_ended(winning_team: String, score: Dictionary)

enum RoundPhase { FREEZE, ACTIVE, POST_ROUND }

@export var freeze_time: float = 15.0
@export var round_time: float = 115.0
@export var post_round_time: float = 7.0
@export var rounds_to_win: int = 13
@export var max_rounds: int = 24

var current_round: int = 0
var current_phase: RoundPhase = RoundPhase.FREEZE
var phase_timer: float = 0.0
var team_scores: Dictionary = {"attackers": 0, "defenders": 0}
var team_players: Dictionary = {"attackers": [], "defenders": []}

var economy_manager: EconomyManager
var objective_controller: ObjectiveController

func _ready() -> void:
    economy_manager = get_node_or_null("../EconomyManager")
    objective_controller = get_node_or_null("../ObjectiveController")

    if objective_controller:
        objective_controller.objective_completed.connect(_on_objective_completed)

func _process(delta: float) -> void:
    if current_phase == RoundPhase.FREEZE or current_phase == RoundPhase.ACTIVE:
        phase_timer -= delta
        time_updated.emit(int(phase_timer))

        if phase_timer <= 0:
            _on_phase_timer_expired()

func start_match() -> void:
    current_round = 0
    team_scores = {"attackers": 0, "defenders": 0}

    if economy_manager:
        economy_manager.reset_economy()

    start_round()

func start_round() -> void:
    current_round += 1

    _set_phase(RoundPhase.FREEZE)
    phase_timer = freeze_time

    _spawn_players()
    _reset_objective()

    round_started.emit(current_round)

func _set_phase(new_phase: RoundPhase) -> void:
    current_phase = new_phase
    phase_changed.emit(current_phase)

func _on_phase_timer_expired() -> void:
    match current_phase:
        RoundPhase.FREEZE:
            _set_phase(RoundPhase.ACTIVE)
            phase_timer = round_time
        RoundPhase.ACTIVE:
            end_round("defenders", "time_expired")
        RoundPhase.POST_ROUND:
            _check_match_end()

func end_round(winning_team: String, reason: String) -> void:
    _set_phase(RoundPhase.POST_ROUND)
    phase_timer = post_round_time

    team_scores[winning_team] += 1

    if economy_manager:
        var winners = team_players.get(winning_team, [])
        var losers = team_players.get(_get_opposing_team(winning_team), [])
        economy_manager.award_round_win(winners)
        economy_manager.award_round_loss(losers)

    round_ended.emit(winning_team, reason)

func _check_match_end() -> void:
    for team in team_scores:
        if team_scores[team] >= rounds_to_win:
            match_ended.emit(team, team_scores)
            return

    if current_round >= max_rounds:
        var winner = "attackers" if team_scores.attackers > team_scores.defenders else "defenders"
        if team_scores.attackers == team_scores.defenders:
            winner = "draw"
        match_ended.emit(winner, team_scores)
        return

    if current_round == max_rounds / 2:
        _swap_teams()

    start_round()

func _swap_teams() -> void:
    var temp = team_players.attackers
    team_players.attackers = team_players.defenders
    team_players.defenders = temp

func _get_opposing_team(team: String) -> String:
    return "defenders" if team == "attackers" else "attackers"

func _spawn_players() -> void:
    pass

func _reset_objective() -> void:
    pass

func _on_objective_completed(objective_type: String, player: Node3D) -> void:
    match objective_type:
        "bomb_plant":
            if economy_manager and player:
                var player_id = player.get_instance_id()
                economy_manager.award_objective(player_id, "bomb_plant")
        "bomb_defuse":
            end_round("defenders", "bomb_defused")
        "bomb_explode":
            end_round("attackers", "bomb_exploded")

func on_player_eliminated(player: Node3D, killer: Node3D) -> void:
    var player_team = _get_player_team(player)
    var remaining = _count_alive_players(player_team)

    if remaining == 0:
        var winning_team = _get_opposing_team(player_team)
        end_round(winning_team, "elimination")

func _get_player_team(player: Node3D) -> String:
    var player_id = player.get_instance_id()
    if player_id in team_players.attackers:
        return "attackers"
    return "defenders"

func _count_alive_players(team: String) -> int:
    var count = 0
    for player_id in team_players.get(team, []):
        var player = instance_from_id(player_id)
        if player and player.is_alive:
            count += 1
    return count
```

### Operator System

```gdscript
# scripts/player/operator_system.gd
class_name OperatorSystem
extends Node

signal ability_activated(ability_name: String)
signal ability_ready(ability_name: String)
signal ability_on_cooldown(ability_name: String, remaining: float)

@export var operator_data: Dictionary = {}

var primary_ability: Dictionary = {}
var secondary_ability: Dictionary = {}
var passive_ability: Dictionary = {}

var primary_charges: int = 0
var secondary_charges: int = 0
var primary_cooldown: float = 0.0
var secondary_cooldown: float = 0.0

var player: CharacterBody3D

func _ready() -> void:
    player = get_parent()

func setup_operator(data: Dictionary) -> void:
    operator_data = data

    primary_ability = data.get("primary_ability", {})
    secondary_ability = data.get("secondary_ability", {})
    passive_ability = data.get("passive_ability", {})

    primary_charges = primary_ability.get("charges", 1)
    secondary_charges = secondary_ability.get("charges", 1)

func _process(delta: float) -> void:
    if primary_cooldown > 0:
        primary_cooldown -= delta
        if primary_cooldown <= 0:
            ability_ready.emit(primary_ability.get("name", "primary"))

    if secondary_cooldown > 0:
        secondary_cooldown -= delta
        if secondary_cooldown <= 0:
            ability_ready.emit(secondary_ability.get("name", "secondary"))

func activate_primary() -> bool:
    if primary_charges <= 0:
        return false

    if primary_cooldown > 0:
        ability_on_cooldown.emit(primary_ability.get("name", "primary"), primary_cooldown)
        return false

    primary_charges -= 1
    primary_cooldown = primary_ability.get("cooldown", 0)

    _execute_ability(primary_ability)
    ability_activated.emit(primary_ability.get("name", "primary"))
    return true

func activate_secondary() -> bool:
    if secondary_charges <= 0:
        return false

    if secondary_cooldown > 0:
        ability_on_cooldown.emit(secondary_ability.get("name", "secondary"), secondary_cooldown)
        return false

    secondary_charges -= 1
    secondary_cooldown = secondary_ability.get("cooldown", 0)

    _execute_ability(secondary_ability)
    ability_activated.emit(secondary_ability.get("name", "secondary"))
    return true

func _execute_ability(ability: Dictionary) -> void:
    var ability_type = ability.get("type", "")

    match ability_type:
        "deployable":
            _deploy_gadget(ability)
        "throwable":
            _throw_gadget(ability)
        "scan":
            _activate_scan(ability)
        "buff":
            _apply_buff(ability)
        "trap":
            _place_trap(ability)

func _deploy_gadget(ability: Dictionary) -> void:
    var gadget_scene = load(ability.get("scene", ""))
    if not gadget_scene:
        return

    var gadget = gadget_scene.instantiate()
    get_tree().current_scene.add_child(gadget)

    var camera = player.get_node("Head/Camera3D")
    var deploy_pos = camera.global_position - camera.global_basis.z * 1.5
    gadget.global_position = deploy_pos

    if gadget.has_method("setup"):
        gadget.setup(player, ability)

func _throw_gadget(ability: Dictionary) -> void:
    var gadget_scene = load(ability.get("scene", ""))
    if not gadget_scene:
        return

    var gadget = gadget_scene.instantiate()
    get_tree().current_scene.add_child(gadget)

    var camera = player.get_node("Head/Camera3D")
    gadget.global_position = camera.global_position

    if gadget.has_method("throw"):
        var direction = -camera.global_basis.z
        var force = ability.get("throw_force", 15.0)
        gadget.throw(direction, force)

func _activate_scan(ability: Dictionary) -> void:
    var scan_range = ability.get("range", 20.0)
    var scan_duration = ability.get("duration", 5.0)

    var enemies = get_tree().get_nodes_in_group("enemies")
    for enemy in enemies:
        var distance = player.global_position.distance_to(enemy.global_position)
        if distance <= scan_range:
            if enemy.has_method("mark_detected"):
                enemy.mark_detected(scan_duration)

func _apply_buff(ability: Dictionary) -> void:
    var buff_type = ability.get("buff_type", "")
    var duration = ability.get("duration", 10.0)
    var value = ability.get("value", 1.0)

    if player.has_method("apply_buff"):
        player.apply_buff(buff_type, value, duration)

func _place_trap(ability: Dictionary) -> void:
    var trap_scene = load(ability.get("scene", ""))
    if not trap_scene:
        return

    var trap = trap_scene.instantiate()
    get_tree().current_scene.add_child(trap)

    var camera = player.get_node("Head/Camera3D")
    var space_state = get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(
        camera.global_position,
        camera.global_position - camera.global_basis.z * 3.0
    )
    var result = space_state.intersect_ray(query)

    if result:
        trap.global_position = result.position
        trap.global_basis = Basis.looking_at(result.normal)

    if trap.has_method("setup"):
        trap.setup(player, ability)

func get_primary_charges() -> int:
    return primary_charges

func get_secondary_charges() -> int:
    return secondary_charges
```

### Gadget Manager

```gdscript
# scripts/equipment/gadget_manager.gd
class_name GadgetManager
extends Node

signal grenade_thrown(grenade_type: String)
signal gadget_deployed(gadget_type: String)
signal equipment_changed(slot: int, item: Dictionary)

const MAX_GRENADES: int = 4

@export var grenade_scenes: Dictionary = {
    "flashbang": preload("res://scenes/equipment/flashbang.tscn"),
    "smoke": preload("res://scenes/equipment/smoke.tscn"),
    "frag": preload("res://scenes/equipment/frag_grenade.tscn"),
    "molotov": preload("res://scenes/equipment/molotov.tscn")
}

var grenades: Array[Dictionary] = []
var current_grenade_index: int = 0
var player: CharacterBody3D

func _ready() -> void:
    player = get_parent()

func add_grenade(grenade_type: String) -> bool:
    if grenades.size() >= MAX_GRENADES:
        return false

    grenades.append({
        "type": grenade_type,
        "scene": grenade_scenes.get(grenade_type)
    })

    equipment_changed.emit(grenades.size() - 1, grenades[-1])
    return true

func throw_grenade() -> bool:
    if grenades.is_empty():
        return false

    var grenade_data = grenades[current_grenade_index]
    var scene = grenade_data.scene

    if not scene:
        return false

    var grenade = scene.instantiate()
    get_tree().current_scene.add_child(grenade)

    var camera = player.get_node("Head/Camera3D")
    grenade.global_position = camera.global_position

    var throw_direction = -camera.global_basis.z + Vector3.UP * 0.2
    var throw_force = 15.0

    if Input.is_action_pressed("aim"):
        throw_force = 8.0

    if grenade.has_method("throw"):
        grenade.throw(throw_direction.normalized(), throw_force, player)

    grenade_thrown.emit(grenade_data.type)

    grenades.remove_at(current_grenade_index)
    if current_grenade_index >= grenades.size():
        current_grenade_index = max(0, grenades.size() - 1)

    return true

func cycle_grenade(direction: int) -> void:
    if grenades.is_empty():
        return

    current_grenade_index = (current_grenade_index + direction) % grenades.size()
    if current_grenade_index < 0:
        current_grenade_index = grenades.size() - 1

    equipment_changed.emit(current_grenade_index, grenades[current_grenade_index])

func get_current_grenade() -> Dictionary:
    if grenades.is_empty():
        return {}
    return grenades[current_grenade_index]

func get_grenade_count() -> int:
    return grenades.size()
```

---

## Scene Structure

### Tactical Player Scene

```
TacticalPlayer (CharacterBody3D)
├── StandingCollision (CollisionShape3D)
├── CrouchingCollision (CollisionShape3D) [disabled]
├── ProneCollision (CollisionShape3D) [disabled]
├── Head (Node3D)
│   └── Camera3D
│       ├── WeaponHolder (Node3D)
│       └── InteractionRay (RayCast3D)
├── TacticalMovement (Node)
├── OperatorSystem (Node)
├── GadgetManager (Node)
├── HealthManager (Node)
└── AudioStreamPlayer3D (Footsteps)
```

### Bomb Objective Scene

```
BombObjective (Node3D)
├── BombSiteA (Area3D)
│   ├── CollisionShape3D
│   └── PlantZone (Node3D)
├── BombSiteB (Area3D)
│   ├── CollisionShape3D
│   └── PlantZone (Node3D)
├── ObjectiveController (Node)
└── BombModel (Node3D)
```

---

## Testing Checklist

### Movement System
- [ ] Walking, crouching, prone speeds are correct
- [ ] Stance transitions work smoothly
- [ ] Leaning animates and offsets camera
- [ ] ADS reduces movement speed
- [ ] Cannot stand under low ceilings

### Round System
- [ ] Freeze time prevents movement
- [ ] Round timer counts down
- [ ] Win conditions trigger correctly
- [ ] Teams swap at half
- [ ] Match ends at score limit

### Objectives
- [ ] Bomb plant takes correct time
- [ ] Bomb defuse works
- [ ] Bomb timer counts down after plant
- [ ] Hostage rescue functions
- [ ] Area secure tracks correctly

### Operators
- [ ] Abilities activate properly
- [ ] Charges deplete correctly
- [ ] Cooldowns prevent spam
- [ ] Gadgets deploy at correct positions

---

*This technical design provides implementation patterns for tactical shooter games in Godot 4.6 / 4.7. Adapt operator abilities and round structure to your specific requirements.*
