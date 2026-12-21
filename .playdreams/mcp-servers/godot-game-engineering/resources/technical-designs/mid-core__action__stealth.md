# Stealth Game Technical Design Document (Godot 4.6 / 4.7)

> **Related:** See [mid-core__action__stealth_metagame.md](mid-core__action__stealth_metagame.md) for UI, scoring, mission rating, and HUD systems.

## Overview

This document provides a complete technical specification for implementing a stealth game in Godot 4.6 / 4.7. It covers:

- Player movement with multiple stance/noise states
- AI detection system with vision cones, hearing, and alert states
- Light and shadow detection mechanics
- Sound propagation system
- Patrol route design and guard AI state machine
- Environmental interaction (doors, vents, distractions, hiding spots)
- Disguise and social stealth
- Takedown and combat systems

---

## Architecture

### Design Principles

1. **AI State Machine**: Guards use a hierarchical state machine for realistic behaviour
2. **Signal-Based Detection**: Detection events propagate through signals, not polling
3. **Data-Driven Levels**: Patrol routes, guard configs, and level data in resources
4. **Physics-Based Detection**: Vision cones and sound use Area2D/RayCast2D
5. **Layer Separation**: Detection, navigation, and gameplay on separate physics layers

### Recommended Directory Structure

```
your_stealth_game/
+-- config/
|   +-- game_config.tres
|   +-- guards/
|   |   +-- regular_guard.tres
|   |   +-- elite_guard.tres
|   |   +-- sniper_guard.tres
|   +-- gadgets/
|   |   +-- coin.tres
|   |   +-- smoke_bomb.tres
|   |   +-- lockpick.tres
|   +-- levels/
|   |   +-- mission_01.tres
|   |   +-- mission_02.tres
|   +-- disguises/
|       +-- civilian.tres
|       +-- guard_uniform.tres
|       +-- worker_outfit.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- AlertManager.gd
|   |   +-- SoundManager.gd
|   |   +-- ScoreManager.gd
|   +-- player/
|   |   +-- PlayerController.gd
|   |   +-- PlayerVisibility.gd
|   |   +-- PlayerInventory.gd
|   |   +-- PlayerInteraction.gd
|   +-- ai/
|   |   +-- GuardAI.gd
|   |   +-- GuardVision.gd
|   |   +-- GuardHearing.gd
|   |   +-- GuardStateMachine.gd
|   |   +-- PatrolRoute.gd
|   |   +-- states/
|   |       +-- IdleState.gd
|   |       +-- PatrolState.gd
|   |       +-- SuspiciousState.gd
|   |       +-- SearchingState.gd
|   |       +-- AlertState.gd
|   |       +-- CombatState.gd
|   +-- detection/
|   |   +-- VisionCone.gd
|   |   +-- SoundEmitter.gd
|   |   +-- SoundListener.gd
|   |   +-- LightDetector.gd
|   +-- environment/
|   |   +-- InteractableBase.gd
|   |   +-- Door.gd
|   |   +-- HidingSpot.gd
|   |   +-- LightSwitch.gd
|   |   +-- SecurityCamera.gd
|   |   +-- VentGrate.gd
|   |   +-- Distraction.gd
|   +-- disguise/
|   |   +-- DisguiseManager.gd
|   |   +-- DisguiseConfig.gd
|   +-- ui/
|       +-- StealthHUD.gd
|       +-- DetectionMeter.gd
|       +-- MiniMap.gd
|       +-- ObjectiveTracker.gd
|       +-- ScoreScreen.gd
+-- scenes/
|   +-- Main.tscn
|   +-- player/
|   |   +-- Player.tscn
|   +-- guards/
|   |   +-- Guard.tscn
|   +-- environment/
|   |   +-- Door.tscn
|   |   +-- HidingSpot.tscn
|   |   +-- SecurityCamera.tscn
|   |   +-- LightSwitch.tscn
|   |   +-- VentGrate.tscn
|   +-- levels/
|   +-- ui/
+-- assets/
```

### Autoload Order

```gdscript
SoundManager = "res://scripts/autoload/SoundManager.gd"
AlertManager = "res://scripts/autoload/AlertManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
ScoreManager = "res://scripts/autoload/ScoreManager.gd"
```

### Physics Layers

```
Layer 1: World geometry (walls, floors)
Layer 2: Player
Layer 3: Guards
Layer 4: Interactables
Layer 5: Vision cones
Layer 6: Sound propagation
Layer 7: Light zones
Layer 8: Hiding spots
```

---

## Data Structures

### Enums

```gdscript
class_name Enums

enum PlayerStance {
    STANDING,
    CROUCHING,
    PRONE
}

enum MovementMode {
    IDLE,
    WALK,
    CROUCH_WALK,
    CRAWL,
    RUN,
    SPRINT
}

enum GuardState {
    IDLE,
    PATROL,
    DISTRACTED,
    SUSPICIOUS,
    SEARCHING,
    ALERT_PATROL,
    COMBAT,
    FLEEING
}

enum AlertLevel {
    NORMAL,
    CAUTION,
    ALERT,
    HIGH_ALERT,
    LOCKDOWN
}

enum DetectionSource {
    VISION,
    SOUND,
    BODY_FOUND,
    CAMERA,
    ALARM,
    RADIO_CHECK
}

enum InteractableType {
    DOOR,
    VENT,
    HIDING_SPOT,
    LIGHT_SWITCH,
    FUSE_BOX,
    CAMERA,
    ALARM_PANEL,
    TERMINAL,
    LADDER,
    DISGUISE_RACK,
    DISTRACTION,
    EXPLOSIVE
}

enum TakedownType {
    CHOKE,
    NECK_SNAP,
    TRANQUILISER,
    STUN,
    MELEE_STRIKE
}

enum SurfaceType {
    CARPET,
    WOOD,
    TILE,
    METAL,
    GRAVEL,
    WATER,
    GLASS,
    SNOW
}

enum LightLevel {
    PITCH_BLACK,
    DARK,
    DIM,
    NORMAL,
    BRIGHT,
    BLINDING
}

enum DisguiseLevel {
    NONE,
    CIVILIAN,
    WORKER,
    SECURITY,
    ELITE,
    TARGET_SPECIFIC
}

enum MissionRating {
    SHADOW,     # S+
    PROFESSIONAL,  # S
    EXPERT,     # A
    OPERATIVE,  # B
    AGENT,      # C
    ROOKIE      # D
}
```

### Guard Configuration Resource

```gdscript
extends Resource
class_name GuardConfig

@export var guard_name: String = "Guard"
@export var guard_type: String = "regular"

# Vision
@export var vision_cone_angle: float = 90.0  # degrees
@export var vision_range_near: float = 80.0  # pixels, auto-detect
@export var vision_range_medium: float = 240.0  # pixels, light-dependent
@export var vision_range_far: float = 480.0  # pixels, bright + moving only
@export var peripheral_angle: float = 30.0  # extra degrees each side, slower

# Hearing
@export var hearing_multiplier: float = 1.0
@export var hearing_range_max: float = 300.0  # pixels

# Movement
@export var walk_speed: float = 80.0
@export var run_speed: float = 160.0
@export var rotation_speed: float = 3.0  # radians/sec

# Detection
@export var detection_fill_rate: float = 50.0  # per second at base
@export var detection_drain_rate: float = 80.0  # per second when hidden
@export var suspicion_threshold: float = 25.0
@export var alert_threshold: float = 60.0
@export var hostile_threshold: float = 100.0

# Combat
@export var health: int = 100
@export var damage: int = 25
@export var accuracy: float = 0.5
@export var reaction_time: float = 1.0  # seconds before shooting

# Behaviour
@export var can_radio: bool = true
@export var is_enforcer: bool = false  # Sees through disguises
@export var can_detect_disguise_level: Enums.DisguiseLevel = Enums.DisguiseLevel.NONE

# Visuals
@export var sprite_sheet: Texture2D
```

### Level Configuration Resource

```gdscript
extends Resource
class_name LevelConfig

@export var level_name: String = "Mission"
@export var description: String = ""
@export var target_time_seconds: int = 600  # For speed rating
@export var objectives: Array[ObjectiveConfig] = []
@export var guard_placements: Array[GuardPlacement] = []
@export var patrol_routes: Array[PatrolRouteConfig] = []
@export var interactables: Array[InteractablePlacement] = []
@export var intel_locations: Array[Vector2] = []
@export var insertion_points: Array[Vector2] = []
@export var extraction_points: Array[Vector2] = []
```

```gdscript
extends Resource
class_name ObjectiveConfig

@export var objective_id: String = ""
@export var description: String = ""
@export var is_primary: bool = true
@export var target_position: Vector2 = Vector2.ZERO
@export var target_npc_id: String = ""
```

```gdscript
extends Resource
class_name GuardPlacement

@export var guard_config: GuardConfig
@export var position: Vector2
@export var facing_angle: float = 0.0
@export var patrol_route_id: String = ""
@export var is_stationary: bool = false
```

```gdscript
extends Resource
class_name PatrolRouteConfig

@export var route_id: String = ""
@export var waypoints: Array[Vector2] = []
@export var pause_durations: Array[float] = []  # Pause at each waypoint
@export var is_loop: bool = true
@export var facing_angles: Array[float] = []  # Look direction at each waypoint
```

### Gadget Configuration Resource

```gdscript
extends Resource
class_name GadgetConfig

@export var gadget_name: String = "Gadget"
@export var description: String = ""
@export var icon: Texture2D
@export var max_uses: int = 1
@export var use_time: float = 0.5  # seconds
@export var sound_radius: float = 0.0
@export var sound_level: int = 0
@export var is_throwable: bool = false
@export var throw_range: float = 200.0
@export var effect_radius: float = 0.0
@export var effect_duration: float = 0.0
@export var gadget_type: String = "distraction"  # distraction, tool, weapon
```

### Disguise Configuration Resource

```gdscript
extends Resource
class_name DisguiseConfig

@export var disguise_name: String = "Civilian"
@export var disguise_level: Enums.DisguiseLevel = Enums.DisguiseLevel.CIVILIAN
@export var allowed_zones: Array[String] = ["public"]
@export var suspicion_rate_modifier: float = 0.0  # 0 = no suspicion in allowed zones
@export var enforcer_detection_range: float = 100.0
@export var sprite: Texture2D
```

---

## Core Systems

### 1. Player Controller

```gdscript
extends CharacterBody2D
class_name PlayerController

signal stance_changed(new_stance: Enums.PlayerStance)
signal detected(by: Node2D, detection_level: float)
signal hidden()
signal entered_hiding_spot(spot: HidingSpot)
signal exited_hiding_spot()
signal interacted(target: InteractableBase)
signal takedown_performed(target: Node2D, type: Enums.TakedownType)

@export var walk_speed: float = 120.0
@export var crouch_speed: float = 70.0
@export var crawl_speed: float = 30.0
@export var run_speed: float = 200.0
@export var sprint_speed: float = 260.0
@export var sprint_stamina_max: float = 100.0
@export var sprint_stamina_drain: float = 25.0
@export var sprint_stamina_regen: float = 15.0

var current_stance: Enums.PlayerStance = Enums.PlayerStance.STANDING
var movement_mode: Enums.MovementMode = Enums.MovementMode.IDLE
var is_in_hiding_spot: bool = false
var current_hiding_spot: HidingSpot = null
var is_carrying_body: bool = false
var carried_body: Node2D = null
var sprint_stamina: float = 100.0
var is_dead: bool = false

# Detection state
var visibility_level: float = 0.0  # 0.0 = invisible, 1.0 = fully visible
var current_light_level: Enums.LightLevel = Enums.LightLevel.NORMAL
var is_in_shadow: bool = false

# Disguise
var current_disguise: DisguiseConfig = null

@onready var visibility_detector: PlayerVisibility = $PlayerVisibility
@onready var interaction_area: Area2D = $InteractionArea
@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var sound_emitter: SoundEmitter = $SoundEmitter
@onready var collision_standing: CollisionShape2D = $CollisionStanding
@onready var collision_crouching: CollisionShape2D = $CollisionCrouching

func _ready() -> void:
    interaction_area.body_entered.connect(_on_interaction_range_entered)
    interaction_area.body_exited.connect(_on_interaction_range_exited)

func _physics_process(delta: float) -> void:
    if is_dead or is_in_hiding_spot:
        velocity = Vector2.ZERO
        return

    _handle_stance_input()
    _handle_movement_input(delta)
    _update_visibility()
    _update_sound_emission()
    move_and_slide()

func _handle_stance_input() -> void:
    if Input.is_action_just_pressed("crouch"):
        if current_stance == Enums.PlayerStance.STANDING:
            _set_stance(Enums.PlayerStance.CROUCHING)
        elif current_stance == Enums.PlayerStance.CROUCHING:
            _set_stance(Enums.PlayerStance.STANDING)

    if Input.is_action_just_pressed("prone"):
        if current_stance != Enums.PlayerStance.PRONE:
            _set_stance(Enums.PlayerStance.PRONE)
        else:
            _set_stance(Enums.PlayerStance.CROUCHING)

func _handle_movement_input(delta: float) -> void:
    var input_dir: Vector2 = Input.get_vector("move_left", "move_right", "move_up", "move_down")

    if input_dir == Vector2.ZERO:
        movement_mode = Enums.MovementMode.IDLE
        velocity = Vector2.ZERO
        return

    var speed: float = 0.0
    var is_sprinting: bool = Input.is_action_pressed("sprint") and current_stance == Enums.PlayerStance.STANDING

    if is_sprinting and sprint_stamina > 0.0:
        speed = sprint_speed
        movement_mode = Enums.MovementMode.SPRINT
        sprint_stamina -= sprint_stamina_drain * delta
    elif Input.is_action_pressed("run") and current_stance == Enums.PlayerStance.STANDING:
        speed = run_speed
        movement_mode = Enums.MovementMode.RUN
    else:
        match current_stance:
            Enums.PlayerStance.STANDING:
                speed = walk_speed
                movement_mode = Enums.MovementMode.WALK
            Enums.PlayerStance.CROUCHING:
                speed = crouch_speed
                movement_mode = Enums.MovementMode.CROUCH_WALK
            Enums.PlayerStance.PRONE:
                speed = crawl_speed
                movement_mode = Enums.MovementMode.CRAWL

    if is_carrying_body:
        speed *= 0.6

    if not is_sprinting:
        sprint_stamina = minf(sprint_stamina_max, sprint_stamina + sprint_stamina_regen * delta)

    velocity = input_dir.normalized() * speed

    # Update facing direction
    if input_dir != Vector2.ZERO:
        rotation = input_dir.angle()

func _set_stance(new_stance: Enums.PlayerStance) -> void:
    current_stance = new_stance
    match new_stance:
        Enums.PlayerStance.STANDING:
            collision_standing.disabled = false
            collision_crouching.disabled = true
        Enums.PlayerStance.CROUCHING:
            collision_standing.disabled = true
            collision_crouching.disabled = false
        Enums.PlayerStance.PRONE:
            collision_standing.disabled = true
            collision_crouching.disabled = false
    stance_changed.emit(new_stance)

func _update_visibility() -> void:
    var base_visibility: float = 0.0

    # Light level contribution
    match current_light_level:
        Enums.LightLevel.PITCH_BLACK:
            base_visibility = 0.0
        Enums.LightLevel.DARK:
            base_visibility = 0.2
        Enums.LightLevel.DIM:
            base_visibility = 0.4
        Enums.LightLevel.NORMAL:
            base_visibility = 0.6
        Enums.LightLevel.BRIGHT:
            base_visibility = 0.8
        Enums.LightLevel.BLINDING:
            base_visibility = 1.0

    # Stance modifier
    match current_stance:
        Enums.PlayerStance.STANDING:
            base_visibility *= 1.0
        Enums.PlayerStance.CROUCHING:
            base_visibility *= 0.7
        Enums.PlayerStance.PRONE:
            base_visibility *= 0.4

    # Movement modifier
    match movement_mode:
        Enums.MovementMode.IDLE:
            base_visibility *= 0.6
        Enums.MovementMode.WALK, Enums.MovementMode.CROUCH_WALK:
            base_visibility *= 1.0
        Enums.MovementMode.RUN:
            base_visibility *= 1.2
        Enums.MovementMode.SPRINT:
            base_visibility *= 1.5
        Enums.MovementMode.CRAWL:
            base_visibility *= 0.5

    # Carrying body modifier
    if is_carrying_body:
        base_visibility *= 1.4

    # Hiding spot
    if is_in_hiding_spot:
        base_visibility = 0.0

    visibility_level = clampf(base_visibility, 0.0, 1.0)

func _update_sound_emission() -> void:
    var noise_level: float = 0.0

    match movement_mode:
        Enums.MovementMode.IDLE:
            noise_level = 0.0
        Enums.MovementMode.CRAWL:
            noise_level = 0.0
        Enums.MovementMode.CROUCH_WALK:
            noise_level = 1.0
        Enums.MovementMode.WALK:
            noise_level = 3.0
        Enums.MovementMode.RUN:
            noise_level = 5.0
        Enums.MovementMode.SPRINT:
            noise_level = 8.0

    # Surface modifier
    var surface: Enums.SurfaceType = _get_current_surface()
    noise_level *= _get_surface_multiplier(surface)

    if noise_level > 0.0:
        sound_emitter.emit_sound(noise_level, global_position)

func enter_hiding_spot(spot: HidingSpot) -> void:
    is_in_hiding_spot = true
    current_hiding_spot = spot
    visible = false
    collision_standing.disabled = true
    collision_crouching.disabled = true
    entered_hiding_spot.emit(spot)

func exit_hiding_spot() -> void:
    is_in_hiding_spot = false
    visible = true
    _set_stance(Enums.PlayerStance.CROUCHING)
    if current_hiding_spot != null:
        global_position = current_hiding_spot.exit_position
    current_hiding_spot = null
    exited_hiding_spot.emit()

func pick_up_body(body: Node2D) -> void:
    is_carrying_body = true
    carried_body = body
    body.visible = false

func drop_body() -> void:
    if carried_body != null:
        carried_body.global_position = global_position + Vector2.from_angle(rotation) * 30.0
        carried_body.visible = true
        is_carrying_body = false
        carried_body = null

func equip_disguise(disguise: DisguiseConfig) -> void:
    current_disguise = disguise
    # Update sprite
    if disguise.sprite != null:
        sprite.texture = disguise.sprite

func remove_disguise() -> void:
    current_disguise = null
    # Restore default sprite

func take_damage(amount: int) -> void:
    # Handled by health system
    pass

func _get_current_surface() -> Enums.SurfaceType:
    # Raycast downward or check tilemap for surface type
    return Enums.SurfaceType.TILE

func _get_surface_multiplier(surface: Enums.SurfaceType) -> float:
    match surface:
        Enums.SurfaceType.CARPET:
            return 0.5
        Enums.SurfaceType.WOOD:
            return 1.0
        Enums.SurfaceType.TILE:
            return 1.2
        Enums.SurfaceType.METAL:
            return 1.5
        Enums.SurfaceType.GRAVEL:
            return 1.8
        Enums.SurfaceType.WATER:
            return 1.4
        Enums.SurfaceType.GLASS:
            return 1.6
        Enums.SurfaceType.SNOW:
            return 0.7
    return 1.0

func _on_interaction_range_entered(body: Node2D) -> void:
    if body is InteractableBase:
        body.show_prompt()

func _on_interaction_range_exited(body: Node2D) -> void:
    if body is InteractableBase:
        body.hide_prompt()
```

### 2. Vision Cone System

```gdscript
extends Area2D
class_name VisionCone

signal player_spotted(detection_rate: float)
signal player_lost()

@export var cone_angle: float = 90.0  # Total angle in degrees
@export var near_range: float = 80.0
@export var medium_range: float = 240.0
@export var far_range: float = 480.0
@export var peripheral_angle: float = 30.0

var _player_in_cone: bool = false
var _current_detection_rate: float = 0.0
var _ray_cast: RayCast2D

func _ready() -> void:
    _ray_cast = RayCast2D.new()
    _ray_cast.collision_mask = 1  # World geometry layer
    add_child(_ray_cast)
    _build_collision_shape()

func _physics_process(_delta: float) -> void:
    _check_for_player()

func _check_for_player() -> void:
    var player: PlayerController = _find_player()
    if player == null:
        if _player_in_cone:
            _player_in_cone = false
            player_lost.emit()
        return

    var to_player: Vector2 = player.global_position - global_position
    var distance: float = to_player.length()
    var angle: float = rad_to_deg(to_player.angle() - global_rotation)
    angle = wrapf(angle, -180.0, 180.0)

    var half_cone: float = cone_angle * 0.5
    var total_angle: float = half_cone + peripheral_angle

    # Check if player is within angle
    if absf(angle) > total_angle:
        if _player_in_cone:
            _player_in_cone = false
            player_lost.emit()
        return

    # Check if player is within range
    if distance > far_range:
        if _player_in_cone:
            _player_in_cone = false
            player_lost.emit()
        return

    # Check line of sight (raycast for walls)
    if not _has_line_of_sight(player.global_position):
        if _player_in_cone:
            _player_in_cone = false
            player_lost.emit()
        return

    # Calculate detection rate based on distance and angle
    var detection_rate: float = _calculate_detection_rate(distance, angle, half_cone, player)

    if detection_rate > 0.0:
        _player_in_cone = true
        _current_detection_rate = detection_rate
        player_spotted.emit(detection_rate)
    elif _player_in_cone:
        _player_in_cone = false
        player_lost.emit()

func _calculate_detection_rate(distance: float, angle: float, half_cone: float, player: PlayerController) -> float:
    var rate: float = 0.0

    # Distance factor
    if distance <= near_range:
        rate = 1.0  # Auto-detect at near range (regardless of light)
    elif distance <= medium_range:
        rate = player.visibility_level  # Light-dependent
    elif distance <= far_range:
        rate = player.visibility_level * 0.5  # Only moving + bright
        if player.movement_mode == Enums.MovementMode.IDLE:
            rate = 0.0  # Cannot see stationary targets at far range
    else:
        rate = 0.0

    # Angle factor (peripheral = slower detection)
    if absf(angle) > half_cone:
        rate *= 0.5  # Peripheral vision

    # Player visibility contributes
    rate *= clampf(player.visibility_level, 0.0, 1.5)

    # Disguise check
    if player.current_disguise != null:
        var parent_guard: GuardAI = get_parent() as GuardAI
        if parent_guard != null and not parent_guard.config.is_enforcer:
            rate *= player.current_disguise.suspicion_rate_modifier

    return rate

func _has_line_of_sight(target_pos: Vector2) -> bool:
    _ray_cast.target_position = target_pos - global_position
    _ray_cast.force_raycast_update()
    return not _ray_cast.is_colliding()

func _find_player() -> PlayerController:
    for body: Node2D in get_overlapping_bodies():
        if body is PlayerController:
            return body as PlayerController
    return null

func _build_collision_shape() -> void:
    var polygon: CollisionPolygon2D = CollisionPolygon2D.new()
    var points: PackedVector2Array = PackedVector2Array()

    var total_angle: float = cone_angle + peripheral_angle * 2.0
    var half_total: float = total_angle * 0.5
    var segments: int = 16

    points.append(Vector2.ZERO)  # Origin point

    for i: int in range(segments + 1):
        var angle_rad: float = deg_to_rad(-half_total + total_angle * float(i) / float(segments))
        var point: Vector2 = Vector2(cos(angle_rad), sin(angle_rad)) * far_range
        points.append(point)

    polygon.polygon = points
    add_child(polygon)
```

### 3. Guard AI State Machine

```gdscript
extends CharacterBody2D
class_name GuardAI

signal state_changed(old_state: Enums.GuardState, new_state: Enums.GuardState)
signal player_detected(detection_level: float)
signal body_found(body_position: Vector2)
signal radio_call(message: String)

@export var config: GuardConfig
@export var patrol_route: PatrolRouteConfig

var current_state: Enums.GuardState = Enums.GuardState.PATROL
var detection_meter: float = 0.0
var last_known_player_pos: Vector2 = Vector2.ZERO
var search_timer: float = 0.0
var alert_return_timer: float = 0.0
var is_alive: bool = true
var is_conscious: bool = true

# Patrol
var current_waypoint_index: int = 0
var pause_timer: float = 0.0
var is_paused_at_waypoint: bool = false

# Detection
var _player_visible: bool = false
var _player_detection_rate: float = 0.0

@onready var vision_cone: VisionCone = $VisionCone
@onready var hearing: GuardHearing = $GuardHearing
@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var navigation_agent: NavigationAgent2D = $NavigationAgent2D

func _ready() -> void:
    _configure_vision()
    vision_cone.player_spotted.connect(_on_player_spotted)
    vision_cone.player_lost.connect(_on_player_lost)
    hearing.sound_heard.connect(_on_sound_heard)
    _change_state(Enums.GuardState.PATROL)

func _configure_vision() -> void:
    vision_cone.cone_angle = config.vision_cone_angle
    vision_cone.near_range = config.vision_range_near
    vision_cone.medium_range = config.vision_range_medium
    vision_cone.far_range = config.vision_range_far
    vision_cone.peripheral_angle = config.peripheral_angle

func _physics_process(delta: float) -> void:
    if not is_alive or not is_conscious:
        return

    _update_detection_meter(delta)
    _process_state(delta)
    move_and_slide()

func _update_detection_meter(delta: float) -> void:
    if _player_visible:
        detection_meter += _player_detection_rate * config.detection_fill_rate * delta
    else:
        detection_meter -= config.detection_drain_rate * delta

    detection_meter = clampf(detection_meter, 0.0, config.hostile_threshold)

    # State transitions based on detection level
    if detection_meter >= config.hostile_threshold:
        if current_state != Enums.GuardState.COMBAT:
            _change_state(Enums.GuardState.COMBAT)
    elif detection_meter >= config.alert_threshold:
        if current_state not in [Enums.GuardState.COMBAT, Enums.GuardState.SEARCHING]:
            _change_state(Enums.GuardState.SEARCHING)
    elif detection_meter >= config.suspicion_threshold:
        if current_state not in [Enums.GuardState.COMBAT, Enums.GuardState.SEARCHING, Enums.GuardState.SUSPICIOUS]:
            _change_state(Enums.GuardState.SUSPICIOUS)

    # Drain below thresholds
    if detection_meter < config.suspicion_threshold and current_state == Enums.GuardState.SUSPICIOUS:
        _change_state(Enums.GuardState.PATROL)

    player_detected.emit(detection_meter)

func _process_state(delta: float) -> void:
    match current_state:
        Enums.GuardState.PATROL:
            _process_patrol(delta)
        Enums.GuardState.DISTRACTED:
            _process_distracted(delta)
        Enums.GuardState.SUSPICIOUS:
            _process_suspicious(delta)
        Enums.GuardState.SEARCHING:
            _process_searching(delta)
        Enums.GuardState.ALERT_PATROL:
            _process_alert_patrol(delta)
        Enums.GuardState.COMBAT:
            _process_combat(delta)
        Enums.GuardState.FLEEING:
            _process_fleeing(delta)

func _process_patrol(delta: float) -> void:
    if patrol_route == null or patrol_route.waypoints.is_empty():
        return

    if is_paused_at_waypoint:
        pause_timer -= delta
        # Rotate to face patrol direction at waypoint
        if current_waypoint_index < patrol_route.facing_angles.size():
            var target_angle: float = patrol_route.facing_angles[current_waypoint_index]
            rotation = lerp_angle(rotation, target_angle, config.rotation_speed * delta)
        if pause_timer <= 0.0:
            is_paused_at_waypoint = false
            _advance_waypoint()
        return

    var target: Vector2 = patrol_route.waypoints[current_waypoint_index]
    var direction: Vector2 = (target - global_position)
    var distance: float = direction.length()

    if distance < 5.0:
        # Arrived at waypoint
        is_paused_at_waypoint = true
        if current_waypoint_index < patrol_route.pause_durations.size():
            pause_timer = patrol_route.pause_durations[current_waypoint_index]
        else:
            pause_timer = 2.0
        velocity = Vector2.ZERO
        return

    direction = direction.normalized()
    velocity = direction * config.walk_speed
    rotation = lerp_angle(rotation, direction.angle(), config.rotation_speed * delta)

func _advance_waypoint() -> void:
    current_waypoint_index += 1
    if current_waypoint_index >= patrol_route.waypoints.size():
        if patrol_route.is_loop:
            current_waypoint_index = 0
        else:
            current_waypoint_index = patrol_route.waypoints.size() - 1

func _process_suspicious(delta: float) -> void:
    # Move toward last known position
    var direction: Vector2 = (last_known_player_pos - global_position)
    var distance: float = direction.length()

    if distance < 10.0:
        # Arrived at investigation point, look around
        search_timer -= delta
        velocity = Vector2.ZERO
        rotation += config.rotation_speed * delta * 0.5  # Slow look-around
        if search_timer <= 0.0:
            _change_state(Enums.GuardState.PATROL)
    else:
        direction = direction.normalized()
        velocity = direction * config.walk_speed * 0.8
        rotation = lerp_angle(rotation, direction.angle(), config.rotation_speed * delta)

func _process_searching(delta: float) -> void:
    search_timer -= delta

    if search_timer <= 0.0:
        _change_state(Enums.GuardState.ALERT_PATROL)
        alert_return_timer = 180.0  # 3 minutes of alert patrol
        AlertManager.raise_alert(Enums.AlertLevel.ALERT, global_position)
        return

    # Systematic search: move to nearby points
    navigation_agent.target_position = last_known_player_pos + Vector2(
        randf_range(-100, 100), randf_range(-100, 100)
    )

    if not navigation_agent.is_navigation_finished():
        var next_pos: Vector2 = navigation_agent.get_next_path_position()
        var direction: Vector2 = (next_pos - global_position).normalized()
        velocity = direction * config.run_speed * 0.7
        rotation = lerp_angle(rotation, direction.angle(), config.rotation_speed * delta)
    else:
        velocity = Vector2.ZERO

func _process_alert_patrol(delta: float) -> void:
    alert_return_timer -= delta
    if alert_return_timer <= 0.0:
        _change_state(Enums.GuardState.PATROL)
        return

    # Modified patrol with faster movement and enhanced awareness
    _process_patrol(delta)
    velocity *= 1.3  # Faster patrol

func _process_combat(delta: float) -> void:
    var player: PlayerController = _get_player_reference()
    if player == null:
        return

    var direction: Vector2 = (player.global_position - global_position)
    var distance: float = direction.length()
    direction = direction.normalized()

    # Face player
    rotation = lerp_angle(rotation, direction.angle(), config.rotation_speed * 2.0 * delta)

    if distance > 300.0:
        # Chase
        velocity = direction * config.run_speed
    elif distance < 80.0:
        # Too close, back up
        velocity = -direction * config.walk_speed * 0.5
    else:
        # In combat range
        velocity = Vector2.ZERO

    # Radio for backup
    if config.can_radio and not _has_called_backup:
        _call_backup()

    last_known_player_pos = player.global_position

func _process_fleeing(delta: float) -> void:
    # Run to nearest alarm panel
    if not navigation_agent.is_navigation_finished():
        var next_pos: Vector2 = navigation_agent.get_next_path_position()
        var direction: Vector2 = (next_pos - global_position).normalized()
        velocity = direction * config.run_speed
        rotation = lerp_angle(rotation, direction.angle(), config.rotation_speed * delta)

func _change_state(new_state: Enums.GuardState) -> void:
    var old_state: Enums.GuardState = current_state
    current_state = new_state

    match new_state:
        Enums.GuardState.SUSPICIOUS:
            search_timer = 15.0
        Enums.GuardState.SEARCHING:
            search_timer = 90.0
            AlertManager.raise_alert(Enums.AlertLevel.CAUTION, global_position)
        Enums.GuardState.DISTRACTED:
            search_timer = 5.0
        Enums.GuardState.COMBAT:
            AlertManager.raise_alert(Enums.AlertLevel.HIGH_ALERT, global_position)

    state_changed.emit(old_state, new_state)

func knock_out(duration: float = 300.0) -> void:
    is_conscious = false
    velocity = Vector2.ZERO
    animation_player.play("unconscious")
    # Wake up after duration
    get_tree().create_timer(duration).timeout.connect(func() -> void:
        if is_alive:
            is_conscious = true
            _change_state(Enums.GuardState.SEARCHING)
            AlertManager.raise_alert(Enums.AlertLevel.ALERT, global_position)
    )

func kill() -> void:
    is_alive = false
    is_conscious = false
    velocity = Vector2.ZERO
    animation_player.play("dead")

func _on_player_spotted(detection_rate: float) -> void:
    _player_visible = true
    _player_detection_rate = detection_rate
    var player: PlayerController = _get_player_reference()
    if player != null:
        last_known_player_pos = player.global_position

func _on_player_lost() -> void:
    _player_visible = false
    _player_detection_rate = 0.0

func _on_sound_heard(source_position: Vector2, noise_level: float) -> void:
    if current_state == Enums.GuardState.COMBAT:
        return  # Already in combat

    if noise_level >= 5.0:
        last_known_player_pos = source_position
        if current_state in [Enums.GuardState.IDLE, Enums.GuardState.PATROL]:
            _change_state(Enums.GuardState.SUSPICIOUS)
    elif noise_level >= 2.0:
        if current_state in [Enums.GuardState.IDLE, Enums.GuardState.PATROL]:
            _change_state(Enums.GuardState.DISTRACTED)
            last_known_player_pos = source_position

var _has_called_backup: bool = false

func _call_backup() -> void:
    _has_called_backup = true
    radio_call.emit("hostile_spotted")
    AlertManager.raise_alert(Enums.AlertLevel.HIGH_ALERT, global_position)

func _get_player_reference() -> PlayerController:
    # Find player in scene tree
    var players: Array[Node] = get_tree().get_nodes_in_group("player")
    if players.size() > 0:
        return players[0] as PlayerController
    return null

func _process_distracted(delta: float) -> void:
    # Brief look toward sound source
    var direction: Vector2 = (last_known_player_pos - global_position).normalized()
    rotation = lerp_angle(rotation, direction.angle(), config.rotation_speed * delta)
    velocity = Vector2.ZERO

    search_timer -= delta
    if search_timer <= 0.0:
        _change_state(Enums.GuardState.PATROL)
```

### 4. Sound Propagation

```gdscript
extends Node
class_name SoundEmitter

signal sound_emitted(position: Vector2, noise_level: float, radius: float)

var _base_radius_per_level: float = 30.0  # pixels per noise level unit

func emit_sound(noise_level: float, source_position: Vector2) -> void:
    var radius: float = noise_level * _base_radius_per_level
    sound_emitted.emit(source_position, noise_level, radius)
    SoundManager.propagate_sound(source_position, noise_level, radius)
```

```gdscript
extends Node
class_name SoundManagerClass
## Autoload: handles global sound propagation

signal sound_propagated(position: Vector2, noise_level: float)

var _listeners: Array[GuardHearing] = []

func register_listener(listener: GuardHearing) -> void:
    _listeners.append(listener)

func unregister_listener(listener: GuardHearing) -> void:
    _listeners.erase(listener)

func propagate_sound(source: Vector2, noise_level: float, radius: float) -> void:
    for listener: GuardHearing in _listeners:
        var distance: float = source.distance_to(listener.global_position)
        if distance > radius:
            continue

        # Check for walls between source and listener
        var attenuation: float = _calculate_attenuation(source, listener.global_position)
        var effective_level: float = noise_level * attenuation

        if effective_level > 0.5:  # Minimum audible threshold
            listener.hear_sound(source, effective_level)

    sound_propagated.emit(source, noise_level)

func _calculate_attenuation(source: Vector2, target: Vector2) -> float:
    var space_state: PhysicsDirectSpaceState2D = get_viewport().world_2d.direct_space_state
    var query: PhysicsRayQueryParameters2D = PhysicsRayQueryParameters2D.create(source, target, 1)  # Layer 1 = walls
    var result: Dictionary = space_state.intersect_ray(query)

    if result.is_empty():
        return 1.0  # No walls, full sound
    else:
        return 0.3  # Sound through wall (attenuated)
```

```gdscript
extends Area2D
class_name GuardHearing

signal sound_heard(source_position: Vector2, noise_level: float)

@export var hearing_multiplier: float = 1.0

func _ready() -> void:
    SoundManager.register_listener(self)

func _exit_tree() -> void:
    SoundManager.unregister_listener(self)

func hear_sound(source: Vector2, noise_level: float) -> void:
    var effective_noise: float = noise_level * hearing_multiplier
    if effective_noise > 1.0:
        sound_heard.emit(source, effective_noise)
```

### 5. Alert Manager (Autoload)

```gdscript
extends Node
class_name AlertManagerClass

signal alert_level_changed(new_level: Enums.AlertLevel)
signal alert_zone_created(position: Vector2, radius: float)

var current_alert_level: Enums.AlertLevel = Enums.AlertLevel.NORMAL
var alert_timer: float = 0.0
var alert_decay_rates: Dictionary = {
    Enums.AlertLevel.CAUTION: 120.0,
    Enums.AlertLevel.ALERT: 180.0,
    Enums.AlertLevel.HIGH_ALERT: 300.0,
    Enums.AlertLevel.LOCKDOWN: -1.0  # Does not decay
}

func _process(delta: float) -> void:
    if current_alert_level == Enums.AlertLevel.NORMAL:
        return

    if current_alert_level == Enums.AlertLevel.LOCKDOWN:
        return  # No decay

    alert_timer -= delta
    if alert_timer <= 0.0:
        _decay_alert()

func raise_alert(level: Enums.AlertLevel, source_position: Vector2) -> void:
    if level as int <= current_alert_level as int:
        return  # Already at this level or higher

    current_alert_level = level
    alert_timer = alert_decay_rates.get(level, 120.0) as float
    alert_level_changed.emit(level)
    alert_zone_created.emit(source_position, 500.0)

    ScoreManager.record_detection()

func reset_alert() -> void:
    current_alert_level = Enums.AlertLevel.NORMAL
    alert_timer = 0.0
    alert_level_changed.emit(Enums.AlertLevel.NORMAL)

func _decay_alert() -> void:
    match current_alert_level:
        Enums.AlertLevel.HIGH_ALERT:
            current_alert_level = Enums.AlertLevel.ALERT
            alert_timer = alert_decay_rates[Enums.AlertLevel.ALERT]
        Enums.AlertLevel.ALERT:
            current_alert_level = Enums.AlertLevel.CAUTION
            alert_timer = alert_decay_rates[Enums.AlertLevel.CAUTION]
        Enums.AlertLevel.CAUTION:
            current_alert_level = Enums.AlertLevel.NORMAL
            alert_timer = 0.0

    alert_level_changed.emit(current_alert_level)
```

### 6. Interactable Base

```gdscript
extends StaticBody2D
class_name InteractableBase

signal interacted(player: PlayerController)
signal interaction_started(player: PlayerController)
signal interaction_complete(player: PlayerController)

@export var interaction_type: Enums.InteractableType
@export var interaction_time: float = 0.0  # 0 = instant
@export var interaction_noise: float = 0.0
@export var requires_item: String = ""
@export var prompt_text: String = "Interact"
@export var is_reusable: bool = true

var is_used: bool = false
var _prompt_visible: bool = false
var _interaction_progress: float = 0.0
var _interacting_player: PlayerController = null

func show_prompt() -> void:
    _prompt_visible = true
    # Show UI prompt

func hide_prompt() -> void:
    _prompt_visible = false
    # Hide UI prompt

func interact(player: PlayerController) -> void:
    if is_used and not is_reusable:
        return

    if requires_item != "" and not player.get_node("PlayerInventory").has_item(requires_item):
        return

    _interacting_player = player
    interaction_started.emit(player)

    if interaction_time > 0.0:
        _start_timed_interaction(player)
    else:
        _complete_interaction(player)

func _start_timed_interaction(player: PlayerController) -> void:
    _interaction_progress = 0.0
    # Show progress bar
    while _interaction_progress < interaction_time:
        _interaction_progress += get_process_delta_time()
        await get_tree().process_frame

        # Check if player cancelled (moved away)
        if player.velocity.length() > 10.0:
            _cancel_interaction()
            return

    _complete_interaction(player)

func _complete_interaction(player: PlayerController) -> void:
    is_used = true
    if interaction_noise > 0.0:
        SoundManager.propagate_sound(global_position, interaction_noise, interaction_noise * 30.0)
    interaction_complete.emit(player)
    interacted.emit(player)
    _on_interact(player)

func _cancel_interaction() -> void:
    _interaction_progress = 0.0
    _interacting_player = null

func _on_interact(player: PlayerController) -> void:
    # Override in subclasses
    pass
```

### 7. Hiding Spot

```gdscript
extends InteractableBase
class_name HidingSpot

@export var exit_position: Vector2 = Vector2.ZERO
@export var can_store_body: bool = false
@export var capacity: int = 1

var occupied: bool = false
var stored_body: Node2D = null

func _ready() -> void:
    interaction_type = Enums.InteractableType.HIDING_SPOT
    prompt_text = "Hide"
    interaction_time = 0.5

func _on_interact(player: PlayerController) -> void:
    if occupied:
        return
    occupied = true
    player.enter_hiding_spot(self)
    prompt_text = "Exit"

func exit(player: PlayerController) -> void:
    occupied = false
    player.exit_hiding_spot()
    prompt_text = "Hide"

func store_body(body: Node2D) -> bool:
    if stored_body != null:
        return false
    stored_body = body
    body.visible = false
    return true
```

### 8. Security Camera

```gdscript
extends Node2D
class_name SecurityCamera

signal player_detected_by_camera(position: Vector2)

@export var rotation_speed: float = 0.5  # radians per second
@export var rotation_range: float = 90.0  # degrees
@export var detection_range: float = 300.0
@export var detection_cone_angle: float = 45.0

var is_active: bool = true
var is_rotating_right: bool = true
var _base_rotation: float = 0.0

@onready var vision_cone: VisionCone = $VisionCone

func _ready() -> void:
    _base_rotation = rotation
    vision_cone.cone_angle = detection_cone_angle
    vision_cone.far_range = detection_range
    vision_cone.player_spotted.connect(_on_player_spotted)

func _process(delta: float) -> void:
    if not is_active:
        return

    # Oscillate rotation
    var half_range: float = deg_to_rad(rotation_range * 0.5)
    if is_rotating_right:
        rotation += rotation_speed * delta
        if rotation > _base_rotation + half_range:
            is_rotating_right = false
    else:
        rotation -= rotation_speed * delta
        if rotation < _base_rotation - half_range:
            is_rotating_right = true

func disable() -> void:
    is_active = false
    vision_cone.set_deferred("monitoring", false)

func _on_player_spotted(detection_rate: float) -> void:
    if detection_rate > 0.3:
        player_detected_by_camera.emit(global_position)
        AlertManager.raise_alert(Enums.AlertLevel.ALERT, global_position)
```

---

## Scene Trees

### Main Level Scene

```
Main (Node2D)
+-- Camera2D (follows player)
+-- TileMapLayer (level geometry)
+-- LightingLayer (CanvasModulate + lights)
|   +-- CanvasModulate (ambient darkness)
|   +-- PointLight2D (light sources)
+-- Player (PlayerController)
|   +-- Sprite2D
|   +-- CollisionStanding (CollisionShape2D)
|   +-- CollisionCrouching (CollisionShape2D)
|   +-- PlayerVisibility
|   +-- PlayerInventory
|   +-- PlayerInteraction
|   +-- InteractionArea (Area2D)
|   +-- SoundEmitter
|   +-- AnimationPlayer
+-- Guards (Node2D)
|   +-- Guard1 (GuardAI)
|   |   +-- Sprite2D
|   |   +-- VisionCone (Area2D)
|   |   +-- GuardHearing
|   |   +-- NavigationAgent2D
|   |   +-- CollisionShape2D
|   |   +-- AnimationPlayer
|   +-- Guard2...
+-- Environment (Node2D)
|   +-- Doors (Node2D)
|   +-- HidingSpots (Node2D)
|   +-- Cameras (Node2D)
|   +-- LightSwitches (Node2D)
|   +-- VentGrates (Node2D)
|   +-- Interactables (Node2D)
+-- NavigationRegion2D
+-- UI (CanvasLayer)
|   +-- StealthHUD
|   +-- DetectionMeter
|   +-- VisibilityIndicator
|   +-- AlertLabel
|   +-- ObjectiveTracker
|   +-- MiniMap
|   +-- InteractionPrompt
|   +-- PauseMenu
+-- AudioStreamPlayer (ambient)
```

### Guard Scene

```
Guard (GuardAI / CharacterBody2D)
+-- Sprite2D
+-- CollisionShape2D
+-- VisionCone (Area2D)
|   +-- CollisionPolygon2D (cone shape)
+-- GuardHearing
+-- NavigationAgent2D
+-- AnimationPlayer
+-- DetectionIndicator (Sprite2D) [!/?/eye icons]
+-- HealthBar (ProgressBar) [hidden by default]
```

---

## Signal Flow

```
DETECTION SIGNAL FLOW:

Player moves/makes noise
    -> PlayerController._update_visibility()
    -> PlayerController._update_sound_emission()
        -> SoundEmitter.emit_sound()
            -> SoundManager.propagate_sound()
                -> GuardHearing.hear_sound()
                    -> GuardAI._on_sound_heard()
                        -> State change (PATROL -> SUSPICIOUS)
                        -> AlertManager.raise_alert()
                            -> StealthHUD._on_alert_changed()

VisionCone detects player
    -> VisionCone.player_spotted signal
        -> GuardAI._on_player_spotted()
            -> detection_meter fills
            -> If threshold crossed:
                -> GuardAI._change_state()
                    -> state_changed signal
                    -> AlertManager.raise_alert()
                        -> All guards notified
                        -> ScoreManager.record_detection()
                            -> StealthHUD updates

INTERACTION SIGNAL FLOW:

Player presses interact near object
    -> InteractableBase.interact(player)
        -> interaction_started signal
        -> _on_interact(player) [subclass implementation]
            -> Door: toggles open/close, emits sound
            -> HidingSpot: player.enter_hiding_spot()
            -> LightSwitch: toggles light, updates LightDetector
        -> interaction_complete signal
            -> SoundManager.propagate_sound() if noisy
```

---

## Input Mapping

### Recommended Input Actions

```
[input]
move_left = Key.A, Joypad Axis 0 (-)
move_right = Key.D, Joypad Axis 0 (+)
move_up = Key.W, Joypad Axis 1 (-)
move_down = Key.S, Joypad Axis 1 (+)
crouch = Key.C, Joypad Button 1
prone = Key.Z
sprint = Key.Shift, Joypad Button 10
run = Key.Shift (light press), Joypad Button 10
interact = Key.E, Joypad Button 2
attack = Mouse Left, Joypad Button 5
takedown = Key.F, Joypad Button 3
throw = Key.G, Joypad Button 4
gadget_next = Mouse Wheel Up
gadget_prev = Mouse Wheel Down
vision_mode = Key.Q, Joypad Button 0
pause = Key.Escape, Joypad Button 6
quick_save = Key.F5
quick_load = Key.F9
```

---

## Performance Considerations

| System | Concern | Solution |
|--------|---------|---------|
| Vision cones | Many raycasts per guard | Limit update rate to 10Hz, only check when player nearby |
| Sound propagation | Many listeners | Spatial hash for nearby guards only |
| AI pathfinding | NavigationAgent per guard | Stagger pathfinding updates across frames |
| Light detection | Many light sources | Pre-bake static lights, only update dynamic lights |
| Physics overlaps | Many Area2D checks | Use physics layers to limit checks |
| Guard state updates | Many guards processing | Only process guards within view distance + margin |
| Detection raycasts | Wall checks per frame | Cache results for 2-3 frames |
| Patrol routes | Path following calculations | Pre-calculate patrol routes at level load |
