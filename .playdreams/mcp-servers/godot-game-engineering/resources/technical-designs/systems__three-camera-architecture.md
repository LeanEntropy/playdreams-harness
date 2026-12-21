# Three-Camera Architecture - Technical Implementation Guide

This guide covers how to implement a multi-camera system in Godot 4.6 / 4.7 that supports multiple control modes without conflicts.

---

## 1. The Problem

Different control modes have incompatible camera requirements:

| Mode Type | Camera Needs |
|-----------|--------------|
| First-Person | Attached to player head, rotates with player |
| Third-Person | Behind player, orbits with SpringArm |
| Top-Down | Fixed overhead, never rotates with player |
| Isometric | Fixed angle, independent of player rotation |
| Tank/Vehicle | Follows hull, separate from turret rotation |

**A single camera cannot satisfy all requirements.** Attempting to switch behaviors on one camera leads to:
- State pollution between modes
- Complex conditional logic
- Hard-to-debug rotation issues
- Camera "jumps" when switching modes

---

## 2. Solution: Three Separate Cameras

Use three Camera3D nodes, each optimized for a category of control modes:

```
Player (CharacterBody3D)
├── PlayerCamera (Node3D)          # Camera 1: Player-attached modes
│   └── SpringArm3D
│       └── Camera3D
├── ObserverCamera (Camera3D)      # Camera 2: Independent overhead modes
└── PlayerTank (Node3D)            # Vehicle container
    └── Turret (Node3D)
        └── TankCamera (Camera3D)  # Camera 3: Vehicle-specific
```

### Camera Assignment Table

| Controller Mode | Camera | Parent | Behavior |
|-----------------|--------|--------|----------|
| first_person | PlayerCamera | Player head | Moves/rotates with player |
| third_person | PlayerCamera | SpringArm behind player | Orbits player |
| over_the_shoulder | PlayerCamera | SpringArm offset right | Combat-style orbit |
| top_down | ObserverCamera | Scene root (independent) | Fixed overhead |
| isometric | ObserverCamera | Scene root (independent) | Fixed 45° angle |
| free_camera | ObserverCamera | Scene root (independent) | Debug fly mode |
| tank | TankCamera | Turret node | Follows turret rotation |

---

## 3. Scene Structure

### 3.1 Main Scene Hierarchy

```
Main (Node3D)
├── Player (CharacterBody3D)
│   ├── PlayerCamera (Node3D)
│   │   └── SpringArm3D
│   │       └── Camera3D
│   │           # Properties: fov=75, near=0.05, far=4000
│   │
│   ├── ObserverCamera (Camera3D)
│   │   # Properties: fov=50, near=0.05, far=4000
│   │   # Position: Vector3(0, 15, 10) for top-down
│   │   # Rotation: Vector3(-60, 0, 0) looking down
│   │
│   ├── PlayerMesh (MeshInstance3D)
│   │   # Player visual (hidden in first-person)
│   │
│   └── PlayerTank (Node3D)         # Optional vehicle container
│       ├── TankHull (Node3D)
│       └── Turret (Node3D)
│           └── TankCamera (Camera3D)
│
├── Environment (Node3D)
└── SpawnPoints (Node3D)
```

### 3.2 PlayerCamera Setup (SpringArm-based)

```gdscript
# Scene structure for PlayerCamera
# PlayerCamera (Node3D)
#   └── SpringArm3D
#       └── Camera3D

# SpringArm3D properties:
spring_length = 5.0          # Distance behind player
collision_mask = 1           # Collide with world
margin = 0.4                 # Collision margin
position = Vector3(0, 2.0, 0)  # Height offset

# Camera3D properties:
fov = 75
near = 0.05
far = 4000
```

### 3.3 ObserverCamera Setup (Independent)

```gdscript
# Direct child of Player, but operates independently
# Position and rotation set by controller

# Top-Down configuration:
position = Vector3(0, 15, 0)
rotation_degrees = Vector3(-90, 0, 0)

# Isometric configuration:
position = Vector3(10, 12, 10)
rotation_degrees = Vector3(-45, 45, 0)
projection = Camera3D.PROJECTION_ORTHOGONAL
size = 15.0  # Orthographic size
```

---

## 4. Controller Camera Activation Pattern

Each controller must:
1. Find its designated camera
2. Deactivate other cameras
3. Configure camera position/rotation
4. Call `camera.make_current()`

### 4.1 Standard Controller Template

```gdscript
extends Node

var player: CharacterBody3D
var camera: Camera3D
var is_active: bool = false

func initialize(player_node: CharacterBody3D) -> void:
    player = player_node
    is_active = true

    # === CAMERA ACTIVATION ===
    # 1. Find this mode's camera
    _setup_camera()

    # 2. Deactivate other cameras
    _deactivate_other_cameras()

    # 3. Activate this camera
    if camera:
        camera.make_current()

    # 4. Configure input mode
    Input.set_mouse_mode(Input.MOUSE_MODE_CAPTURED)

func _setup_camera() -> void:
    # Override in subclass - find and configure camera
    pass

func _deactivate_other_cameras() -> void:
    # Deactivate cameras this mode doesn't use
    var observer = player.get_node_or_null("ObserverCamera")
    if observer:
        observer.current = false

    var tank_camera = player.get_node_or_null("PlayerTank/Turret/TankCamera")
    if tank_camera:
        tank_camera.current = false

func cleanup() -> void:
    is_active = false
    Input.set_mouse_mode(Input.MOUSE_MODE_VISIBLE)
```

### 4.2 First-Person Controller Example

```gdscript
extends Node

var player: CharacterBody3D
var camera: Camera3D
var spring_arm: SpringArm3D
var mouse_sensitivity: float = 0.002
var movement_speed: float = 5.0
var gravity: float = 9.8
var is_active: bool = false

func initialize(player_node: CharacterBody3D) -> void:
    player = player_node
    is_active = true

    # Get PlayerCamera rig
    var camera_rig = player.get_node_or_null("PlayerCamera")
    if camera_rig:
        spring_arm = camera_rig.get_node_or_null("SpringArm3D")
        if spring_arm:
            camera = spring_arm.get_node_or_null("Camera3D")

            # Configure for first-person
            spring_arm.spring_length = 0.0  # Camera at head position
            spring_arm.position = Vector3(0, 1.8, 0)  # Eye height

    # Deactivate other cameras
    var observer = player.get_node_or_null("ObserverCamera")
    if observer:
        observer.current = false

    var tank_camera = player.get_node_or_null("PlayerTank/Turret/TankCamera")
    if tank_camera:
        tank_camera.current = false

    # Activate this camera
    if camera:
        camera.make_current()

    # Hide player mesh (first-person)
    var mesh = player.get_node_or_null("PlayerMesh")
    if mesh:
        mesh.hide()

    Input.set_mouse_mode(Input.MOUSE_MODE_CAPTURED)

func handle_input(event: InputEvent) -> void:
    if not is_active:
        return

    if event is InputEventMouseMotion:
        if Input.get_mouse_mode() == Input.MOUSE_MODE_CAPTURED:
            # Horizontal: rotate player
            player.rotate_y(-event.relative.x * mouse_sensitivity)

            # Vertical: rotate spring arm pitch
            spring_arm.rotate_x(-event.relative.y * mouse_sensitivity)
            spring_arm.rotation.x = clamp(spring_arm.rotation.x, -1.4, 1.4)

func handle_physics(delta: float) -> void:
    if not is_active:
        return

    # Gravity
    if not player.is_on_floor():
        player.velocity.y -= gravity * delta

    # Movement relative to player facing
    var input = Input.get_vector("left", "right", "forward", "backward")
    var direction = (player.transform.basis * Vector3(input.x, 0, input.y)).normalized()

    player.velocity.x = direction.x * movement_speed
    player.velocity.z = direction.z * movement_speed

    player.move_and_slide()

func cleanup() -> void:
    is_active = false
    var mesh = player.get_node_or_null("PlayerMesh")
    if mesh:
        mesh.show()
```

### 4.3 Top-Down Controller Example

```gdscript
extends Node

var player: CharacterBody3D
var camera: Camera3D
var camera_height: float = 15.0
var movement_speed: float = 8.0
var is_active: bool = false

func initialize(player_node: CharacterBody3D) -> void:
    player = player_node
    is_active = true

    # Use ObserverCamera (independent camera)
    camera = player.get_node_or_null("ObserverCamera")

    if camera:
        # Configure for top-down view
        camera.position = Vector3(0, camera_height, 0)
        camera.rotation_degrees = Vector3(-90, 0, 0)
        camera.projection = Camera3D.PROJECTION_PERSPECTIVE
        camera.fov = 50

    # Deactivate player-attached cameras
    var player_camera_rig = player.get_node_or_null("PlayerCamera/SpringArm3D/Camera3D")
    if player_camera_rig:
        player_camera_rig.current = false

    var tank_camera = player.get_node_or_null("PlayerTank/Turret/TankCamera")
    if tank_camera:
        tank_camera.current = false

    # Activate observer camera
    if camera:
        camera.make_current()

    # Show player mesh (visible from above)
    var mesh = player.get_node_or_null("PlayerMesh")
    if mesh:
        mesh.show()

    # Mouse visible for clicking
    Input.set_mouse_mode(Input.MOUSE_MODE_VISIBLE)

func handle_input(event: InputEvent) -> void:
    if not is_active:
        return

    # Mouse wheel zoom
    if event is InputEventMouseButton:
        if event.button_index == MOUSE_BUTTON_WHEEL_UP:
            camera_height = clamp(camera_height - 1.0, 5.0, 30.0)
        elif event.button_index == MOUSE_BUTTON_WHEEL_DOWN:
            camera_height = clamp(camera_height + 1.0, 5.0, 30.0)

func handle_physics(delta: float) -> void:
    if not is_active:
        return

    # WASD movement (world-relative, not camera-relative)
    var input = Input.get_vector("left", "right", "forward", "backward")
    var direction = Vector3(input.x, 0, input.y).normalized()

    player.velocity.x = direction.x * movement_speed
    player.velocity.z = direction.z * movement_speed

    player.move_and_slide()

    # Camera follows player (overhead)
    camera.global_position = player.global_position + Vector3(0, camera_height, 0)

func cleanup() -> void:
    is_active = false
```

---

## 5. Controller Dispatcher

The main PlayerController loads and manages controller modes:

```gdscript
# player_controller.gd
extends CharacterBody3D

var current_controller

func _ready():
    if GameConfig.is_loaded:
        initialize_controller()
    else:
        GameConfig.config_loaded.connect(initialize_controller)

func initialize_controller():
    # Cleanup previous controller
    if current_controller:
        if current_controller.has_method("cleanup"):
            current_controller.cleanup()
        current_controller.queue_free()
        current_controller = null

    # Load controller based on config
    var mode = GameConfig.get_value("global", "controller_mode", "first_person")

    match mode:
        "first_person":
            current_controller = load("res://code/controllers/first_person_controller.gd").new()
        "third_person":
            current_controller = load("res://code/controllers/third_person_controller.gd").new()
        "over_the_shoulder":
            current_controller = load("res://code/controllers/over_the_shoulder_controller.gd").new()
        "top_down":
            current_controller = load("res://code/controllers/top_down_controller.gd").new()
        "isometric":
            current_controller = load("res://code/controllers/isometric_controller.gd").new()
        "free_camera":
            current_controller = load("res://code/controllers/free_camera_controller.gd").new()
        "tank":
            current_controller = load("res://code/controllers/tank_controller.gd").new()
        _:
            push_warning("Unknown mode: %s, defaulting to first_person" % mode)
            current_controller = load("res://code/controllers/first_person_controller.gd").new()

    if current_controller:
        add_child(current_controller)
        current_controller.initialize(self)

func _unhandled_input(event):
    if current_controller:
        current_controller.handle_input(event)

func _physics_process(delta):
    if current_controller:
        current_controller.handle_physics(delta)
```

---

## 6. Common Issues & Solutions

### Issue: Camera "Jumps" When Switching Modes

**Cause:** Previous camera's transform bleeds into new camera.

**Solution:** Each controller explicitly sets camera position/rotation on initialize:
```gdscript
func initialize(player_node: CharacterBody3D) -> void:
    # ... setup ...

    # Explicitly reset camera transform
    camera.position = Vector3(0, 15, 0)
    camera.rotation_degrees = Vector3(-90, 0, 0)
    camera.make_current()
```

### Issue: Player Visible in First-Person

**Cause:** PlayerMesh not hidden.

**Solution:** Hide mesh in first-person, show in third-person:
```gdscript
# First-person
var mesh = player.get_node_or_null("PlayerMesh")
if mesh:
    mesh.hide()

# Third-person/top-down
var mesh = player.get_node_or_null("PlayerMesh")
if mesh:
    mesh.show()
```

### Issue: Camera Clips Through Walls

**Solution:** Use SpringArm3D with proper collision:
```gdscript
spring_arm.collision_mask = 1   # World collision layer
spring_arm.margin = 0.4         # Buffer distance
spring_arm.spring_length = 5.0  # Max distance
```

### Issue: Multiple Cameras Active Simultaneously

**Cause:** Forgetting to deactivate other cameras.

**Solution:** Every controller must deactivate cameras it doesn't use:
```gdscript
func _deactivate_other_cameras() -> void:
    var cameras_to_disable = [
        "ObserverCamera",
        "PlayerCamera/SpringArm3D/Camera3D",
        "PlayerTank/Turret/TankCamera"
    ]

    for path in cameras_to_disable:
        var cam = player.get_node_or_null(path)
        if cam and cam != camera:
            cam.current = false
```

---

## 7. File Structure

```
project/
├── scenes/
│   └── main.tscn                    # Contains all cameras
├── code/
│   ├── player_controller.gd         # Controller dispatcher
│   ├── game_config.gd               # Autoload singleton
│   └── controllers/
│       ├── first_person_controller.gd
│       ├── third_person_controller.gd
│       ├── over_the_shoulder_controller.gd
│       ├── top_down_controller.gd
│       ├── isometric_controller.gd
│       ├── free_camera_controller.gd
│       └── tank_controller.gd
└── game_config.cfg                  # Runtime configuration
```

---

## 8. Key Takeaways

1. **Use separate cameras** for incompatible mode categories
2. **Every controller must deactivate** cameras it doesn't use
3. **Explicitly set transform** when activating a camera
4. **Use SpringArm3D** for player-attached cameras (handles collision)
5. **Call cleanup()** when switching modes to reset state
6. **Config-driven mode selection** allows runtime switching without code changes
