# Arcade Difficulty Scaling

## Overview

Arcade difficulty scaling creates an ever-increasing challenge that pushes the player toward an inevitable game over. The best systems combine multiple independent difficulty axes that ramp at different rates, creating emergent complexity. This document analyzes mathematical models from WobbleWings (multi-axis score-threshold scaling) and JumpAndRunAndAgain (per-loop linear scaling).

## When to Use

- Endless/infinite games with no fixed end state
- Score-attack games where difficulty drives engagement
- Any game needing dynamic challenge adjustment

---

## Architecture: Multi-Axis Score-Threshold Model (WobbleWings)

WobbleWings scales difficulty across five independent axes, each with its own threshold, rate, and ceiling. All axes key off the player's obstacle dodge count (score).

```
Score Increases
  -> Separation decreases (gap between obstacles narrows)
  -> Spawn rate increases (obstacles appear faster)
  -> Oscillation chance increases (obstacles move)
  -> Oscillation speed increases (obstacles move faster)
  -> Closing chance increases (obstacles squeeze shut)
```

### Parameter Table

| Axis | Min | Max | Rate Per Point | Threshold |
|------|-----|-----|----------------|-----------|
| Pipe Separation | 370px | 382px | -2px per dodge | 3 dodges |
| Spawn Rate | 0.5s | 1.5s | -0.02s per dodge | 0 (immediate) |
| Oscillation Chance | 0% | 100% | +5% per point | 3 dodges |
| Oscillation Speed | 0.5 | 2.0 | +0.1 per point | 3 dodges |
| Closing Chance | 0% | 60% | +4% per point | 3 dodges |
| Closing Speed | 0.3 | 1.5 | +0.08 per point | 3 dodges |

### Threshold Gate Pattern

All difficulty axes remain at their minimum until the score exceeds `increaseDifficultyThreshold` (default: 3). This gives new players a brief grace period.

```gdscript
func _CalculateOscillationChance() -> float:
    if obstacleDodgeCount < increaseDifficultyThreshold:
        return 0.0
    var score_based_chance = (obstacleDodgeCount - increaseDifficultyThreshold) \
        * oscillationChanceIncrease
    return minf(maxOscillationChance, score_based_chance)
```

### Formulas

**Linear with ceiling:**
```
value = min(max_value, base_value + (score - threshold) * rate_per_point)
```

**Separation (inverse scaling):**
```gdscript
var separation_mod = 0 if score < threshold else score * 2
currentSeparation = maxf(minPipeSeparation, maxPipeSeparation - separation_mod)
```

**Spawn rate (inverse scaling):**
```gdscript
obstacle_timer.wait_time = maxf(minSpawnRate, maxSpawnRate - (score * 0.02))
```

### Difficulty Timeline Example

| Score | Separation | Spawn Rate | Oscillation % | Closing % |
|-------|-----------|------------|--------------|-----------|
| 0 | 382 | 1.50s | 0% | 0% |
| 3 | 376 | 1.44s | 0% | 0% |
| 10 | 362 | 1.30s | 35% | 28% |
| 20 | 342 | 1.10s | 85% | 60% (cap) |
| 30 | 322 | 0.90s | 100% (cap) | 60% (cap) |
| 50 | 370 (floor) | 0.50s (cap) | 100% | 60% |

---

## Architecture: Per-Loop Linear Scaling (JumpAndRunAndAgain)

In a loop-based platformer, difficulty scales each time the player completes a loop of the level. This creates discrete difficulty steps rather than continuous curves.

### Scaling Approach

- Enemy spawn positions remain fixed in the level layout
- Each loop adds more enemies or makes existing ones faster
- The level physically loops via the LoopComponent pattern

### Configuration

```gdscript
# Game.gd manages loop count
var loop_count: int = 0

func _on_loop_completed():
    loop_count += 1
    # Scale parameters per loop
    enemy_speed_modifier = 1.0 + (loop_count * 0.1)
    spawn_density_modifier = 1.0 + (loop_count * 0.15)
```

---

## Variations

### Probabilistic Behavior Unlock

Rather than always ramping, behaviors are unlocked probabilistically. Each score point increases the *chance* of a behavior appearing, not its guaranteed presence.

```
Score 5:  25% chance of oscillation  -> some obstacles move
Score 10: 50% chance of oscillation  -> roughly half move
Score 15: 75% chance of oscillation  -> most move
Score 20: 100% cap                   -> all move
```

This creates natural variance between runs, enhancing replayability.

### Compound Difficulty

The most challenging obstacles combine multiple difficulty axes. An obstacle that oscillates AND closes is much harder than either alone. The probability of both being active increases multiplicatively:

```
P(oscillating AND closing) = P(oscillating) * P(closing)
At score 10: 0.35 * 0.28 = 0.098 (10% of obstacles)
At score 20: 0.85 * 0.60 = 0.51  (51% of obstacles)
```

---

## Configuration Guide

### Tuning Difficulty Feel

| Parameter | Effect When Increased |
|-----------|----------------------|
| `increaseDifficultyThreshold` | Longer grace period for beginners |
| `oscillationChanceIncrease` | Oscillation appears sooner |
| `maxOscillationChance` | Cap prevents 100% moving obstacles (if desired) |
| `minSpawnRate` | Floor for how fast obstacles can spawn |
| `minPipeSeparation` | Floor for minimum gap size |

### Balance Guidelines

- **Grace period (threshold)**: 2-5 points. Too long and experienced players are bored; too short and beginners rage-quit.
- **Ceiling values**: Always cap difficulty axes. Without caps, difficulty becomes impossible at high scores, making the endgame feel unfair rather than challenging.
- **Rate per point**: Keep rates low (0.02-0.1 per point). Players progress through hundreds of points; even small rates compound significantly.
- **Multiple slow axes > one fast axis**: Combining 5 axes that each ramp slowly creates emergent complexity. One axis ramping fast creates a single frustration point.

---

## Integration Notes

- Difficulty state should reset completely on game over (`_ResetDifficulty()`). Partial resets create inconsistent player expectations.
- Expose difficulty parameters as `@export` variables so designers can tune in the editor without code changes.
- Use `@export_group` to organize related parameters visually.
- Consider adding a "warm-up" animation or visual cue when new difficulty behaviors first appear, so players understand what changed.

## Common Pitfalls

1. **No ceiling on difficulty**: Without `minf()`/`maxf()` clamping, parameters blow past reasonable values at high scores.
2. **Linear scaling feels exponential**: Because each axis stacks with others, linear per-axis scaling creates compound difficulty that ramps faster than expected. Test at high scores.
3. **Spawn rate too aggressive**: If spawn rate reaches its minimum before other axes cap, the game becomes a reflex test rather than a skill test. Spawn rate should be one of the last axes to cap.
4. **Score threshold too high**: If the threshold is 20+ and the average player dies at 15, most players never experience the difficulty ramp.
5. **Not varying per-run**: Pure deterministic scaling makes every run identical. Probabilistic behavior unlocks (chance per point) add variance without randomizing difficulty.
