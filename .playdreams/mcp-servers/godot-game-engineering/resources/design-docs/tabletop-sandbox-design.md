# Tabletop Sandbox Design

## Overview

Tabletop sandbox games simulate physical game pieces on a virtual table, requiring robust physics, piece management, and multiplayer synchronization. This document analyzes the piece interaction system, stack management, physics parameters, and networked state from Tabletop Club, a 3D tabletop simulator (originally built in Godot 3.x, ported here to Godot 4.6 / 4.7) with RigidBody3D-based physics, piece stacking, and authoritative server sync.

## When to Use

- Virtual tabletop simulators (board games, card games, wargames)
- Games with physics-driven piece manipulation
- Multiplayer sandbox games needing state synchronization
- Any game with stackable, flippable, or rollable objects

---

## Architecture: Piece System

All tabletop objects inherit from a base `Piece` class extending `RigidBody3D`:

```gdscript
class_name Piece extends RigidBody3D

signal client_set_hover_position(piece)
signal scale_changed()

# Physics constants
const HARMONIC_DAMPENING = 0.5
const HELL_HEIGHT = -50.0           # Recovery threshold
const HOVER_INACTIVE_DURATION = 5.0 # Auto-release hover
const LINEAR_FORCE_SCALAR = 50.0    # Movement force multiplier
const ROTATION_LOCK_AT = 0.001      # Snap threshold
const ROTATION_SLERP_ALPHA = 0.5    # Rotation smoothing
const SHAKING_THRESHOLD = 1000.0    # Shake detection
const SHAKE_WAIT_DURATION = 500     # Shake cooldown (ms)
const TRANSFORM_LERP_ALPHA = 0.9    # Network interpolation
```

### Piece Hierarchy

```
Piece (RigidBody3D base)
  +-- Card (extends Piece)
  +-- Dice (extends Piece)
  +-- StackablePiece (extends Piece)
       +-- Stack (extends StackablePiece)
       +-- StackLasagne (extends StackablePiece)
       +-- StackSandwich (extends StackablePiece)
  +-- PieceContainer (extends Piece)
  +-- SpeakerPiece (extends Piece)
  +-- TimerPiece (extends Piece)
```

---

## Architecture: Hover System

Players interact with pieces through a hover system that applies forces to move pieces:

```gdscript
var hover_offset = Vector3.ZERO
var hover_player = 0          # 0 = not hovering, > 0 = player ID
var hover_position = Vector3.ZERO
var hover_quat = Quaternion.IDENTITY
var hover_start_time: int = 0
```

### Hover Force Application

```gdscript
# During physics process, pieces move toward hover_position
var direction = hover_position - global_transform.origin
var force = direction * LINEAR_FORCE_SCALAR
apply_central_force(force)

# Rotation smoothing via quaternion slerp
var current_quat = global_transform.basis.get_rotation_quat()
var target_quat = hover_quat
var new_quat = current_quat.slerp(target_quat, ROTATION_SLERP_ALPHA)
```

### Auto-Release

```gdscript
# Pieces auto-release if hover is inactive for too long
if hover_player > 0:
    var elapsed = Time.get_ticks_msec() - hover_start_time
    if elapsed > HOVER_INACTIVE_DURATION * 1000:
        hover_player = 0  # Release hover
```

---

## Architecture: Stack Management

Stacks are the core mechanic for card decks, chip piles, and token stacks:

```gdscript
class_name Stack extends StackablePiece

enum { STACK_AUTO, STACK_BOTTOM, STACK_TOP }
enum { FLIP_AUTO, FLIP_NO, FLIP_YES }
```

### Adding Pieces to Stack

```gdscript
func add_piece(piece_entry: Dictionary, piece_transform: Transform,
        on: int = STACK_AUTO, flip: int = FLIP_AUTO) -> void:

    # Determine position based on relative height
    var on_top = false
    match on:
        STACK_AUTO:
            if transform.origin.y < piece_transform.origin.y:
                on_top = transform.basis.y.y > 0
            else:
                on_top = transform.basis.y.y < 0
        STACK_BOTTOM:
            on_top = false
        STACK_TOP:
            on_top = true
    var pos = get_piece_count() if on_top else 0

    # Determine flip state
    var flip_y = false
    match flip:
        FLIP_AUTO:
            flip_y = is_piece_flipped(piece_transform)
        FLIP_NO:
            flip_y = false
        FLIP_YES:
            flip_y = true
```

### Stack Audio

Different piece types play distinct sounds:

| Action | Card Sound | Chip Sound |
|--------|-----------|-----------|
| Add | card_add | chip_add |
| Orient/Flip | card_orient | chip_orient |
| Remove | card_remove | chip_remove |
| Shuffle | card_shuffle | chip_shuffle |

---

## Architecture: Piece Appearance

### Texture Application

```gdscript
func apply_texture(texture: Texture2D, surface: int = 0) -> void:
    for mesh_instance in get_mesh_instances():
        var material = StandardMaterial3D.new()
        material.albedo_texture = texture
        mesh_instance.set_surface_material(surface, material)
```

### Color Manipulation

Colors are stored relative to original albedo for composability:

```gdscript
func get_albedo_color() -> Color:
    var current_color = Color.WHITE
    var original_color = Color.WHITE
    for mesh_instance in get_mesh_instances():
        var material = mesh_instance.get_surface_material(0)
        if material == null: continue
        current_color = material.albedo_color
        original_color = _get_original_albedo(material)
        break

    # Return relative color
    var r = current_color.r / original_color.r if original_color.r != 0.0 else 1.0
    var g = current_color.g / original_color.g if original_color.g != 0.0 else 1.0
    var b = current_color.b / original_color.b if original_color.b != 0.0 else 1.0
    return Color(clamp(r, 0.0, 1.0), clamp(g, 0.0, 1.0), clamp(b, 0.0, 1.0))
```

### Piece Scaling

```gdscript
func get_current_scale() -> Vector3:
    if _original_shape_scales_saved:
        var shape: CollisionShape3D = get_collision_shapes()[0]
        var true_scale = shape.transform.basis.get_scale()
        return Vector3(
            true_scale.x / _original_shape_scales[0].x,
            true_scale.y / _original_shape_scales[0].y,
            true_scale.z / _original_shape_scales[0].z
        )
    return Vector3.ONE
```

---

## Architecture: Network State Synchronization

### Compact State Format

Physics state is transmitted as a Basis (velocities + position) and Quat (rotation) to minimize bandwidth:

```gdscript
# Server state packed into compact format
var _last_server_state_vecs: Basis   # angular_vel, linear_vel, origin
var _last_server_state_quat: Quaternion  # rotation
var _last_server_state_time: int     # timestamp for interpolation
```

### Client-Side Interpolation

```gdscript
# Clients interpolate between last known state and current
const TRANSFORM_LERP_ALPHA = 0.9

func _physics_process(delta: float) -> void:
    if not is_multiplayer_authority():
        # Lerp toward server state
        var target_transform = Transform3D(
            Basis(_last_server_state_quat),
            _last_server_state_vecs.z  # origin stored in z column
        )
        global_transform = global_transform.interpolate_with(
            target_transform, TRANSFORM_LERP_ALPHA
        )
```

### Hell Recovery

Pieces that fall below the table are automatically recovered:

```gdscript
const HELL_HEIGHT = -50.0

func _physics_process(delta: float) -> void:
    if srv_retrieve_from_hell and global_transform.origin.y < HELL_HEIGHT:
        # Teleport piece back to table surface
        global_transform.origin = Vector3(0, 2, 0)
        linear_velocity = Vector3.ZERO
        angular_velocity = Vector3.ZERO
```

---

## Architecture: Room and Table Management

### Hidden Areas (Player Hands)

```gdscript
class_name HiddenArea

# Each player has a hidden area where only they can see their pieces
# Other players see piece backs or hidden indicators
var over_hands: Array = []  # Stack tracks which hands it overlaps
```

### Game State Persistence

```gdscript
# Save/load via SaveDialog
# Game state includes all piece positions, rotations, stack contents
# Serialized as dictionary with piece_entry data per object
```

---

## Configuration: Physics Parameters

### Recommended Values for Different Piece Types

| Piece Type | Mass | Friction | Bounce | Angular Damp |
|-----------|------|----------|--------|-------------|
| Card | 0.1 | 0.8 | 0.1 | 5.0 |
| Chip/Token | 0.5 | 0.6 | 0.3 | 3.0 |
| Dice | 1.0 | 0.4 | 0.5 | 2.0 |
| Figurine | 2.0 | 0.7 | 0.2 | 4.0 |
| Board | 10.0 | 0.9 | 0.0 | 10.0 |

### Collision Detection

```gdscript
# Contact reporting for collision sounds
@export var table_collide_fast_sounds: Resource
@export var table_collide_slow_sounds: Resource

var _last_slow_table_collision = 0.0
```

---

## Configuration: Asset Database

Tabletop Club uses an asset database for piece discovery:

```gdscript
class_name AssetDB

# Pieces are discovered from asset packs
# Each pack contains piece definitions with:
# - Mesh data (3D model)
# - Texture data (front/back images)
# - Physics properties
# - Metadata (name, description, type)
```

---

## Integration Notes

- **Piece entry as Dictionary**: All piece data is stored as Dictionary for easy serialization and network transmission. The `piece_entry` export is saved with cached pieces.
- **Collision shape scaling**: When scaling pieces, collision shapes must scale proportionally. Track original scales in `_original_shape_scales` for relative calculations.
- **Shake detection**: The `SHAKING_THRESHOLD` constant enables dice roll detection. When angular velocity exceeds the threshold, trigger roll results.
- **Frame interpolation safety**: The `_last_physics_state_transform` tracks the physics thread transform separately because Godot's frame interpolation makes the main thread transform unreliable for Quat conversion.

## Common Pitfalls

1. **Quat from non-orthonormal basis**: Converting a skewed Basis to Quat causes errors. Always orthonormalize before conversion, especially with interpolated transforms.
2. **Stack collision shape updates**: When adding/removing pieces, the stack's collision shape must resize. Forgetting this causes pieces to clip through stacks.
3. **Network bandwidth with many pieces**: Sending full transforms for 100+ pieces overwhelms bandwidth. Only sync pieces that changed since last frame.
4. **Hover force oscillation**: Without `HARMONIC_DAMPENING`, pieces oscillate around the hover target. Apply dampening proportional to velocity.
5. **Z-fighting in stacks**: Pieces at identical heights cause flicker. Offset each stack entry by a tiny Y increment (`_collision_unit_height`).

## Recipe Cross-References

- See recipe `physics-based-interaction` for RigidBody manipulation
- See recipe `multiplayer-state-sync` for network synchronization
- See recipe `drag-and-drop-3d` for piece hovering mechanics
