# Asymmetric Survival Technical Design Document

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing an asymmetric survival game in Godot 4.6 / 4.7 using GDScript.

---

## Directory Structure

```
res://
├── project.godot
├── scenes/
│   ├── main/
│   │   ├── game_manager.tscn
│   │   ├── match_controller.tscn
│   │   └── lobby.tscn
│   ├── characters/
│   │   ├── survivor/
│   │   │   ├── survivor_base.tscn
│   │   │   └── survivor_camera.tscn
│   │   └── hunter/
│   │       ├── hunter_base.tscn
│   │       └── hunter_camera.tscn
│   ├── objectives/
│   │   ├── generator.tscn
│   │   ├── exit_gate.tscn
│   │   └── hatch.tscn
│   ├── interactables/
│   │   ├── hook.tscn
│   │   ├── pallet.tscn
│   │   ├── window.tscn
│   │   └── locker.tscn
│   ├── map/
│   │   ├── map_base.tscn
│   │   └── tiles/
│   └── ui/
│       ├── survivor_hud.tscn
│       ├── hunter_hud.tscn
│       ├── skill_check.tscn
│       └── results_screen.tscn
├── scripts/
│   ├── core/
│   │   ├── match_manager.gd
│   │   └── game_state.gd
│   ├── characters/
│   │   ├── survivor_controller.gd
│   │   ├── hunter_controller.gd
│   │   └── health_state.gd
│   ├── objectives/
│   │   ├── generator_system.gd
│   │   └── escape_system.gd
│   ├── mechanics/
│   │   ├── skill_check.gd
│   │   ├── hook_system.gd
│   │   └── terror_radius.gd
│   └── ai/
│       └── hunter_ai.gd
├── resources/
│   ├── hunters/
│   ├── survivors/
│   └── perks/
└── data/
    ├── hunters.json
    ├── survivors.json
    └── perks.json
```

---

## Core Systems

### Match Manager

```gdscript
# scripts/core/match_manager.gd
class_name MatchManager
extends Node

signal match_started()
signal match_ended(result: MatchResult)
signal generator_completed(remaining: int)
signal survivor_escaped(survivor: Node3D)
signal survivor_sacrificed(survivor: Node3D)
signal exit_gates_powered()

enum MatchResult { HUNTER_WIN, SURVIVOR_WIN, DRAW }
enum MatchPhase { LOADING, PLAYING, END_GAME, FINISHED }

const GENERATORS_TO_POWER: int = 5
const TOTAL_GENERATORS: int = 7

var current_phase: MatchPhase = MatchPhase.LOADING
var generators_completed: int = 0
var survivors_alive: int = 4
var survivors_escaped: int = 0
var survivors_sacrificed: int = 0

var hunter: Node3D
var survivors: Array[Node3D] = []
var generators: Array[Node3D] = []
var exit_gates: Array[Node3D] = []
var hatch: Node3D

var end_game_collapse_timer: float = 120.0
var collapse_active: bool = false

func _ready() -> void:
    _find_match_objects()

func _find_match_objects() -> void:
    hunter = get_tree().get_first_node_in_group("hunter")
    survivors = get_tree().get_nodes_in_group("survivors") as Array[Node3D]
    generators = get_tree().get_nodes_in_group("generators") as Array[Node3D]
    exit_gates = get_tree().get_nodes_in_group("exit_gates") as Array[Node3D]
    hatch = get_tree().get_first_node_in_group("hatch")

    for gen in generators:
        gen.completed.connect(_on_generator_completed)

func _process(delta: float) -> void:
    if current_phase == MatchPhase.END_GAME and collapse_active:
        end_game_collapse_timer -= delta
        if end_game_collapse_timer <= 0:
            _force_end_match()

func start_match() -> void:
    current_phase = MatchPhase.PLAYING
    survivors_alive = survivors.size()
    match_started.emit()

func _on_generator_completed() -> void:
    generators_completed += 1
    generator_completed.emit(GENERATORS_TO_POWER - generators_completed)

    if generators_completed >= GENERATORS_TO_POWER:
        _power_exit_gates()

func _power_exit_gates() -> void:
    for gate in exit_gates:
        gate.power_on()

    exit_gates_powered.emit()

func on_survivor_escaped(survivor: Node3D) -> void:
    survivors_escaped += 1
    survivors_alive -= 1
    survivor_escaped.emit(survivor)
    _check_match_end()

func on_survivor_sacrificed(survivor: Node3D) -> void:
    survivors_sacrificed += 1
    survivors_alive -= 1
    survivor_sacrificed.emit(survivor)
    _check_match_end()

    if survivors_alive == 1 and generators_completed < GENERATORS_TO_POWER:
        _spawn_hatch()

func _spawn_hatch() -> void:
    if hatch:
        hatch.open()

func _check_match_end() -> void:
    if survivors_alive == 0:
        _end_match(MatchResult.HUNTER_WIN)
    elif survivors_escaped == 4:
        _end_match(MatchResult.SURVIVOR_WIN)

func start_end_game_collapse() -> void:
    current_phase = MatchPhase.END_GAME
    collapse_active = true

func _force_end_match() -> void:
    for survivor in survivors:
        if survivor.is_alive:
            survivor.force_sacrifice()

    _end_match(MatchResult.HUNTER_WIN)

func _end_match(result: MatchResult) -> void:
    current_phase = MatchPhase.FINISHED
    match_ended.emit(result)

func get_alive_survivors() -> Array[Node3D]:
    var alive: Array[Node3D] = []
    for survivor in survivors:
        if survivor.is_alive:
            alive.append(survivor)
    return alive
```

### Survivor Controller

```gdscript
# scripts/characters/survivor_controller.gd
class_name SurvivorController
extends CharacterBody3D

signal health_state_changed(state: HealthState)
signal hooked(hook: Node3D)
signal unhooked()
signal escaped()
signal sacrificed()
signal action_started(action_name: String)
signal action_completed(action_name: String)

enum HealthState { HEALTHY, INJURED, DYING, HOOKED, DEAD }

@export_group("Movement")
@export var walk_speed: float = 2.26
@export var run_speed: float = 4.0
@export var crouch_speed: float = 1.13
@export var crawl_speed: float = 0.7

@export_group("Actions")
@export var heal_time: float = 16.0
@export var self_heal_time: float = 32.0
@export var unhook_time: float = 1.0

@onready var camera: Camera3D = $Camera3D
@onready var interaction_ray: RayCast3D = $Camera3D/InteractionRay

var current_health: HealthState = HealthState.HEALTHY
var is_running: bool = false
var is_crouching: bool = false
var is_in_action: bool = false
var current_action: String = ""
var action_progress: float = 0.0

var hook_stage: int = 0
var hook_timer: float = 0.0
var current_hook: Node3D = null

var is_alive: bool = true
var has_escaped: bool = false

var gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity")
var mouse_sensitivity: float = 0.002

func _ready() -> void:
    Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
    add_to_group("survivors")

func _unhandled_input(event: InputEvent) -> void:
    if event is InputEventMouseMotion and is_alive and current_health != HealthState.HOOKED:
        rotate_y(-event.relative.x * mouse_sensitivity)
        camera.rotate_x(-event.relative.y * mouse_sensitivity)
        camera.rotation.x = clamp(camera.rotation.x, deg_to_rad(-70), deg_to_rad(70))

func _physics_process(delta: float) -> void:
    if not is_alive or has_escaped:
        return

    match current_health:
        HealthState.HOOKED:
            _process_hooked(delta)
        HealthState.DYING:
            _process_dying(delta)
        _:
            _process_normal_movement(delta)
            _process_actions(delta)

    if not is_on_floor():
        velocity.y -= gravity * delta

    move_and_slide()

func _process_normal_movement(delta: float) -> void:
    if is_in_action:
        velocity.x = 0
        velocity.z = 0
        return

    var input_dir = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
    var direction = (transform.basis * Vector3(input_dir.x, 0, input_dir.y)).normalized()

    is_running = Input.is_action_pressed("sprint") and not is_crouching
    is_crouching = Input.is_action_pressed("crouch")

    var speed = walk_speed
    if is_running:
        speed = run_speed
    elif is_crouching:
        speed = crouch_speed

    if direction:
        velocity.x = direction.x * speed
        velocity.z = direction.z * speed
    else:
        velocity.x = move_toward(velocity.x, 0, speed)
        velocity.z = move_toward(velocity.z, 0, speed)

func _process_dying(delta: float) -> void:
    var input_dir = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
    var direction = (transform.basis * Vector3(input_dir.x, 0, input_dir.y)).normalized()

    if direction:
        velocity.x = direction.x * crawl_speed
        velocity.z = direction.z * crawl_speed
    else:
        velocity.x = 0
        velocity.z = 0

func _process_hooked(delta: float) -> void:
    hook_timer -= delta

    if hook_timer <= 0:
        if hook_stage < 2:
            hook_stage += 1
            hook_timer = 60.0
        else:
            _sacrifice()

func _process_actions(delta: float) -> void:
    if Input.is_action_just_pressed("interact"):
        _try_interact()

    if Input.is_action_just_released("interact") and is_in_action:
        _cancel_action()

func _try_interact() -> void:
    if interaction_ray.is_colliding():
        var collider = interaction_ray.get_collider()

        if collider.is_in_group("generators"):
            _start_action("repair", collider)
        elif collider.is_in_group("hooks") and collider.has_survivor():
            _start_action("unhook", collider)
        elif collider.is_in_group("exit_gates"):
            _start_action("open_gate", collider)
        elif collider.is_in_group("survivors") and collider.current_health == HealthState.INJURED:
            _start_action("heal", collider)

func _start_action(action_name: String, target: Node) -> void:
    is_in_action = true
    current_action = action_name
    action_progress = 0.0
    action_started.emit(action_name)

func _cancel_action() -> void:
    is_in_action = false
    current_action = ""
    action_progress = 0.0

func take_hit() -> void:
    match current_health:
        HealthState.HEALTHY:
            current_health = HealthState.INJURED
        HealthState.INJURED:
            current_health = HealthState.DYING

    health_state_changed.emit(current_health)

func get_hooked(hook: Node3D) -> void:
    current_hook = hook
    hook_stage += 1

    if hook_stage >= 3:
        _sacrifice()
        return

    current_health = HealthState.HOOKED
    hook_timer = 60.0
    global_position = hook.get_hook_position()
    hooked.emit(hook)
    health_state_changed.emit(current_health)

func get_unhooked() -> void:
    current_hook = null
    current_health = HealthState.INJURED
    unhooked.emit()
    health_state_changed.emit(current_health)

func heal_to_healthy() -> void:
    if current_health == HealthState.INJURED:
        current_health = HealthState.HEALTHY
        health_state_changed.emit(current_health)

func _sacrifice() -> void:
    is_alive = false
    current_health = HealthState.DEAD
    sacrificed.emit()
    health_state_changed.emit(current_health)

    var match_manager = get_tree().get_first_node_in_group("match_manager")
    if match_manager:
        match_manager.on_survivor_sacrificed(self)

func escape() -> void:
    has_escaped = true
    escaped.emit()

    var match_manager = get_tree().get_first_node_in_group("match_manager")
    if match_manager:
        match_manager.on_survivor_escaped(self)

func force_sacrifice() -> void:
    _sacrifice()

func get_noise_level() -> float:
    if is_running:
        return 1.0
    elif is_crouching:
        return 0.2
    elif velocity.length() > 0.1:
        return 0.5
    return 0.0
```

### Hunter Controller

```gdscript
# scripts/characters/hunter_controller.gd
class_name HunterController
extends CharacterBody3D

signal attack_started()
signal attack_hit(target: Node3D)
signal survivor_picked_up(survivor: Node3D)
signal survivor_hooked(survivor: Node3D, hook: Node3D)
signal power_activated()

@export_group("Movement")
@export var base_speed: float = 4.6
@export var carrying_speed: float = 3.68
@export var lunge_speed: float = 6.0
@export var lunge_distance: float = 3.0

@export_group("Combat")
@export var attack_cooldown: float = 2.5
@export var attack_range: float = 2.0
@export var terror_radius: float = 32.0

@export_group("Power")
@export var power_cooldown: float = 20.0
@export var power_charges: int = 3

@onready var camera: Camera3D = $Camera3D
@onready var attack_area: Area3D = $AttackArea
@onready var terror_area: Area3D = $TerrorArea

var can_attack: bool = true
var is_attacking: bool = false
var is_carrying: bool = false
var carried_survivor: Node3D = null

var power_ready: bool = true
var current_charges: int = 3

var gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity")
var mouse_sensitivity: float = 0.002

func _ready() -> void:
    Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
    add_to_group("hunter")
    _setup_terror_radius()

func _setup_terror_radius() -> void:
    var shape = terror_area.get_node("CollisionShape3D").shape as SphereShape3D
    shape.radius = terror_radius

func _unhandled_input(event: InputEvent) -> void:
    if event is InputEventMouseMotion:
        rotate_y(-event.relative.x * mouse_sensitivity)
        camera.rotate_x(-event.relative.y * mouse_sensitivity)
        camera.rotation.x = clamp(camera.rotation.x, deg_to_rad(-70), deg_to_rad(70))

func _physics_process(delta: float) -> void:
    _process_movement(delta)
    _process_actions()

    if not is_on_floor():
        velocity.y -= gravity * delta

    move_and_slide()

func _process_movement(delta: float) -> void:
    var input_dir = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
    var direction = (transform.basis * Vector3(input_dir.x, 0, input_dir.y)).normalized()

    var speed = carrying_speed if is_carrying else base_speed

    if direction:
        velocity.x = direction.x * speed
        velocity.z = direction.z * speed
    else:
        velocity.x = move_toward(velocity.x, 0, speed)
        velocity.z = move_toward(velocity.z, 0, speed)

func _process_actions() -> void:
    if Input.is_action_just_pressed("attack") and can_attack and not is_carrying:
        _perform_attack()

    if Input.is_action_just_pressed("power") and power_ready:
        _activate_power()

    if Input.is_action_just_pressed("interact"):
        _try_interact()

    if is_carrying and Input.is_action_just_pressed("drop"):
        _drop_survivor()

func _perform_attack() -> void:
    is_attacking = true
    can_attack = false
    attack_started.emit()

    var bodies = attack_area.get_overlapping_bodies()
    for body in bodies:
        if body.is_in_group("survivors"):
            var survivor = body as SurvivorController
            if survivor.current_health != SurvivorController.HealthState.DYING:
                survivor.take_hit()
                attack_hit.emit(survivor)
                break

    await get_tree().create_timer(attack_cooldown).timeout
    is_attacking = false
    can_attack = true

func _activate_power() -> void:
    if current_charges <= 0:
        return

    power_ready = false
    current_charges -= 1
    power_activated.emit()

    _execute_power()

    await get_tree().create_timer(power_cooldown).timeout
    power_ready = true

func _execute_power() -> void:
    pass

func _try_interact() -> void:
    if is_carrying:
        _try_hook_survivor()
    else:
        _try_pickup_survivor()

func _try_pickup_survivor() -> void:
    var bodies = attack_area.get_overlapping_bodies()
    for body in bodies:
        if body.is_in_group("survivors"):
            var survivor = body as SurvivorController
            if survivor.current_health == SurvivorController.HealthState.DYING:
                _pickup_survivor(survivor)
                break

func _pickup_survivor(survivor: Node3D) -> void:
    is_carrying = true
    carried_survivor = survivor
    survivor.visible = false
    survivor_picked_up.emit(survivor)

func _try_hook_survivor() -> void:
    var hooks = get_tree().get_nodes_in_group("hooks")
    var nearest_hook: Node3D = null
    var nearest_dist: float = 5.0

    for hook in hooks:
        if hook.is_available():
            var dist = global_position.distance_to(hook.global_position)
            if dist < nearest_dist:
                nearest_dist = dist
                nearest_hook = hook

    if nearest_hook:
        _hook_survivor(nearest_hook)

func _hook_survivor(hook: Node3D) -> void:
    if not carried_survivor:
        return

    carried_survivor.visible = true
    carried_survivor.get_hooked(hook)
    hook.hook_survivor(carried_survivor)

    survivor_hooked.emit(carried_survivor, hook)

    is_carrying = false
    carried_survivor = null

func _drop_survivor() -> void:
    if not carried_survivor:
        return

    carried_survivor.visible = true
    carried_survivor.global_position = global_position + Vector3.FORWARD * 2

    is_carrying = false
    carried_survivor = null

func get_survivors_in_terror() -> Array[Node3D]:
    var survivors: Array[Node3D] = []
    var bodies = terror_area.get_overlapping_bodies()

    for body in bodies:
        if body.is_in_group("survivors"):
            survivors.append(body)

    return survivors
```

### Generator System

```gdscript
# scripts/objectives/generator_system.gd
class_name Generator
extends Node3D

signal progress_changed(progress: float)
signal completed()
signal regressed(amount: float)
signal skill_check_triggered(difficulty: float)

const REPAIR_TIME: float = 80.0
const REGRESSION_RATE: float = 0.25
const SKILL_CHECK_INTERVAL: float = 8.0

@export var is_completed: bool = false

var repair_progress: float = 0.0
var is_being_repaired: bool = false
var repairing_survivors: Array[Node3D] = []
var is_regressing: bool = false
var skill_check_timer: float = 0.0

@onready var interaction_area: Area3D = $InteractionArea
@onready var lights: Array[Node3D] = [$Light1, $Light2, $Light3, $Light4]

func _ready() -> void:
    add_to_group("generators")
    _update_lights()

func _process(delta: float) -> void:
    if is_completed:
        return

    if is_being_repaired:
        _process_repair(delta)
    elif is_regressing:
        _process_regression(delta)

func _process_repair(delta: float) -> void:
    var repair_speed = _calculate_repair_speed()
    repair_progress += (repair_speed / REPAIR_TIME) * delta
    repair_progress = clamp(repair_progress, 0.0, 1.0)

    progress_changed.emit(repair_progress)
    _update_lights()

    skill_check_timer += delta
    if skill_check_timer >= SKILL_CHECK_INTERVAL:
        skill_check_timer = 0.0
        _trigger_skill_check()

    if repair_progress >= 1.0:
        _complete()

func _process_regression(delta: float) -> void:
    repair_progress -= REGRESSION_RATE * delta / REPAIR_TIME
    repair_progress = max(0.0, repair_progress)
    progress_changed.emit(repair_progress)
    _update_lights()

    if repair_progress <= 0:
        is_regressing = false

func _calculate_repair_speed() -> float:
    var count = repairing_survivors.size()
    match count:
        1: return 1.0
        2: return 1.75
        3: return 2.25
        4: return 2.5
        _: return 0.0

func start_repair(survivor: Node3D) -> void:
    if survivor not in repairing_survivors:
        repairing_survivors.append(survivor)
        is_being_repaired = true
        is_regressing = false

func stop_repair(survivor: Node3D) -> void:
    repairing_survivors.erase(survivor)
    if repairing_survivors.is_empty():
        is_being_repaired = false

func kick() -> void:
    is_regressing = true
    _trigger_skill_check()

func _trigger_skill_check() -> void:
    for survivor in repairing_survivors:
        if survivor.has_method("show_skill_check"):
            survivor.show_skill_check(0.2)

    skill_check_triggered.emit(0.2)

func on_skill_check_failed(survivor: Node3D) -> void:
    repair_progress -= 0.03
    repair_progress = max(0.0, repair_progress)
    progress_changed.emit(repair_progress)

func on_skill_check_great(survivor: Node3D) -> void:
    repair_progress += 0.01
    repair_progress = min(repair_progress, 1.0)
    progress_changed.emit(repair_progress)

func _complete() -> void:
    is_completed = true
    is_being_repaired = false
    repairing_survivors.clear()

    for light in lights:
        light.visible = true

    completed.emit()

func _update_lights() -> void:
    var lit_count = int(repair_progress * lights.size())
    for i in lights.size():
        lights[i].visible = i < lit_count or is_completed
```

### Hook System

```gdscript
# scripts/mechanics/hook_system.gd
class_name Hook
extends Node3D

signal survivor_hooked_signal(survivor: Node3D)
signal survivor_unhooked_signal(survivor: Node3D)
signal survivor_sacrificed_signal(survivor: Node3D)

@export var hook_position_offset: Vector3 = Vector3(0, 2, 0)

var hooked_survivor: Node3D = null
var is_broken: bool = false

@onready var hook_point: Node3D = $HookPoint
@onready var interaction_area: Area3D = $InteractionArea

func _ready() -> void:
    add_to_group("hooks")

func is_available() -> bool:
    return hooked_survivor == null and not is_broken

func has_survivor() -> bool:
    return hooked_survivor != null

func get_hook_position() -> Vector3:
    return hook_point.global_position

func hook_survivor(survivor: Node3D) -> void:
    hooked_survivor = survivor
    survivor_hooked_signal.emit(survivor)

func unhook_survivor(rescuer: Node3D) -> void:
    if hooked_survivor:
        var survivor = hooked_survivor
        hooked_survivor.get_unhooked()
        hooked_survivor = null
        survivor_unhooked_signal.emit(survivor)

func sacrifice_survivor() -> void:
    if hooked_survivor:
        hooked_survivor._sacrifice()
        survivor_sacrificed_signal.emit(hooked_survivor)
        hooked_survivor = null

func sabotage() -> void:
    is_broken = true
    await get_tree().create_timer(180.0).timeout
    is_broken = false
```

---

## Data Formats

### Hunters Configuration (hunters.json)

```json
{
  "hunters": [
    {
      "id": "stalker",
      "name": "The Stalker",
      "speed": 4.6,
      "terror_radius": 32,
      "power": {
        "name": "Night Shroud",
        "description": "Become undetectable",
        "type": "stealth",
        "duration": 15,
        "cooldown": 30
      },
      "perks": [
        {
          "id": "hex_fear",
          "name": "Hex: Fear",
          "description": "Survivors scream when within 16m",
          "tier": "teachable"
        }
      ]
    }
  ]
}
```

### Survivors Configuration (survivors.json)

```json
{
  "survivors": [
    {
      "id": "medic",
      "name": "Alex Chen",
      "perks": [
        {
          "id": "self_care",
          "name": "Self Care",
          "description": "Heal yourself at 50% speed",
          "tier": "teachable"
        },
        {
          "id": "botany",
          "name": "Botany Knowledge",
          "description": "Heal 33% faster",
          "tier": "teachable"
        }
      ]
    }
  ]
}
```

---

## Testing Checklist

### Survivor Mechanics
- [ ] Movement speeds correct
- [ ] Health states transition properly
- [ ] Hooking and unhooking work
- [ ] Actions can be performed
- [ ] Skill checks trigger

### Hunter Mechanics
- [ ] Attack hits and cooldown work
- [ ] Terror radius affects survivors
- [ ] Carrying survivors works
- [ ] Hooking survivors works
- [ ] Power activates correctly

### Objectives
- [ ] Generator repair progresses
- [ ] Multiple survivors speed up repair
- [ ] Regression works when kicked
- [ ] Completion triggers gate power

### Match Flow
- [ ] Match starts correctly
- [ ] Win conditions trigger
- [ ] End game collapse works
- [ ] Results display properly

---

*This technical design provides implementation patterns for asymmetric survival games in Godot 4.6 / 4.7. Adapt hunter powers, survivor mechanics, and objective systems to your specific requirements.*
