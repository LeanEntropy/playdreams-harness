# Game Juice and Polish

## Overview

"Juice" refers to the collection of small visual and audio feedback effects that make a game feel responsive and satisfying. This includes tweens, screen shake, particle bursts, score animations, color flashes, and UI motion. This document catalogs juice patterns from WavePrototype (comprehensive score animation system) and WobbleWings (lives shake, object pooling, cheerleader reactions).

## When to Use

- Every game benefits from juice. The question is how much and where.
- Prioritize juice on: score changes, damage taken, collectible pickups, combo milestones, game over.
- Juice is the difference between a prototype and a polished game.

---

## Catalog of Juice Techniques

### 1. Score Bounce (WavePrototype)

When points are added, the score label scales up then returns to normal:

```gdscript
func animate_score_count_up(points_to_add: int):
    var bounce_tween = create_tween()
    bounce_tween.set_parallel(true)
    bounce_tween.tween_property(
        score_label, "scale",
        original_scale * score_bounce_scale, 0.1
    )
    bounce_tween.tween_property(
        score_label, "scale",
        original_scale, 0.2
    )
```

**Parameters**: `score_bounce_scale = 1.3`, duration 0.1s up + 0.2s down.

### 2. Counting Score Animation (WavePrototype)

Instead of instantly showing the new score, count up incrementally:

```gdscript
var steps = max(1, points_to_add / count_increment)
var total_time = clamp(steps * count_speed, min_count_time, max_count_time)

counting_tween = create_tween()
for i in range(int(steps)):
    var progress = float(i + 1) / float(steps)
    var current_target = start_score + int(points_to_add * progress)
    counting_tween.tween_method(
        update_score_display, current_score, current_target, time_per_step
    )
```

**Parameters**: `count_increment = 10`, `count_speed = 0.02`, `min_count_time = 0.5s`, `max_count_time = 2.0s`.

### 3. Combo Pulse (WavePrototype)

The combo counter pulses and changes color at milestones:

```gdscript
func animate_combo_update():
    var tween = create_tween()
    tween.set_parallel(true)
    tween.tween_property(
        combo_counter_label, "scale",
        original_scale * combo_pulse_scale, 0.08
    )
    tween.tween_property(
        combo_counter_label, "scale",
        original_scale, 0.12
    )

    # Color progression
    var combo_color = Color.WHITE
    if combo_tracker_score >= 10: combo_color = Color.PURPLE
    elif combo_tracker_score >= 7: combo_color = Color.GOLD
    elif combo_tracker_score >= 5: combo_color = Color.ORANGE
    elif combo_tracker_score >= 3: combo_color = Color.YELLOW

    if combo_tracker_score >= 3:
        tween.tween_property(
            combo_counter_label, "modulate", combo_color, 0.1
        )
```

### 4. Confetti Text (WavePrototype)

At high combos, a random celebratory word pops in with rainbow cycling:

```gdscript
var confetti_messages = ["NICE!", "COMBO!", "AWESOME!", "AMAZING!", "INCREDIBLE!"]

func animate_confetti():
    var tween = create_tween()
    tween.set_parallel(true)

    # Pop in with bounce
    combo_confetti_label.scale = Vector2.ZERO
    tween.tween_property(combo_confetti_label, "scale", Vector2.ONE * 1.5, 0.2)
    tween.tween_property(combo_confetti_label, "scale", Vector2.ONE * 1.2, 0.1)

    # Rainbow color cycle
    tween.tween_property(combo_confetti_label, "modulate", Color.RED, 0.1)
    tween.tween_property(combo_confetti_label, "modulate", Color.ORANGE, 0.1)
    tween.tween_property(combo_confetti_label, "modulate", Color.YELLOW, 0.1)
    tween.tween_property(combo_confetti_label, "modulate", Color.GREEN, 0.1)
    tween.tween_property(combo_confetti_label, "modulate", Color.BLUE, 0.1)

    # Gentle spin
    tween.tween_property(
        combo_confetti_label, "rotation", deg_to_rad(360), 0.8
    )
```

### 5. Screen Shake (WavePrototype)

Camera offset oscillation with decay:

```gdscript
func screen_shake(intensity: float = 5.0, duration: float = 0.2):
    var camera = get_tree().get_first_node_in_group("camera")
    if not camera: return

    var tween = create_tween()
    var original_offset = camera.offset
    var shake_steps = int(duration * 30)

    for i in range(shake_steps):
        var progress = float(i) / float(shake_steps)
        var fade_intensity = intensity * (1.0 - progress)  # Decay

        var shake_offset = Vector2(
            randf_range(-fade_intensity, fade_intensity),
            randf_range(-fade_intensity, fade_intensity)
        )
        tween.tween_property(
            camera, "offset",
            original_offset + shake_offset,
            duration / shake_steps
        )

    tween.tween_property(camera, "offset", original_offset, 0.05)
```

**Usage**: `screen_shake(5.0, 0.2)` for medium impact, `screen_shake(10.0, 0.4)` for epic moments.

### 6. Color Flash by Score Tier (WavePrototype)

```gdscript
func final_score_effect(points_gained: int):
    var flash_color = Color.WHITE
    if points_gained >= 1000:
        flash_color = Color.PURPLE
        epic_score_effect()      # Screen shake + full-screen flash
    elif points_gained >= 500:
        flash_color = Color.GOLD
        screen_shake(5.0, 0.2)
    elif points_gained >= 200:
        flash_color = Color.ORANGE

    if points_gained >= 200:
        var flash_tween = create_tween()
        flash_tween.tween_property(score_label, "modulate", flash_color, 0.05)
        flash_tween.tween_property(score_label, "modulate", Color.WHITE, 0.15)
```

### 7. Full-Screen Flash (WavePrototype)

```gdscript
func epic_score_effect():
    screen_shake(10.0, 0.4)

    var flash_rect = ColorRect.new()
    flash_rect.color = Color(1, 1, 1, 0.3)
    flash_rect.anchors_preset = Control.PRESET_FULL_RECT
    flash_rect.mouse_filter = Control.MOUSE_FILTER_IGNORE

    get_tree().current_scene.add_child(flash_rect)

    var flash_tween = create_tween()
    flash_tween.tween_property(flash_rect, "modulate:a", 0.0, 0.2)
    await flash_tween.finished
    flash_rect.queue_free()
```

### 8. Lives Shake (WobbleWings)

When the player takes damage, the lives UI shakes and then fades:

```gdscript
func _AddShakeEffect(tween: Tween) -> void:
    var shake_steps = 8
    var step_duration = livesShakeDuration / shake_steps

    for i in range(shake_steps):
        var random_offset = Vector2(
            randf_range(-livesShakeIntensity, livesShakeIntensity),
            randf_range(-livesShakeIntensity, livesShakeIntensity)
        )
        var shake_position = lives_center + random_offset - lives.size * 0.5
        tween.tween_property(lives, "position", shake_position, step_duration)

    tween.tween_property(lives, "position", _livesOriginalPosition, step_duration)
```

### 9. Invincibility Flash (DragonDragonFireFire)

Rapid opacity alternation during i-frames:

```gdscript
func _update_invincibility_visuals() -> void:
    if _has_invincibility_frames:
        _visuals.modulate.a = 1.0 \
            if int(_invincibility_frames * _INVINCIBILITY_FLASH_SPEED) % 2 == 0 \
            else 0.5
    else:
        _visuals.modulate.a = 1.0
```

**Parameters**: `_INVINCIBILITY_FLASH_SPEED = 20.0` (oscillations per second).

### 10. Combo Reset Shrink (WavePrototype)

When combo breaks, the counter shrinks and fades:

```gdscript
func animate_combo_reset():
    var tween = create_tween()
    tween.set_parallel(true)
    tween.tween_property(combo_counter_label, "scale", Vector2.ZERO, 0.2)
    tween.tween_property(combo_counter_label, "modulate:a", 0.0, 0.2)

    await tween.finished
    combo_counter_label.scale = Vector2.ONE
    combo_counter_label.modulate.a = 1.0
```

---

## Tween Patterns Reference

### Parallel Tweens

Multiple properties animate simultaneously:

```gdscript
var tween = create_tween()
tween.set_parallel(true)
tween.tween_property(node, "scale", Vector2.ONE * 1.3, 0.1)
tween.tween_property(node, "modulate", Color.GOLD, 0.1)
tween.tween_property(node, "rotation", deg_to_rad(5), 0.1)
```

### Sequential Tweens

Properties animate one after another:

```gdscript
var tween = create_tween()
tween.tween_property(node, "scale", Vector2.ONE * 1.3, 0.1)  # First
tween.tween_property(node, "scale", Vector2.ONE, 0.2)          # Then
tween.tween_callback(on_animation_complete)                     # Finally
```

### Killing Previous Tweens

Always kill existing tweens before creating new ones on the same property:

```gdscript
if livesTween:
    livesTween.kill()
livesTween = get_tree().create_tween()
```

---

## Configuration

### Juice Intensity Guide

| Event | Scale Pulse | Duration | Screen Shake | Color Flash |
|-------|-----------|----------|--------------|-------------|
| Small pickup | 1.1x | 0.1s | None | None |
| Score point | 1.3x | 0.3s | None | White flash |
| Combo (3x) | 1.4x | 0.2s | None | Yellow |
| Combo (7x) | 1.4x | 0.2s | None | Gold |
| Big score (500+) | 1.3x | 0.3s | 5.0, 0.2s | Gold |
| Epic score (1000+) | 1.3x | 0.3s | 10.0, 0.4s | Purple + screen flash |
| Damage taken | N/A | N/A | 10.0, 0.3s | Red flash |

---

## Integration Notes

- **`create_tween()` vs `get_tree().create_tween()`**: Use `create_tween()` on the node for tweens tied to that node's lifetime. Use `get_tree().create_tween()` for global tweens.
- **Mouse filter on overlays**: Always set `mouse_filter = MOUSE_FILTER_IGNORE` on flash overlays to prevent blocking input.
- **Performance**: Tweens are lightweight. Hundreds of concurrent tweens are fine. However, avoid creating tweens in `_process()`.
- **Node cleanup**: `queue_free()` dynamically created overlay nodes after their animation completes.

## Common Pitfalls

1. **Tween conflicts**: If two tweens target the same property, they fight. Always kill the old tween before creating a new one.
2. **Scale not resetting**: If a tween is interrupted, the scale/position may be stuck at an intermediate value. Reset in the new tween's first step.
3. **Shake not returning to origin**: Store `original_offset` before shaking and explicitly return to it. Accumulated shake offsets drift the camera.
4. **Too much juice**: Every effect individually is fine, but all firing simultaneously is visual noise. Prioritize and suppress during hectic moments.
5. **Parallel vs sequential confusion**: `set_parallel(true)` makes ALL subsequent tween calls parallel. If you need some parallel and some sequential, use separate tween instances.
