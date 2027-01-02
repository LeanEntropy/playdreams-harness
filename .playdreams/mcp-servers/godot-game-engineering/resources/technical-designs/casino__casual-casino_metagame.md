# Casual Casino - Technical Design (Metagame Systems)

> **Related:** See [casino__casual-casino.md](casino__casual-casino.md) for core gameplay systems, architecture, and scene tree.

## Godot 4.6 / 4.7 Implementation Specification

This document covers the village/meta, social, economy, events, and UI systems for a casual casino game.

---

## Table of Contents

4. [Village/Meta System](#4-villagemeta-system)
5. [Social System](#5-social-system)
6. [Economy System](#6-economy-system)
7. [Event System](#7-event-system)
8. [UI Implementation](#8-ui-implementation)

---

## 4. Village/Meta System

### Village Manager

```gdscript
# village_manager.gd
class_name VillageManager
extends Node

signal village_completed(village_id: int)
signal building_upgraded(building_id: String, new_level: int)
signal building_attacked(building_id: String)

var current_village: int = 1
var buildings: Dictionary = {}  # id -> BuildingData
var village_data: Array[VillageData] = []

func _ready() -> void:
    _load_village_data()
    _setup_current_village()

func _load_village_data() -> void:
    var file = FileAccess.open("res://data/villages.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        if json.parse(file.get_as_text()) == OK:
            for v in json.data["villages"]:
                var data = VillageData.new()
                data.from_json(v)
                village_data.append(data)

func _setup_current_village() -> void:
    if current_village <= village_data.size():
        var data = village_data[current_village - 1]
        buildings.clear()
        for building_def in data.buildings:
            var building = BuildingData.new()
            building.id = building_def["id"]
            building.name = building_def["name"]
            building.max_level = building_def["max_level"]
            building.upgrade_costs = building_def["costs"]
            building.current_level = 0
            buildings[building.id] = building

func upgrade_building(building_id: String) -> bool:
    if not buildings.has(building_id):
        return false

    var building = buildings[building_id]
    if building.current_level >= building.max_level:
        return false

    var cost = building.upgrade_costs[building.current_level]
    if not EconomyManager.spend_coins(cost):
        return false

    building.current_level += 1
    building_upgraded.emit(building_id, building.current_level)

    if _check_village_complete():
        _complete_village()

    SaveManager.save_game()
    return true

func _check_village_complete() -> bool:
    for building in buildings.values():
        if building.current_level < building.max_level:
            return false
    return true

func _complete_village() -> void:
    var reward = village_data[current_village - 1].completion_reward
    EconomyManager.add_coins(reward)
    current_village += 1
    village_completed.emit(current_village - 1)
    _setup_current_village()

func attack_building(building_id: String) -> void:
    if buildings.has(building_id):
        var building = buildings[building_id]
        if building.current_level > 0:
            building.current_level -= 1
            building_attacked.emit(building_id)
            SaveManager.save_game()

func get_village_progress() -> float:
    var total_levels = 0
    var current_levels = 0
    for building in buildings.values():
        total_levels += building.max_level
        current_levels += building.current_level
    return float(current_levels) / float(total_levels)

func get_save_data() -> Dictionary:
    var building_states = {}
    for id in buildings:
        building_states[id] = buildings[id].current_level
    return {
        "current_village": current_village,
        "buildings": building_states
    }

func load_save_data(data: Dictionary) -> void:
    current_village = data.get("current_village", 1)
    _setup_current_village()
    var building_states = data.get("buildings", {})
    for id in building_states:
        if buildings.has(id):
            buildings[id].current_level = building_states[id]
```

### Building Component

```gdscript
# building.gd
class_name Building
extends Node2D

signal clicked(building_id: String)
signal upgrade_complete

var building_data: BuildingData
var is_upgrading: bool = false

@onready var sprite: Sprite2D = $Sprite
@onready var level_indicator: Control = $LevelIndicator
@onready var upgrade_button: Button = $UpgradeButton
@onready var cost_label: Label = $CostLabel

func _ready() -> void:
    upgrade_button.pressed.connect(_on_upgrade_pressed)

func setup(data: BuildingData) -> void:
    building_data = data
    _update_display()

func _update_display() -> void:
    # Update sprite based on level
    var level = building_data.current_level
    sprite.texture = _get_texture_for_level(level)

    # Update level stars
    _update_level_indicator()

    # Update cost
    if level < building_data.max_level:
        var cost = building_data.upgrade_costs[level]
        cost_label.text = _format_cost(cost)
        upgrade_button.visible = true
    else:
        upgrade_button.visible = false
        cost_label.text = "MAX"

func _get_texture_for_level(level: int) -> Texture2D:
    var path = "res://assets/buildings/%s_level%d.png" % [building_data.id, level]
    if ResourceLoader.exists(path):
        return load(path)
    return null

func _update_level_indicator() -> void:
    # Show stars for level progress
    for i in range(level_indicator.get_child_count()):
        var star = level_indicator.get_child(i)
        star.modulate = Color.GOLD if i < building_data.current_level else Color.GRAY

func _on_upgrade_pressed() -> void:
    if VillageManager.upgrade_building(building_data.id):
        _play_upgrade_animation()

func _play_upgrade_animation() -> void:
    is_upgrading = true
    var tween = create_tween()
    tween.tween_property(sprite, "scale", Vector2(1.2, 1.2), 0.2)
    tween.tween_property(sprite, "scale", Vector2.ONE, 0.2)
    tween.tween_callback(func():
        is_upgrading = false
        _update_display()
        upgrade_complete.emit()
    )

func _format_cost(cost: int) -> String:
    if cost >= 1000000:
        return "%.1fM" % (cost / 1000000.0)
    elif cost >= 1000:
        return "%.0fK" % (cost / 1000.0)
    return str(cost)

func _input_event(viewport: Viewport, event: InputEvent, shape_idx: int) -> void:
    if event is InputEventMouseButton:
        if event.button_index == MOUSE_BUTTON_LEFT and event.pressed:
            clicked.emit(building_data.id)
```

---

## 5. Social System

### Social Manager

```gdscript
# social_manager.gd
extends Node

signal friend_added(friend_id: String)
signal gift_received(from_id: String, gift_type: String)
signal attack_received(from_id: String, building_id: String)

var friends: Array[FriendData] = []
var pending_gifts: Array[GiftData] = []
var shields: int = 0
const MAX_SHIELDS: int = 3

func add_friend(friend_id: String) -> void:
    var friend = FriendData.new()
    friend.id = friend_id
    friend.name = "Friend %d" % (friends.size() + 1)
    friends.append(friend)
    friend_added.emit(friend_id)
    SaveManager.save_game()

func send_gift(friend_id: String, gift_type: String) -> bool:
    var friend = _get_friend(friend_id)
    if not friend:
        return false

    if friend.gift_sent_today:
        return false

    friend.gift_sent_today = true
    friend.last_gift_time = Time.get_unix_time_from_system()
    # In real implementation, this would send to server
    return true

func receive_gift(from_id: String, gift_type: String, amount: int) -> void:
    match gift_type:
        "coins":
            EconomyManager.add_coins(amount)
        "spins":
            EconomyManager.add_spins(amount)

    gift_received.emit(from_id, gift_type)

func attack_friend(friend_id: String) -> Dictionary:
    var friend = _get_friend(friend_id)
    if not friend:
        return {}

    # Simulate attack result
    var building_id = "building_%d" % (randi() % 5)
    var coins_won = randi_range(10000, 100000)

    EconomyManager.add_coins(coins_won)

    return {
        "building": building_id,
        "coins": coins_won
    }

func raid_friend(friend_id: String) -> Dictionary:
    var friend = _get_friend(friend_id)
    if not friend:
        return {}

    # Simulate raid result
    var coins_found = randi_range(50000, 500000)
    EconomyManager.add_coins(coins_found)

    return {
        "coins": coins_found,
        "digs": 3
    }

func use_shield() -> bool:
    if shields > 0:
        shields -= 1
        SaveManager.save_game()
        return true
    return false

func add_shield() -> void:
    if shields < MAX_SHIELDS:
        shields += 1
        SaveManager.save_game()

func receive_attack(from_id: String, building_id: String) -> void:
    if shields > 0:
        shields -= 1
    else:
        VillageManager.attack_building(building_id)
    attack_received.emit(from_id, building_id)

func _get_friend(friend_id: String) -> FriendData:
    for friend in friends:
        if friend.id == friend_id:
            return friend
    return null

func reset_daily_gifts() -> void:
    for friend in friends:
        friend.gift_sent_today = false

func get_save_data() -> Dictionary:
    var friend_data = []
    for friend in friends:
        friend_data.append(friend.to_dict())
    return {
        "friends": friend_data,
        "shields": shields
    }

func load_save_data(data: Dictionary) -> void:
    shields = data.get("shields", 0)
    friends.clear()
    for f in data.get("friends", []):
        var friend = FriendData.new()
        friend.from_dict(f)
        friends.append(friend)
```

---

## 6. Economy System

### Economy Manager

```gdscript
# economy_manager.gd
extends Node

signal coins_changed(amount: int)
signal spins_changed(amount: int)
signal gems_changed(amount: int)

var coins: int = 0
var spins: int = 0
var gems: int = 0
var max_spins: int = 50

var spin_regen_time: float = 300.0  # 5 minutes per spin
var last_spin_regen: float = 0.0

func _ready() -> void:
    last_spin_regen = Time.get_unix_time_from_system()

func _process(delta: float) -> void:
    _update_spin_regeneration()

func _update_spin_regeneration() -> void:
    if spins >= max_spins:
        last_spin_regen = Time.get_unix_time_from_system()
        return

    var current_time = Time.get_unix_time_from_system()
    var elapsed = current_time - last_spin_regen

    while elapsed >= spin_regen_time and spins < max_spins:
        spins += 1
        elapsed -= spin_regen_time
        last_spin_regen += spin_regen_time

    if spins >= max_spins:
        last_spin_regen = current_time

func add_coins(amount: int) -> void:
    coins += amount
    coins_changed.emit(coins)

func spend_coins(amount: int) -> bool:
    if coins >= amount:
        coins -= amount
        coins_changed.emit(coins)
        return true
    return false

func add_spins(amount: int) -> void:
    spins = mini(spins + amount, max_spins * 2)  # Can exceed max via purchases
    spins_changed.emit(spins)

func spend_spins(amount: int) -> bool:
    if spins >= amount:
        spins -= amount
        spins_changed.emit(spins)
        return true
    return false

func add_gems(amount: int) -> void:
    gems += amount
    gems_changed.emit(gems)

func spend_gems(amount: int) -> bool:
    if gems >= amount:
        gems -= amount
        gems_changed.emit(gems)
        return true
    return false

func get_time_to_next_spin() -> float:
    if spins >= max_spins:
        return 0.0
    var current_time = Time.get_unix_time_from_system()
    var elapsed = current_time - last_spin_regen
    return spin_regen_time - elapsed

func get_save_data() -> Dictionary:
    return {
        "coins": coins,
        "spins": spins,
        "gems": gems,
        "last_regen": last_spin_regen
    }

func load_save_data(data: Dictionary) -> void:
    coins = data.get("coins", 0)
    spins = data.get("spins", 50)
    gems = data.get("gems", 0)
    last_spin_regen = data.get("last_regen", Time.get_unix_time_from_system())
```

---

## 7. Event System

### Event Manager

```gdscript
# event_manager.gd
class_name EventManager
extends Node

signal event_started(event: EventData)
signal event_ended(event: EventData)
signal reward_claimed(event_id: String, tier: int)

var active_events: Array[EventData] = []
var event_progress: Dictionary = {}  # event_id -> progress

func _ready() -> void:
    _load_events()

func _process(delta: float) -> void:
    _check_event_timers()

func _load_events() -> void:
    var file = FileAccess.open("res://data/events.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        if json.parse(file.get_as_text()) == OK:
            for e in json.data["events"]:
                var event = EventData.new()
                event.from_json(e)
                if _is_event_active(event):
                    active_events.append(event)
                    event_started.emit(event)

func _is_event_active(event: EventData) -> bool:
    var now = Time.get_unix_time_from_system()
    return now >= event.start_time and now < event.end_time

func _check_event_timers() -> void:
    var now = Time.get_unix_time_from_system()
    for event in active_events:
        if now >= event.end_time:
            active_events.erase(event)
            event_ended.emit(event)

func add_event_progress(event_id: String, amount: int) -> void:
    event_progress[event_id] = event_progress.get(event_id, 0) + amount

func get_event_progress(event_id: String) -> int:
    return event_progress.get(event_id, 0)

func claim_reward(event_id: String, tier: int) -> bool:
    for event in active_events:
        if event.id == event_id:
            var required = event.tier_requirements[tier]
            if get_event_progress(event_id) >= required:
                var reward = event.tier_rewards[tier]
                _grant_reward(reward)
                reward_claimed.emit(event_id, tier)
                return true
    return false

func _grant_reward(reward: Dictionary) -> void:
    if reward.has("coins"):
        EconomyManager.add_coins(reward["coins"])
    if reward.has("spins"):
        EconomyManager.add_spins(reward["spins"])
    if reward.has("gems"):
        EconomyManager.add_gems(reward["gems"])
```

---

## 8. UI Implementation

### Main HUD

```gdscript
# main_hud.gd
extends Control

@onready var coins_label: Label = $TopBar/Coins/Amount
@onready var spins_label: Label = $TopBar/Spins/Amount
@onready var spin_timer: Label = $TopBar/Spins/Timer
@onready var level_bar: ProgressBar = $TopBar/LevelBar
@onready var level_label: Label = $TopBar/Level

@onready var nav_slots: Button = $BottomNav/Slots
@onready var nav_village: Button = $BottomNav/Village
@onready var nav_friends: Button = $BottomNav/Friends
@onready var nav_shop: Button = $BottomNav/Shop

func _ready() -> void:
    EconomyManager.coins_changed.connect(_on_coins_changed)
    EconomyManager.spins_changed.connect(_on_spins_changed)
    GameManager.level_up.connect(_on_level_up)

    nav_slots.pressed.connect(func(): GameManager.change_state(GameManager.GameState.SLOTS))
    nav_village.pressed.connect(func(): GameManager.change_state(GameManager.GameState.VILLAGE))
    nav_friends.pressed.connect(func(): GameManager.change_state(GameManager.GameState.FRIENDS))

    _update_all()

func _process(delta: float) -> void:
    _update_spin_timer()

func _update_all() -> void:
    _on_coins_changed(EconomyManager.coins)
    _on_spins_changed(EconomyManager.spins)
    _update_level_display()

func _on_coins_changed(amount: int) -> void:
    coins_label.text = _format_number(amount)
    _animate_change(coins_label)

func _on_spins_changed(amount: int) -> void:
    spins_label.text = "%d/%d" % [amount, EconomyManager.max_spins]

func _update_spin_timer() -> void:
    var time = EconomyManager.get_time_to_next_spin()
    if time > 0:
        spin_timer.text = _format_time(int(time))
        spin_timer.visible = true
    else:
        spin_timer.visible = false

func _on_level_up(new_level: int) -> void:
    _update_level_display()
    _play_level_up_effect()

func _update_level_display() -> void:
    level_label.text = "Lv.%d" % GameManager.player_level
    var current_xp = GameManager.player_xp
    var level_xp = GameManager.xp_per_level[GameManager.player_level]
    var next_xp = GameManager.xp_per_level[mini(GameManager.player_level + 1, GameManager.xp_per_level.size() - 1)]
    level_bar.value = float(current_xp - level_xp) / float(next_xp - level_xp) * 100

func _animate_change(label: Label) -> void:
    var tween = create_tween()
    tween.tween_property(label, "scale", Vector2(1.1, 1.1), 0.1)
    tween.tween_property(label, "scale", Vector2.ONE, 0.1)

func _play_level_up_effect() -> void:
    # Show level up popup
    pass

func _format_number(num: int) -> String:
    if num >= 1000000:
        return "%.1fM" % (num / 1000000.0)
    elif num >= 1000:
        return "%.1fK" % (num / 1000.0)
    return str(num)

func _format_time(seconds: int) -> String:
    var mins = seconds / 60
    var secs = seconds % 60
    return "%d:%02d" % [mins, secs]
```

---

*This technical design covers the metagame systems for the casual casino game. See [casino__casual-casino.md](casino__casual-casino.md) for core slot machine gameplay, architecture, and performance guidelines.*
