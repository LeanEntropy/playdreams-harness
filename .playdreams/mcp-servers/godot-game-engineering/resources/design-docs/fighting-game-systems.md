# Fighting Game Systems

## Overview

Fighting games demand precise frame-level mechanics, balanced character design, and responsive input systems. This document analyzes the combat architecture from holoVersus, a 2D platform fighter built in Godot 4.3 with fixed-point math, rollback-ready design, and detailed move databases covering frame data, knockback, hitstun, and gauge management.

## When to Use

- 2D or platform fighting games (Street Fighter, Smash Bros style)
- Games requiring frame-precise hitbox/hurtbox timing
- Combat systems with combo chains, cancels, and meter management
- Competitive multiplayer games needing deterministic physics

---

## Architecture: Fixed-Point Math

holoVersus uses integer-based fixed-point math (`FMath.S` scalar) instead of floating-point to ensure deterministic simulation across clients:

```gdscript
# FMath.S is the fixed-point scalar (typically 1000)
const GRAVITY = 70 * FMath.S           # 70000 fixed-point units per frame
const LAUNCH_THRESHOLD = 450 * FMath.S  # Knockback threshold for launches
const BLOCK_ATKER_PUSHBACK = 450 * FMath.S
```

All physics calculations use integer arithmetic, preventing desync in netplay.

---

## Architecture: Move Database

Each character and entity stores moves in a MOVE_DATABASE dictionary with comprehensive frame data:

```gdscript
const MOVE_DATABASE = {
    "Kill": {
        Em.move.ATK_TYPE: Em.atk_type.ENTITY,
        Em.move.HITCOUNT: 1,
        Em.move.DMG: 0,
        Em.move.KB: 1000 * FMath.S,
        Em.move.KB_TYPE: Em.knockback_type.RADIAL,
        Em.move.KB_ANGLE: 0,
        Em.move.ATK_LVL: 5,
        Em.move.FIXED_ATKER_HITSTOP: 0,
        Em.move.FIXED_HITSTOP: 15,
        Em.move.FIXED_HITSTUN: 32,
        Em.move.PROJ_LVL: 2,
        Em.move.HITSPARK_TYPE: Em.hitspark_type.HIT,
        Em.move.HITSPARK_PALETTE: "yellow",
        Em.move.ATK_ATTR: [
            Em.atk_attr.UNBLOCKABLE,
            Em.atk_attr.SCREEN_SHAKE,
            Em.atk_attr.DESTROY_ENTITIES
        ],
        Em.move.HIT_SOUND: {"ref": "blast2", "aux_data": {"vol": -9}},
    }
}
```

### Move Data Query

```gdscript
func query_move_data(move_name: String) -> Dictionary:
    if not move_name in MOVE_DATABASE:
        print("Error: Cannot retrieve move_data for " + move_name)
        return {}
    var move_data = MOVE_DATABASE[move_name].duplicate(true)
    # Character-specific modifications
    match move_name:
        _:
            pass
    return move_data
```

---

## Architecture: Attack Level System

Attack levels determine hitstun, knockback, and resource drain. holoVersus defines 8 attack levels (0-7):

### Flinch Hitstun by Attack Level

```gdscript
const ATK_LEVEL_TO_F_HITSTUN = [15, 20, 25, 30, 35, 40, 45, 50]
```

### Launch Hitstun by Attack Level

```gdscript
const ATK_LEVEL_TO_L_HITSTUN = [25, 30, 35, 40, 45, 50, 55, 60]
```

### RES Gauge Drain by Attack Level

```gdscript
const ATK_LEVEL_TO_RES_DRAIN = [0, 600, 1600, 2800, 4000, 5000, 5600, 5600]
```

| ATK Level | Flinch Frames | Launch Frames | RES Drain |
|-----------|--------------|---------------|-----------|
| 0 | 15 | 25 | 0 |
| 1 | 20 | 30 | 600 |
| 2 | 25 | 35 | 1600 |
| 3 | 30 | 40 | 2800 |
| 4 | 35 | 45 | 4000 |
| 5 | 40 | 50 | 5000 |
| 6 | 45 | 55 | 5600 |
| 7 | 50 | 60 | 5600 |

---

## Architecture: Gauge Systems

holoVersus implements three resource gauges that drive strategic decisions:

### EX Gauge (Special Meter)

```gdscript
const MAX_EX_GAUGE = 30000
const EX_LEVEL = 10000        # Cost threshold per EX level
const EX_MOVE_COST = 10000    # Standard EX move cost
const SDC_EX_COST = 5000      # Special Dash Cancel cost
const BURSTCOUNTER_EX_COST = 10000  # Burst Counter cost
const BASE_EX_SEAL_TIME = 30  # Frames EX gain is sealed after use
```

### RES Gauge (Defense Meter)

```gdscript
const RES_GAUGE_FLOOR = -10000
const RES_GAUGE_CEIL = 10000
const RES_GAUGE_SWELL_RATE = 100   # RES gain per frame during hitstun
const RES_GAUGE_DEGEN_AMOUNT = 150 # RES lost per frame when > 100%
```

RES affects combat modifiers at maximum:

| At Max RES (200%) | Modifier |
|-------------------|----------|
| Damage reduction | 20% |
| Hitstun reduction | 70% |
| Knockback increase | 400% |

### ULT Gauge

```gdscript
const MAX_ULT_GAUGE = 1000000  # Ultimate meter cap
```

---

## Architecture: Hit Properties

### Blocking

```gdscript
const BLOCK_HITSTOP = 5
const BLOCK_ATKER_PUSHBACK = 450 * FMath.S
const BLOCK_KNOCKBACK_MOD = 200  # 200% KB on block

const PARRY_HITSTOP = 7
const PARRY_ATKER_PUSHBACK = 600 * FMath.S
const PARRY_KNOCKBACK_MOD = 0    # No KB on parry
```

### Hit Modifiers

| Hit Type | Damage Mod | Hitstop Mod | Notes |
|----------|-----------|-------------|-------|
| Normal | 100% | Normal | Standard hit |
| Sweetspot | 150% | 130% | Precision bonus |
| Punish | 150% | 130% | Counter-hit |
| Stun | 150% | Special | Causes 60-frame stun |
| Repeat | 30% | Normal | Combo repetition penalty |
| Partial Repeat | 80% | Normal | Partial staleness |
| Lethal | 150% KB | 25 frames | At Damage Value Limit |

### Launch Mechanics

```gdscript
const LAUNCH_THRESHOLD = 450 * FMath.S   # KB strength for launch
const LAUNCH_BOOST = 250 * FMath.S       # Extra KB on launch
const LAUNCH_ROT_SPEED = 5 * PI          # Sprite rotation speed
const TECHLAND_THRESHOLD = 300 * FMath.S  # Max velocity to tech land
const KILL_VEL_THRESHOLD = 900 * FMath.S  # Velocity for KO
```

---

## Architecture: Movement System

### Gravity and Aerial Control

```gdscript
const GRAVITY = 70 * FMath.S
const PEAK_DAMPER_MOD = 60           # Reduced gravity at jump peak
const PEAK_DAMPER_LIMIT = 400 * FMath.S
const VAR_JUMP_GRAV_MOD = 20        # Variable jump gravity multiplier
const AERIAL_STRAFE_MOD = 50        # Air strafe reduction during aerials
const MAX_WALL_JUMP = 2             # Wall jump limit
```

### Hitstun Physics

```gdscript
const HITSTUN_GRAV_MOD = 65    # Gravity multiplier during hitstun
const HITSTUN_FRICTION = 15    # Ground friction during hitstun
const HITSTUN_AIR_RES = 3      # Air resistance during hitstun
```

### Directional Influence (DI)

```gdscript
const DDI_SIDE_MAX = 30 * FMath.S       # Horizontal Drift DI at 200% RES
const MAX_DDI_SIDE_SPEED = 300 * FMath.S # Max horizontal DI speed
const GDI_UP_MAX = 80                    # Gravity decrease for upward DI
const GDI_DOWN_MAX = 130                 # Gravity increase for downward DI
const VDI_MAX = 30                       # Vector DI angle change
```

---

## Configuration: Character Balance Template

### Stat Categories

Each character needs these baseline stats:

| Stat | Light | Medium | Heavy |
|------|-------|--------|-------|
| Walk Speed | 450 | 380 | 320 |
| Dash Speed | 700 | 600 | 500 |
| Jump Height | 400 | 350 | 300 |
| Weight | 80 | 100 | 120 |
| Air Actions | 2 | 1 | 1 |

### Input Buffer System

```gdscript
const TAP_MEMORY_DURATION = 20  # Frames input is remembered
const AERIAL_STARTUP_LAND_CANCEL_TIME = 3  # Frames for land cancel
const BurstLockTimer_TIME = 3   # Frames burst locked after hit
const AC_BurstLockTimer_TIME = 15  # Burst lock after autochain
```

---

## Integration Notes

- **Deterministic simulation**: All physics use fixed-point integers, no floats. This is critical for rollback netcode.
- **Move data as dictionaries**: Storing move data as Dictionary constants allows easy modding and data-driven character design.
- **Signal-based animation**: SpritePlayer drives animations with `anim_finished` and `anim_started` signals that trigger state changes.
- **Combo repetition penalty**: The `REPEAT_DMG_MOD` (30%) prevents infinite combo loops by reducing damage on repeated moves.
- **Assist system**: Characters can call assists with `ASSIST_PASSIVE_REGEN` (1 frame CD reduction per 5 frames) and `ASSIST_RESCUE_COST` (5000 EX).

## Common Pitfalls

1. **Floating-point desync**: Even tiny float differences accumulate across frames. Use integer math for all gameplay calculations.
2. **Infinite combos**: Without hitstun decay and repeat penalties, players find inescapable loops. Always implement combo scaling.
3. **Defense too weak**: If blocking costs too much meter, aggressive play dominates. Balance block RES cost with `INIT_BLOCK_MUL` (80%).
4. **Launch thresholds too generous**: If everything launches, combos become trivial. Reserve launches for high-ATK-level moves.
5. **Input buffer too short**: Fighting game inputs are precise. A 20-frame buffer prevents dropped inputs without enabling unintended actions.

## Recipe Cross-References

- See recipe `hitbox-hurtbox-combat` for collision detection patterns
- See recipe `state-machine-character-controller` for character state management
- See recipe `input-buffer-system` for input handling architecture
