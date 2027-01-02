# Tactical Shooter Metagame Technical Design Document

> **Related:** See [mid-core__shooter__tactical-shooter.md](mid-core__shooter__tactical-shooter.md) for core gameplay systems, architecture, and scene tree.

## Godot 4.6 / 4.7 Implementation Specification

This document covers economy, loadout configuration, and buy menu systems for tactical shooter games.

---

## Table of Contents

1. [Economy Manager](#1-economy-manager)
2. [Data Formats](#2-data-formats)
3. [Testing Checklist](#3-testing-checklist)

---

## 1. Economy Manager

```gdscript
# scripts/core/economy_manager.gd
class_name EconomyManager
extends Node

signal money_changed(player_id: int, amount: int)
signal purchase_made(player_id: int, item: Dictionary)
signal purchase_failed(player_id: int, reason: String)

const STARTING_MONEY: int = 800
const MAX_MONEY: int = 16000

const ROUND_WIN_BONUS: int = 3250
const ROUND_LOSS_BASE: int = 1400
const ROUND_LOSS_INCREMENT: int = 500
const MAX_LOSS_BONUS: int = 3400

const KILL_BONUS: Dictionary = {
    "rifle": 300,
    "smg": 600,
    "shotgun": 900,
    "sniper": 100,
    "pistol": 300,
    "knife": 1500
}

const BOMB_PLANT_BONUS: int = 300
const DEFUSE_BONUS: int = 300

var player_money: Dictionary = {}
var loss_streak: Dictionary = {}

func _ready() -> void:
    pass

func initialize_player(player_id: int) -> void:
    player_money[player_id] = STARTING_MONEY
    loss_streak[player_id] = 0
    money_changed.emit(player_id, player_money[player_id])

func get_money(player_id: int) -> int:
    return player_money.get(player_id, 0)

func add_money(player_id: int, amount: int) -> void:
    if player_id not in player_money:
        return

    player_money[player_id] = min(player_money[player_id] + amount, MAX_MONEY)
    money_changed.emit(player_id, player_money[player_id])

func remove_money(player_id: int, amount: int) -> bool:
    if player_id not in player_money:
        return false

    if player_money[player_id] < amount:
        return false

    player_money[player_id] -= amount
    money_changed.emit(player_id, player_money[player_id])
    return true

func can_afford(player_id: int, cost: int) -> bool:
    return player_money.get(player_id, 0) >= cost

func purchase_item(player_id: int, item: Dictionary) -> bool:
    var cost = item.get("cost", 0)

    if not can_afford(player_id, cost):
        purchase_failed.emit(player_id, "Insufficient funds")
        return false

    if not remove_money(player_id, cost):
        purchase_failed.emit(player_id, "Transaction failed")
        return false

    purchase_made.emit(player_id, item)
    return true

func award_round_win(team_players: Array[int]) -> void:
    for player_id in team_players:
        add_money(player_id, ROUND_WIN_BONUS)
        loss_streak[player_id] = 0

func award_round_loss(team_players: Array[int]) -> void:
    for player_id in team_players:
        loss_streak[player_id] = min(loss_streak.get(player_id, 0) + 1, 4)
        var loss_bonus = min(
            ROUND_LOSS_BASE + (loss_streak[player_id] - 1) * ROUND_LOSS_INCREMENT,
            MAX_LOSS_BONUS
        )
        add_money(player_id, loss_bonus)

func award_kill(player_id: int, weapon_type: String) -> void:
    var bonus = KILL_BONUS.get(weapon_type, 300)
    add_money(player_id, bonus)

func award_objective(player_id: int, objective_type: String) -> void:
    match objective_type:
        "bomb_plant":
            add_money(player_id, BOMB_PLANT_BONUS)
        "defuse":
            add_money(player_id, DEFUSE_BONUS)

func reset_economy() -> void:
    for player_id in player_money.keys():
        player_money[player_id] = STARTING_MONEY
        loss_streak[player_id] = 0
        money_changed.emit(player_id, player_money[player_id])
```

---

## 2. Data Formats

### Operators Configuration (operators.json)

```json
{
  "operators": [
    {
      "id": "breacher",
      "name": "Breacher",
      "team": "attackers",
      "armor": 2,
      "speed": 2,
      "primary_weapons": ["ar_standard", "shotgun_auto"],
      "secondary_weapons": ["pistol_standard"],
      "primary_ability": {
        "name": "Breach Charge",
        "type": "deployable",
        "scene": "res://scenes/equipment/breach_charge.tscn",
        "charges": 3,
        "cooldown": 0
      },
      "secondary_ability": {
        "name": "Stun Grenade",
        "type": "throwable",
        "scene": "res://scenes/equipment/stun_grenade.tscn",
        "charges": 2,
        "throw_force": 15
      },
      "passive_ability": {
        "name": "Demolition Expert",
        "type": "buff",
        "description": "Increased explosive damage",
        "value": 1.15
      }
    },
    {
      "id": "scout",
      "name": "Scout",
      "team": "attackers",
      "armor": 1,
      "speed": 3,
      "primary_weapons": ["smg_fast", "ar_light"],
      "secondary_weapons": ["pistol_machine"],
      "primary_ability": {
        "name": "Recon Drone",
        "type": "deployable",
        "scene": "res://scenes/equipment/recon_drone.tscn",
        "charges": 2,
        "cooldown": 30
      },
      "secondary_ability": {
        "name": "EMP Grenade",
        "type": "throwable",
        "scene": "res://scenes/equipment/emp_grenade.tscn",
        "charges": 2,
        "throw_force": 12
      }
    }
  ]
}
```

### Economy Configuration (economy.json)

```json
{
  "starting_money": 800,
  "max_money": 16000,
  "round_rewards": {
    "win": 3250,
    "loss_base": 1400,
    "loss_increment": 500,
    "max_loss_bonus": 3400
  },
  "kill_rewards": {
    "rifle": 300,
    "smg": 600,
    "shotgun": 900,
    "sniper": 100,
    "pistol": 300,
    "knife": 1500
  },
  "objective_rewards": {
    "bomb_plant": 300,
    "bomb_defuse": 300
  },
  "weapons": [
    {
      "id": "pistol_standard",
      "cost": 200,
      "category": "pistol"
    },
    {
      "id": "smg_fast",
      "cost": 1050,
      "category": "smg"
    },
    {
      "id": "ar_standard",
      "cost": 2900,
      "category": "rifle"
    },
    {
      "id": "sniper_bolt",
      "cost": 4750,
      "category": "sniper"
    }
  ],
  "equipment": [
    {
      "id": "kevlar",
      "cost": 650,
      "category": "armor"
    },
    {
      "id": "helmet",
      "cost": 350,
      "category": "armor"
    },
    {
      "id": "defuse_kit",
      "cost": 400,
      "category": "utility"
    }
  ],
  "grenades": [
    {
      "id": "flashbang",
      "cost": 200,
      "max": 2
    },
    {
      "id": "smoke",
      "cost": 300,
      "max": 1
    },
    {
      "id": "frag",
      "cost": 300,
      "max": 1
    },
    {
      "id": "molotov",
      "cost": 400,
      "max": 1
    }
  ]
}
```

---

## 3. Testing Checklist

### Economy System
- [ ] Starting money is correct
- [ ] Purchases deduct money properly
- [ ] Round win/loss bonuses calculate correctly
- [ ] Loss streak bonus increases
- [ ] Kill rewards vary by weapon type

---

*This metagame document covers economy, loadout data, and buy menu configuration for tactical shooter games. See [mid-core__shooter__tactical-shooter.md](mid-core__shooter__tactical-shooter.md) for core gameplay mechanics.*
