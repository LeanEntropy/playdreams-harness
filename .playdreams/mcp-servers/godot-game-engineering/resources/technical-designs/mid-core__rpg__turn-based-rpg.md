# Turn-Based RPG Technical Design (Godot 4.6 / 4.7)

## Overview

Technical specification for implementing turn-based RPGs in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
turn_based_rpg/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── BattleManager.gd
│   │   ├── PartyManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── Character.gd
│   │   ├── Stats.gd
│   │   ├── Skill.gd
│   │   └── Item.gd
│   ├── battle/
│   │   ├── BattleController.gd
│   │   ├── TurnManager.gd
│   │   ├── ActionQueue.gd
│   │   └── BattleAI.gd
│   ├── exploration/
│   │   ├── WorldMap.gd
│   │   ├── EncounterSystem.gd
│   │   └── Dungeon.gd
│   └── ui/
│       ├── BattleUI.gd
│       ├── MenuUI.gd
│       └── DialogueUI.gd
├── scenes/
│   ├── battles/
│   ├── exploration/
│   └── ui/
└── resources/
    ├── characters/
    ├── enemies/
    ├── skills/
    └── items/
```

---

## Core Systems

### 1. Character Data

```gdscript
extends Resource
class_name CharacterData

@export var id: String
@export var display_name: String
@export var portrait: Texture2D
@export var battle_sprite: SpriteFrames
@export var character_class: String

# Base Stats
@export var base_hp: int = 100
@export var base_mp: int = 50
@export var base_strength: int = 10
@export var base_magic: int = 10
@export var base_defense: int = 10
@export var base_resistance: int = 10
@export var base_speed: int = 10
@export var base_luck: int = 10

# Growth rates (per level)
@export var hp_growth: float = 0.15
@export var mp_growth: float = 0.1
@export var str_growth: float = 0.08
@export var mag_growth: float = 0.08
@export var def_growth: float = 0.06
@export var res_growth: float = 0.06
@export var spd_growth: float = 0.05
@export var luk_growth: float = 0.03

@export var learnable_skills: Array[LearnableSkill] = []
@export var equipment_types: Array[String] = ["weapon", "armor", "accessory"]

func get_stat_at_level(stat_name: String, level: int) -> int:
    var base = get("base_" + stat_name)
    var growth = get(stat_name.substr(0, 3) + "_growth")
    return int(base * (1 + growth * (level - 1)))
```

### 2. Battle Character

```gdscript
extends Node2D
class_name BattleCharacter

signal turn_started()
signal action_selected(action: BattleAction)
signal action_completed()
signal defeated()

@export var data: CharacterData

var level: int = 1
var current_hp: int
var current_mp: int

var max_hp: int
var max_mp: int
var strength: int
var magic: int
var defense: int
var resistance: int
var speed: int
var luck: int

var status_effects: Array[StatusEffect] = []
var is_defending: bool = false
var is_player_controlled: bool = true

@onready var sprite: AnimatedSprite2D = $AnimatedSprite2D
@onready var status_display: Control = $StatusDisplay

func _ready() -> void:
    calculate_stats()
    current_hp = max_hp
    current_mp = max_mp

func calculate_stats() -> void:
    max_hp = data.get_stat_at_level("hp", level)
    max_mp = data.get_stat_at_level("mp", level)
    strength = data.get_stat_at_level("strength", level)
    magic = data.get_stat_at_level("magic", level)
    defense = data.get_stat_at_level("defense", level)
    resistance = data.get_stat_at_level("resistance", level)
    speed = data.get_stat_at_level("speed", level)
    luck = data.get_stat_at_level("luck", level)

    # Apply equipment bonuses
    _apply_equipment_bonuses()

    # Apply status effects
    _apply_status_modifiers()

func take_damage(amount: int, damage_type: String = "physical") -> int:
    var def = defense if damage_type == "physical" else resistance
    var mitigated = max(1, amount - def / 2)

    if is_defending:
        mitigated = mitigated / 2

    current_hp -= mitigated
    current_hp = max(0, current_hp)

    sprite.play("hurt")

    if current_hp <= 0:
        _handle_defeat()

    return mitigated

func heal(amount: int) -> int:
    var actual = min(amount, max_hp - current_hp)
    current_hp += actual
    return actual

func use_mp(amount: int) -> bool:
    if current_mp < amount:
        return false
    current_mp -= amount
    return true

func restore_mp(amount: int) -> int:
    var actual = min(amount, max_mp - current_mp)
    current_mp += actual
    return actual

func apply_status(effect: StatusEffect) -> void:
    # Check for immunity
    for existing in status_effects:
        if existing.id == effect.id:
            existing.duration = max(existing.duration, effect.duration)
            return

    status_effects.append(effect)
    _update_status_display()

func remove_status(effect_id: String) -> void:
    status_effects = status_effects.filter(func(e): return e.id != effect_id)
    _update_status_display()

func process_status_effects() -> void:
    var to_remove: Array[StatusEffect] = []

    for effect in status_effects:
        effect.apply_tick(self)
        effect.duration -= 1
        if effect.duration <= 0:
            to_remove.append(effect)

    for effect in to_remove:
        remove_status(effect.id)

func _handle_defeat() -> void:
    sprite.play("defeat")
    defeated.emit()

func _apply_equipment_bonuses() -> void:
    # Get from PartyManager
    pass

func _apply_status_modifiers() -> void:
    for effect in status_effects:
        effect.apply_stat_modifier(self)

func _update_status_display() -> void:
    status_display.update_icons(status_effects)
```

### 3. Turn Manager

```gdscript
extends Node
class_name TurnManager

signal turn_order_changed(order: Array[BattleCharacter])
signal character_turn_started(character: BattleCharacter)
signal round_started(round_number: int)
signal round_ended(round_number: int)

enum TurnSystem { ROUND_BASED, SPEED_BASED, TIMELINE }

@export var turn_system: TurnSystem = TurnSystem.SPEED_BASED

var participants: Array[BattleCharacter] = []
var turn_order: Array[BattleCharacter] = []
var current_index: int = 0
var round_number: int = 0

func initialize(chars: Array[BattleCharacter]) -> void:
    participants = chars
    _calculate_turn_order()
    round_number = 0

func _calculate_turn_order() -> void:
    match turn_system:
        TurnSystem.ROUND_BASED:
            _calculate_round_based()
        TurnSystem.SPEED_BASED:
            _calculate_speed_based()
        TurnSystem.TIMELINE:
            _calculate_timeline()

    turn_order_changed.emit(turn_order)

func _calculate_round_based() -> void:
    # All players, then all enemies
    turn_order.clear()
    for char in participants:
        if char.is_player_controlled and char.current_hp > 0:
            turn_order.append(char)
    for char in participants:
        if not char.is_player_controlled and char.current_hp > 0:
            turn_order.append(char)

func _calculate_speed_based() -> void:
    turn_order = participants.filter(func(c): return c.current_hp > 0)
    turn_order.sort_custom(func(a, b): return a.speed > b.speed)

func _calculate_timeline() -> void:
    # Similar to speed-based but with action delay consideration
    _calculate_speed_based()

func start_round() -> void:
    round_number += 1
    current_index = 0
    _calculate_turn_order()
    round_started.emit(round_number)

func get_current_character() -> BattleCharacter:
    if current_index >= turn_order.size():
        return null
    return turn_order[current_index]

func advance_turn() -> BattleCharacter:
    current_index += 1

    if current_index >= turn_order.size():
        round_ended.emit(round_number)
        start_round()

    var current = get_current_character()
    if current:
        character_turn_started.emit(current)

    return current

func remove_participant(char: BattleCharacter) -> void:
    participants.erase(char)
    turn_order.erase(char)

    if current_index >= turn_order.size():
        current_index = 0

func get_turn_preview(count: int = 5) -> Array[BattleCharacter]:
    var preview: Array[BattleCharacter] = []
    var temp_order = turn_order.duplicate()

    for i in range(count):
        var idx = (current_index + i) % temp_order.size()
        if idx < temp_order.size():
            preview.append(temp_order[idx])

    return preview
```

### 4. Battle Controller

```gdscript
extends Node
class_name BattleController

signal battle_started(enemies: Array[BattleCharacter])
signal battle_ended(victory: bool)
signal action_executed(action: BattleAction)

enum BattleState { STARTING, PLAYER_TURN, ENEMY_TURN, ANIMATING, VICTORY, DEFEAT }

var state: BattleState = BattleState.STARTING
var party: Array[BattleCharacter] = []
var enemies: Array[BattleCharacter] = []
var turn_manager: TurnManager

var selected_action: BattleAction
var selected_targets: Array[BattleCharacter]

func _ready() -> void:
    turn_manager = TurnManager.new()
    add_child(turn_manager)
    turn_manager.character_turn_started.connect(_on_character_turn)

func start_battle(party_data: Array, enemy_data: Array) -> void:
    party = _spawn_party(party_data)
    enemies = _spawn_enemies(enemy_data)

    var all_chars: Array[BattleCharacter] = []
    all_chars.append_array(party)
    all_chars.append_array(enemies)

    turn_manager.initialize(all_chars)

    state = BattleState.STARTING
    battle_started.emit(enemies)

    await get_tree().create_timer(1.0).timeout
    turn_manager.start_round()

func _on_character_turn(character: BattleCharacter) -> void:
    # Process status effects at turn start
    character.process_status_effects()

    if character.current_hp <= 0:
        turn_manager.advance_turn()
        return

    if character.is_player_controlled:
        state = BattleState.PLAYER_TURN
        # Wait for player input via UI
    else:
        state = BattleState.ENEMY_TURN
        _execute_ai_turn(character)

func select_action(action: BattleAction) -> void:
    selected_action = action
    # Show target selection UI

func select_targets(targets: Array[BattleCharacter]) -> void:
    selected_targets = targets
    _execute_action()

func _execute_action() -> void:
    state = BattleState.ANIMATING

    var result = selected_action.execute(
        turn_manager.get_current_character(),
        selected_targets
    )

    action_executed.emit(selected_action)

    # Play animation
    await _play_action_animation(selected_action, selected_targets)

    # Apply results
    for target_result in result.target_results:
        var target = target_result.target
        if target_result.damage > 0:
            target.take_damage(target_result.damage, selected_action.damage_type)
        if target_result.healing > 0:
            target.heal(target_result.healing)
        for status in target_result.applied_statuses:
            target.apply_status(status)

    # Check battle end
    if _check_victory():
        _end_battle(true)
        return
    if _check_defeat():
        _end_battle(false)
        return

    # Next turn
    turn_manager.advance_turn()

func _execute_ai_turn(enemy: BattleCharacter) -> void:
    var ai = BattleAI.new()
    var action = ai.decide_action(enemy, party, enemies)
    var targets = ai.decide_targets(action, enemy, party)

    selected_action = action
    selected_targets = targets

    await get_tree().create_timer(0.5).timeout
    _execute_action()

func _play_action_animation(action: BattleAction, targets: Array) -> void:
    # Play attack/skill animation
    await get_tree().create_timer(1.0).timeout

func _check_victory() -> bool:
    for enemy in enemies:
        if enemy.current_hp > 0:
            return false
    return true

func _check_defeat() -> bool:
    for char in party:
        if char.current_hp > 0:
            return false
    return true

func _end_battle(victory: bool) -> void:
    if victory:
        state = BattleState.VICTORY
        var rewards = _calculate_rewards()
        # Show victory screen
    else:
        state = BattleState.DEFEAT
        # Show game over

    battle_ended.emit(victory)

func _calculate_rewards() -> Dictionary:
    var total_xp = 0
    var total_gold = 0
    var drops: Array = []

    for enemy in enemies:
        total_xp += enemy.data.xp_reward
        total_gold += enemy.data.gold_reward
        drops.append_array(_roll_drops(enemy.data.loot_table))

    return {
        "xp": total_xp,
        "gold": total_gold,
        "items": drops
    }

func _roll_drops(loot_table: Array) -> Array:
    var drops = []
    for entry in loot_table:
        if randf() < entry.drop_chance:
            drops.append(entry.item_id)
    return drops

func _spawn_party(data: Array) -> Array[BattleCharacter]:
    var chars: Array[BattleCharacter] = []
    # Spawn from PartyManager data
    return chars

func _spawn_enemies(data: Array) -> Array[BattleCharacter]:
    var chars: Array[BattleCharacter] = []
    # Spawn from enemy definitions
    return chars
```

### 5. Battle Action

```gdscript
extends Resource
class_name BattleAction

@export var id: String
@export var display_name: String
@export var description: String
@export var action_type: ActionType
@export var target_type: TargetType

@export var mp_cost: int = 0
@export var base_power: int = 0
@export var damage_type: String = "physical"  # physical, magical, true
@export var element: String = "none"

@export var hit_count: int = 1
@export var accuracy: float = 1.0
@export var critical_rate: float = 0.05
@export var status_effects: Array[StatusEffectChance] = []

@export var animation_name: String = "attack"

enum ActionType { ATTACK, SKILL, MAGIC, ITEM, DEFEND, FLEE }
enum TargetType { SINGLE_ENEMY, ALL_ENEMIES, SINGLE_ALLY, ALL_ALLIES, SELF }

func execute(user: BattleCharacter, targets: Array[BattleCharacter]) -> ActionResult:
    var result = ActionResult.new()

    for target in targets:
        var target_result = TargetResult.new()
        target_result.target = target

        for i in range(hit_count):
            # Check accuracy
            if randf() > accuracy:
                target_result.missed = true
                continue

            # Calculate damage
            if base_power > 0:
                var damage = _calculate_damage(user, target)
                target_result.damage += damage.amount
                target_result.was_critical = damage.critical

            # Apply status effects
            for status_chance in status_effects:
                if randf() < status_chance.chance:
                    target_result.applied_statuses.append(status_chance.effect)

        result.target_results.append(target_result)

    return result

func _calculate_damage(user: BattleCharacter, target: BattleCharacter) -> Dictionary:
    var attack_stat = user.strength if damage_type == "physical" else user.magic
    var defense_stat = target.defense if damage_type == "physical" else target.resistance

    var base = base_power + attack_stat * 2

    # Check critical
    var is_crit = randf() < critical_rate + user.luck * 0.01
    if is_crit:
        base *= 1.5

    # Apply defense
    var final = max(1, base - defense_stat)

    # Variance
    final *= randf_range(0.9, 1.1)

    return {
        "amount": int(final),
        "critical": is_crit
    }

func get_valid_targets(user: BattleCharacter, party: Array, enemies: Array) -> Array:
    match target_type:
        TargetType.SINGLE_ENEMY:
            return enemies.filter(func(e): return e.current_hp > 0)
        TargetType.ALL_ENEMIES:
            return enemies.filter(func(e): return e.current_hp > 0)
        TargetType.SINGLE_ALLY:
            return party.filter(func(p): return p.current_hp > 0)
        TargetType.ALL_ALLIES:
            return party
        TargetType.SELF:
            return [user]
    return []
```

### 6. Battle AI

```gdscript
extends RefCounted
class_name BattleAI

func decide_action(enemy: BattleCharacter, party: Array, allies: Array) -> BattleAction:
    var available_actions = _get_available_actions(enemy)

    # Priority: Heal if low HP
    if enemy.current_hp < enemy.max_hp * 0.3:
        var heal_action = _find_heal_action(available_actions)
        if heal_action and enemy.current_mp >= heal_action.mp_cost:
            return heal_action

    # Priority: Buff if none active
    if enemy.status_effects.is_empty():
        var buff_action = _find_buff_action(available_actions)
        if buff_action and enemy.current_mp >= buff_action.mp_cost:
            return buff_action

    # Default: Attack weakest or random
    var attack_actions = available_actions.filter(func(a): return a.base_power > 0)
    if not attack_actions.is_empty():
        return attack_actions[randi() % attack_actions.size()]

    return _get_basic_attack()

func decide_targets(action: BattleAction, enemy: BattleCharacter, party: Array) -> Array[BattleCharacter]:
    var valid = action.get_valid_targets(enemy, [], party)

    match action.target_type:
        BattleAction.TargetType.SINGLE_ENEMY, BattleAction.TargetType.SINGLE_ALLY:
            # Target weakest
            valid.sort_custom(func(a, b): return a.current_hp < b.current_hp)
            return [valid[0]] if not valid.is_empty() else []
        BattleAction.TargetType.ALL_ENEMIES, BattleAction.TargetType.ALL_ALLIES:
            return valid
        BattleAction.TargetType.SELF:
            return [enemy]

    return valid

func _get_available_actions(enemy: BattleCharacter) -> Array[BattleAction]:
    var actions: Array[BattleAction] = []
    # Load from enemy data
    return actions

func _find_heal_action(actions: Array) -> BattleAction:
    for action in actions:
        if action.action_type == BattleAction.ActionType.SKILL:
            # Check if it's a heal
            pass
    return null

func _find_buff_action(actions: Array) -> BattleAction:
    for action in actions:
        if not action.status_effects.is_empty():
            for effect in action.status_effects:
                if effect.effect.is_buff:
                    return action
    return null

func _get_basic_attack() -> BattleAction:
    var attack = BattleAction.new()
    attack.id = "basic_attack"
    attack.display_name = "Attack"
    attack.base_power = 10
    attack.target_type = BattleAction.TargetType.SINGLE_ENEMY
    return attack
```

### 7. Encounter System

```gdscript
extends Node
class_name EncounterSystem

signal encounter_triggered(enemy_group: Array)

@export var base_encounter_rate: float = 0.05  # Per step
@export var min_steps_between: int = 5

var steps_since_encounter: int = 0
var encounter_modifier: float = 1.0  # Items/skills can modify

var current_zone_encounters: Array[EncounterData] = []

func set_zone(zone_data: ZoneData) -> void:
    current_zone_encounters = zone_data.encounters

func on_player_step() -> void:
    steps_since_encounter += 1

    if steps_since_encounter < min_steps_between:
        return

    var chance = base_encounter_rate * encounter_modifier
    chance *= (1 + (steps_since_encounter - min_steps_between) * 0.02)

    if randf() < chance:
        _trigger_encounter()

func _trigger_encounter() -> void:
    steps_since_encounter = 0

    var encounter = _select_encounter()
    var enemies = _generate_enemy_group(encounter)

    encounter_triggered.emit(enemies)

func _select_encounter() -> EncounterData:
    var total_weight = 0.0
    for enc in current_zone_encounters:
        total_weight += enc.weight

    var roll = randf() * total_weight
    var cumulative = 0.0

    for enc in current_zone_encounters:
        cumulative += enc.weight
        if roll <= cumulative:
            return enc

    return current_zone_encounters[0]

func _generate_enemy_group(encounter: EncounterData) -> Array:
    var enemies = []
    for enemy_entry in encounter.enemies:
        var count = randi_range(enemy_entry.min_count, enemy_entry.max_count)
        for i in range(count):
            enemies.append(enemy_entry.enemy_data)
    return enemies

func modify_encounter_rate(modifier: float) -> void:
    encounter_modifier = modifier

func prevent_encounters() -> void:
    encounter_modifier = 0.0

func restore_encounters() -> void:
    encounter_modifier = 1.0
```

---

## Scene Structure

```
BattleScene
├── Background
├── BattleField
│   ├── PartyPositions (Node2D)
│   │   ├── Position1
│   │   ├── Position2
│   │   └── Position3
│   └── EnemyPositions (Node2D)
│       ├── Position1
│       ├── Position2
│       └── Position3
├── EffectsLayer
└── UI (CanvasLayer)
    ├── BattleHUD
    │   ├── PartyStatus
    │   ├── TurnOrder
    │   └── EnemyInfo
    ├── CommandMenu
    ├── TargetSelector
    └── MessageBox
```

---

## Data Formats

### Character Definition

```json
{
    "id": "hero",
    "display_name": "Hero",
    "base_hp": 120,
    "base_mp": 40,
    "base_strength": 12,
    "base_magic": 8,
    "base_defense": 10,
    "base_resistance": 8,
    "base_speed": 10,
    "learnable_skills": [
        { "skill_id": "slash", "level": 1 },
        { "skill_id": "power_strike", "level": 5 },
        { "skill_id": "whirlwind", "level": 10 }
    ]
}
```

### Skill Definition

```json
{
    "id": "fireball",
    "display_name": "Fireball",
    "action_type": "MAGIC",
    "target_type": "SINGLE_ENEMY",
    "mp_cost": 8,
    "base_power": 35,
    "damage_type": "magical",
    "element": "fire",
    "accuracy": 0.95
}
```

---

## Testing Checklist

- [ ] Turn order calculates correctly
- [ ] Damage formula is balanced
- [ ] Status effects apply/expire properly
- [ ] AI makes reasonable decisions
- [ ] Victory/defeat detected correctly
- [ ] XP and rewards distribute properly
- [ ] Random encounters trigger appropriately
- [ ] Save/load preserves battle state
- [ ] Animations play correctly

---

*This document provides implementation patterns for turn-based RPGs in Godot 4.6 / 4.7.*
