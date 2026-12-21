# Component Architecture - Technical Implementation Guide

This guide covers implementing modular, optional gameplay components in Godot 4.6 / 4.7 that can be added or removed without breaking core functionality.

---

## 1. Overview

Component-based design separates optional features into independent scripts that:
- Can be added/removed by adding/removing child nodes
- Communicate via signals and method calls
- Don't require modification to core player code
- Work across multiple control modes

---

## 2. Component Pattern

### 2.1 Basic Component Structure

```gdscript
# base_component.gd (optional base class)
extends Node
class_name GameComponent

signal component_ready

var _player: CharacterBody3D

func _ready() -> void:
    # Find player (parent)
    _player = get_parent() as CharacterBody3D
    if not _player:
        push_error("%s: Parent must be CharacterBody3D" % name)
        queue_free()
        return

    # Wait for scene to settle
    await get_tree().process_frame

    # Initialize component
    _initialize()
    component_ready.emit()

func _initialize() -> void:
    # Override in subclass
    pass
```

### 2.2 Scene Structure

```
Player (CharacterBody3D)
├── PlayerController.gd          # Core movement/input
├── WeaponComponent (Node3D)     # Optional: weapon visuals
├── ShootingComponent (Node)     # Optional: firing logic
├── HealthComponent (Node)       # Optional: damage system
└── [Other components...]
```

---

## 3. WeaponComponent Implementation

Manages weapon models and muzzle positions across all control modes.

### 3.1 Full Implementation

```gdscript
# weapon_component.gd
extends Node3D
class_name WeaponComponent

signal weapon_ready
signal weapon_changed(weapon_scene_path: String)

# References
var _player: CharacterBody3D
var _camera: Camera3D
var _controller_mode: String = ""

# Weapon management
var _current_weapon: Node3D = null
var _muzzle_marker: Node3D = null

# Config
var _show_weapon: bool = true
var _weapon_model_path: String = ""
var _default_muzzle_offset: Vector3 = Vector3(0, 0, -1.0)

func _ready() -> void:
    _player = get_parent() as CharacterBody3D
    if not _player:
        push_error("WeaponComponent: Parent must be CharacterBody3D")
        queue_free()
        return

    await get_tree().process_frame

    _detect_controller_mode()
    _load_config()
    _find_camera()
    _load_weapon_model()

    weapon_ready.emit()

func _detect_controller_mode() -> void:
    _controller_mode = GameConfig.get_value("global", "controller_mode", "first_person")

func _load_config() -> void:
    # Mode-specific weapon visibility
    var show_key = "show_weapon_" + _controller_mode
    _show_weapon = GameConfig.get_value("weapons", show_key, true)

    # Mode-specific weapon model
    var model_key = "weapon_model_" + _controller_mode
    _weapon_model_path = GameConfig.get_value("weapons", model_key, "")

    # Default muzzle offset
    _default_muzzle_offset = Vector3(
        GameConfig.get_value("weapons", "default_muzzle_offset_x", 0.0),
        GameConfig.get_value("weapons", "default_muzzle_offset_y", 0.0),
        GameConfig.get_value("weapons", "default_muzzle_offset_z", -1.0)
    )

func _find_camera() -> void:
    _camera = _find_active_camera(_player.get_tree().root)

func _find_active_camera(node: Node) -> Camera3D:
    if node is Camera3D and node.current:
        return node
    for child in node.get_children():
        var result = _find_active_camera(child)
        if result:
            return result
    return null

func _load_weapon_model() -> void:
    # Clear existing weapon
    if _current_weapon:
        _current_weapon.queue_free()
        _current_weapon = null
        _muzzle_marker = null

    # Check if weapon should be visible
    if not _show_weapon or _weapon_model_path.is_empty():
        return

    # Load weapon scene
    if not ResourceLoader.exists(_weapon_model_path):
        push_error("WeaponComponent: Weapon not found: " + _weapon_model_path)
        return

    var weapon_scene = load(_weapon_model_path)
    _current_weapon = weapon_scene.instantiate()

    # Attach based on mode
    _attach_weapon_to_parent()

    # Find muzzle marker
    _find_muzzle_marker()

    weapon_changed.emit(_weapon_model_path)

func _attach_weapon_to_parent() -> void:
    match _controller_mode:
        "first_person":
            # Attach to camera
            if _camera:
                _camera.add_child(_current_weapon)
                _current_weapon.position = Vector3(0.3, -0.2, -0.5)

        "third_person", "over_the_shoulder":
            # Attach to component (follows player)
            add_child(_current_weapon)
            _current_weapon.position = Vector3(0.2, 1.1, -0.3)

        "top_down", "isometric":
            # Visible from above
            add_child(_current_weapon)
            _current_weapon.position = Vector3(0.3, 0.6, 0.3)
            _current_weapon.scale = Vector3(1.2, 1.2, 1.2)

        _:
            add_child(_current_weapon)

func _find_muzzle_marker() -> void:
    if not _current_weapon:
        return

    # Search for Muzzle node in weapon hierarchy
    _muzzle_marker = _find_node_by_name(_current_weapon, "Muzzle")

    if not _muzzle_marker:
        # Create default muzzle marker
        _muzzle_marker = Marker3D.new()
        _muzzle_marker.name = "Muzzle"
        _current_weapon.add_child(_muzzle_marker)
        _muzzle_marker.position = _default_muzzle_offset

func _find_node_by_name(node: Node, target_name: String) -> Node:
    if node.name == target_name:
        return node
    for child in node.get_children():
        var result = _find_node_by_name(child, target_name)
        if result:
            return result
    return null

# === PUBLIC API ===

func get_muzzle_position() -> Vector3:
    if _muzzle_marker:
        return _muzzle_marker.global_position

    # Fallback: offset from camera or player
    if _camera and _controller_mode in ["first_person", "third_person", "over_the_shoulder"]:
        var offset = 2.0 if _controller_mode != "first_person" else 1.0
        return _camera.global_position + (-_camera.global_transform.basis.z * offset)

    return _player.global_position + Vector3(0, 1.5, 0) + _default_muzzle_offset

func get_fire_direction() -> Vector3:
    if not _camera:
        return -_player.global_transform.basis.z

    # Raycast from camera center to find target
    var from = _camera.global_position
    var to = from + (-_camera.global_transform.basis.z * 1000.0)

    var space_state = _player.get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(from, to)
    query.exclude = [_player]

    var result = space_state.intersect_ray(query)

    var target_pos: Vector3
    if result:
        target_pos = result.position
    else:
        target_pos = to

    return (target_pos - get_muzzle_position()).normalized()

func has_weapon() -> bool:
    return _current_weapon != null

func reload_weapon() -> void:
    _load_weapon_model()
```

---

## 4. ShootingComponent Implementation

Handles firing logic, working with WeaponComponent for positioning.

### 4.1 Full Implementation

```gdscript
# shooting_component.gd
extends Node
class_name ShootingComponent

signal shot_fired
signal ammo_changed(current: int, max_ammo: int)
signal reload_started
signal reload_finished

# Config
var fire_rate: float = 0.15
var projectile_speed: float = 50.0
var projectile_gravity_scale: float = 0.15
var max_ammo: int = -1  # -1 = unlimited
var ammo_per_clip: int = 30
var current_ammo: int = 30
var reload_time: float = 2.0

# State
var _can_shoot: bool = true
var _is_reloading: bool = false
var _player: CharacterBody3D
var _weapon_component: WeaponComponent
var _controller_mode: String = ""
var _projectile_scene: PackedScene

func _ready() -> void:
    _player = get_parent() as CharacterBody3D
    if not _player:
        push_error("ShootingComponent: Parent must be CharacterBody3D")
        queue_free()
        return

    # Load projectile scene
    _projectile_scene = load("res://assets/projectile.tscn")
    if not _projectile_scene:
        push_error("ShootingComponent: Could not load projectile scene")
        queue_free()
        return

    await get_tree().process_frame

    # Find WeaponComponent
    _weapon_component = _player.get_node_or_null("WeaponComponent")
    if not _weapon_component:
        push_error("ShootingComponent: WeaponComponent required")
        queue_free()
        return

    # Wait for weapon to be ready
    if not _weapon_component.has_weapon():
        await _weapon_component.weapon_ready

    _detect_controller_mode()
    _load_config()

    if max_ammo > 0:
        current_ammo = ammo_per_clip
        ammo_changed.emit(current_ammo, ammo_per_clip)

func _detect_controller_mode() -> void:
    _controller_mode = GameConfig.get_value("global", "controller_mode", "first_person")

func _load_config() -> void:
    # Mode-specific fire rates
    if _controller_mode == "tank":
        fire_rate = GameConfig.get_value("shooting", "fire_rate_tank", 0.5)
        projectile_speed = GameConfig.get_value("shooting", "projectile_speed_tank", 40.0)
    else:
        fire_rate = GameConfig.get_value("shooting", "fire_rate_fps", 0.15)
        projectile_speed = GameConfig.get_value("shooting", "projectile_speed_fps", 50.0)

    projectile_gravity_scale = GameConfig.get_value("shooting", "projectile_gravity_scale", 0.15)
    max_ammo = GameConfig.get_value("shooting", "max_ammo", -1)
    ammo_per_clip = GameConfig.get_value("shooting", "ammo_per_clip", 30)
    reload_time = GameConfig.get_value("shooting", "reload_time", 2.0)

func _unhandled_input(event: InputEvent) -> void:
    # Mode-specific input handling
    match _controller_mode:
        "isometric":
            # Right-click to shoot (left-click is movement)
            if event is InputEventMouseButton:
                if event.button_index == MOUSE_BUTTON_RIGHT and event.pressed:
                    _try_shoot()

        "top_down", "free_camera":
            # Left-click to shoot
            if event is InputEventMouseButton:
                if event.button_index == MOUSE_BUTTON_LEFT and event.pressed:
                    _try_shoot()

        _:
            # Default: use shoot action
            if event.is_action_pressed("shoot"):
                _try_shoot()

func _try_shoot() -> void:
    if not _can_shoot or _is_reloading:
        return

    if not _check_ammo():
        return

    _shoot()

func _check_ammo() -> bool:
    if max_ammo == -1:
        return true  # Unlimited

    if current_ammo > 0:
        return true

    # Out of ammo - auto reload
    if not _is_reloading:
        _start_reload()
    return false

func _shoot() -> void:
    if not _projectile_scene or not _weapon_component:
        return

    # Get position and direction from WeaponComponent
    var muzzle_pos = _weapon_component.get_muzzle_position()
    var fire_direction = _weapon_component.get_fire_direction()

    # Spawn projectile
    var projectile = _projectile_scene.instantiate() as RigidBody3D
    get_tree().root.add_child(projectile)
    projectile.global_position = muzzle_pos

    # Launch with velocity
    if projectile.has_method("launch"):
        projectile.launch(fire_direction, projectile_speed, projectile_gravity_scale)
    else:
        projectile.linear_velocity = fire_direction * projectile_speed
        projectile.gravity_scale = projectile_gravity_scale

    # Update ammo
    if max_ammo > 0:
        current_ammo -= 1
        ammo_changed.emit(current_ammo, ammo_per_clip)

    shot_fired.emit()
    _start_cooldown()

func _start_cooldown() -> void:
    _can_shoot = false
    await get_tree().create_timer(fire_rate).timeout
    _can_shoot = true

func _start_reload() -> void:
    if _is_reloading or max_ammo == -1:
        return

    _is_reloading = true
    reload_started.emit()

    await get_tree().create_timer(reload_time).timeout

    current_ammo = ammo_per_clip
    _is_reloading = false
    reload_finished.emit()
    ammo_changed.emit(current_ammo, ammo_per_clip)

func reload() -> void:
    if not _is_reloading and current_ammo < ammo_per_clip:
        _start_reload()
```

---

## 5. Component Communication

### 5.1 Signal-Based Communication

```gdscript
# UI listening to shooting events
func _ready() -> void:
    var shooting = player.get_node_or_null("ShootingComponent")
    if shooting:
        shooting.ammo_changed.connect(_on_ammo_changed)
        shooting.reload_started.connect(_on_reload_started)
        shooting.reload_finished.connect(_on_reload_finished)

func _on_ammo_changed(current: int, max_ammo: int) -> void:
    ammo_label.text = "%d / %d" % [current, max_ammo]

func _on_reload_started() -> void:
    reload_indicator.show()

func _on_reload_finished() -> void:
    reload_indicator.hide()
```

### 5.2 Method-Based Communication

```gdscript
# Controller triggering reload
func handle_input(event: InputEvent) -> void:
    if event.is_action_pressed("reload"):
        var shooting = get_node_or_null("ShootingComponent")
        if shooting and shooting.has_method("reload"):
            shooting.reload()
```

### 5.3 Finding Components

```gdscript
# Safe component access pattern
func get_component(component_name: String) -> Node:
    return get_node_or_null(component_name)

# Usage
var weapon = get_component("WeaponComponent") as WeaponComponent
if weapon:
    var muzzle_pos = weapon.get_muzzle_position()
```

---

## 6. Adding Optional Components

### 6.1 Health Component Example

```gdscript
# health_component.gd
extends Node
class_name HealthComponent

signal health_changed(current: int, max_health: int)
signal died

var max_health: int = 100
var current_health: int = 100

func _ready() -> void:
    max_health = GameConfig.get_value("player", "max_health", 100)
    current_health = max_health

func take_damage(amount: int) -> void:
    current_health = max(0, current_health - amount)
    health_changed.emit(current_health, max_health)

    if current_health <= 0:
        died.emit()

func heal(amount: int) -> void:
    current_health = min(max_health, current_health + amount)
    health_changed.emit(current_health, max_health)

func is_alive() -> bool:
    return current_health > 0
```

### 6.2 Using the Component

```gdscript
# In projectile hit detection
func _on_body_entered(body: Node) -> void:
    var health = body.get_node_or_null("HealthComponent")
    if health:
        health.take_damage(damage_amount)
```

---

## 7. Component Dependencies

### 7.1 Handling Missing Components

```gdscript
# Graceful degradation
func _ready() -> void:
    _weapon_component = get_parent().get_node_or_null("WeaponComponent")

    if not _weapon_component:
        push_warning("ShootingComponent: WeaponComponent missing, using fallback")
        # Component still works with fallback positions
```

### 7.2 Waiting for Dependencies

```gdscript
# Wait for dependent component
func _ready() -> void:
    await get_tree().process_frame

    _weapon_component = get_parent().get_node_or_null("WeaponComponent")

    if _weapon_component and not _weapon_component.has_weapon():
        await _weapon_component.weapon_ready

    # Now safe to use weapon component
```

---

## 8. File Structure

```
project/
├── code/
│   ├── components/
│   │   ├── weapon_component.gd
│   │   ├── shooting_component.gd
│   │   ├── health_component.gd
│   │   └── [other components]
│   ├── player_controller.gd
│   └── game_config.gd
├── scenes/
│   └── player.tscn              # Components as child nodes
└── game_config.cfg
```

---

## 9. Best Practices

1. **Components find their own references** - Don't pass dependencies through constructor
2. **Use signals for broadcasting** - Events that multiple systems might care about
3. **Use methods for direct commands** - Single target, immediate action
4. **Graceful degradation** - Components should work (or fail safely) if dependencies missing
5. **Config-driven** - Load parameters from GameConfig, not hardcoded
6. **Mode-aware** - Check controller mode for mode-specific behavior
7. **Cleanup on removal** - Free resources when component is removed
