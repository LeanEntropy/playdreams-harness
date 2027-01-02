# Platformer Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__arcade__platformer.md](casual__arcade__platformer.md) for core gameplay systems, architecture, and scene tree.

## Overview

Metagame systems for a 2D platformer:

- Score/combo tracking and lives management
- HUD (score, lives, timer, coins)
- Level select with star ratings and unlock progression
- Game over and pause screens
- Save/load for level completion and best scores

---

## Configuration Resources

### GameConfig

```gdscript
extends Resource
class_name GameConfig

@export var starting_lives: int = 3
@export var max_lives: int = 99
@export var score_per_coin: int = 100
@export var score_per_enemy: int = 500
@export var combo_multiplier_max: float = 4.0
@export var combo_decay_time: float = 2.0

@export var death_animation_time: float = 1.0
@export var level_transition_time: float = 0.5
```

### LevelConfig

```gdscript
extends Resource
class_name LevelConfig

@export var level_id: String = "level_1"
@export var level_name: String = "Green Hills"
@export var world_index: int = 0
@export var level_index: int = 0
@export var time_limit: float = 0.0  # 0 = no limit
@export var par_time: float = 60.0

@export var star_thresholds: Array[int] = [1000, 5000, 10000]
@export var unlock_requires_stars: int = 0  # Total stars needed to unlock

@export var background_music: AudioStream
@export var tileset: TileSet
```

---

## Score & Combo System (ScoreManager.gd - Autoload)

```gdscript
extends Node

signal score_changed(total: int)
signal combo_changed(multiplier: float)
signal high_score_beaten(level_id: String, new_score: int)

var score: int = 0
var combo_count: int = 0
var combo_multiplier: float = 1.0
var _combo_timer: float = 0.0
var _config: GameConfig

func initialize(config: GameConfig) -> void:
    _config = config
    reset()

func reset() -> void:
    score = 0
    combo_count = 0
    combo_multiplier = 1.0
    _combo_timer = 0.0
    score_changed.emit(0)
    combo_changed.emit(1.0)

func add_score(base_points: int) -> void:
    var points: int = int(base_points * combo_multiplier)
    score += points
    score_changed.emit(score)

func register_hit() -> void:
    combo_count += 1
    combo_multiplier = minf(1.0 + combo_count * 0.5, _config.combo_multiplier_max)
    _combo_timer = _config.combo_decay_time
    combo_changed.emit(combo_multiplier)

func _process(delta: float) -> void:
    if combo_count > 0:
        _combo_timer -= delta
        if _combo_timer <= 0.0:
            combo_count = 0
            combo_multiplier = 1.0
            combo_changed.emit(1.0)

func get_star_rating(level_config: LevelConfig) -> int:
    for i: int in range(level_config.star_thresholds.size() - 1, -1, -1):
        if score >= level_config.star_thresholds[i]:
            return i + 1
    return 0
```

---

## Lives Manager (LivesManager.gd - Autoload)

```gdscript
extends Node

signal lives_changed(current: int)
signal life_lost()
signal game_over()
signal extra_life()

var lives: int = 3
var _config: GameConfig

func initialize(config: GameConfig) -> void:
    _config = config
    lives = config.starting_lives
    lives_changed.emit(lives)

func lose_life() -> void:
    lives -= 1
    lives_changed.emit(lives)
    life_lost.emit()
    if lives <= 0:
        game_over.emit()

func add_life() -> void:
    if lives < _config.max_lives:
        lives += 1
        lives_changed.emit(lives)
        extra_life.emit()
```

---

## HUD (PlatformerHUD.gd)

```gdscript
extends CanvasLayer

@onready var score_label: Label = $ScoreLabel
@onready var lives_label: Label = $LivesLabel
@onready var coin_label: Label = $CoinLabel
@onready var timer_label: Label = $TimerLabel
@onready var combo_label: Label = $ComboLabel

var _level_time: float = 0.0
var _time_limit: float = 0.0
var _counting: bool = false

func _ready() -> void:
    ScoreManager.score_changed.connect(_on_score_changed)
    ScoreManager.combo_changed.connect(_on_combo_changed)
    LivesManager.lives_changed.connect(_on_lives_changed)

func start_timer(time_limit: float) -> void:
    _level_time = 0.0
    _time_limit = time_limit
    _counting = true

func _process(delta: float) -> void:
    if _counting:
        _level_time += delta
        if _time_limit > 0.0:
            var remaining: float = maxf(0.0, _time_limit - _level_time)
            timer_label.text = _format_time(remaining)
        else:
            timer_label.text = _format_time(_level_time)

func _format_time(seconds: float) -> String:
    var mins: int = int(seconds) / 60
    var secs: int = int(seconds) % 60
    return "%d:%02d" % [mins, secs]

func _on_score_changed(total: int) -> void:
    score_label.text = str(total)
    # Pop animation
    var tween: Tween = create_tween()
    tween.tween_property(score_label, "scale", Vector2(1.2, 1.2), 0.05)
    tween.tween_property(score_label, "scale", Vector2.ONE, 0.1)

func _on_combo_changed(multiplier: float) -> void:
    if multiplier > 1.0:
        combo_label.text = "x%.1f" % multiplier
        combo_label.visible = true
    else:
        combo_label.visible = false

func _on_lives_changed(current: int) -> void:
    lives_label.text = str(current)

func update_coins(count: int) -> void:
    coin_label.text = str(count)
```

---

## Level Select (LevelSelectUI.gd)

```gdscript
extends Control

signal level_selected(level_config: LevelConfig)

@onready var level_grid: GridContainer = $LevelGrid

var _levels: Array[LevelConfig] = []

func populate(levels: Array[LevelConfig]) -> void:
    _levels = levels
    for child: Node in level_grid.get_children():
        child.queue_free()

    var total_stars: int = SaveManager.get_total_stars()

    for config: LevelConfig in levels:
        var button: Button = Button.new()
        var unlocked: bool = total_stars >= config.unlock_requires_stars
        var best_stars: int = SaveManager.get_level_stars(config.level_id)

        button.text = config.level_name + "\n" + _star_display(best_stars)
        button.disabled = not unlocked
        if not unlocked:
            button.text = "[Locked] %d stars needed" % config.unlock_requires_stars
        button.pressed.connect(_on_level_pressed.bind(config))
        level_grid.add_child(button)

func _star_display(count: int) -> String:
    var s: String = ""
    for i: int in range(3):
        s += "[*]" if i < count else "[ ]"
    return s

func _on_level_pressed(config: LevelConfig) -> void:
    level_selected.emit(config)
```

---

## Game Over Screen (GameOverUI.gd)

```gdscript
extends Control

signal retry_pressed()
signal quit_pressed()

@onready var score_label: Label = $FinalScoreLabel
@onready var best_label: Label = $BestScoreLabel
@onready var retry_button: Button = $RetryButton
@onready var quit_button: Button = $QuitButton

func _ready() -> void:
    retry_button.pressed.connect(func() -> void: retry_pressed.emit())
    quit_button.pressed.connect(func() -> void: quit_pressed.emit())
    visible = false

func show_game_over(final_score: int, level_id: String) -> void:
    score_label.text = "Score: %d" % final_score
    var best: int = SaveManager.get_best_score(level_id)
    best_label.text = "Best: %d" % best
    if final_score > best:
        best_label.text += " NEW!"
    visible = true
```

---

## Pause Menu (PauseMenuUI.gd)

```gdscript
extends Control

signal resume_pressed()
signal restart_pressed()
signal quit_to_menu()

func _ready() -> void:
    $ResumeButton.pressed.connect(_on_resume)
    $RestartButton.pressed.connect(func() -> void: restart_pressed.emit())
    $QuitButton.pressed.connect(func() -> void: quit_to_menu.emit())
    visible = false

func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("ui_cancel"):
        toggle_pause()
        get_viewport().set_input_as_handled()

func toggle_pause() -> void:
    visible = not visible
    get_tree().paused = visible

func _on_resume() -> void:
    visible = false
    get_tree().paused = false
    resume_pressed.emit()
```

---

## Save/Load (SaveManager.gd - Autoload)

```gdscript
extends Node

const SAVE_PATH: String = "user://platformer_save.json"

var _data: Dictionary = {
    "levels": {},  # level_id -> { "best_score": int, "stars": int, "completed": bool }
    "total_coins": 0
}

func _ready() -> void:
    load_game()

func record_level_result(level_id: String, score: int, stars: int) -> void:
    if level_id not in _data["levels"]:
        _data["levels"][level_id] = {"best_score": 0, "stars": 0, "completed": false}
    var entry: Dictionary = _data["levels"][level_id]
    entry["completed"] = true
    if score > entry["best_score"]:
        entry["best_score"] = score
    if stars > entry["stars"]:
        entry["stars"] = stars
    save_game()

func get_best_score(level_id: String) -> int:
    if level_id in _data["levels"]:
        return _data["levels"][level_id]["best_score"] as int
    return 0

func get_level_stars(level_id: String) -> int:
    if level_id in _data["levels"]:
        return _data["levels"][level_id]["stars"] as int
    return 0

func get_total_stars() -> int:
    var total: int = 0
    for entry: Dictionary in _data["levels"].values():
        total += entry.get("stars", 0) as int
    return total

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
+-- PlatformerHUD
|   +-- ScoreLabel
|   +-- LivesLabel
|   +-- CoinLabel
|   +-- TimerLabel
|   +-- ComboLabel
+-- PauseMenuUI
|   +-- ResumeButton
|   +-- RestartButton
|   +-- QuitButton
+-- GameOverUI
|   +-- FinalScoreLabel
|   +-- BestScoreLabel
|   +-- RetryButton
|   +-- QuitButton
+-- LevelSelectUI
    +-- LevelGrid
```

---

## Signal Flow (Metagame)

```
ScoreManager.score_changed -> PlatformerHUD._on_score_changed
ScoreManager.combo_changed -> PlatformerHUD._on_combo_changed
LivesManager.lives_changed -> PlatformerHUD._on_lives_changed
LivesManager.game_over -> GameManager -> GameOverUI.show_game_over
LevelSelectUI.level_selected -> GameManager.load_level
GameOverUI.retry_pressed -> GameManager.restart_level
PauseMenuUI.quit_to_menu -> GameManager.return_to_menu
```
