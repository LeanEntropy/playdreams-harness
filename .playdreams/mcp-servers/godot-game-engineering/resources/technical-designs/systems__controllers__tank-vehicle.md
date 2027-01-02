# Tank/Vehicle Controller - Technical Implementation Guide

This guide covers implementing a tank-style vehicle controller in Godot 4.6 / 4.7 with separate hull and turret rotation, terrain following, and projectile firing.

---

## 1. Overview

Tank controller features:
- **Hull rotation**: A/D keys rotate the tank body
- **Turret rotation**: Mouse horizontal rotates turret independently
- **Barrel elevation**: Mouse vertical adjusts gun elevation
- **Camera follows turret**: Player aims where camera looks
- **Terrain following**: Tank tilts to match ground slope
- **Projectile firing**: Spawns from barrel tip

---

## 2. Scene Structure

```
Player (CharacterBody3D)
├── PlayerTank (Node3D)                    # Vehicle container
│   ├── TankHull (Node3D)                  # Hull visual (MeshInstance3D children)
│   │   └── [Hull meshes from FBX]
│   │
│   └── Turret (Node3D)                    # Turret pivot point
│       ├── TurretMesh (MeshInstance3D)    # Turret visual
│       ├── BarrelPivot (Node3D)           # Barrel elevation pivot
│       │   └── TankGunBarrel (Node3D)     # Barrel visual
│       │       └── BarrelTip (Node3D)     # Projectile spawn point
│       └── TankCamera (Camera3D)          # Turret-following camera
│
├── PlayerMesh (MeshInstance3D)            # Non-tank player mesh (hidden)
├── PlayerCamera (Node3D)                  # Non-tank camera (disabled)
└── CollisionShape3D                       # Player collision
```

### Key Node Roles

| Node | Purpose |
|------|---------|
| PlayerTank | Container, scales/transforms entire vehicle |
| TankHull | Hull visuals, rotates with player Y |
| Turret | Turret pivot, independent Y rotation |
| BarrelPivot | Barrel elevation, X rotation for pitch |
| TankGunBarrel | Barrel mesh and tip marker |
| TankCamera | Camera that follows turret rotation |

---

## 3. Configuration Parameters

```ini
# game_config.cfg
[tank]
forward_speed = 5.0
reverse_speed = 2.0
hull_turn_speed = 2.0
mouse_sensitivity = 0.003
barrel_pitch_min = -10.0
barrel_pitch_max = 70.0
fire_cooldown_ms = 500
projectile_speed = 50.0
```

---

## 4. Tank Controller Implementation

### 4.1 Variables and Setup

```gdscript
# tank_controller.gd
extends Node

# Preload projectile
const ProjectileScene = preload("res://assets/tank_projectile.tscn")

# Node references
var player: CharacterBody3D
var camera: Camera3D
var turret: Node3D
var barrel_pivot: Node3D
var barrel_tip: Node3D
var tank_hull: Node3D

# Configuration
var mouse_sensitivity: float = 0.003
var forward_speed: float = 5.0
var reverse_speed: float = 2.0
var gravity: float = 9.8
var hull_turn_speed: float = 2.0

# Barrel constraints
var barrel_pitch_min: float = -10.0  # Degrees
var barrel_pitch_max: float = 70.0   # Degrees

# State
var is_active: bool = false
var turret_yaw: float = 0.0
var barrel_pitch: float = 0.0
var camera_pitch: float = 0.0

# Terrain following
var terrain_follow_enabled: bool = true
var terrain_raycast_length: float = 2.0
var terrain_rotation_speed: float = 8.0
var raycast_offset: float = 0.8
```

### 4.2 Initialization

```gdscript
func initialize(player_node: CharacterBody3D) -> void:
    player = player_node
    is_active = true

    # Get tank nodes
    turret = player.get_node("PlayerTank/Turret")
    tank_hull = player.get_node("PlayerTank/TankHull")
    barrel_pivot = player.get_node("PlayerTank/Turret/BarrelPivot")

    # Setup camera (direct child of Turret)
    camera = player.get_node_or_null("PlayerTank/Turret/TankCamera")
    if camera:
        camera.make_current()

    # Deactivate other cameras
    _deactivate_other_cameras()

    # Find or create barrel tip marker
    _setup_barrel_tip()

    # Load configuration
    _load_config()

    # Initialize rotation state from scene
    turret_yaw = turret.rotation.y
    camera_pitch = camera.rotation_degrees.x

    # Setup visuals
    var player_mesh = player.get_node_or_null("PlayerMesh")
    if player_mesh:
        player_mesh.hide()
    tank_hull.show()
    turret.show()

    Input.set_mouse_mode(Input.MOUSE_MODE_CAPTURED)

func _deactivate_other_cameras() -> void:
    var observer = player.get_node_or_null("ObserverCamera")
    if observer:
        observer.current = false

    var player_camera = player.get_node_or_null("PlayerCamera/SpringArm3D/Camera3D")
    if player_camera:
        player_camera.current = false

func _setup_barrel_tip() -> void:
    var barrel = barrel_pivot.get_node_or_null("TankGunBarrel")
    if not barrel:
        return

    # Check for existing tip marker
    barrel_tip = barrel.get_node_or_null("BarrelTip")
    if barrel_tip:
        return

    # Auto-calculate from mesh AABB
    var barrel_mesh: MeshInstance3D = null
    if barrel is MeshInstance3D:
        barrel_mesh = barrel
    else:
        for child in barrel.get_children():
            if child is MeshInstance3D:
                barrel_mesh = child
                break

    var tip_z: float = -2.0  # Default
    if barrel_mesh and barrel_mesh.mesh:
        var aabb = barrel_mesh.mesh.get_aabb()
        tip_z = aabb.position.z - aabb.size.z / 2.0

    # Create marker at barrel tip
    barrel_tip = Node3D.new()
    barrel_tip.name = "BarrelTip"
    barrel.add_child(barrel_tip)
    barrel_tip.position = Vector3(0, 0, tip_z)

func _load_config() -> void:
    forward_speed = GameConfig.get_value("tank", "forward_speed", 5.0)
    reverse_speed = GameConfig.get_value("tank", "reverse_speed", 2.0)
    hull_turn_speed = GameConfig.get_value("tank", "hull_turn_speed", 2.0)
    mouse_sensitivity = GameConfig.get_value("tank", "mouse_sensitivity", 0.003)
    barrel_pitch_min = GameConfig.get_value("tank", "barrel_pitch_min", -10.0)
    barrel_pitch_max = GameConfig.get_value("tank", "barrel_pitch_max", 70.0)
    gravity = GameConfig.get_value("tank", "gravity", 9.8)
```

### 4.3 Input Handling

```gdscript
func handle_input(event: InputEvent) -> void:
    if not is_active:
        return

    # Mouse look - rotates turret and barrel
    if event is InputEventMouseMotion:
        if Input.get_mouse_mode() == Input.MOUSE_MODE_CAPTURED:
            # Horizontal: rotate turret (Y axis)
            turret_yaw -= event.relative.x * mouse_sensitivity
            turret.rotation.y = turret_yaw

            # Vertical: pitch barrel
            var pitch_delta = -event.relative.y * mouse_sensitivity
            barrel_pitch += pitch_delta
            barrel_pitch = clamp(
                barrel_pitch,
                deg_to_rad(barrel_pitch_min),
                deg_to_rad(barrel_pitch_max)
            )

            # Apply barrel rotation (around X axis)
            barrel_pivot.rotation.x = barrel_pitch

            # Camera follows barrel pitch (with different limits)
            camera_pitch = rad_to_deg(barrel_pitch)
            camera_pitch = clamp(camera_pitch, -15.0, 60.0)
            camera.rotation_degrees.x = camera_pitch

    # ESC to release mouse
    if event.is_action_pressed("ui_cancel"):
        if Input.get_mouse_mode() == Input.MOUSE_MODE_CAPTURED:
            Input.set_mouse_mode(Input.MOUSE_MODE_VISIBLE)
        else:
            Input.set_mouse_mode(Input.MOUSE_MODE_CAPTURED)
```

### 4.4 Physics Processing

```gdscript
func handle_physics(delta: float) -> void:
    if not is_active:
        return

    # Gravity
    if not player.is_on_floor():
        player.velocity.y -= gravity * delta

    # Get input
    var forward_input = Input.get_action_strength("forward") - Input.get_action_strength("backward")
    var turn_input = Input.get_action_strength("right") - Input.get_action_strength("left")

    # Store Y rotation before terrain following
    var current_y_rotation = player.rotation.y

    # Hull rotation (A/D keys)
    player.rotate_y(-turn_input * hull_turn_speed * delta)
    current_y_rotation = player.rotation.y

    # Terrain following
    if terrain_follow_enabled and player.is_on_floor():
        _apply_terrain_rotation(delta, current_y_rotation)
    elif terrain_follow_enabled:
        # Level out when airborne
        var level_rotation = Vector3(0, current_y_rotation, 0)
        player.rotation = player.rotation.lerp(level_rotation, 5.0 * delta)

    # Movement (W/S relative to hull)
    var speed = forward_speed if forward_input > 0 else reverse_speed
    var move_direction = -player.transform.basis.z * forward_input

    player.velocity.x = move_direction.x * speed
    player.velocity.z = move_direction.z * speed

    player.move_and_slide()
```

---

## 5. Terrain Following

### 5.1 Raycast-Based Ground Detection

```gdscript
func _apply_terrain_rotation(delta: float, preserve_y_rotation: float) -> void:
    var space_state = player.get_world_3d().direct_space_state

    # Define 4 corner raycast positions
    var corners: Array[Vector3] = [
        Vector3(raycast_offset, 0, raycast_offset),   # Front-right
        Vector3(-raycast_offset, 0, raycast_offset),  # Front-left
        Vector3(raycast_offset, 0, -raycast_offset),  # Back-right
        Vector3(-raycast_offset, 0, -raycast_offset)  # Back-left
    ]

    var hit_points: Array[Vector3] = []
    var hit_normals: Array[Vector3] = []

    for corner_local in corners:
        # Transform to world space
        var corner_world = player.global_transform * corner_local

        # Raycast downward
        var ray_start = corner_world + Vector3(0, 0.5, 0)
        var ray_end = corner_world - Vector3(0, terrain_raycast_length, 0)

        var query = PhysicsRayQueryParameters3D.create(ray_start, ray_end)
        query.exclude = [player]
        query.collision_mask = 1

        var result = space_state.intersect_ray(query)
        if result:
            hit_points.append(result.position)
            hit_normals.append(result.normal)

    # Need at least 3 hits for plane calculation
    if hit_points.size() < 3:
        return

    # Calculate average ground normal
    var avg_normal = Vector3.ZERO
    for normal in hit_normals:
        avg_normal += normal
    avg_normal = avg_normal.normalized()

    # Build target basis aligned with ground
    var target_basis = Basis()
    target_basis.y = avg_normal
    target_basis.x = -target_basis.y.cross(Vector3.FORWARD).normalized()
    target_basis.z = target_basis.x.cross(target_basis.y).normalized()

    # Extract rotation while preserving Y (steering)
    var target_rotation = target_basis.get_euler()
    target_rotation.y = preserve_y_rotation

    # Smooth interpolation
    var new_rotation = player.rotation.lerp(target_rotation, terrain_rotation_speed * delta)
    new_rotation.y = preserve_y_rotation  # Force preserve steering

    player.rotation = new_rotation
```

---

## 6. Projectile Spawning

### 6.1 Get Spawn Position from Barrel Tip

```gdscript
func get_projectile_spawn_position() -> Vector3:
    if barrel_tip:
        return barrel_tip.global_position

    # Fallback: offset from turret
    return turret.global_position + turret.global_transform.basis.z * -2.0

func get_fire_direction() -> Vector3:
    # Direction barrel is pointing
    return -barrel_pivot.global_transform.basis.z.normalized()
```

### 6.2 Fire Projectile

```gdscript
func fire_projectile() -> void:
    if not ProjectileScene:
        return

    var projectile = ProjectileScene.instantiate() as RigidBody3D
    get_tree().root.add_child(projectile)

    projectile.global_position = get_projectile_spawn_position()

    var direction = get_fire_direction()
    var speed = GameConfig.get_value("tank", "projectile_speed", 50.0)

    if projectile.has_method("launch"):
        projectile.launch(direction, speed, 0.15)
    else:
        projectile.linear_velocity = direction * speed
```

### 6.3 Projectile Script

```gdscript
# tank_projectile.gd
extends RigidBody3D

var damage: int = 25
var lifetime: float = 5.0

func _ready() -> void:
    # Auto-destroy after lifetime
    get_tree().create_timer(lifetime).timeout.connect(queue_free)

    # Connect collision signal
    body_entered.connect(_on_body_entered)

func launch(direction: Vector3, speed: float, gravity_scale: float = 0.15) -> void:
    linear_velocity = direction * speed
    self.gravity_scale = gravity_scale

func _on_body_entered(body: Node) -> void:
    # Apply damage if target has health
    var health = body.get_node_or_null("HealthComponent")
    if health and health.has_method("take_damage"):
        health.take_damage(damage)

    # Spawn explosion effect
    _spawn_explosion()

    queue_free()

func _spawn_explosion() -> void:
    # Add particle effect here
    pass
```

---

## 7. Camera Configuration

### 7.1 Tank Camera Setup

```gdscript
# TankCamera is direct child of Turret (no SpringArm)
# Position behind and above turret

# In scene or code:
camera.position = Vector3(0, 3.0, 5.0)  # Behind and above
camera.rotation_degrees = Vector3(-15, 0, 0)  # Looking slightly down
camera.fov = 60
```

### 7.2 Camera Follows Turret

Because TankCamera is a child of Turret node:
- Turret rotation automatically rotates camera
- No additional code needed for horizontal following
- Only vertical pitch is handled separately

---

## 8. Visual Setup

### 8.1 Hull/Turret Separation

Key design principle: Hull and turret rotate independently.

```
# Hull rotates with player CharacterBody3D
player.rotate_y(turn_input * hull_turn_speed * delta)

# Turret rotates independently via mouse
turret.rotation.y = turret_yaw  # Relative to hull
```

### 8.2 Showing/Hiding Tank

```gdscript
# Switch to tank mode
func activate_tank_mode() -> void:
    player.get_node("PlayerMesh").hide()      # Hide character
    player.get_node("PlayerTank/TankHull").show()
    player.get_node("PlayerTank/Turret").show()

# Switch from tank mode
func deactivate_tank_mode() -> void:
    player.get_node("PlayerMesh").show()
    player.get_node("PlayerTank/TankHull").hide()
    player.get_node("PlayerTank/Turret").hide()
```

---

## 9. Cleanup

```gdscript
func cleanup() -> void:
    is_active = false

    # Show character mesh if hidden
    var player_mesh = player.get_node_or_null("PlayerMesh")
    if player_mesh:
        player_mesh.show()

    Input.set_mouse_mode(Input.MOUSE_MODE_VISIBLE)
```

---

## 10. File Structure

```
project/
├── code/
│   ├── controllers/
│   │   └── tank_controller.gd
│   └── game_config.gd
├── assets/
│   ├── tank_projectile.tscn
│   └── 3d_models/tanks/
│       └── [tank FBX/meshes]
├── scenes/
│   └── main.tscn                # Contains Player with PlayerTank subtree
└── game_config.cfg
```

---

## 11. Key Takeaways

1. **Separate hull and turret rotation** - Player body = hull, Turret node = independent
2. **Camera as turret child** - Automatic turret following
3. **BarrelPivot for elevation** - Separate node for vertical barrel movement
4. **Auto-calculate barrel tip** - Use mesh AABB to find projectile spawn point
5. **Terrain following with raycasts** - 4-corner raycast for slope detection
6. **Preserve Y rotation** - Don't let terrain following affect steering
7. **Config-driven parameters** - All speeds and constraints in config file
