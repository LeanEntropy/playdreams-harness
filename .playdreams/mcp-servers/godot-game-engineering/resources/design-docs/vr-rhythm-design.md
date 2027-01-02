# VR Rhythm Game Design

## Overview

VR rhythm games synchronize player actions with music by spawning interactive objects along a beat-mapped track. This document analyzes the beat mapping, scoring, and visual feedback systems from BeepSaber, an open-source Beat Saber clone built in Godot 4.3 with XR support, multi-threaded map loading, and a comprehensive scoring pipeline.

## When to Use

- VR rhythm games with slicing, hitting, or catching mechanics
- Music-driven games requiring precise beat synchronization
- Games needing multi-accuracy scoring systems (timing + angle + position)
- Any game with beat-mapped content and difficulty tiers

---

## Architecture: Beat Map Data Model

BeepSaber uses the Beat Saber map format (v2/v3) with stacks of typed objects sorted by beat time:

```gdscript
class_name Map extends RefCounted

static var note_stack: Array[ColorNoteInfo]
static var bomb_stack: Array[BombInfo]
static var obstacle_stack: Array[ObstacleInfo]
static var arc_stack: Array[ArcInfo]
static var chain_stack: Array[ChainInfo]
static var event_stack: Array[EventInfo]

static var color_left: Color
static var color_right: Color
```

### Note Info Structure

```gdscript
class_name ColorNoteInfo

var beat: float           # Beat position in song
var line_index: int       # Horizontal lane (0-3)
var line_layer: int       # Vertical layer (0-2)
var color: int            # 0 = left, 1 = right
var cut_direction: int    # 0-8 (8 = dot/any direction)
var angle_offset: float   # Fine rotation adjustment
```

### Map Info Structure

```gdscript
class_name MapInfo

var filepath: String
var song_filename: String
var beats_per_minute: float
var custom_data: Dictionary  # Modding extensions
```

---

## Architecture: Spatial Layout

### Track Constants

```gdscript
const LANE_ZERO_X := -0.9    # X position of leftmost lane
const LAYER_ZERO_Y := 0.8    # Y position of bottom layer
const BEAT_DISTANCE := 4.0   # Z distance per beat
const LANE_DISTANCE := 0.6   # Spacing between lanes
const MISS_Z := 2.5          # Z threshold for missed notes
```

### Note Positioning

Notes are positioned in 3D space based on their beat time and lane/layer:

```gdscript
func spawn(note_info: ColorNoteInfo, current_beat: float) -> void:
    speed = Constants.BEAT_DISTANCE * Map.current_info.beats_per_minute * 0.016666666666666667

    transform.origin.x = Constants.LANE_DISTANCE * float(note_info.line_index) + Constants.LANE_ZERO_X
    transform.origin.y = Constants.LANE_DISTANCE * float(note_info.line_layer) + Constants.LAYER_ZERO_Y
    transform.origin.z = -(note_info.beat - current_beat) * Constants.BEAT_DISTANCE

    rotation.z = Constants.CUBE_ROTATIONS[note_info.cut_direction] + deg_to_rad(note_info.angle_offset)
```

### Direction Rotations

```gdscript
# 9 cut directions: down, up, left, right, down-left, down-right, up-left, up-right, dot
var CUBE_ROTATIONS := PackedFloat64Array([
    PI, 0.0, -TAU*0.25, TAU*0.25,
    -TAU*0.375, TAU*0.375, -TAU*0.125, TAU*0.125,
    0.0  # Dot (any direction)
])
```

---

## Architecture: Scoring System

BeepSaber uses a multi-factor scoring system combining four accuracy dimensions:

### Score Calculation

```gdscript
func cut(saber_type: int, cut_speed: Vector3, cut_plane: Plane, controller: BeepSaberController) -> void:
    if saber_type == which_saber:  # Correct saber
        # Factor 1: Cut angle accuracy (0.0 to 1.0)
        var cut_direction_xy := -Vector3(cut_speed.x, cut_speed.y, 0.0).normalized()
        var base_cut_angle_accuracy := global_transform.basis.y.dot(cut_direction_xy)
        var cut_angle_accuracy := clampf((base_cut_angle_accuracy - 0.7) / 0.3, 0.0, 1.0)
        if is_dot:
            cut_angle_accuracy = 1.0  # Dots ignore angle

        # Factor 2: Cut distance from center (0.0 to 1.0)
        var cut_distance := cut_plane.distance_to(global_transform.origin)
        var cut_distance_accuracy := clampf((0.1 - absf(cut_distance)) / 0.1, 0.0, 1.0)

        # Factor 3: Saber travel distance
        var travel_distance_factor := controller.movement_aabb.get_longest_axis_size()
        travel_distance_factor = clampf((travel_distance_factor - 0.5) / 0.5, 0.0, 1.0)

        # Factor 4: Beat timing accuracy
        var beat_accuracy := clampf((1.0 - absf(global_transform.origin.z)) / 0.5, 0.0, 1.0)

        Scoreboard.note_cut(transform.origin, beat_accuracy, cut_angle_accuracy, cut_distance_accuracy, travel_distance_factor)
    else:
        Scoreboard.bad_cut(transform.origin)  # Wrong saber
```

### Accuracy Factor Thresholds

| Factor | Min Threshold | Max Threshold | Weight |
|--------|-------------|---------------|--------|
| Cut Angle | 0.7 dot product | 1.0 dot product | High |
| Cut Distance | 0.1m from center | 0.0m (perfect) | Medium |
| Travel Distance | 0.5m swing | 1.0m+ swing | Medium |
| Beat Timing | 0.5m Z offset | 0.0m (on beat) | High |

### Combo System

```gdscript
# On miss or wrong cut
func on_miss() -> void:
    Scoreboard.reset_combo()
    hide_cube()
    release()
```

---

## Architecture: Object Pooling

BeepSaber pre-allocates note and chain link pools to avoid runtime allocation:

```gdscript
func _ready() -> void:
    GlobalReferences.cube_pool = $BeepCubePool
    GlobalReferences.link_pool = $ChainLinkPool
    GlobalReferences.cube_pool.presize(100)  # Pre-allocate 100 cubes
    GlobalReferences.link_pool.presize(100)  # Pre-allocate 100 chain links
```

### Pool Usage Pattern

```gdscript
# Acquire from pool (during gameplay)
var cube := GlobalReferences.cube_pool.acquire()
cube.spawn(note_info, current_beat)

# Release back to pool (after cut or miss)
func clear_from_track() -> void:
    hide_cube()
    piece_left.hide_piece()
    piece_right.hide_piece()
    if not is_released():
        release()
```

---

## Architecture: Multi-Threaded Map Loading

Large beatmaps (thousands of notes) require parallel loading. BeepSaber splits each element array across two threads:

```gdscript
static func load_note_stack_v2(note_data: Array) -> void:
    var load_range := func(start: int, end: int) -> Array[Array]:
        var note_array: Array[ColorNoteInfo] = []
        var bomb_array: Array[BombInfo] = []
        var i := start
        while i < end:
            if not note_data[i] is Dictionary: continue
            var note_type := int(Utils.get_float(note_dict, "_type", -1.0))
            if note_type == 3 and Settings.bombs_enabled:
                bomb_array.append(BombInfo.new_v2(note_dict))
            elif note_type == 0 or note_type == 1:
                note_array.append(ColorNoteInfo.new_v2(note_dict))
            i += 1
        return [note_array, bomb_array]

    var midpoint := note_data.size() >> 1
    Utils.custom_thread_call(note_thread_1, load_range, [0, midpoint])
    var total_second_half := load_range.bind(midpoint, note_data.size()).call()
    var total_first_half := Utils.custom_thread_wait_to_finish(note_thread_1)

    note_stack = total_first_half[0] + total_second_half[0]
    note_stack.reverse()  # Reversed for pop_back() access
```

---

## Configuration: Difficulty Tiers

### Standard Difficulty Levels

| Difficulty | NPS Range | Note Spacing | Patterns |
|-----------|-----------|-------------|----------|
| Easy | 1-3 | Wide | Single direction, no crossovers |
| Normal | 3-5 | Medium | Basic patterns, some alternation |
| Hard | 5-8 | Tight | Fast alternation, diagonals |
| Expert | 8-12 | Dense | Complex patterns, streams |
| Expert+ | 12+ | Very dense | Speed streams, complex geometry |

NPS = Notes Per Second

### Note Jump Speed

```gdscript
# Animation speed scales with map difficulty
var anim_speed := Map.current_difficulty.note_jump_movement_speed / 9.0
anim.speed_scale = maxf(min_speed, anim_speed)
```

---

## Architecture: Haptic Feedback

### Controller Rumble

```gdscript
func _check_and_update_saber(controller: BeepSaberController, saber: LightSaber) -> void:
    if not controller.is_simple_rumbling():
        if _in_wall:
            controller.simple_rumble(0.1, 0.1)   # Weak: inside wall
        elif saber.get_overlapping_areas().size() > 0:
            controller.simple_rumble(0.5, 0.1)   # Strong: cutting wall/saber
        else:
            controller.simple_rumble(0.0, 0.1)   # None: open air
```

### Visual Feedback: Cut Pieces

After a successful cut, the cube splits into physics-driven pieces:

```gdscript
func _start_cut_pieces(cutplane: Plane) -> void:
    piece_left.global_transform = global_transform
    piece_right.global_transform = global_transform

    var cut_angle_abs := Vector2(cutplane.normal.x, cutplane.normal.y).angle()
    var cut_dist_from_center := cutplane.distance_to(global_transform.origin)

    piece_left.start_cut(-cut_dist_from_center, cut_angle_rel + PI)
    piece_right.start_cut(cut_dist_from_center, cut_angle_rel)

    var split_vector := cutplane.normal * 2.0
    piece_left.apply_central_impulse(-split_vector)
    piece_right.apply_central_impulse(split_vector)

    slice_particles.fire()
```

---

## Integration Notes

- **Audio sync**: Use `AudioStreamPlayer.playback_position` to track song position. BeepSaber tracks `_audio_synced_after_restart` to handle the AudioStreamPlayer reset delay.
- **Game state machine**: Use separate GameState classes (Playing, Paused, MapComplete, NewHighScore) with `_ready()` and `_physics_process()` methods.
- **Color customization**: Both map-defined and user-defined colors are supported. Maps can embed custom colors in `custom_data`.
- **Collision layers**: Left and right sabers use separate collision layers. Notes expose their "correct" saber on a larger collision shape for generous hit detection.

## Common Pitfalls

1. **Audio playback position lag**: After restarting the AudioStreamPlayer, `playback_position` may not reset immediately. Wait for it to reach 0.0 before processing the map.
2. **Object pool exhaustion**: If notes spawn faster than they are cleared, the pool runs dry. Monitor `cube_pool.free_count()` and log warnings.
3. **Cut direction validation**: Dot notes (direction 8) must bypass angle checks. Always check `is_dot` before scoring angle accuracy.
4. **Thread safety on map loading**: Merging threaded results requires careful ordering. Reverse the final arrays for `pop_back()` access during gameplay.
5. **BPM changes mid-song**: Some beatmaps change BPM. Recalculate `speed` when BPM events occur, not just at map start.

## Recipe Cross-References

- See recipe `object-pool-manager` for scene pooling pattern
- See recipe `audio-sync-beat-tracking` for music synchronization
- See recipe `xr-controller-input` for VR input handling
