# Music/Rhythm Metagame Design (Godot 4.6 / 4.7)

> **Related:** See [casual__lifestyle__music-rhythm.md](casual__lifestyle__music-rhythm.md) for core gameplay systems, architecture, and scene tree.

## Overview

Metagame systems for rhythm games: scoring, judgment feedback, combo tracking, accuracy grading, and ranking.

---

## Score Manager

```gdscript
extends Node

signal score_changed(score: int)
signal combo_changed(combo: int)
signal judgment_recorded(judgment: int)

var score: int = 0
var combo: int = 0
var max_combo: int = 0

var judgment_counts: Dictionary = {
    0: 0,  # Perfect
    1: 0,  # Great
    2: 0,  # Good
    3: 0,  # Bad
    -1: 0  # Miss
}

var score_values: Dictionary = {
    0: 1000,  # Perfect
    1: 800,   # Great
    2: 500,   # Good
    3: 200,   # Bad
    -1: 0     # Miss
}

func reset() -> void:
    score = 0
    combo = 0
    max_combo = 0
    judgment_counts = {0: 0, 1: 0, 2: 0, 3: 0, -1: 0}

func record_judgment(judgment: int) -> void:
    judgment_counts[judgment] += 1
    judgment_recorded.emit(judgment)

    if judgment >= 0 and judgment <= 2:  # Perfect, Great, or Good
        combo += 1
        max_combo = max(max_combo, combo)
        combo_changed.emit(combo)

        # Calculate score with combo bonus
        var combo_multiplier = 1.0 + (combo * 0.01)
        var points = int(score_values[judgment] * combo_multiplier)
        score += points
        score_changed.emit(score)
    else:
        # Miss or Bad - break combo
        combo = 0
        combo_changed.emit(combo)

        score += score_values[judgment]
        score_changed.emit(score)

func get_accuracy() -> float:
    var total = 0
    var weighted_sum = 0.0

    for judgment in judgment_counts:
        var count = judgment_counts[judgment]
        total += count

        match judgment:
            0: weighted_sum += count * 1.0    # Perfect
            1: weighted_sum += count * 0.8    # Great
            2: weighted_sum += count * 0.5    # Good
            3: weighted_sum += count * 0.2    # Bad
            -1: weighted_sum += count * 0.0   # Miss

    if total == 0:
        return 100.0

    return (weighted_sum / total) * 100.0

func get_grade() -> String:
    var accuracy = get_accuracy()

    if accuracy >= 98:
        return "S"
    elif accuracy >= 90:
        return "A"
    elif accuracy >= 80:
        return "B"
    elif accuracy >= 70:
        return "C"
    elif accuracy >= 60:
        return "D"
    else:
        return "F"
```

---

## Judgment Display

```gdscript
extends Node2D
class_name JudgmentDisplay

@export var judgment_textures: Dictionary = {}  # judgment -> Texture
@export var judgment_colors: Dictionary = {
    0: Color.GOLD,      # Perfect
    1: Color.GREEN,     # Great
    2: Color.CYAN,      # Good
    3: Color.ORANGE,    # Bad
    -1: Color.RED       # Miss
}

@onready var sprite: Sprite2D = $Sprite
@onready var combo_label: Label = $ComboLabel

func show_judgment(judgment: int) -> void:
    if judgment_textures.has(judgment):
        sprite.texture = judgment_textures[judgment]
    sprite.modulate = judgment_colors.get(judgment, Color.WHITE)

    # Animate
    sprite.scale = Vector2(1.5, 1.5)
    sprite.modulate.a = 1.0

    var tween = create_tween()
    tween.tween_property(sprite, "scale", Vector2.ONE, 0.1)
    tween.tween_property(sprite, "modulate:a", 0.0, 0.3)

func update_combo(combo: int) -> void:
    if combo > 0:
        combo_label.text = str(combo) + " COMBO"
        combo_label.visible = true

        # Pulse animation
        combo_label.scale = Vector2(1.2, 1.2)
        var tween = create_tween()
        tween.tween_property(combo_label, "scale", Vector2.ONE, 0.1)
    else:
        combo_label.visible = false
```

---

## Testing Checklist

- [ ] Combo system tracks properly
- [ ] Score calculation is accurate with combo multipliers
- [ ] Grade calculation matches accuracy thresholds
- [ ] Judgment display animates correctly
- [ ] Combo label pulses and hides on break
- [ ] Accuracy weights are correct per judgment tier
- [ ] Max combo is tracked across entire song
- [ ] Reset clears all state for new song

---

*This metagame document covers scoring, judgment feedback, and ranking systems for rhythm games in Godot 4.6 / 4.7.*
