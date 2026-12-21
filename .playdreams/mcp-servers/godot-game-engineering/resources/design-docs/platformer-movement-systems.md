# Platformer Movement Systems

## Overview

2D platformer movement is the most fundamental gameplay system in the platformer genre. There are three primary architectural approaches, each with distinct trade-offs for complexity, flexibility, and maintainability. This document analyzes real implementations from DragonDragonFireFire (velocity-based), Mothinpurgatory (state machine), and JumpAndRunAndAgain (component-based).

## When to Use

- **Velocity-based**: Simple platformers, game jams, prototypes. Best when movement is straightforward (run, jump, maybe shoot).
- **State machine**: Combat-heavy platformers, metroidvanias. Best when the player has many distinct movement modes (attack, dash, wall-cling).
- **Component-based**: Reusable controllers, asset-store-style scripts. Best when you need a configurable, drop-in solution across multiple projects.

---

## Architecture: Velocity-Based (DragonDragonFireFire)

All movement logic lives in a single script on the CharacterBody2D. States are tracked with enums but movement math is inline.

```
CharacterBody2D (Player)
  +-- enum State { MOVE, DEAD }
  +-- _physics_process(delta)
       +-- match _cur_state:
            +-- MOVE: _physics_process_move(delta)
            +-- DEAD: _physics_process_dead(delta)
```

### Key Parameters

| Parameter | Value | Effect |
|-----------|-------|--------|
| `_SPEED` | 80.0 | Horizontal movement speed (px/s) |
| `_JUMP_VELOCITY` | -166.0 | Initial upward velocity on jump |
| `_MAX_FALL_SPEED` | 130.0 | Terminal velocity cap |
| `_COYOTE_TIME` | 0.075 | Grace period after leaving edge (seconds) |
| `_JUMP_BUFFER_TIME` | 0.1 | Pre-land jump input window (seconds) |
| `_INVINCIBILITY_TIME` | 2.0 | I-frames duration after hit |

### Implementation Pattern

```gdscript
# Gravity
if not is_on_floor():
    velocity += get_gravity() * delta

# Coyote time tracking
if is_on_floor():
    _time_since_last_ground_contact = 0.0
else:
    _time_since_last_ground_contact += delta

# Buffered jump with coyote time
var jump_buffered: bool = _jump_buffer_timer <= _JUMP_BUFFER_TIME
if jump_buffered and _time_since_last_ground_contact <= _COYOTE_TIME:
    _jump_buffer_timer = _JUMP_BUFFER_TIME + 0.01  # Consume buffer
    velocity.y = _JUMP_VELOCITY
    _time_since_last_ground_contact = _COYOTE_TIME + 0.01  # Consume coyote

# Horizontal movement
var direction: float = Input.get_axis("left", "right")
if direction:
    velocity.x = direction * _SPEED
else:
    velocity.x = move_toward(velocity.x, 0, _SPEED)

# Terminal velocity
if velocity.y > _MAX_FALL_SPEED:
    velocity.y = _MAX_FALL_SPEED

move_and_slide()
```

### Strengths and Weaknesses

- [V] Simple, easy to read and debug
- [V] All movement logic visible in one file
- [V] Minimal overhead
- [X] Hard to extend with new movement modes
- [X] Match statements grow unwieldy with many states
- [X] Coyote/buffer timers are manual float tracking

---

## Architecture: State Machine (Mothinpurgatory)

Movement is decomposed into discrete states (Idle, Run, Jump, Air, Attack, Dash), each in its own script. A state machine node manages transitions.

```
CharacterBody2D (Player)
  +-- StateMachine (Node)
       +-- states: Dictionary { "Idle": IdleState, "Run": RunState, ... }
       +-- current_state: Node
       +-- update(delta) -> current_state.update(delta)
       +-- change_state(name) -> exit() + enter()
```

### State Machine Implementation

```gdscript
# state_machine.gd
func init(p_player: Node) -> void:
    player = p_player
    states["Idle"] = preload("res://player/states/idle.gd").new()
    states["Run"]  = preload("res://player/states/run.gd").new()
    states["Air"]  = preload("res://player/states/air.gd").new()
    states["Attack"] = preload("res://player/states/attack.gd").new()
    states["Dash"] = preload("res://player/states/dash.gd").new()
    states["Jump"] = preload("res://player/states/jump.gd").new()
    for s in states.values():
        s.init(self, player)
    change_state("Idle")

func update(delta: float) -> void:
    # Tick cooldowns
    for k in cooldowns.keys():
        cooldowns[k] -= delta
        if cooldowns[k] < 0.0:
            cooldowns[k] = 0.0
    if current_state:
        current_state.update(delta)

func change_state(new_state_name: String) -> void:
    if current_state and current_state == states[new_state_name]:
        return
    if current_state:
        current_state.exit()
        previous_state_name = get_state_name(current_state)
    current_state = states[new_state_name]
    current_state.enter()
```

### State Interface

Each state implements `enter()`, `update(delta)`, and `exit()`. Transitions happen by calling `sm.change_state("StateName")`.

### Cooldown System

The state machine includes a built-in cooldown tracker, preventing rapid re-entry into states like Attack or Dash:

```gdscript
func is_ready(action: String) -> bool:
    return not cooldowns.has(action) or cooldowns[action] <= 0.0

func set_cooldown(action: String, time: float) -> void:
    cooldowns[action] = time
```

### Strengths and Weaknesses

- [V] Clean separation of concerns per state
- [V] Easy to add new movement modes (just add a state script)
- [V] Built-in cooldown system prevents state spam
- [V] Each state file is small and testable
- [X] More files to manage
- [X] Transition logic can become complex
- [X] Shared data (coyote time, jump buffer) needs to live on the player

---

## Architecture: Component-Based (JumpAndRunAndAgain)

A single "UltimatePlatformerController" script exposes all movement features as `@export` toggles. Features are enabled/disabled through the inspector without code changes.

```
CharacterBody2D (PlatformerController2D)
  +-- @export: maxSpeed, jumpHeight, gravityScale, ...
  +-- @export: wallJump, coyoteTime, jumpBuffering, ...
  +-- @export: dashType (None/Horizontal/Vertical/4Way/8Way)
  +-- @export: crouch, canRoll, groundPound
  +-- @export: cornerCutting
```

### Key Exported Parameters

| Category | Parameter | Type | Default |
|----------|-----------|------|---------|
| Movement | `maxSpeed` | float | 200.0 |
| Movement | `timeToReachMaxSpeed` | float | 0.2 |
| Movement | `directionalSnap` | bool | false |
| Jumping | `jumpHeight` | float | 2.0 |
| Jumping | `jumps` | int | 1 |
| Jumping | `coyoteTime` | float | 0.2 |
| Jumping | `jumpBuffering` | float | 0.2 |
| Jumping | `shortHopAkaVariableJumpHeight` | bool | true |
| Jumping | `descendingGravityFactor` | float | 1.3 |
| Wall | `wallJump` | bool | false |
| Wall | `wallSliding` | float | 1.0 |
| Wall | `wallLatching` | bool | false |
| Dash | `dashType` | enum | None |
| Dash | `dashes` | int | 1 |
| Down | `crouch` | bool | false |
| Down | `groundPound` | bool | false |

### Physics Calculation

Jump magnitude is derived from height and gravity scale rather than being a raw velocity value:

```gdscript
jumpMagnitude = (10.0 * jumpHeight) * gravityScale
```

Acceleration and deceleration are time-based:

```gdscript
acceleration = maxSpeed / timeToReachMaxSpeed
deceleration = -maxSpeed / timeToReachZeroSpeed
```

### Variable Jump Height (Short Hop)

```gdscript
if shortHopAkaVariableJumpHeight and jumpRelease and velocity.y < 0:
    velocity.y = velocity.y / 2
```

### Corner Cutting

Uses three raycasts above the player to nudge them around corners:

```gdscript
if velocity.y < 0 and leftRaycast.is_colliding() \
        and not rightRaycast.is_colliding() and not middleRaycast.is_colliding():
    position.x += correctionAmount
```

### Strengths and Weaknesses

- [V] Highly configurable from the inspector
- [V] Single script covers many movement types
- [V] Good for rapid prototyping
- [V] Includes advanced features (corner cutting, ground pound)
- [X] 668 lines in one file; hard to navigate
- [X] Timer-based state tracking via `await` can cause issues if interrupted
- [X] Feature interactions can conflict (e.g., crouch + dash + wallSlide)

---

## Variations Across Implementations

### Coyote Time

| Game | Implementation | Duration |
|------|---------------|----------|
| DragonDragonFireFire | Float timer, manual tracking | 0.075s |
| Mothinpurgatory | Float on player, decremented in `_update_common_timers` | Configurable via PlayerStats |
| JumpAndRunAndAgain | `await get_tree().create_timer()` | 0.2s |

### Jump Buffering

| Game | Implementation | Duration |
|------|---------------|----------|
| DragonDragonFireFire | Float timer, consumed on use | 0.1s |
| Mothinpurgatory | Float timer, consumed on landing | Configurable via PlayerStats |
| JumpAndRunAndAgain | Boolean flag + `await` timer | 0.2s |

### Gravity Models

| Game | Approach |
|------|---------|
| DragonDragonFireFire | `get_gravity() * delta`, capped at terminal velocity |
| Mothinpurgatory | Applied in state scripts, knockback overrides |
| JumpAndRunAndAgain | `gravityScale` with `descendingGravityFactor` for asymmetric jump curve |

---

## Integration Notes

- All three approaches use Godot's `CharacterBody2D.move_and_slide()` for final collision resolution.
- Invincibility frames (i-frames) are typically managed separately from movement state.
- Animation is driven by velocity and state, not input. Check `velocity.y < 0` for jumping, `abs(velocity.x) > threshold` for running.
- One-way platforms are handled via `ShapeCast2D` detection + `position.y += 2.0` to drop through.

## Common Pitfalls

1. **Forgetting to consume coyote time on jump**: If you only check `is_on_floor()` for coyote time without consuming it, the player can jump multiple times from a single edge.
2. **Buffer timer not resetting**: Jump buffer must be explicitly consumed (set to > buffer_time) after use, or the player jumps repeatedly.
3. **Descending gravity not applied**: Without asymmetric gravity (higher gravity when falling), jumps feel floaty. A factor of 1.2-1.5x on descent is standard.
4. **Using `await` for timing in physics**: `await get_tree().create_timer()` can be unreliable if the node is freed or the scene changes. Float-based timers decremented in `_physics_process` are more robust.
5. **Not capping terminal velocity**: Without a max fall speed, the player can reach extreme velocities on tall drops, leading to tunneling through collision.
