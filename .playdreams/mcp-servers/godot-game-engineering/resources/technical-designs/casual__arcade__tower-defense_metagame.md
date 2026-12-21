# Tower Defense Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__arcade__tower-defense.md](casual__arcade__tower-defense.md) for core gameplay systems, architecture, and scene tree.

## Overview

Metagame systems for a tower defense game:

- Economy manager (gold tracking, interest, sell values)
- HUD (lives, wave counter, gold, game speed)
- Tower shop and upgrade UI
- Wave progress tracker
- Victory/defeat screens
- Tower unlock and meta-upgrade persistence
- Save/load system

---

## Economy Manager (EconomyManager.gd - Autoload)

```gdscript
extends Node

signal gold_changed(current: int)
signal insufficient_funds()

var current_gold: int = 0
var _config: GameConfig

func initialize(config: GameConfig) -> void:
    _config = config
    current_gold = config.starting_gold
    gold_changed.emit(current_gold)

func add_gold(amount: int) -> void:
    current_gold += amount
    gold_changed.emit(current_gold)

func spend(amount: int) -> bool:
    if current_gold >= amount:
        current_gold -= amount
        gold_changed.emit(current_gold)
        return true
    insufficient_funds.emit()
    return false

func can_afford(amount: int) -> bool:
    return current_gold >= amount

func apply_interest() -> void:
    if _config.interest_rate > 0.0:
        var bonus: int = int(current_gold * _config.interest_rate)
        add_gold(bonus)

func get_sell_value(tower_cost: int, upgrade_costs_total: int) -> int:
    return int((tower_cost + upgrade_costs_total) * _config.sell_value_percent)
```

---

## Game Configuration

```gdscript
extends Resource
class_name GameConfig

@export var starting_lives: int = 20
@export var starting_gold: int = 200
@export var interest_rate: float = 0.0
@export var sell_value_percent: float = 0.75
@export var game_speed_options: Array[float] = [1.0, 2.0, 3.0]
@export var max_towers_on_map: int = 30
```

---

## HUD (TowerDefenseHUD.gd)

```gdscript
extends CanvasLayer

signal speed_changed(speed: float)

@onready var lives_label: Label = $LivesLabel
@onready var wave_label: Label = $WaveLabel
@onready var gold_label: Label = $GoldLabel
@onready var speed_button: Button = $SpeedButton

var _speed_index: int = 0
var _speed_options: Array[float] = [1.0, 2.0, 3.0]

func _ready() -> void:
    EconomyManager.gold_changed.connect(_on_gold_changed)
    speed_button.pressed.connect(_cycle_speed)

func update_lives(current: int, max_lives: int) -> void:
    lives_label.text = "%d/%d" % [current, max_lives]
    if current <= 5:
        lives_label.modulate = Color.RED
    else:
        lives_label.modulate = Color.WHITE

func update_wave(current: int, total: int) -> void:
    wave_label.text = "Wave %d/%d" % [current, total]

func _on_gold_changed(current: int) -> void:
    gold_label.text = str(current)
    var tween: Tween = create_tween()
    tween.tween_property(gold_label, "scale", Vector2(1.15, 1.15), 0.05)
    tween.tween_property(gold_label, "scale", Vector2.ONE, 0.1)

func _cycle_speed() -> void:
    _speed_index = (_speed_index + 1) % _speed_options.size()
    var speed: float = _speed_options[_speed_index]
    Engine.time_scale = speed
    speed_button.text = "%dx" % int(speed)
    speed_changed.emit(speed)
```

---

## Tower Shop UI (TowerShopUI.gd)

```gdscript
extends PanelContainer

signal tower_selected(tower_config: TowerConfig)

@onready var tower_list: VBoxContainer = $TowerList

var _towers: Array[TowerConfig] = []

func populate(towers: Array[TowerConfig]) -> void:
    _towers = towers
    for child: Node in tower_list.get_children():
        child.queue_free()

    for config: TowerConfig in towers:
        if not SaveManager.is_tower_unlocked(config.tower_id):
            continue
        var btn: Button = Button.new()
        btn.text = "%s - %dg" % [config.tower_name, config.cost]
        btn.pressed.connect(_on_tower_selected.bind(config))
        tower_list.add_child(btn)

func _process(_delta: float) -> void:
    # Grey out unaffordable towers
    for i: int in range(tower_list.get_child_count()):
        var btn: Button = tower_list.get_child(i) as Button
        if i < _towers.size():
            btn.disabled = not EconomyManager.can_afford(_towers[i].cost)

func _on_tower_selected(config: TowerConfig) -> void:
    tower_selected.emit(config)
```

---

## Tower Upgrade Panel (TowerUpgradeUI.gd)

```gdscript
extends PanelContainer

signal upgrade_requested(tower: Node2D, path_index: int)
signal sell_requested(tower: Node2D)

@onready var tower_name_label: Label = $TowerName
@onready var upgrade_a_button: Button = $UpgradeAButton
@onready var upgrade_b_button: Button = $UpgradeBButton
@onready var sell_button: Button = $SellButton
@onready var stats_label: Label = $StatsLabel

var _selected_tower: Node2D = null

func show_for_tower(tower: Node2D) -> void:
    _selected_tower = tower
    visible = true
    tower_name_label.text = tower.config.tower_name

    var level_a: int = tower.upgrade_levels[0]
    var level_b: int = tower.upgrade_levels[1]

    _setup_upgrade_button(upgrade_a_button, tower.config.upgrade_path_a, level_a, 0)
    _setup_upgrade_button(upgrade_b_button, tower.config.upgrade_path_b, level_b, 1)

    var sell_value: int = EconomyManager.get_sell_value(tower.config.cost, tower.total_upgrade_cost)
    sell_button.text = "Sell (%dg)" % sell_value
    sell_button.pressed.connect(func() -> void: sell_requested.emit(_selected_tower), CONNECT_ONE_SHOT)

    stats_label.text = "DMG: %d | SPD: %.1f | RNG: %d" % [tower.damage, tower.attack_speed, tower.range_radius]

func _setup_upgrade_button(btn: Button, path: Array[Dictionary], current_level: int, path_index: int) -> void:
    if current_level >= path.size():
        btn.text = "MAX"
        btn.disabled = true
        return
    var upgrade: Dictionary = path[current_level]
    var cost: int = upgrade["cost"] as int
    btn.text = "%s - %dg" % [upgrade["name"], cost]
    btn.disabled = not EconomyManager.can_afford(cost)
    btn.pressed.connect(func() -> void: upgrade_requested.emit(_selected_tower, path_index), CONNECT_ONE_SHOT)

func hide_panel() -> void:
    _selected_tower = null
    visible = false
```

---

## Wave Progress Tracker (WaveProgressUI.gd)

```gdscript
extends Control

@onready var progress_bar: ProgressBar = $ProgressBar
@onready var enemy_count_label: Label = $EnemyCountLabel
@onready var next_wave_button: Button = $NextWaveButton

signal next_wave_requested()

var _total_enemies: int = 0
var _killed_enemies: int = 0

func _ready() -> void:
    next_wave_button.pressed.connect(func() -> void: next_wave_requested.emit())

func start_wave(enemy_count: int) -> void:
    _total_enemies = enemy_count
    _killed_enemies = 0
    _update_display()
    next_wave_button.visible = false

func on_enemy_killed() -> void:
    _killed_enemies += 1
    _update_display()

func show_next_wave_button() -> void:
    next_wave_button.visible = true

func _update_display() -> void:
    var remaining: int = _total_enemies - _killed_enemies
    enemy_count_label.text = "%d/%d" % [_killed_enemies, _total_enemies]
    progress_bar.value = float(_killed_enemies) / maxf(1.0, float(_total_enemies)) * 100.0
```

---

## Victory / Defeat Screens (EndScreenUI.gd)

```gdscript
extends Control

signal retry_pressed()
signal next_level_pressed()
signal quit_pressed()

@onready var title_label: Label = $TitleLabel
@onready var stats_container: VBoxContainer = $StatsContainer
@onready var star_display: Label = $StarDisplay
@onready var retry_button: Button = $RetryButton
@onready var next_button: Button = $NextButton
@onready var quit_button: Button = $QuitButton

func _ready() -> void:
    retry_button.pressed.connect(func() -> void: retry_pressed.emit())
    next_button.pressed.connect(func() -> void: next_level_pressed.emit())
    quit_button.pressed.connect(func() -> void: quit_pressed.emit())
    visible = false

func show_victory(lives_remaining: int, waves_total: int, gold_earned: int) -> void:
    title_label.text = "VICTORY"
    _clear_stats()
    _add_stat("Lives remaining", str(lives_remaining))
    _add_stat("Waves cleared", str(waves_total))
    _add_stat("Gold earned", str(gold_earned))

    var stars: int = _calculate_stars(lives_remaining)
    star_display.text = _star_string(stars)
    next_button.visible = true
    visible = true

func show_defeat(wave_reached: int, waves_total: int) -> void:
    title_label.text = "DEFEATED"
    _clear_stats()
    _add_stat("Wave reached", "%d/%d" % [wave_reached, waves_total])
    star_display.text = ""
    next_button.visible = false
    visible = true

func _calculate_stars(lives_remaining: int) -> int:
    if lives_remaining >= 18:
        return 3
    elif lives_remaining >= 10:
        return 2
    elif lives_remaining >= 1:
        return 1
    return 0

func _star_string(count: int) -> String:
    var s: String = ""
    for i: int in range(3):
        s += "[*]" if i < count else "[ ]"
    return s

func _add_stat(label_text: String, value: String) -> void:
    var row: HBoxContainer = HBoxContainer.new()
    var lbl: Label = Label.new()
    lbl.text = label_text + ": "
    var val: Label = Label.new()
    val.text = value
    row.add_child(lbl)
    row.add_child(val)
    stats_container.add_child(row)

func _clear_stats() -> void:
    for child: Node in stats_container.get_children():
        child.queue_free()
```

---

## Tower Unlock & Meta-Upgrades (SaveManager.gd - Autoload)

```gdscript
extends Node

const SAVE_PATH: String = "user://td_save.json"

var _data: Dictionary = {
    "unlocked_towers": ["basic_turret", "arrow_tower"],
    "meta_upgrades": {},  # upgrade_id -> level
    "levels": {},  # level_id -> { "stars": int, "completed": bool }
    "total_stars": 0,
    "currency": 0  # Meta-currency earned from level completions
}

func _ready() -> void:
    load_game()

func is_tower_unlocked(tower_id: String) -> bool:
    return tower_id in _data["unlocked_towers"]

func unlock_tower(tower_id: String) -> void:
    if tower_id not in _data["unlocked_towers"]:
        (_data["unlocked_towers"] as Array).append(tower_id)
        save_game()

func get_meta_upgrade_level(upgrade_id: String) -> int:
    return (_data["meta_upgrades"] as Dictionary).get(upgrade_id, 0) as int

func purchase_meta_upgrade(upgrade_id: String, cost: int) -> bool:
    if (_data["currency"] as int) < cost:
        return false
    _data["currency"] = (_data["currency"] as int) - cost
    var upgrades: Dictionary = _data["meta_upgrades"] as Dictionary
    upgrades[upgrade_id] = upgrades.get(upgrade_id, 0) as int + 1
    save_game()
    return true

func record_level_result(level_id: String, stars: int, currency_reward: int) -> void:
    if level_id not in _data["levels"]:
        _data["levels"][level_id] = {"stars": 0, "completed": false}
    var entry: Dictionary = _data["levels"][level_id]
    entry["completed"] = true
    if stars > (entry["stars"] as int):
        entry["stars"] = stars
    _data["currency"] = (_data["currency"] as int) + currency_reward
    _recalculate_total_stars()
    save_game()

func get_total_stars() -> int:
    return _data["total_stars"] as int

func _recalculate_total_stars() -> void:
    var total: int = 0
    for entry: Dictionary in (_data["levels"] as Dictionary).values():
        total += entry.get("stars", 0) as int
    _data["total_stars"] = total

func save_game() -> void:
    var file: FileAccess = FileAccess.open(SAVE_PATH, FileAccess.WRITE)
    if file != null:
        file.store_string(JSON.stringify(_data))

func load_game() -> void:
    if not FileAccess.file_exists(SAVE_PATH):
        return
    var file: FileAccess = FileAccess.open(SAVE_PATH, FileAccess.READ)
    if file != null:
        var parsed: Variant = JSON.parse_string(file.get_as_text())
        if parsed is Dictionary:
            _data = parsed
```

---

## Scene Tree (Metagame Nodes)

```
UI (CanvasLayer)
+-- TowerDefenseHUD
|   +-- LivesLabel
|   +-- WaveLabel
|   +-- GoldLabel
|   +-- SpeedButton
+-- TowerShopUI
|   +-- TowerList
+-- TowerUpgradeUI
|   +-- TowerName
|   +-- UpgradeAButton
|   +-- UpgradeBButton
|   +-- SellButton
|   +-- StatsLabel
+-- WaveProgressUI
|   +-- ProgressBar
|   +-- EnemyCountLabel
|   +-- NextWaveButton
+-- EndScreenUI
    +-- TitleLabel
    +-- StatsContainer
    +-- StarDisplay
    +-- RetryButton
    +-- NextButton
    +-- QuitButton
```

---

## Signal Flow (Metagame)

```
EconomyManager.gold_changed -> TowerDefenseHUD._on_gold_changed
EconomyManager.insufficient_funds -> TowerShopUI (flash red)
TowerShopUI.tower_selected -> GameManager.enter_placement_mode
TowerUpgradeUI.upgrade_requested -> Tower.apply_upgrade -> EconomyManager.spend
TowerUpgradeUI.sell_requested -> GameManager.sell_tower -> EconomyManager.add_gold
WaveProgressUI.next_wave_requested -> WaveManager.start_next_wave
WaveManager.wave_started -> TowerDefenseHUD.update_wave + WaveProgressUI.start_wave
WaveManager.enemy_killed -> WaveProgressUI.on_enemy_killed + EconomyManager.add_gold
WaveManager.all_waves_complete -> EndScreenUI.show_victory
LivesManager.game_over -> EndScreenUI.show_defeat
```
