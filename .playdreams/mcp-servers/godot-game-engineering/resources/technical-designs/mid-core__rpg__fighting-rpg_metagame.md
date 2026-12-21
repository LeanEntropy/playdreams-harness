# Fighting RPG Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__rpg__fighting-rpg.md](mid-core__rpg__fighting-rpg.md) for core gameplay systems (fighter stats, controller, combo, special meter, tag team, damage calculation, AI).

## Overview

Metagame systems for Fighting RPGs: matchmaking, ELO rating, arena tiers, rewards, and battle UI.

---

## Systems

### 1. Matchmaking System

```gdscript
extends Node
class_name MatchmakingSystem

signal match_found(player_data: Dictionary, opponent_data: Dictionary)
signal match_failed(reason: String)
signal searching(estimated_time: float)

enum MatchType { QUICK_MATCH, RANKED, ALLIANCE_WAR, TOURNAMENT }
enum MatchStatus { IDLE, SEARCHING, FOUND, FAILED }

const SEARCH_TIMEOUT: float = 60.0
const POWER_RANGE_INITIAL: int = 5000
const POWER_RANGE_EXPANSION: int = 2500
const POWER_RANGE_MAX: int = 25000

var current_status: MatchStatus = MatchStatus.IDLE
var search_timer: float = 0.0
var current_power_range: int = POWER_RANGE_INITIAL

# Player data for matchmaking
var player_team: Array[FighterStats] = []
var player_rating: int = 1000  # ELO-style rating
var player_power: int = 0

# Mock opponent pool (in real game, this would be server-side)
var opponent_pool: Array[Dictionary] = []

func _process(delta: float) -> void:
    if current_status == MatchStatus.SEARCHING:
        search_timer += delta

        # Expand power range over time
        var expansions = int(search_timer / 10.0)
        current_power_range = min(POWER_RANGE_INITIAL + expansions * POWER_RANGE_EXPANSION, POWER_RANGE_MAX)

        # Try to find match
        _attempt_match()

        # Timeout check
        if search_timer >= SEARCH_TIMEOUT:
            _fail_match("Search timeout - no opponents found")

func start_search(team: Array[FighterStats], match_type: MatchType) -> void:
    if current_status == MatchStatus.SEARCHING:
        return

    player_team = team
    player_power = _calculate_team_power(team)

    current_status = MatchStatus.SEARCHING
    search_timer = 0.0
    current_power_range = POWER_RANGE_INITIAL

    searching.emit(_estimate_wait_time())

func cancel_search() -> void:
    current_status = MatchStatus.IDLE
    search_timer = 0.0

func _attempt_match() -> void:
    # Find suitable opponent
    var candidate = _find_opponent()

    if candidate != null:
        current_status = MatchStatus.FOUND

        var player_data = {
            "team": player_team,
            "power": player_power,
            "rating": player_rating
        }

        match_found.emit(player_data, candidate)

func _find_opponent() -> Dictionary:
    # Sort by power difference
    var valid_opponents: Array[Dictionary] = []

    for opponent in opponent_pool:
        var power_diff = abs(opponent.power - player_power)
        if power_diff <= current_power_range:
            opponent.power_diff = power_diff
            valid_opponents.append(opponent)

    if valid_opponents.is_empty():
        return {}

    # Sort by closest power
    valid_opponents.sort_custom(func(a, b): return a.power_diff < b.power_diff)

    # Pick from top candidates with some randomness
    var pick_range = mini(3, valid_opponents.size())
    return valid_opponents[randi() % pick_range]

func _calculate_team_power(team: Array[FighterStats]) -> int:
    var total = 0
    for fighter in team:
        total += fighter.get_power_level()
    return total

func _estimate_wait_time() -> float:
    # Estimate based on player power (higher/lower power = longer wait)
    var avg_power = 10000  # Assumed average
    var deviation = abs(player_power - avg_power)

    return 5.0 + (deviation / 5000.0) * 10.0

func _fail_match(reason: String) -> void:
    current_status = MatchStatus.FAILED
    match_failed.emit(reason)

# Rating update after match
func update_rating(won: bool, opponent_rating: int) -> void:
    var K = 32  # K-factor for rating changes
    var expected = 1.0 / (1.0 + pow(10, (opponent_rating - player_rating) / 400.0))
    var actual = 1.0 if won else 0.0

    player_rating += int(K * (actual - expected))
    player_rating = maxi(0, player_rating)

# Win streak multiplier for rewards
func get_streak_multiplier(streak: int) -> float:
    if streak <= 2:
        return 1.0
    elif streak <= 5:
        return 1.5
    elif streak <= 10:
        return 2.0
    elif streak <= 15:
        return 2.5
    elif streak <= 20:
        return 3.0
    else:
        return 3.5

# Add mock opponents (for offline/testing)
func add_mock_opponent(team: Array[FighterStats], rating: int) -> void:
    opponent_pool.append({
        "team": team,
        "power": _calculate_team_power(team),
        "rating": rating,
        "name": "Opponent_%d" % opponent_pool.size()
    })
```

---

## Scene Structure (UI Layer)

```
UI (CanvasLayer)
├── BattleHUD
│   ├── Player1Health
│   │   ├── HealthBar
│   │   ├── PowerMeter
│   │   └── StatusEffects
│   ├── Player2Health
│   │   └── (same structure)
│   ├── Timer
│   ├── ComboCounter
│   └── TagIndicators
├── PauseMenu
└── ResultsScreen
```

---

## Data Formats

### Match Configuration

```json
{
    "match_type": "ARENA",
    "time_limit": 180,
    "rounds": 1,
    "team_size": 3,
    "tag_enabled": true,
    "assist_enabled": true,
    "arena": "stark_tower",
    "modifiers": [
        {
            "type": "power_boost",
            "class": "TECH",
            "value": 1.2
        }
    ],
    "rewards": {
        "win": {
            "gold": 1000,
            "arena_points": 150
        },
        "loss": {
            "gold": 200,
            "arena_points": 25
        }
    }
}
```

### Arena Tier Configuration

```json
{
    "tier": "veteran",
    "entry_requirements": {
        "account_age_days": 60,
        "roster_rating": 50000
    },
    "multipliers": {
        "base_streak": [1.0, 1.0, 1.0, 1.5, 1.5, 1.5, 2.0, 2.0, 2.0, 2.0, 2.5],
        "infinite_streak_mult": 3.0
    },
    "milestones": [
        {"points": 10000, "reward": {"gold": 1000}},
        {"points": 50000, "reward": {"crystals": 5}},
        {"points": 150000, "reward": {"fighter_shards": {"rarity": 4, "amount": 25}}},
        {"points": 500000, "reward": {"fighter": {"id": "featured_fighter", "rarity": 4}}}
    ],
    "rank_rewards": [
        {"rank_range": [1, 10], "reward": {"fighter": {"id": "featured_fighter", "rarity": 5}}},
        {"rank_range": [11, 50], "reward": {"fighter_shards": {"rarity": 5, "amount": 50}}},
        {"rank_range": [51, 200], "reward": {"crystals": 25}}
    ]
}
```

---

## Testing Checklist

- [ ] Matchmaking finds appropriate opponents
- [ ] ELO rating updates correctly on win/loss
- [ ] Power range expands over search time
- [ ] Search timeout triggers after 60 seconds
- [ ] Win streak multipliers apply correctly
- [ ] Arena tier milestones track progress
- [ ] Battle HUD displays health/power/combos
- [ ] Results screen shows match summary

---

*This document provides metagame implementation patterns for Fighting RPGs in Godot 4.6 / 4.7.*
