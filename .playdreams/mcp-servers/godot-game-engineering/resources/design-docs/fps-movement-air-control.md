# FPS Movement with Air Control

## Overview

First-person movement in fast-paced games requires precise control over forward momentum, strafing, air movement, wallriding, and boost mechanics. This document analyzes KYRO's 3D FPS platformer movement system featuring the State Commons pattern, wallride physics, boost with regenerating meter, and coyote time.

## When to Use

- 3D first-person platformers (mirror's edge style)
- Fast-paced FPS games with movement as core mechanic
- Rail shooters with player control
- Any 3D game needing wallriding or advanced air control

---

## Architecture

```
Player (CharacterBody3D)
  +-- state_commons: RefCounted (StateCommons)
  +-- state_machine: StateMachine
  |    +-- Walk, Jump, Fall, Wallride, Crouch, Dying, Won
  +-- Head (Node3D)
  |    +-- Camera3D
  |    +-- GunAttachPoint
  +-- Movement Parameters
       +-- forward_speed, strafe_speed, forward_damping, strafe_damping
       +-- jump_strength, boost_max, boost_regen, boost_speed_modifier
       +-- wallride_angle_tolerance
```

### State Commons Pattern

Instead of duplicating movement logic across every state, shared behaviors live in a `StateCommons` RefCounted object. Each state calls commons methods as needed.

```gdscript
extends RefCounted

var owner: Node  # The Player

func _init(p_owner: Node) -> void:
    owner = p_owner
```

---

## Movement Primitives

### Forward Movement with Boost

```gdscript
func do_forward_movement(delta: float) -> void:
    var boost_axis: float = Input.get_action_strength(&"boost") * owner.boost_speed_modifier
    if boost_axis != 0:
        if owner.boost == 0:
            boost_axis = 0  # No boost remaining
        owner.boost = max(owner.boost - delta, 0)
    else:
        # Regenerate boost when not using it
        owner.boost = min(owner.boost + owner.boost_regen * delta, owner.boost_max)
    boost_axis += 1.0  # Base speed multiplier

    owner.velocity += get_forward_floor_normal() \
        * owner.forward_speed * boost_axis * delta * owner.forward_damping
```

### Strafe Movement

```gdscript
func do_strafe_movement(delta: float) -> void:
    var axis: float = Input.get_axis(&"ui_left", &"ui_right")
    owner.velocity += owner.global_basis.x * axis \
        * owner.strafe_speed * delta * owner.strafe_damping
```

### Gravity

```gdscript
func do_gravity(delta: float) -> void:
    if not owner.is_on_floor():
        owner.velocity += owner.get_gravity() * delta
```

### Axis-Based Damping

Damping is applied independently per axis (forward and sideways) to create distinct handling:

```gdscript
func do_damping(delta: float) -> void:
    # Forward damp
    owner.velocity = dampen_vector_axis(
        owner.velocity, owner.global_basis.z,
        1 + owner.forward_damping * delta
    )
    # Sideways damping
    owner.velocity = dampen_vector_axis(
        owner.velocity, owner.global_basis.x,
        1 + owner.strafe_damping * delta
    )

func dampen_vector_axis(vector: Vector3, axis: Vector3, damp: float) -> Vector3:
    var dampened := vector.project(axis) / damp
    vector -= vector.project(axis) - dampened
    return vector
```

### Slope-Aware Forward Direction

```gdscript
func get_forward_floor_normal() -> Vector3:
    if not owner.is_on_floor():
        return -owner.global_basis.z
    var fwd = owner.get_floor_normal().slide(owner.global_basis.x) \
        .rotated(owner.global_basis.x, -PI/2)
    return fwd
```

---

## Wallride System

### Detection

After `move_and_slide()`, check slide collisions for wall contact:

```gdscript
func do_post_slide_updates(delta: float) -> void:
    owner.wallride_axis = 0

    for i in owner.get_slide_collision_count():
        var collision = owner.get_slide_collision(i)
        var dot = owner.global_basis.x.dot(collision.get_normal())
        if absf(dot) > absf(owner.wallride_axis):
            owner.wallride_axis = dot

        # Front collision detection -> death
        dot = (-owner.global_basis.z).dot(collision.get_normal())
        if absf(dot) > FORWARD_NORMAL_THRESHOLD:
            owner.state_machine.to_state(owner.state_dying)

func can_wallride() -> bool:
    return absf(owner.wallride_axis * PI) > owner.wallride_angle_tolerance
```

### Wallride State

```gdscript
extends State

@export var forward_speed_mod: float = 1.2
@export var gravity_mod: float = 0.2
@export var mod_decay_curve: Curve
@export var jump_impulse: float = 30
@export var jump_forward_impulse: float = 8
@export var wallride_coyote_time_max: float = 0.30

func _state_physics_process(delta: float) -> void:
    if owner.state_commons.can_wallride():
        wallride_axis = owner.wallride_axis

    # Wall jump
    if state_jump.jump_wanted():
        owner.velocity = owner.state_commons.set_vector_axis(
            owner.velocity, owner.global_basis.x,
            jump_impulse * roundf(wallride_axis)
        )
        owner.velocity = owner.state_commons.set_vector_axis(
            owner.velocity, -owner.global_basis.z,
            jump_forward_impulse + current_forward_speed
        )
        state_jump.jump()
        return

    # Decaying modifiers
    var decay = mod_decay_curve.sample(wallride_time)
    owner.state_commons.do_forward_movement(
        delta * remap(decay, 0, 1, 1, forward_speed_mod)
    )
    owner.state_commons.do_strafe_movement(delta)
    owner.state_commons.do_damping(delta)
    owner.state_commons.do_gravity(
        delta * remap(decay, 0, 1, 1, gravity_mod)
    )

    owner.move_and_slide()
    owner.state_commons.do_post_slide_updates(delta)

    wallride_time += delta

    # Coyote time for wallride
    if not owner.state_commons.can_wallride():
        wallride_coyote_time += delta
        if wallride_coyote_time > wallride_coyote_time_max:
            machine.to_state(owner.state_commons.get_modal_basic_state())
```

### Wallride Feel Tuning

The `mod_decay_curve` (Curve resource) controls how wallride benefits decay over time:

- **Start**: Full speed boost + minimal gravity
- **1-2 seconds**: Speed and gravity return to normal
- **End**: Wallride provides no benefit, encouraging jump-off

### Camera Feedback

```gdscript
func _state_process(delta: float) -> void:
    # Roll camera toward the wall
    owner.camera.rotation.z = -roundf(owner.wallride_axis) * WALLRIDE_CAMERA_ROLL
```

---

## Boost System

| Parameter | Value | Effect |
|-----------|-------|--------|
| `boost_max` | 3.0 | Maximum boost fuel |
| `boost_regen` | 0.2 | Fuel per second when not boosting |
| `boost_speed_modifier` | 0.4 | Speed multiplier (additive to 1.0) |

```gdscript
var boost: float = boost_max:
    set(new):
        boost = clampf(new, 0, boost_max)
        if is_node_ready():
            boost_meter.value = new / boost_max
```

---

## Key Parameters

| Parameter | Value | Purpose |
|-----------|-------|---------|
| `forward_speed` | 10 | Base forward movement speed |
| `strafe_speed` | 12 | Lateral movement speed |
| `forward_damping` | 8.0 | Forward velocity decay rate |
| `strafe_damping` | 10.0 | Lateral velocity decay rate |
| `jump_strength` | 10.0 | Jump impulse magnitude |
| `jump_coyote_max` | 0.5 | Coyote time window |
| `wallride_angle_tolerance` | PI/4 | Minimum wall angle for wallride |
| `clip_size` | 12 | Magazine capacity |

---

## Vector Axis Utilities

The StateCommons provides reusable vector manipulation for 3D movement:

```gdscript
# Project and set a specific axis
func set_vector_axis(vector: Vector3, axis: Vector3, value: float) -> Vector3:
    vector -= vector.project(axis)
    vector += axis * value
    return vector

# Get the magnitude along an axis
func get_vector_axis_value(vector: Vector3, axis: Vector3) -> float:
    return vector.project(axis).dot(axis)

# Get the projected component
func get_vector_axis(vector: Vector3, axis: Vector3) -> Vector3:
    return vector.project(axis)
```

---

## Integration Notes

- **Mouse look**: Handled in `_unhandled_input` with sensitivity from OptionsManager. Head rotates Y, camera rotates X (clamped to 81 degrees).
- **On-rails variant**: KYRO supports an `on_rails` mode via `STATE_COMMONS_RAILS` that replaces free movement with forward-only automatic movement.
- **Rotation interpolation**: Uses `Quaternion.slerp()` for smooth rotation transitions at `ROTATION_SPEED = 5`.
- **Speed display**: HUD shows forward velocity via `velocity.dot(-global_basis.z)`.

## Common Pitfalls

1. **Wallride without coyote**: Without wallride coyote time, momentary collision gaps (mesh seams) break the wallride. 0.2-0.3s coyote is standard.
2. **Forward collision = death**: At high speeds, any head-on collision should transition to death state. Use `FORWARD_NORMAL_THRESHOLD = 0.9` to detect frontal impacts.
3. **Boost draining while empty**: Without the `if owner.boost == 0: boost_axis = 0` check, the boost multiplier applies even when fuel is empty.
4. **Camera roll not resetting**: If the wallride state exits without resetting `camera.rotation.z = 0`, the camera stays tilted.
5. **Damping applied in world space**: Damping must be applied relative to the player's local axes (basis), not world axes. Otherwise, turning causes unexpected velocity changes.
