# Economy and Progression Design

## Overview

Economy and progression systems provide the long-term engagement loop that keeps players returning. They transform in-game performance into persistent rewards: currency, upgrades, unlockables, and cosmetics. This document analyzes implementations from WobbleWings (complete shop + upgrade + currency loop) and FlightOfHarmony (stat-modifier upgrade trees).

## When to Use

- Games with a metagame layer between runs (roguelites, arcade games)
- Games with shops, upgrades, or unlockable content
- Games needing long-term player retention beyond core gameplay

---

## Architecture: Multi-Level Upgrade System (WobbleWings)

WobbleWings implements a complete economy loop: earn gems during gameplay, spend them in a shop on upgrades and cosmetics, with upgrade levels persisted between sessions.

### System Flow

```
Gameplay -> Earn Gems -> Game Over -> Shop
  -> Purchase Upgrade -> Apply to Next Run -> Gameplay
```

### Upgrade Manager (GameUpgrades)

Central singleton that tracks all upgrade levels and applies their effects:

```gdscript
# Upgrade values derived from levels
var startingLives: int = 1
var maxLives: int = 5
var appearingGems: int = 2
var maxGems: int = 7

# Level tracking stored as Dictionary
var upgradeLevels: Dictionary = {}

func SetUpgradeLevel(upgrade_id: String, level: int) -> void:
    upgradeLevels[upgrade_id] = level
    upgrade_changed.emit(upgrade_id, level)
    ApplyUpgradeLevels()
    SaveUpgradeLevels()

func ApplyUpgradeLevels() -> void:
    startingLives = 1 + GetUpgradeLevel("lives")
    if startingLives > maxLives:
        startingLives = maxLives
    appearingGems = 2 + GetUpgradeLevel("gems")
    if appearingGems > maxGems:
        appearingGems = maxGems
    finalUpgrade = GetUpgradeLevel("final") > 0
```

### Persistence

```gdscript
func SaveUpgradeLevels() -> void:
    GM.saveLoad.SaveJSON(SaveKeys.UPGRADE_LEVELS, upgradeLevels)

func LoadUpgradeLevels() -> void:
    upgradeLevels = GM.saveLoad.LoadJSON(SaveKeys.UPGRADE_LEVELS, {})
```

### Shop Item Data

Items are defined as Resources with type, price, and level data:

```gdscript
# ShopItemData fields (inferred from usage)
var itemId: String
var type: Type  # enum: UPGRADE, COSMETIC, LEVEL
var price: int
var levelScn: PackedScene  # for LEVEL type items
```

### Multi-Level Upgrade Data

Each upgrade has an array of prices for each level:

```
Upgrade: Lives
  Level 0 -> 1 (base): Free
  Level 1 -> 2 lives: 50 gems
  Level 2 -> 3 lives: 150 gems
  Level 3 -> 4 lives: 300 gems
  Level 4 -> 5 lives: 500 gems (max)
```

---

## Architecture: Stat-Modifier Upgrade Trees (FlightOfHarmony)

FlightOfHarmony uses a base `ShopUpgrade` class with derived upgrades that modify player stats. Upgrades are organized into category "books" in the shop UI.

### Upgrade Hierarchy

```
ShopUpgrade (base Resource)
  +-- PonyUpgrade (stat modifiers: speed, lift, fuel)
  +-- EquipmentUpgrade (equipment unlocks)
```

### Design Pattern

Upgrades modify multipliers or additive bonuses rather than setting absolute values:

```
Base Speed: 100
Speed Upgrade Level 1: +10% -> 110
Speed Upgrade Level 2: +25% -> 125
Speed Upgrade Level 3: +50% -> 150
```

### Shop UI Categories

Upgrades are presented in category containers ("books"), each showing:
- Current upgrade level
- Price for next level
- Visual indicator of affordability
- Max level indicator

---

## Configuration: Pricing Curves

### Linear Pricing

```
price(level) = base_price + (level * increment)
Example: 50, 100, 150, 200, 250
```

Best for: Low-impact upgrades where each level feels similar.

### Exponential Pricing

```
price(level) = base_price * multiplier^level
Example: 50, 100, 200, 400, 800
```

Best for: High-impact upgrades where later levels are much more powerful.

### Polynomial Pricing

```
price(level) = base_price * level^exponent
Example (exp=2): 50, 200, 450, 800, 1250
```

Best for: Balanced curve between linear and exponential. Most common in practice.

### Recommended Starting Values

| Upgrade Type | Base Price | Curve | Max Level |
|-------------|-----------|-------|-----------|
| Extra Lives | 50 | Polynomial (x^1.5) | 4 |
| Gem Multiplier | 100 | Exponential (x2) | 5 |
| Cosmetic Skin | 200 | Flat | 1 |
| Level Unlock | 500 | Flat | 1 |

---

## Economy Balance Guidelines

### Income Rate

Track average gems earned per run at different skill levels:

| Skill Level | Avg Score | Avg Gems/Run |
|------------|-----------|-------------|
| Beginner | 5 | 10 |
| Intermediate | 20 | 40 |
| Expert | 50+ | 100+ |

### Time-to-Upgrade

Design the economy so meaningful upgrades are affordable within 3-5 runs for beginners, 1-2 runs for experts:

```
First upgrade (50 gems): ~3 beginner runs, ~1 expert run
Final upgrade (500 gems): ~50 beginner runs, ~5 expert runs
```

### Sink vs. Source Balance

| Source (Income) | Sink (Expense) |
|----------------|----------------|
| Gem pickups | Upgrade purchases |
| Score bonuses | Cosmetic purchases |
| Achievements | Level unlocks |

If sources exceed sinks, currency becomes meaningless. If sinks exceed sources, the grind feels punishing.

---

## Integration Notes

- **Signal-driven updates**: Emit signals when currency changes so UI elements update reactively without polling.
- **Validate purchases server-side**: If the game has any online component, never trust the client's currency balance.
- **Save after every transaction**: Losing purchased upgrades to a crash is unacceptable. Save immediately after `SetUpgradeLevel`.
- **Reset function**: Always implement `ResetUpgradeLevels()` for testing and for a "New Game" option.
- **Final upgrade gate**: WobbleWings uses a `finalUpgrade` flag that unlocks only after purchasing all other upgrades, creating a capstone goal.

## Common Pitfalls

1. **Currency hyperinflation**: If gem multiplier upgrades compound with gem spawn upgrades, income can skyrocket. Cap the maximum earn rate.
2. **Nothing to buy at endgame**: Once all upgrades are purchased, currency becomes useless. Plan cosmetic or prestige systems for endgame.
3. **Upgrade levels not capped**: Without `maxLives` / `maxGems` guards, upgrades can exceed intended limits.
4. **Flat pricing for scaling rewards**: Linear pricing with exponential rewards breaks the economy quickly.
5. **No affordability feedback**: The shop must visually indicate which items the player can and cannot afford. Grayed-out items with price comparison reduce frustration.
