# State Commons Pattern

## Overview

The State Commons pattern solves a fundamental problem in state machine architectures: shared behavior duplication. When multiple states need the same movement, gravity, or collision logic, that code either gets duplicated across states or pushed into the player script, creating a monolithic controller. State Commons provides a third option: a shared utility object that states call into for common operations.

This document analyzes KYRO's implementation and provides guidelines for applying the pattern in other contexts.

## When to Use

- State machines where 3+ states share common physics logic
- Games where movement primitives (gravity, damping, collision response) are reused across states
- Systems needing both state-specific behavior AND shared behavior in the same frame

---

## Architecture

```
Player (CharacterBody3D)
  +-- state_commons: RefCounted (shared utilities)
  +-- state_machine: StateMachine
       +-- Walk State     -> calls commons.do_forward_movement(), do_gravity(), etc.
       +-- Jump State     -> calls commons.do_forward_movement(), do_damping(), etc.
       +-- Fall State     -> calls commons.do_gravity(), do_damping(), etc.
       +-- Wallride State -> calls commons.do_forward_movement(mod), do_gravity(mod), etc.
```

### Key Insight

Each state calls the **same** commons methods but with **different parameters or in different combinations**. The wallride state calls `do_gravity(delta * 0.2)` for reduced gravity, while the fall state calls `do_gravity(delta)` for full gravity. The logic is identical; only the input differs.

---

## Implementation

### StateCommons Class

```gdscript
extends RefCounted

var owner: Node  # Reference to the Player

func _init(p_owner: Node) -> void:
    owner = p_owner

# --- Movement Primitives ---

func do_forward_movement(delta: float) -> void:
    # Boost handling + forward velocity
    owner.velocity += get_forward_floor_normal() \
        * owner.forward_speed * delta * owner.forward_damping

func do_strafe_movement(delta: float) -> void:
    var axis = Input.get_axis(&"ui_left", &"ui_right")
    owner.velocity += owner.global_basis.x * axis \
        * owner.strafe_speed * delta * owner.strafe_damping

func do_gravity(delta: float) -> void:
    if not owner.is_on_floor():
        owner.velocity += owner.get_gravity() * delta

func do_damping(delta: float) -> void:
    owner.velocity = dampen_vector_axis(
        owner.velocity, owner.global_basis.z,
        1 + owner.forward_damping * delta
    )
    owner.velocity = dampen_vector_axis(
        owner.velocity, owner.global_basis.x,
        1 + owner.strafe_damping * delta
    )

func do_post_slide_updates(delta: float) -> void:
    # Wallride detection, rotation interpolation, collision checks

# --- State Queries ---

func can_wallride() -> bool:
    return absf(owner.wallride_axis * PI) > owner.wallride_angle_tolerance

func get_modal_basic_state() -> State:
    if owner.is_on_floor():
        return owner.state_walk
    if get_vector_axis_value(owner.velocity, owner.global_basis.y) > 0:
        return owner.state_jump
    return owner.state_fall

func can_uncrouch() -> bool:
    for c in owner.uncrouch_check_rays:
        c.force_raycast_update()
        if c.is_colliding():
            return false
    return true

# --- Vector Math Utilities ---

func dampen_vector_axis(vector: Vector3, axis: Vector3, damp: float) -> Vector3:
    var dampened := vector.project(axis) / damp
    vector -= vector.project(axis) - dampened
    return vector

func set_vector_axis(vector: Vector3, axis: Vector3, value: float) -> Vector3:
    vector -= vector.project(axis)
    vector += axis * value
    return vector

func get_vector_axis_value(vector: Vector3, axis: Vector3) -> float:
    return vector.project(axis).dot(axis)
```

### How States Use Commons

**Walk State:**
```gdscript
func _state_physics_process(delta: float) -> void:
    owner.state_commons.do_forward_movement(delta)
    owner.state_commons.do_strafe_movement(delta)
    owner.state_commons.do_damping(delta)
    owner.state_commons.do_gravity(delta)
    owner.move_and_slide()
    owner.state_commons.do_post_slide_updates(delta)
```

**Wallride State** (modified parameters):
```gdscript
func _state_physics_process(delta: float) -> void:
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
```

---

## Variants: On-Rails Commons

KYRO supports an alternative `StateCommonsRails` for on-rails sections where the player moves forward automatically:

```gdscript
# Player initialization
if not on_rails:
    state_commons = STATE_COMMONS.new(self)
else:
    state_commons = STATE_COMMONS_RAILS.new(self)
```

The rails variant overrides `do_forward_movement()` to apply constant forward velocity without player input, while keeping `do_strafe_movement()` and `do_gravity()` identical.

---

## Design Principles

### 1. Methods Accept Delta-Multiplied Parameters

States control intensity by multiplying delta before passing it:

```gdscript
# Full gravity
commons.do_gravity(delta)

# Half gravity (wallride)
commons.do_gravity(delta * 0.5)

# Boosted forward speed
commons.do_forward_movement(delta * 1.5)
```

### 2. Commons Never Decides State Transitions

Commons methods compute physics. They never call `state_machine.to_state()`. Transition decisions belong exclusively to the state.

### 3. Commons Provides Queries, Not Commands

`can_wallride()` and `get_modal_basic_state()` return information. They do not change state. The calling state decides what to do with the answer.

### 4. RefCounted, Not Node

Commons is a RefCounted object, not a Node in the scene tree. It has no `_process()`, no signals, no children. It is pure utility logic accessed synchronously.

---

## When NOT to Use This Pattern

- **Simple 2D platformers**: If your state machine has 3 states with minimal shared logic, the pattern adds complexity without benefit.
- **Turn-based games**: No per-frame physics to share.
- **Single-state controllers**: If you are using velocity-based movement without a state machine, commons is unnecessary.

---

## Comparison with Alternatives

| Approach | Shared Logic | State-Specific Logic | Tradeoff |
|----------|-------------|---------------------|----------|
| Monolithic script | In player `_physics_process` | In `match` branches | Simple but scales poorly |
| State machine only | Duplicated across states | In each state's `update` | Clean states but DRY violation |
| **State Commons** | In commons object | In each state calling commons | Best of both; slight indirection |
| Component system | In components | Components enabled/disabled per state | Most flexible; most complex |

---

## Integration Notes

- **One commons per player**: The commons object is instantiated once and shared by all states.
- **Owner reference**: Commons holds a reference to the player for accessing velocity, basis, and collision data.
- **Swappable at runtime**: The player can swap commons implementations (standard vs on-rails) to change movement behavior without changing states.
- **No inheritance needed**: States do not need to inherit from a common base class. They just call commons methods.

## Common Pitfalls

1. **Commons doing too much**: If commons grows to 500+ lines, it has become a monolithic controller in disguise. Keep it focused on shared physics primitives.
2. **States not calling move_and_slide()**: Commons methods modify velocity but do not call `move_and_slide()`. Each state must call it explicitly after all velocity modifications.
3. **Circular references**: Commons references the player, which references states, which reference commons. Use RefCounted (not Node) and avoid signal connections to prevent memory leaks.
4. **Order-dependent calls**: `do_post_slide_updates()` must be called AFTER `move_and_slide()` because it reads slide collision data. Calling it before returns stale data.
5. **Forgetting to update commons variant**: If you add a new method to StateCommons, you must also add it to StateCommonsRails (or any other variant).
