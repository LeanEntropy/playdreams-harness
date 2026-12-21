# Idle RPG - Technical Design (Metagame Systems)

> **Related:** See [mid-core__rpg__idle-rpg.md](mid-core__rpg__idle-rpg.md) for hero data, auto-battle combat, and faction systems.

## Overview

Metagame systems for Idle RPG games in Godot 4.6 / 4.7. Covers idle rewards, gacha/summoning mechanics, and stage progression.

---

## Core Systems

### 1. Idle Manager

```gdscript
extends Node

signal rewards_accumulated(rewards: Dictionary)
signal rewards_collected(rewards: Dictionary)

const MAX_IDLE_HOURS = 12.0
const GOLD_PER_MINUTE = 100.0
const XP_PER_MINUTE = 50.0
const HERO_XP_PER_MINUTE = 25.0

var last_collect_time: float = 0.0
var current_stage: int = 1
var idle_multiplier: float = 1.0

func _ready() -> void:
    last_collect_time = Time.get_unix_time_from_system()

func get_idle_duration() -> float:
    var current = Time.get_unix_time_from_system()
    var duration = (current - last_collect_time) / 60.0  # Minutes
    return min(duration, MAX_IDLE_HOURS * 60.0)

func calculate_idle_rewards() -> Dictionary:
    var minutes = get_idle_duration()
    var stage_mult = 1.0 + current_stage * 0.1

    return {
        "gold": int(GOLD_PER_MINUTE * minutes * stage_mult * idle_multiplier),
        "xp": int(XP_PER_MINUTE * minutes * stage_mult * idle_multiplier),
        "hero_xp": int(HERO_XP_PER_MINUTE * minutes * stage_mult * idle_multiplier)
    }

func collect_rewards() -> Dictionary:
    var rewards = calculate_idle_rewards()

    # Apply rewards
    CurrencyManager.add_gold(rewards.gold)
    PlayerManager.add_xp(rewards.xp)

    # Distribute hero XP
    var team = TeamManager.get_active_team()
    var hero_xp_each = rewards.hero_xp / team.size()
    for hero in team:
        hero.add_xp(hero_xp_each)

    last_collect_time = Time.get_unix_time_from_system()
    rewards_collected.emit(rewards)

    return rewards

func quick_collect(hours: float) -> Dictionary:
    var rewards = {
        "gold": int(GOLD_PER_MINUTE * hours * 60 * (1.0 + current_stage * 0.1) * idle_multiplier),
        "xp": int(XP_PER_MINUTE * hours * 60 * (1.0 + current_stage * 0.1) * idle_multiplier),
        "hero_xp": int(HERO_XP_PER_MINUTE * hours * 60 * (1.0 + current_stage * 0.1) * idle_multiplier)
    }

    CurrencyManager.add_gold(rewards.gold)
    PlayerManager.add_xp(rewards.xp)

    return rewards

func set_stage(stage: int) -> void:
    current_stage = stage

func set_idle_multiplier(mult: float) -> void:
    idle_multiplier = mult

func get_time_string() -> String:
    var minutes = get_idle_duration()
    var hours = int(minutes / 60)
    var mins = int(minutes) % 60
    return "%dh %dm" % [hours, mins]
```

### 2. Gacha Manager

```gdscript
extends Node

signal summon_complete(heroes: Array[HeroData])

var summon_pools: Dictionary = {}  # pool_id -> SummonPool

const SOFT_PITY_START = 50
const HARD_PITY = 100
const PITY_BONUS_PER_PULL = 0.02

var pity_counter: int = 0

func _ready() -> void:
    _load_summon_pools()

func _load_summon_pools() -> void:
    # Load pool configurations
    pass

func perform_summon(pool_id: String, count: int = 1) -> Array[HeroData]:
    var pool = summon_pools.get(pool_id)
    if not pool:
        return []

    var results: Array[HeroData] = []

    for i in range(count):
        var hero = _roll_summon(pool)
        results.append(hero)

        # Add to collection
        var instance = HeroManager.add_hero(hero.id)

    summon_complete.emit(results)
    return results

func _roll_summon(pool: SummonPool) -> HeroData:
    pity_counter += 1

    # Calculate rates with pity
    var legendary_rate = pool.legendary_rate
    if pity_counter >= SOFT_PITY_START:
        legendary_rate += (pity_counter - SOFT_PITY_START) * PITY_BONUS_PER_PULL

    if pity_counter >= HARD_PITY:
        legendary_rate = 1.0  # Guaranteed

    var roll = randf()

    var rarity: HeroData.Rarity
    if roll < legendary_rate:
        rarity = HeroData.Rarity.LEGENDARY
        pity_counter = 0  # Reset pity
    elif roll < legendary_rate + pool.epic_rate:
        rarity = HeroData.Rarity.EPIC
    elif roll < legendary_rate + pool.epic_rate + pool.rare_rate:
        rarity = HeroData.Rarity.RARE
    else:
        rarity = HeroData.Rarity.COMMON

    return _get_random_hero_of_rarity(pool, rarity)

func _get_random_hero_of_rarity(pool: SummonPool, rarity: HeroData.Rarity) -> HeroData:
    var candidates = pool.heroes.filter(func(h): return h.rarity == rarity)

    if candidates.is_empty():
        # Fallback to lower rarity
        candidates = pool.heroes

    return candidates[randi() % candidates.size()]

func get_pity_info() -> Dictionary:
    return {
        "current": pity_counter,
        "soft_pity": SOFT_PITY_START,
        "hard_pity": HARD_PITY,
        "current_bonus": max(0, (pity_counter - SOFT_PITY_START) * PITY_BONUS_PER_PULL)
    }

func can_afford_summon(pool_id: String, count: int) -> bool:
    var pool = summon_pools.get(pool_id)
    if not pool:
        return false

    return CurrencyManager.has_currency(pool.currency_type, pool.cost * count)
```

### 3. Stage Progression

```gdscript
extends Node
class_name StageProgression

signal stage_completed(stage: int, rewards: Dictionary)
signal stage_failed(stage: int)
signal chapter_completed(chapter: int)

var current_stage: int = 1
var max_cleared_stage: int = 0

func attempt_stage(stage: int) -> void:
    var stage_data = StageDatabase.get_stage(stage)
    var player_team = TeamManager.get_active_team()

    var battle = AutoBattle.new()
    add_child(battle)

    battle.battle_ended.connect(_on_battle_ended.bind(stage))
    battle.start_battle(player_team, stage_data.enemies)

func _on_battle_ended(victory: bool, stage: int) -> void:
    if victory:
        _complete_stage(stage)
    else:
        stage_failed.emit(stage)

func _complete_stage(stage: int) -> void:
    var stage_data = StageDatabase.get_stage(stage)

    var rewards = {
        "gold": stage_data.gold_reward,
        "xp": stage_data.xp_reward,
        "items": _roll_drops(stage_data.loot_table)
    }

    # Apply rewards
    CurrencyManager.add_gold(rewards.gold)
    PlayerManager.add_xp(rewards.xp)

    if stage > max_cleared_stage:
        max_cleared_stage = stage
        IdleManager.set_stage(stage)

    # Check chapter completion
    if stage % 60 == 0:
        chapter_completed.emit(stage / 60)

    stage_completed.emit(stage, rewards)

func _roll_drops(loot_table: Array) -> Array:
    var drops = []
    for entry in loot_table:
        if randf() < entry.chance:
            drops.append(entry.item_id)
    return drops

func can_challenge_stage(stage: int) -> bool:
    return stage <= max_cleared_stage + 1

func get_recommended_power(stage: int) -> int:
    return int(1000 * pow(1.1, stage))
```

---

## Scene Structure

```
IdleRPG
├── Managers
│   ├── IdleManager
│   ├── GachaManager
│   ├── HeroManager
│   └── StageProgression
└── UI (CanvasLayer)
    ├── MainScreen
    │   ├── TopBar (currencies)
    │   ├── BattleView
    │   ├── IdleRewards
    │   └── BottomNav
    ├── HeroScreen
    ├── SummonScreen
    ├── StageSelect
    └── SettingsPanel
```

---

## Data Formats

### Stage Definition

```json
{
    "stage": 15,
    "chapter": 1,
    "enemies": [
        { "hero_id": "goblin", "count": 3 },
        { "hero_id": "orc", "count": 1 }
    ],
    "gold_reward": 500,
    "xp_reward": 200,
    "loot_table": [
        { "item_id": "common_gear", "chance": 0.5 }
    ]
}
```

---

## Signal Flow Diagram

```
IdleManager
├── rewards_accumulated
└── rewards_collected

GachaManager
└── summon_complete

StageProgression
├── stage_completed
├── stage_failed
└── chapter_completed
```

---

## Testing Checklist

### Idle System
- [ ] Idle rewards calculate correctly
- [ ] Offline time tracks accurately
- [ ] Max idle hours cap enforced
- [ ] Quick collect works correctly

### Gacha System
- [ ] Gacha rates match config
- [ ] Pity system works correctly
- [ ] Summon pool filtering works

### Stage Progression
- [ ] Stage progression unlocks
- [ ] Rewards distribute correctly
- [ ] Chapter completion triggers
- [ ] Recommended power scales

### Persistence
- [ ] Save/load preserves all state
- [ ] Pity counter persists between sessions

---

## Common Pitfalls

1. **Pity Persistence**: Save pity counter between sessions
2. **Idle Time Drift**: Use system time, not game delta, for idle calculations
3. **Quick Collect Abuse**: Validate quick collect against actual idle duration

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides implementation patterns for idle RPG metagame systems in Godot 4.6 / 4.7.*
