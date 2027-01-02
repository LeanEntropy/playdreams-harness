# Game Juice and Polish

## Overview

"Juice" refers to the collection of small visual and audio feedback effects that make a game feel responsive and satisfying. This includes tweens, screen shake, particle bursts, score animations, color flashes, and UI motion. This document catalogs juice patterns from WavePrototype (comprehensive score animation system) and WobbleWings (lives shake, object pooling, cheerleader reactions).

## When to Use

- Every game benefits from juice. The question is how much and where.
- Prioritize juice on: score changes, damage taken, collectible pickups, combo milestones, game over.
- Juice is the difference between a prototype and a polished game.
- Sizes, lengths, the order of effects in one hit, flash safety and reduced motion are in the harness guide `.playdreams/agent-extensions/_game-feel.md`. Its values win over an example here.

---

## Catalog of Juice Techniques

### 1. Score Bounce (WavePrototype)

When points are added, the score label scales up then returns to normal:

```gdscript
var score_tween: Tween

func animate_score_bounce() -> void:
    if score_tween:
        score_tween.kill()
    score_label.pivot_offset = score_label.size / 2.0
    score_tween = create_tween()  # one after the other: up, then back
    score_tween.tween_property(
        score_label, "scale", original_scale * score_bounce_scale, 0.1
    )
    score_tween.tween_property(score_label, "scale", original_scale, 0.2)
```

`original_scale` is read once in `_ready()`, never at the start of the effect: during a bounce the current scale is not the resting one.

**Parameters**: `score_bounce_scale = 1.3`, duration 0.1s up + 0.2s down.

### 2. Counting Score Animation (WavePrototype)

Instead of instantly showing the new score, count up incrementally:

```gdscript
var steps = max(1, points_to_add / count_increment)
var total_time = clamp(steps * count_speed, min_count_time, max_count_time)

if counting_tween:
    counting_tween.kill()
counting_tween = create_tween()
counting_tween.tween_method(
    update_score_display, displayed_score, start_score + points_to_add, total_time
)
```

**Parameters**: `count_increment = 10`, `count_speed = 0.02`, `min_count_time = 0.5s`, `max_count_time = 2.0s`.

### 3. Combo Pulse (WavePrototype)

The combo counter pulses and changes color at milestones:

```gdscript
var combo_tween: Tween

func animate_combo_update() -> void:
    if combo_tween:
        combo_tween.kill()
    combo_counter_label.pivot_offset = combo_counter_label.size / 2.0
    combo_tween = create_tween()
    combo_tween.tween_property(
        combo_counter_label, "scale", original_scale * combo_pulse_scale, 0.08
    )
    combo_tween.tween_property(combo_counter_label, "scale", original_scale, 0.12)

    # Color progression
    var combo_color = Color.WHITE
    if combo_tracker_score >= 10: combo_color = Color.PURPLE
    elif combo_tracker_score >= 7: combo_color = Color.GOLD
    elif combo_tracker_score >= 5: combo_color = Color.ORANGE
    elif combo_tracker_score >= 3: combo_color = Color.YELLOW

    # A tween of its own, so it runs together with the pulse
    create_tween().tween_property(combo_counter_label, "modulate", combo_color, 0.1)
```

### 4. Confetti Text (WavePrototype)

At high combos, a random celebratory word pops in with rainbow cycling:

```gdscript
var confetti_messages = ["NICE!", "COMBO!", "AWESOME!", "AMAZING!", "INCREDIBLE!"]
var confetti_tweens: Array[Tween] = []

func animate_confetti() -> void:
    for old in confetti_tweens:
        old.kill()
    var label := combo_confetti_label
    label.text = confetti_messages.pick_random()
    label.pivot_offset = label.size / 2.0
    label.scale = Vector2.ZERO
    label.rotation = 0.0

    # One tween per property: the steps inside each run in order, the three run together
    var pop := create_tween()
    pop.tween_property(label, "scale", Vector2.ONE * 1.5, 0.2)
    pop.tween_property(label, "scale", Vector2.ONE * 1.2, 0.1)

    var rainbow := create_tween()
    for color in [Color.RED, Color.ORANGE, Color.YELLOW, Color.GREEN, Color.BLUE]:
        rainbow.tween_property(label, "modulate", color, 0.2)
    rainbow.tween_property(label, "modulate", Color.WHITE, 0.2)

    var spin := create_tween()
    spin.tween_property(label, "rotation", TAU, 0.8)
    confetti_tweens = [pop, rainbow, spin]
```

### 5. Screen Shake (WavePrototype)

Use the shared shake of the `screen-shake` recipe. Do not write one per effect: each would take the shaken camera for its centre, and quick hits would leave the view off centre.

```gdscript
func screen_shake(intensity: float = 5.0, duration: float = 0.2) -> void:
    ScreenShake.play(get_viewport().get_camera_2d(), intensity, duration)
```

**Usage**: `screen_shake(5.0, 0.2)` for medium impact, `screen_shake(14.0, 0.4)` for epic moments.

### 6. Color Flash by Score Tier (WavePrototype)

```gdscript
func final_score_effect(points_gained: int):
    var flash_color = Color.WHITE
    if points_gained >= 1000:
        flash_color = Color.PURPLE
        epic_score_effect()      # Screen shake + glow behind the score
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

### 7. Epic Moment

Never flash the whole screen: a large flash is a seizure risk. Shake, and light up only the thing that earned it:

```gdscript
func epic_score_effect() -> void:
    screen_shake(14.0, 0.4)
    VFX.flash_white(score_label)  # at most 3 times a second, see vfx-manager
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

Opacity alternation during i-frames:

```gdscript
func _update_invincibility_visuals() -> void:
    if _has_invincibility_frames:
        # _invincibility_time_left is in seconds
        _visuals.modulate.a = 1.0 \
            if int(_invincibility_time_left * _INVINCIBILITY_FLASH_SPEED) % 2 == 0 \
            else 0.5
    else:
        _visuals.modulate.a = 1.0
```

**Parameters**: `_INVINCIBILITY_FLASH_SPEED = 6.0`, the changes per second: 3 blinks. Faster is over the safe limit of 3 flashes a second. With reduced motion on, hold 0.6 instead of blinking.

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
| Score point | 1.3x | 0.3s | None | None |
| Combo (3x) | 1.4x | 0.2s | None | Yellow |
| Combo (7x) | 1.4x | 0.2s | None | Gold |
| Big score (500+) | 1.3x | 0.3s | 5.0, 0.2s | Gold |
| Epic score (1000+) | 1.3x | 0.3s | 14.0, 0.4s | Purple |
| Damage taken | N/A | N/A | 10.0, 0.3s | Brighten the player once |

---

## Integration Notes

- **`create_tween()` vs `get_tree().create_tween()`**: Use `create_tween()` on the node for tweens tied to that node's lifetime. Use `get_tree().create_tween()` for global tweens.
- **Mouse filter on overlays**: Always set `mouse_filter = MOUSE_FILTER_IGNORE` on flash overlays to prevent blocking input.
- **Performance**: Tweens are lightweight. Hundreds of concurrent tweens are fine. However, avoid creating tweens in `_process()`.
- **Node cleanup**: `queue_free()` dynamically created overlay nodes after their animation completes.

## Common Pitfalls

1. **Tween conflicts**: If two tweens target the same property, they fight. Always kill the old tween before creating a new one.
2. **Scale not resetting**: If a tween is interrupted, the scale/position may be stuck at an intermediate value. Reset in the new tween's first step.
3. **Shake not returning to origin**: Reading `camera.offset` at the start of a shake is not enough: during another shake it is not the centre. Use one shared shake (`screen-shake` recipe).
4. **Too much juice**: Every effect individually is fine, but all firing simultaneously is visual noise. Prioritize and suppress during hectic moments.
5. **Parallel vs sequential confusion**: `set_parallel(true)` makes ALL subsequent tween calls parallel. If you need some parallel and some sequential, use separate tween instances.
