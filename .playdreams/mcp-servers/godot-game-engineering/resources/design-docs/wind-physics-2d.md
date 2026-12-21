# Wind Physics for 2D Platformers

## Overview

Wind physics adds a dynamic environmental force that pushes the player and particles, creating a sense of place and challenge. This document analyzes InTheClouds' implementation featuring FastNoiseLite-based wind fields, a custom particle system using MultiMesh for rendering 1200+ particles, and physics-based platformer movement with wind integration.

## When to Use

- Vertical platformers with environmental hazards
- Games with weather effects (storm, tornado)
- Any game needing area-of-effect force fields
- Particle-heavy atmospheric effects

---

## Architecture

```
WindPlatformerMinigame (Main Scene)
  +-- FastNoiseLite (wind field generator)
  +-- MultiMeshInstance2D (particle renderer)
  +-- WindPlatformerMinigamePlayer (CharacterBody2D)
  +-- CloudSpawner (procedural platforms)
```

### Wind Force Field

Wind direction and intensity are sampled from a FastNoiseLite texture, creating organic, naturally-varying wind patterns:

```gdscript
# In main game scene
func get_force_at(position: Vector2) -> Vector2:
    # Sample noise at position to get wind direction and strength
    var noise_x = noise.get_noise_2d(position.x * scale_factor, elapsed_time)
    var noise_y = noise.get_noise_2d(position.y * scale_factor, elapsed_time + 1000.0)
    return Vector2(noise_x, noise_y) * wind_strength
```

### Key Parameters

| Parameter | Typical Value | Effect |
|-----------|--------------|--------|
| `wind_strength` | 50-200 | Maximum force applied to player |
| `noise_frequency` | 0.01-0.05 | How quickly wind changes spatially |
| `scale_factor` | 0.001-0.01 | Maps world coords to noise coords |
| `elapsed_time` | Incremented each frame | Animates the wind field over time |

---

## Custom Particle System

InTheClouds uses a custom particle system (not Godot's GPUParticles2D) for precise control over particle behavior, rendering 1200+ particles via MultiMesh.

### Wind Particle

```gdscript
class_name WindPlatformerMinigameParticle

signal destroyed

var damping: float = 1.0
var life_time_range := Vector2(1.0, 3.0)

var velocity: Vector2
var position: Vector2
var life_time: float

func _init() -> void:
    life_time = randf_range(life_time_range.x, life_time_range.y)

func add_force(force: Vector2):
    velocity += force

func tick(delta: float):
    life_time -= delta
    if life_time < 0:
        destroyed.emit()
        return

    velocity *= (1 - damping * delta)
    position += velocity * delta
```

### Why Custom Over GPUParticles2D

- **Wind force integration**: Each particle samples the same wind field as the player, creating visual coherence between particle movement and player movement.
- **Precise lifetime control**: Particles can have varying lifetimes without GPU particle system constraints.
- **MultiMesh rendering**: 1200+ particles rendered in a single draw call via MultiMesh, achieving GPU-particle performance with CPU-particle flexibility.

### MultiMesh Rendering Pattern

```gdscript
# Update all particle transforms in a single batch
func _process(delta: float):
    for i in range(particle_count):
        var particle = particles[i]
        particle.add_force(get_force_at(particle.position))
        particle.tick(delta)

        var transform = Transform2D()
        transform.origin = particle.position
        multi_mesh.set_instance_transform_2d(i, transform)
```

---

## Player Wind Integration

The player receives wind force scaled by a `wind_impact` parameter:

```gdscript
# In player _physics_process
if not _is_on_ground:
    velocity.y += gravity * delta

    # Apply wind force
    var wind_force: Vector2 = game.get_force_at(position) * wind_impact
    velocity += wind_force

    # Air control (independent of wind)
    var new_velocity_x = velocity.x + hor_input \
        * (pow(air_control + air_control_bonus, 2)) * delta

    # Only apply if not exceeding max speed, or opposing current direction
    if abs(new_velocity_x) < max_speed or sign(hor_input) != sign(velocity.x):
        velocity.x = new_velocity_x
```

### Key Player Parameters

| Parameter | Default | Effect |
|-----------|---------|--------|
| `move_speed` | 100.0 | Ground movement speed |
| `acceleration` | 100.0 | Ground acceleration |
| `max_jump_speed` | 150.0 | Maximum jump velocity |
| `jump_speed_per_frame` | 10.0 | Incremental jump force (hold to jump higher) |
| `air_control` | 1.0 | Base air control factor |
| `wind_impact` | 1.0 | Wind force multiplier |
| `gravity` | 100.0 | Downward acceleration |
| `damping` | 0.5 | Velocity decay rate |

### Hold-to-Jump Mechanic

Instead of an instant jump impulse, the player accumulates jump speed while holding the jump button:

```gdscript
if Input.is_action_pressed("up") and current_jump_speed < max_jump_speed:
    velocity.y -= jump_speed_per_frame
    current_jump_speed += jump_speed_per_frame
else:
    current_jump_speed = 0
```

This creates a variable jump height that feels different from the traditional "release to cut jump short" approach.

---

## Upgrade-Based Stat Modification

InTheClouds uses collectible pickups that modify player stats permanently for the current run:

```gdscript
class_name Upgrade extends Resource

@export var level: int = 0

func apply_effect(player: WindPlatformerMinigamePlayer) -> void:
    # Override in subclasses
    pass
```

Upgrades modify:
- `move_speed_factor` - Movement speed multiplier
- `air_control_bonus` - Additional air control
- `jump_speed_bonus` - Higher jumps
- `double_jump_factor` - Enables double jump
- `dive_control` - Downward control strength

---

## Cloud Platform System

Clouds serve as temporary platforms that fade when stood on:

```gdscript
# Cloud platform behavior
func _on_player_standing():
    # Start fade timer
    fade_timer.start()

func _on_fade_timeout():
    # Cloud becomes semi-transparent, then disappears
    var tween = create_tween()
    tween.tween_property(self, "modulate:a", 0.0, fade_duration)
    await tween.finished
    queue_free()
```

### Cloud Spawner

New clouds are spawned above the viewport as the player ascends, creating an infinite vertical climbing experience.

---

## Configuration

### Wind Strength by Game Feel

| Wind Level | Strength | Use Case |
|-----------|----------|----------|
| Gentle | 20-50 | Atmospheric, barely noticeable |
| Moderate | 50-100 | Challenge element, requires adjustment |
| Strong | 100-200 | Primary mechanic, defines the game |
| Extreme | 200+ | Punishing, requires mastery |

### Noise Configuration for Natural-Feeling Wind

| FastNoiseLite Property | Value | Effect |
|-----------------------|-------|--------|
| Noise Type | Simplex | Smooth, organic patterns |
| Frequency | 0.02 | Size of wind cells |
| Fractal Type | FBM | Layered detail |
| Fractal Octaves | 3 | Complexity of wind pattern |

---

## Integration Notes

- **Visual coherence**: Particles and player must sample the same wind field. If particles blow left but the player is pushed right, the effect breaks.
- **Damping prevents runaway velocity**: Without `velocity *= (1 - damping * delta)`, wind force accumulates and velocities grow unbounded.
- **Ground immunity**: Wind should only affect the player when airborne (`not _is_on_ground`). Ground movement should be wind-independent.
- **Audio feedback**: InTheClouds adjusts wind audio volume based on whether the player is grounded (0.3) vs airborne (1.0).

## Common Pitfalls

1. **Wind applied on ground**: If wind pushes the grounded player, they slide off platforms involuntarily. Only apply wind force when airborne.
2. **Noise scale too small**: If the noise frequency is too high, wind changes direction every few pixels, creating chaotic motion. Keep frequency low (0.01-0.05).
3. **No velocity cap**: Without max_speed checks, wind + player input can create extreme velocities. Always check `abs(new_velocity) < max_speed`.
4. **Particle-player mismatch**: If particles use different damping than the player, they visually disagree about wind direction.
5. **MultiMesh instance count**: Set the MultiMesh instance count to match the maximum expected particles. Creating instances at runtime is expensive.
