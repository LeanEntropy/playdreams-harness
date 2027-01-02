# Classic FPS/TPS Technical Design Document

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing a first-person or third-person shooter in Godot 4.6 / 4.7 using GDScript.

---

## Directory Structure

```
res://
├── project.godot
├── scenes/
│   ├── main/
│   │   ├── game_manager.tscn
│   │   ├── level_manager.tscn
│   │   └── main_menu.tscn
│   ├── player/
│   │   ├── fps_player.tscn
│   │   ├── tps_player.tscn
│   │   └── player_camera.tscn
│   ├── weapons/
│   │   ├── weapon_base.tscn
│   │   ├── assault_rifle.tscn
│   │   ├── shotgun.tscn
│   │   └── sniper.tscn
│   ├── enemies/
│   │   ├── enemy_base.tscn
│   │   ├── soldier.tscn
│   │   └── heavy.tscn
│   ├── projectiles/
│   │   ├── bullet.tscn
│   │   ├── rocket.tscn
│   │   └── impact_effects.tscn
│   ├── pickups/
│   │   ├── health_pickup.tscn
│   │   ├── ammo_pickup.tscn
│   │   └── weapon_pickup.tscn
│   └── ui/
│       ├── hud.tscn
│       ├── crosshair.tscn
│       └── pause_menu.tscn
├── scripts/
│   ├── player/
│   │   ├── player_controller.gd
│   │   ├── fps_camera.gd
│   │   └── tps_camera.gd
│   ├── combat/
│   │   ├── weapon_system.gd
│   │   ├── damage_system.gd
│   │   └── projectile_manager.gd
│   ├── health/
│   │   ├── health_manager.gd
│   │   └── damage_indicator.gd
│   ├── enemy/
│   │   ├── enemy_ai.gd
│   │   └── patrol_system.gd
│   └── ui/
│       ├── hud_controller.gd
│       └── crosshair_controller.gd
├── resources/
│   ├── weapons/
│   └── enemies/
└── data/
    ├── weapons.json
    └── levels.json
```

---

## Core Systems

### Player Controller (FPS)

```gdscript
# scripts/player/player_controller.gd
class_name PlayerController
extends CharacterBody3D

signal health_changed(current: float, maximum: float)
signal armor_changed(current: float, maximum: float)
signal died()
signal weapon_changed(weapon: Node3D)

@export_group("Movement")
@export var walk_speed: float = 5.0
@export var sprint_speed: float = 8.0
@export var crouch_speed: float = 2.5
@export var jump_velocity: float = 5.0
@export var acceleration: float = 10.0
@export var air_control: float = 0.3

@export_group("Camera")
@export var mouse_sensitivity: float = 0.002
@export var camera_tilt_amount: float = 2.0

@export_group("Stats")
@export var max_health: float = 100.0
@export var max_armor: float = 100.0
@export var health_regen_rate: float = 5.0
@export var health_regen_delay: float = 5.0

@onready var head: Node3D = $Head
@onready var camera: Camera3D = $Head/Camera3D
@onready var weapon_holder: Node3D = $Head/Camera3D/WeaponHolder
@onready var collision_standing: CollisionShape3D = $CollisionStanding
@onready var collision_crouching: CollisionShape3D = $CollisionCrouching

var current_health: float
var current_armor: float
var is_sprinting: bool = false
var is_crouching: bool = false
var is_alive: bool = true

var gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity")
var regen_timer: float = 0.0
var target_head_height: float = 1.6
var current_speed: float = 0.0

func _ready() -> void:
    Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
    current_health = max_health
    current_armor = max_armor
    collision_crouching.disabled = true
    add_to_group("player")

func _unhandled_input(event: InputEvent) -> void:
    if not is_alive:
        return

    if event is InputEventMouseMotion:
        rotate_y(-event.relative.x * mouse_sensitivity)
        head.rotate_x(-event.relative.y * mouse_sensitivity)
        head.rotation.x = clamp(head.rotation.x, deg_to_rad(-89), deg_to_rad(89))

func _physics_process(delta: float) -> void:
    if not is_alive:
        return

    _apply_gravity(delta)
    _handle_movement(delta)
    _handle_actions()
    _handle_health_regen(delta)
    _apply_camera_effects(delta)

    move_and_slide()

func _apply_gravity(delta: float) -> void:
    if not is_on_floor():
        velocity.y -= gravity * delta

func _handle_movement(delta: float) -> void:
    var input_dir = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
    var direction = (transform.basis * Vector3(input_dir.x, 0, input_dir.y)).normalized()

    is_sprinting = Input.is_action_pressed("sprint") and not is_crouching and input_dir.y < 0

    if Input.is_action_just_pressed("crouch"):
        _toggle_crouch()

    var target_speed = walk_speed
    if is_sprinting:
        target_speed = sprint_speed
    elif is_crouching:
        target_speed = crouch_speed

    current_speed = move_toward(current_speed, target_speed, acceleration * delta)

    var control = acceleration if is_on_floor() else acceleration * air_control

    if direction:
        velocity.x = move_toward(velocity.x, direction.x * current_speed, control * delta)
        velocity.z = move_toward(velocity.z, direction.z * current_speed, control * delta)
    else:
        velocity.x = move_toward(velocity.x, 0, control * delta)
        velocity.z = move_toward(velocity.z, 0, control * delta)

    if Input.is_action_just_pressed("jump") and is_on_floor() and not is_crouching:
        velocity.y = jump_velocity

func _toggle_crouch() -> void:
    is_crouching = not is_crouching

    if is_crouching:
        collision_standing.disabled = true
        collision_crouching.disabled = false
        target_head_height = 1.0
    else:
        if _can_stand():
            collision_standing.disabled = false
            collision_crouching.disabled = true
            target_head_height = 1.6
        else:
            is_crouching = true

func _can_stand() -> bool:
    var space_state = get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(
        global_position + Vector3.UP * 1.0,
        global_position + Vector3.UP * 1.8
    )
    query.exclude = [self]
    return not space_state.intersect_ray(query)

func _handle_actions() -> void:
    if Input.is_action_just_pressed("fire"):
        _fire_weapon()

    if Input.is_action_just_pressed("reload"):
        _reload_weapon()

    if Input.is_action_just_pressed("interact"):
        _interact()

    for i in range(1, 5):
        if Input.is_action_just_pressed("weapon_%d" % i):
            _switch_weapon(i - 1)

func _fire_weapon() -> void:
    var weapon = weapon_holder.get_child(0) if weapon_holder.get_child_count() > 0 else null
    if weapon and weapon.has_method("fire"):
        weapon.fire()

func _reload_weapon() -> void:
    var weapon = weapon_holder.get_child(0) if weapon_holder.get_child_count() > 0 else null
    if weapon and weapon.has_method("reload"):
        weapon.reload()

func _switch_weapon(index: int) -> void:
    pass

func _interact() -> void:
    var space_state = get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(
        camera.global_position,
        camera.global_position - camera.global_basis.z * 3.0
    )
    var result = space_state.intersect_ray(query)

    if result and result.collider.has_method("interact"):
        result.collider.interact(self)

func _handle_health_regen(delta: float) -> void:
    if current_health < max_health:
        regen_timer += delta
        if regen_timer >= health_regen_delay:
            current_health = min(current_health + health_regen_rate * delta, max_health)
            health_changed.emit(current_health, max_health)

func _apply_camera_effects(delta: float) -> void:
    head.position.y = move_toward(head.position.y, target_head_height, delta * 5.0)

    var horizontal_velocity = Vector2(velocity.x, velocity.z).length()
    var tilt = Input.get_axis("move_left", "move_right") * camera_tilt_amount
    camera.rotation.z = move_toward(camera.rotation.z, deg_to_rad(-tilt), delta * 5.0)

func take_damage(amount: float, source: Node = null, hit_position: Vector3 = Vector3.ZERO) -> void:
    if not is_alive:
        return

    regen_timer = 0.0

    var remaining_damage = amount
    if current_armor > 0:
        var armor_absorbed = min(current_armor, amount * 0.5)
        current_armor -= armor_absorbed
        remaining_damage -= armor_absorbed * 0.5
        armor_changed.emit(current_armor, max_armor)

    current_health -= remaining_damage
    health_changed.emit(current_health, max_health)

    if current_health <= 0:
        _die()

func _die() -> void:
    is_alive = false
    died.emit()

func heal(amount: float) -> void:
    current_health = min(current_health + amount, max_health)
    health_changed.emit(current_health, max_health)

func add_armor(amount: float) -> void:
    current_armor = min(current_armor + amount, max_armor)
    armor_changed.emit(current_armor, max_armor)
```

### Weapon System

```gdscript
# scripts/combat/weapon_system.gd
class_name WeaponSystem
extends Node3D

signal fired()
signal reloaded()
signal ammo_changed(current: int, reserve: int)
signal reload_started(duration: float)

@export_group("Weapon Stats")
@export var weapon_name: String = "Weapon"
@export var damage: float = 25.0
@export var fire_rate: float = 0.1
@export var magazine_size: int = 30
@export var reserve_ammo: int = 90
@export var reload_time: float = 2.0
@export var range_distance: float = 100.0

@export_group("Accuracy")
@export var base_spread: float = 0.01
@export var move_spread_mult: float = 1.5
@export var aim_spread_mult: float = 0.5
@export var recoil_vertical: float = 0.02
@export var recoil_horizontal: float = 0.01
@export var recoil_recovery: float = 5.0

@export_group("Behavior")
@export var is_automatic: bool = true
@export var is_hitscan: bool = true
@export var projectile_scene: PackedScene
@export var projectile_speed: float = 100.0

@export_group("Multipliers")
@export var headshot_mult: float = 2.0
@export var bodyshot_mult: float = 1.0
@export var limbshot_mult: float = 0.75

@onready var muzzle: Node3D = $Muzzle
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var audio_player: AudioStreamPlayer3D = $AudioStreamPlayer3D

var current_ammo: int
var is_reloading: bool = false
var can_fire: bool = true
var current_recoil: Vector2 = Vector2.ZERO
var player: CharacterBody3D

func _ready() -> void:
    current_ammo = magazine_size
    player = get_tree().get_first_node_in_group("player")

func _process(delta: float) -> void:
    current_recoil = current_recoil.move_toward(Vector2.ZERO, recoil_recovery * delta)

    if is_automatic and Input.is_action_pressed("fire") and can_fire:
        fire()

func fire() -> void:
    if is_reloading or current_ammo <= 0 or not can_fire:
        if current_ammo <= 0 and not is_reloading:
            reload()
        return

    can_fire = false
    current_ammo -= 1
    ammo_changed.emit(current_ammo, reserve_ammo)

    _apply_recoil()

    if is_hitscan:
        _fire_hitscan()
    else:
        _fire_projectile()

    if animation_player.has_animation("fire"):
        animation_player.play("fire")

    if audio_player:
        audio_player.play()

    fired.emit()

    await get_tree().create_timer(fire_rate).timeout
    can_fire = true

func _fire_hitscan() -> void:
    var camera = player.get_node("Head/Camera3D")
    var spread = _calculate_spread()

    var direction = -camera.global_basis.z
    direction = direction.rotated(camera.global_basis.x, randf_range(-spread, spread))
    direction = direction.rotated(camera.global_basis.y, randf_range(-spread, spread))

    var space_state = get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(
        camera.global_position,
        camera.global_position + direction * range_distance
    )
    query.exclude = [player]

    var result = space_state.intersect_ray(query)

    if result:
        var hit_damage = _calculate_damage(result)

        if result.collider.has_method("take_damage"):
            result.collider.take_damage(hit_damage, player, result.position)

        _spawn_impact_effect(result.position, result.normal)

func _fire_projectile() -> void:
    if not projectile_scene:
        return

    var projectile = projectile_scene.instantiate()
    get_tree().current_scene.add_child(projectile)

    var camera = player.get_node("Head/Camera3D")
    var spread = _calculate_spread()

    var direction = -camera.global_basis.z
    direction = direction.rotated(camera.global_basis.x, randf_range(-spread, spread))
    direction = direction.rotated(camera.global_basis.y, randf_range(-spread, spread))

    projectile.global_position = muzzle.global_position
    projectile.setup(direction, projectile_speed, damage, player)

func _calculate_spread() -> float:
    var spread = base_spread

    var horizontal_velocity = Vector2(player.velocity.x, player.velocity.z).length()
    if horizontal_velocity > 0.5:
        spread *= move_spread_mult

    if Input.is_action_pressed("aim"):
        spread *= aim_spread_mult

    spread += current_recoil.length() * 0.1

    return spread

func _calculate_damage(hit_result: Dictionary) -> float:
    var hit_damage = damage

    var collider = hit_result.collider
    if collider.has_method("get_hitbox_type"):
        match collider.get_hitbox_type():
            "head":
                hit_damage *= headshot_mult
            "body":
                hit_damage *= bodyshot_mult
            "limb":
                hit_damage *= limbshot_mult

    return hit_damage

func _apply_recoil() -> void:
    current_recoil.y += recoil_vertical
    current_recoil.x += randf_range(-recoil_horizontal, recoil_horizontal)

    var head = player.get_node("Head")
    head.rotate_x(-recoil_vertical)
    player.rotate_y(randf_range(-recoil_horizontal, recoil_horizontal))

func _spawn_impact_effect(position: Vector3, normal: Vector3) -> void:
    pass

func reload() -> void:
    if is_reloading or current_ammo == magazine_size or reserve_ammo <= 0:
        return

    is_reloading = true
    reload_started.emit(reload_time)

    if animation_player.has_animation("reload"):
        animation_player.play("reload")

    await get_tree().create_timer(reload_time).timeout

    var ammo_needed = magazine_size - current_ammo
    var ammo_to_add = min(ammo_needed, reserve_ammo)

    current_ammo += ammo_to_add
    reserve_ammo -= ammo_to_add

    ammo_changed.emit(current_ammo, reserve_ammo)
    is_reloading = false
    reloaded.emit()

func add_ammo(amount: int) -> void:
    reserve_ammo += amount
    ammo_changed.emit(current_ammo, reserve_ammo)
```

### Damage System

```gdscript
# scripts/combat/damage_system.gd
class_name DamageSystem
extends Node

signal damage_dealt(target: Node, amount: float, source: Node)
signal kill_confirmed(target: Node, source: Node)

static func apply_damage(target: Node, amount: float, source: Node = null,
                         hit_position: Vector3 = Vector3.ZERO) -> void:
    if not target:
        return

    if target.has_method("take_damage"):
        target.take_damage(amount, source, hit_position)

static func calculate_falloff(distance: float, max_range: float,
                              min_damage_mult: float = 0.5) -> float:
    if distance >= max_range:
        return min_damage_mult

    var falloff = 1.0 - (distance / max_range) * (1.0 - min_damage_mult)
    return falloff

static func calculate_armor_penetration(damage: float, armor: float,
                                        penetration: float = 0.0) -> Dictionary:
    var armor_absorbed = armor * (1.0 - penetration)
    var damage_to_armor = min(armor_absorbed, damage * 0.5)
    var damage_to_health = damage - damage_to_armor

    return {
        "health_damage": damage_to_health,
        "armor_damage": damage_to_armor
    }
```

### Health Manager

```gdscript
# scripts/health/health_manager.gd
class_name HealthManager
extends Node

signal health_changed(current: float, maximum: float)
signal armor_changed(current: float, maximum: float)
signal died()
signal damage_taken(amount: float, source: Node)

@export var max_health: float = 100.0
@export var max_armor: float = 100.0
@export var armor_damage_reduction: float = 0.5

var current_health: float
var current_armor: float
var is_alive: bool = true

func _ready() -> void:
    current_health = max_health
    current_armor = 0.0

func take_damage(amount: float, source: Node = null, hit_position: Vector3 = Vector3.ZERO) -> void:
    if not is_alive:
        return

    var remaining_damage = amount

    if current_armor > 0:
        var armor_absorbed = min(current_armor, amount * armor_damage_reduction)
        current_armor -= armor_absorbed
        remaining_damage = amount - (armor_absorbed / armor_damage_reduction)
        armor_changed.emit(current_armor, max_armor)

    current_health -= remaining_damage
    health_changed.emit(current_health, max_health)
    damage_taken.emit(amount, source)

    if current_health <= 0:
        current_health = 0
        is_alive = false
        died.emit()

func heal(amount: float) -> void:
    if not is_alive:
        return

    current_health = min(current_health + amount, max_health)
    health_changed.emit(current_health, max_health)

func add_armor(amount: float) -> void:
    current_armor = min(current_armor + amount, max_armor)
    armor_changed.emit(current_armor, max_armor)

func set_health(value: float) -> void:
    current_health = clamp(value, 0, max_health)
    health_changed.emit(current_health, max_health)

    if current_health <= 0:
        is_alive = false
        died.emit()

func get_health_percent() -> float:
    return current_health / max_health

func get_armor_percent() -> float:
    return current_armor / max_armor if max_armor > 0 else 0.0
```

### Projectile Manager

```gdscript
# scripts/combat/projectile_manager.gd
class_name Projectile
extends Area3D

signal hit(target: Node, position: Vector3)

@export var speed: float = 50.0
@export var damage: float = 25.0
@export var lifetime: float = 5.0
@export var gravity_enabled: bool = false
@export var gravity_scale: float = 1.0

var direction: Vector3 = Vector3.FORWARD
var velocity: Vector3 = Vector3.ZERO
var shooter: Node = null
var time_alive: float = 0.0

var base_gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity")

func _ready() -> void:
    body_entered.connect(_on_body_entered)
    area_entered.connect(_on_area_entered)

func setup(dir: Vector3, spd: float, dmg: float, source: Node) -> void:
    direction = dir.normalized()
    speed = spd
    damage = dmg
    shooter = source
    velocity = direction * speed
    look_at(global_position + direction)

func _physics_process(delta: float) -> void:
    time_alive += delta

    if time_alive >= lifetime:
        queue_free()
        return

    if gravity_enabled:
        velocity.y -= base_gravity * gravity_scale * delta

    var movement = velocity * delta

    var space_state = get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(
        global_position,
        global_position + movement
    )
    if shooter:
        query.exclude = [shooter]

    var result = space_state.intersect_ray(query)

    if result:
        _on_hit(result.collider, result.position, result.normal)
    else:
        global_position += movement

        if velocity.length() > 0.1:
            look_at(global_position + velocity.normalized())

func _on_hit(target: Node, position: Vector3, normal: Vector3) -> void:
    hit.emit(target, position)

    if target.has_method("take_damage"):
        target.take_damage(damage, shooter, position)

    _spawn_impact(position, normal)
    queue_free()

func _spawn_impact(position: Vector3, normal: Vector3) -> void:
    pass

func _on_body_entered(body: Node3D) -> void:
    if body == shooter:
        return
    _on_hit(body, global_position, Vector3.UP)

func _on_area_entered(area: Area3D) -> void:
    if area.get_parent() == shooter:
        return

    if area.has_method("take_damage"):
        _on_hit(area, global_position, Vector3.UP)
```

### AI Enemy

```gdscript
# scripts/enemy/enemy_ai.gd
class_name EnemyAI
extends CharacterBody3D

signal target_acquired(target: Node3D)
signal target_lost()
signal died()

enum State { IDLE, PATROL, CHASE, ATTACK, COVER, DEAD }

@export_group("Stats")
@export var max_health: float = 100.0
@export var move_speed: float = 4.0
@export var attack_damage: float = 15.0
@export var attack_rate: float = 0.5

@export_group("Detection")
@export var detection_range: float = 20.0
@export var attack_range: float = 15.0
@export var fov_angle: float = 120.0
@export var lose_target_time: float = 5.0

@export_group("Combat")
@export var accuracy: float = 0.7
@export var reaction_time: float = 0.3

@onready var nav_agent: NavigationAgent3D = $NavigationAgent3D
@onready var health_manager: HealthManager = $HealthManager
@onready var weapon_muzzle: Node3D = $WeaponMuzzle

var current_state: State = State.IDLE
var target: Node3D = null
var last_known_position: Vector3 = Vector3.ZERO
var time_since_seen: float = 0.0
var attack_timer: float = 0.0
var gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity")

var patrol_points: Array[Vector3] = []
var current_patrol_index: int = 0

func _ready() -> void:
    add_to_group("enemies")
    health_manager.died.connect(_on_died)

func _physics_process(delta: float) -> void:
    if current_state == State.DEAD:
        return

    if not is_on_floor():
        velocity.y -= gravity * delta

    _update_target_detection(delta)

    match current_state:
        State.IDLE:
            _state_idle(delta)
        State.PATROL:
            _state_patrol(delta)
        State.CHASE:
            _state_chase(delta)
        State.ATTACK:
            _state_attack(delta)
        State.COVER:
            _state_cover(delta)

    move_and_slide()

func _update_target_detection(delta: float) -> void:
    var potential_target = _find_target()

    if potential_target:
        if target != potential_target:
            target = potential_target
            target_acquired.emit(target)
        time_since_seen = 0.0
        last_known_position = target.global_position
    elif target:
        time_since_seen += delta
        if time_since_seen >= lose_target_time:
            target = null
            target_lost.emit()

func _find_target() -> Node3D:
    var players = get_tree().get_nodes_in_group("player")

    for player in players:
        var distance = global_position.distance_to(player.global_position)
        if distance > detection_range:
            continue

        var direction_to_player = (player.global_position - global_position).normalized()
        var forward = -global_basis.z
        var angle = rad_to_deg(forward.angle_to(direction_to_player))

        if angle > fov_angle / 2.0:
            continue

        if _has_line_of_sight(player):
            return player

    return null

func _has_line_of_sight(target_node: Node3D) -> bool:
    var space_state = get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(
        global_position + Vector3.UP * 1.5,
        target_node.global_position + Vector3.UP * 1.0
    )
    query.exclude = [self]

    var result = space_state.intersect_ray(query)

    return result and result.collider == target_node

func _state_idle(delta: float) -> void:
    velocity.x = 0
    velocity.z = 0

    if target:
        _change_state(State.CHASE)
    elif patrol_points.size() > 0:
        _change_state(State.PATROL)

func _state_patrol(delta: float) -> void:
    if target:
        _change_state(State.CHASE)
        return

    if patrol_points.is_empty():
        _change_state(State.IDLE)
        return

    nav_agent.target_position = patrol_points[current_patrol_index]

    if nav_agent.is_navigation_finished():
        current_patrol_index = (current_patrol_index + 1) % patrol_points.size()
        return

    var next_pos = nav_agent.get_next_path_position()
    var direction = (next_pos - global_position).normalized()

    velocity.x = direction.x * move_speed
    velocity.z = direction.z * move_speed

    _face_direction(direction)

func _state_chase(delta: float) -> void:
    if not target:
        nav_agent.target_position = last_known_position
        if nav_agent.is_navigation_finished():
            _change_state(State.IDLE)
        return

    var distance = global_position.distance_to(target.global_position)

    if distance <= attack_range and _has_line_of_sight(target):
        _change_state(State.ATTACK)
        return

    nav_agent.target_position = target.global_position

    var next_pos = nav_agent.get_next_path_position()
    var direction = (next_pos - global_position).normalized()

    velocity.x = direction.x * move_speed
    velocity.z = direction.z * move_speed

    _face_direction(direction)

func _state_attack(delta: float) -> void:
    velocity.x = 0
    velocity.z = 0

    if not target:
        _change_state(State.CHASE)
        return

    var distance = global_position.distance_to(target.global_position)

    if distance > attack_range or not _has_line_of_sight(target):
        _change_state(State.CHASE)
        return

    var direction_to_target = (target.global_position - global_position).normalized()
    _face_direction(direction_to_target)

    attack_timer += delta
    if attack_timer >= attack_rate:
        attack_timer = 0.0
        _attack()

func _attack() -> void:
    if randf() > accuracy:
        return

    var target_position = target.global_position + Vector3.UP * 1.0
    target_position += Vector3(
        randf_range(-0.5, 0.5),
        randf_range(-0.3, 0.3),
        randf_range(-0.5, 0.5)
    ) * (1.0 - accuracy)

    var space_state = get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(
        weapon_muzzle.global_position,
        target_position
    )
    query.exclude = [self]

    var result = space_state.intersect_ray(query)

    if result and result.collider.has_method("take_damage"):
        result.collider.take_damage(attack_damage, self, result.position)

func _state_cover(delta: float) -> void:
    pass

func _face_direction(direction: Vector3) -> void:
    if direction.length() > 0.1:
        var target_rotation = atan2(direction.x, direction.z)
        rotation.y = lerp_angle(rotation.y, target_rotation, 0.1)

func _change_state(new_state: State) -> void:
    current_state = new_state

func take_damage(amount: float, source: Node = null, hit_position: Vector3 = Vector3.ZERO) -> void:
    health_manager.take_damage(amount, source, hit_position)

    if source and source.is_in_group("player") and not target:
        target = source
        target_acquired.emit(target)
        _change_state(State.CHASE)

func _on_died() -> void:
    current_state = State.DEAD
    died.emit()

    set_physics_process(false)

    await get_tree().create_timer(3.0).timeout
    queue_free()

func set_patrol_points(points: Array[Vector3]) -> void:
    patrol_points = points
    if patrol_points.size() > 0:
        _change_state(State.PATROL)
```

---

## Scene Structure

### FPS Player Scene

```
FPSPlayer (CharacterBody3D)
├── CollisionStanding (CollisionShape3D)
├── CollisionCrouching (CollisionShape3D) [disabled]
├── Head (Node3D)
│   └── Camera3D
│       ├── WeaponHolder (Node3D)
│       │   └── [Weapon Scenes]
│       └── RayCast3D (Interaction)
├── HealthManager (Node)
├── FootstepPlayer (AudioStreamPlayer3D)
└── AnimationPlayer
```

### Enemy Scene

```
Enemy (CharacterBody3D)
├── CollisionShape3D
├── MeshInstance3D (Model)
├── NavigationAgent3D
├── HealthManager (Node)
├── WeaponMuzzle (Node3D)
├── DetectionArea (Area3D)
│   └── CollisionShape3D
└── AudioStreamPlayer3D
```

---

## Data Formats

### Weapons Configuration (weapons.json)

```json
{
  "weapons": [
    {
      "id": "assault_rifle",
      "name": "M4A1",
      "type": "automatic",
      "damage": 28,
      "fire_rate": 0.1,
      "magazine_size": 30,
      "reserve_ammo": 90,
      "reload_time": 2.0,
      "range": 80,
      "spread": {
        "base": 0.015,
        "moving": 1.5,
        "aiming": 0.4
      },
      "recoil": {
        "vertical": 0.025,
        "horizontal": 0.01,
        "recovery": 5.0
      },
      "multipliers": {
        "headshot": 2.0,
        "bodyshot": 1.0,
        "limbshot": 0.75
      }
    },
    {
      "id": "shotgun",
      "name": "Remington 870",
      "type": "semi",
      "damage": 15,
      "pellets": 8,
      "fire_rate": 0.8,
      "magazine_size": 6,
      "reserve_ammo": 24,
      "reload_time": 0.5,
      "reload_type": "per_shell",
      "range": 15,
      "spread": {
        "base": 0.08,
        "moving": 1.2,
        "aiming": 0.7
      }
    },
    {
      "id": "sniper",
      "name": "AWP",
      "type": "bolt",
      "damage": 150,
      "fire_rate": 1.5,
      "magazine_size": 5,
      "reserve_ammo": 20,
      "reload_time": 3.5,
      "range": 200,
      "spread": {
        "base": 0.001,
        "moving": 3.0,
        "aiming": 0.1
      },
      "scope_zoom": 4.0
    }
  ]
}
```

### Level Configuration (levels.json)

```json
{
  "levels": [
    {
      "id": "warehouse",
      "name": "Abandoned Warehouse",
      "scene": "res://scenes/levels/warehouse.tscn",
      "spawn_points": [
        {"position": [0, 0, 0], "rotation": 0},
        {"position": [10, 0, 5], "rotation": 90}
      ],
      "enemy_spawns": [
        {
          "type": "soldier",
          "position": [20, 0, 10],
          "patrol_points": [
            [20, 0, 10],
            [25, 0, 10],
            [25, 0, 15]
          ]
        }
      ],
      "pickups": [
        {"type": "health", "position": [5, 0, 5], "amount": 25},
        {"type": "ammo", "position": [15, 0, 8], "weapon": "assault_rifle", "amount": 30}
      ]
    }
  ]
}
```

---

## Testing Checklist

### Player Movement
- [ ] Walking speed is correct
- [ ] Sprinting works and disables while crouching
- [ ] Crouching changes collision and speed
- [ ] Jumping feels responsive
- [ ] Camera movement is smooth

### Weapon System
- [ ] Firing works (automatic and semi-auto)
- [ ] Reloading functions correctly
- [ ] Ammo counts are accurate
- [ ] Recoil applies and recovers
- [ ] Spread increases with movement

### Combat
- [ ] Hitscan weapons hit correctly
- [ ] Projectiles travel and hit targets
- [ ] Damage multipliers work (headshots)
- [ ] Health and armor absorb damage correctly

### Enemy AI
- [ ] Enemies detect player in FOV
- [ ] Line of sight check works
- [ ] Patrol behavior functions
- [ ] Chase and attack states work
- [ ] Enemies take damage and die

### UI
- [ ] HUD displays correct information
- [ ] Crosshair updates with spread
- [ ] Damage indicators show direction
- [ ] Ammo counts update in real-time

---

*This technical design provides implementation patterns for FPS/TPS games in Godot 4.6 / 4.7. Adapt weapon balance, AI behavior, and movement feel to your specific requirements.*
