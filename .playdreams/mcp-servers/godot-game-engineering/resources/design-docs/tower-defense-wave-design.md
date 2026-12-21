# Tower Defense Wave Design

## Overview

Wave design is the core pacing mechanism in tower defense games. It controls when enemies appear, what types spawn, and how difficulty ramps across a level. This document analyzes patterns from MossyMarchDefense (classic wave-section model) and MobileBaseDefender (procedural spawning with density scaling).

## When to Use

- Any game with discrete enemy waves (tower defense, survival, arena)
- Games that need configurable difficulty progression
- Levels where enemy composition changes over time

---

## Architecture: Section-Based Waves (MossyMarchDefense)

Waves are defined as Resource objects containing ordered sections. Each section specifies a list of enemy types and a spawn interval.

```
Level
  +-- wave_structures: Array[WaveStructure]
       +-- WaveStructure (Resource)
            +-- wave_sections: Array[WaveSection]
            +-- worm_start_node: int
                 +-- WaveSection (Resource)
                      +-- enemies: Array[EnemyType]
                      +-- section_timer: float
                      +-- section_interval: float
```

### Resource Definitions

```gdscript
# WaveStructure - one complete wave
class_name WaveStructure extends Resource
@export var wave_sections: Array[WaveSection]
@export var worm_start_node: int = 1

# WaveSection - a group of enemies within a wave
class_name WaveSection extends Resource
@export var enemies: Array[ENUM.EnemyType]
@export var section_timer: float = -1.0
@export var section_interval: float = 3.0  # seconds between spawns
```

### Spawn Flow

```
Wave Start
  -> For each WaveSection in WaveStructure:
       -> Emit section_started signal
       -> For each EnemyType in section.enemies:
            -> Spawn enemy
            -> Wait section_interval seconds
       -> Emit section_ended signal
  -> Mark wave_spawn_complete = true
  -> When enemies_alive_count == 0:
       -> Emit wave_ended
```

### Implementation

```gdscript
func _on_wave_started() -> void:
    var target_structure = wave_structures.get(current_wave)
    _spawn_caterpillar(target_structure.worm_start_node, 5)
    done_spawning = false
    wave_spawn_complete = false
    enemies_alive_count = 0

    for section: WaveSection in target_structure.wave_sections:
        SignalBus.section_started.emit(section)
        await SignalBus.section_ended
        if level_failed:
            break

    if not level_failed:
        done_spawning = true
        wave_spawn_complete = true
        _check_wave_completion()

func _on_wave_section_started(wave_section: WaveSection) -> void:
    for enemy_type: ENUM.EnemyType in wave_section.enemies:
        _spawn_next_enemy(enemy_type)
        await get_tree().create_timer(wave_section.section_interval).timeout
        if level_failed:
            break
    if not level_failed:
        SignalBus.section_ended.emit()
```

### Wave Completion Detection

```gdscript
func _on_enemy_killed(body: Enemy) -> void:
    enemies_alive_count -= 1
    body.queue_free()
    _check_wave_completion()

func _check_wave_completion() -> void:
    if wave_spawn_complete and enemies_alive_count == 0:
        SignalBus.wave_ended.emit()
```

---

## Architecture: Density-Based Spawning (MobileBaseDefender)

Instead of predefined enemy lists, MobileBaseDefender uses probabilistic spawning tied to procedural terrain generation. Enemy spawners are placed based on density percentages that scale with campaign stage.

```gdscript
for spawner in spawners:
    if Utils.chance100(spawner.density) and spawner.min_stage <= GameData.campaign.stage:
        spawner.spawn(level, tile_pos)
        break
```

### Key Parameters

| Parameter | Type | Effect |
|-----------|------|--------|
| `density` | float | Percentage chance of spawning at each valid tile |
| `min_stage` | int | Minimum campaign stage before this spawner activates |
| `stage + 1` multiplier | int | Ore density scales with campaign progression |

---

## Difficulty Curves

### Linear Section Scaling

In MossyMarchDefense, difficulty is controlled by the wave data authored in the editor:
- Early waves: fewer enemies, longer intervals
- Later waves: more enemies, shorter intervals, mixed types

### Progressive Parameters

From WobbleWings (arcade-style difficulty that applies to any wave-like system):

```gdscript
# Spawn rate tightens as score increases
obstacle_timer.wait_time = maxf(minSpawnRate, maxSpawnRate - (score * 0.05))

# New behaviors unlock above threshold
if score < increaseDifficultyThreshold:
    return 0.0
var score_based_chance = (score - threshold) * chanceIncrease
return minf(maxChance, score_based_chance)
```

---

## Path-Based Enemy Movement

Enemies follow a chain of PathNode objects placed in the scene tree.

### Path Setup

```gdscript
func _connect_path_nodes() -> void:
    node_array = path_nodes.get_children()
    if node_array.size() < 2: return

    first_path_node = node_array[0]
    var curr_node: PathNode = node_array[0]
    for i in range(node_array.size() - 1):
        var next_node: PathNode = node_array[i + 1]
        curr_node.next_path_node = next_node
        curr_node = next_node
    curr_node.exit_node = true
```

### Enemy Path Following

```gdscript
func _move_to_next_node() -> void:
    if _next_target_node == null:
        _kill_enemy()
        return

    var direction = global_position.direction_to(_next_target_node.global_position)
    var distance = global_position.distance_to(_next_target_node.global_position)

    if distance <= _MIN_DIS_TO_TARGET:
        # Advance to next node
        var current_index = _node_array.find(_next_target_node)
        if current_index + 1 < _node_array.size():
            _next_target_node = _node_array[current_index + 1]
        else:
            _next_target_node = null  # Reached end, attack target
        return

    velocity = direction * effective_move_speed
    move_and_slide()
```

---

## Configuration: Wave Data Design

### Simple 3-Wave Example

| Wave | Sections | Enemies | Interval | Intent |
|------|----------|---------|----------|--------|
| 1 | 1 | 5x Bird | 3.0s | Teach basics |
| 2 | 2 | 3x Bird, then 3x Snail | 2.5s | Introduce variety |
| 3 | 3 | 4x Bird, 3x Snail, 2x Frog | 2.0s | Full challenge |

### Economy Integration

Enemies drop resources (acorns) on death, which fund tower construction:

```gdscript
func _kill_enemy():
    dying = true
    _spawn_acorn()
    killed.emit()

func _spawn_acorn() -> void:
    var acorn_instance: AcornPickup = ACORN.instantiate()
    acorn_instance.amount = acorn_payout
    Instance.current_level.acorns.add_child.call_deferred(acorn_instance)
    acorn_instance.global_position = self.global_position
```

---

## Integration Notes

- **Signal-driven flow**: Wave lifecycle is managed entirely through signals (wave_started, section_started, section_ended, wave_ended, level_finished, level_failed). This decouples the Level from UI and audio systems.
- **Between-wave state**: A `between_waves` boolean gate prevents starting a new wave while the previous is in progress.
- **Level completion**: When `current_wave > wave_structures.size() - 1`, the level_finished signal fires.
- **Audio integration**: MossyMarchDefense uses a highpass filter toggle to differentiate between-wave and active-wave audio states.

## Common Pitfalls

1. **Not tracking alive count**: If you only check spawn completion without tracking living enemies, waves end prematurely.
2. **Forgetting level_failed checks in await loops**: When the level fails mid-wave, all pending `await` calls must break to prevent spawning into a dead level.
3. **Path node ordering**: Child order in the scene tree determines path order. Rearranging nodes in the editor silently breaks paths.
4. **Resource economy balance**: If enemy payout is too low, players cannot build towers fast enough. Track total resources available per wave vs. tower costs.
5. **Section interval vs. wave pacing**: Very short intervals (< 1.0s) create overwhelming clusters. Very long intervals (> 5.0s) create dead time. 2-3 seconds is a good starting range.
