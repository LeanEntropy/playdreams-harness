# Party Game Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__arcade__party-game.md](casual__arcade__party-game.md) for core gameplay systems, architecture, and scene tree.

## Overview

This document covers the metagame, UI, and session management systems for a party game in Godot 4.6 / 4.7:

- Player manager with economy, items, and statistics
- Celebration and feedback systems
- Scoreboard UI with animated updates
- Results screen UI with dramatic reveals
- Player data tracking

---

## Player Manager (PlayerManager.gd - Autoload)

```gdscript
extends Node
class_name PlayerManagerClass

signal player_joined(player_index: int)
signal player_left(player_index: int)
signal coins_changed(player_index: int, new_amount: int, delta: int)
signal stars_changed(player_index: int, new_amount: int)
signal item_acquired(player_index: int, item: ItemConfig)
signal item_used(player_index: int, item: ItemConfig)

var players: Array[PlayerData] = []
var max_players: int = 4

func add_player(is_human: bool, character: CharacterConfig, difficulty: Enums.AIDifficulty = Enums.AIDifficulty.NORMAL, personality: Enums.AIPersonality = Enums.AIPersonality.BALANCED) -> int:
    if players.size() >= max_players:
        return -1

    var player_data: PlayerData = PlayerData.new()
    player_data.player_index = players.size()
    player_data.is_human = is_human
    player_data.character = character
    player_data.ai_difficulty = difficulty
    player_data.ai_personality = personality
    player_data.coins = GameManager.config.starting_coins
    player_data.stars = 0

    players.append(player_data)
    player_joined.emit(player_data.player_index)
    return player_data.player_index

func get_player_count() -> int:
    return players.size()

func get_player(index: int) -> PlayerData:
    if index < 0 or index >= players.size():
        return null
    return players[index]

func get_all_players() -> Array[PlayerData]:
    return players

func add_coins(player_index: int, amount: int) -> void:
    var player: PlayerData = get_player(player_index)
    if player == null:
        return
    player.coins += amount
    if player.coins < 0:
        player.coins = 0
    if amount > 0:
        player.stats["total_coins_earned"] = player.stats.get("total_coins_earned", 0) + amount
    coins_changed.emit(player_index, player.coins, amount)

func add_stars(player_index: int, amount: int) -> void:
    var player: PlayerData = get_player(player_index)
    if player == null:
        return
    player.stars += amount
    stars_changed.emit(player_index, player.stars)

func give_item(player_index: int, item: ItemConfig) -> bool:
    var player: PlayerData = get_player(player_index)
    if player == null or player.items.size() >= GameManager.config.max_items_per_player:
        return false
    player.items.append(item)
    item_acquired.emit(player_index, item)
    return true

func use_item(player_index: int, item_index: int, target_player: int = -1) -> void:
    var player: PlayerData = get_player(player_index)
    if player == null or item_index >= player.items.size():
        return
    var item: ItemConfig = player.items[item_index]
    _apply_item_effect(player_index, item, target_player)
    player.items.remove_at(item_index)
    player.stats["items_used"] = player.stats.get("items_used", 0) + 1
    item_used.emit(player_index, item)

func _apply_item_effect(user: int, item: ItemConfig, target: int) -> void:
    match item.item_type:
        Enums.ItemType.MUSHROOM:
            # Double dice handled in board controller
            get_player(user).active_effects.append("double_dice")
        Enums.ItemType.WARP_PIPE:
            if target >= 0:
                _swap_board_positions(user, target)
        Enums.ItemType.STAR_STEAL:
            if target >= 0 and get_player(target).stars > 0:
                add_stars(target, -1)
                add_stars(user, 1)
        Enums.ItemType.SHIELD:
            get_player(user).active_effects.append("shield")
        Enums.ItemType.COIN_MAGNET:
            if target >= 0:
                var steal_amount: int = mini(10, get_player(target).coins)
                add_coins(target, -steal_amount)
                add_coins(user, steal_amount)
        Enums.ItemType.GOLDEN_PIPE:
            get_player(user).active_effects.append("warp_to_star")
        Enums.ItemType.CHAOS_CARD:
            _trigger_chaos_event()
        Enums.ItemType.SLOW_DICE:
            if target >= 0:
                get_player(target).active_effects.append("slow_dice")

func _swap_board_positions(player_a: int, player_b: int) -> void:
    var temp_pos: int = get_player(player_a).board_position
    get_player(player_a).board_position = get_player(player_b).board_position
    get_player(player_b).board_position = temp_pos

func _trigger_chaos_event() -> void:
    var events: Array[String] = ["shuffle_coins", "shuffle_stars", "random_warp", "coin_rain"]
    var chosen: String = events[randi() % events.size()]
    match chosen:
        "shuffle_coins":
            var total_coins: int = 0
            for player: PlayerData in players:
                total_coins += player.coins
            var per_player: int = total_coins / players.size()
            for player: PlayerData in players:
                player.coins = per_player
        "coin_rain":
            for player: PlayerData in players:
                add_coins(player.player_index, randi_range(5, 15))

func get_rankings() -> Array[Dictionary]:
    var rankings: Array[Dictionary] = []
    for player: PlayerData in players:
        rankings.append({
            "index": player.player_index,
            "stars": player.stars,
            "coins": player.coins,
            "name": player.character.character_name
        })
    rankings.sort_custom(func(a: Dictionary, b: Dictionary) -> bool:
        if a["stars"] != b["stars"]:
            return a["stars"] > b["stars"]
        return a["coins"] > b["coins"]
    )
    return rankings
```

---

## Player Data (PlayerData.gd)

```gdscript
extends Resource
class_name PlayerData

var player_index: int = 0
var is_human: bool = true
var character: CharacterConfig
var ai_difficulty: Enums.AIDifficulty = Enums.AIDifficulty.NORMAL
var ai_personality: Enums.AIPersonality = Enums.AIPersonality.BALANCED

# Board state
var board_position: int = 0
var coins: int = 10
var stars: int = 0
var items: Array[ItemConfig] = []
var active_effects: Array[String] = []

# Minigame state
var minigame_score: int = 0
var minigame_placement: int = 0

# Statistics
var stats: Dictionary = {
    "minigame_wins": 0,
    "total_coins_earned": 0,
    "events_triggered": 0,
    "items_used": 0,
    "spaces_moved": 0
}
```

---

## Celebration Manager (CelebrationManager.gd)

```gdscript
extends Node
class_name CelebrationManagerClass

signal celebration_started(celebration_type: String)
signal celebration_ended()

var screen_shake_node: Node2D = null
var confetti_scene: PackedScene = preload("res://scenes/effects/Confetti.tscn")

func play_minigame_win(winner_position: Vector2) -> void:
    celebration_started.emit("minigame_win")
    _spawn_confetti(winner_position, 30)
    _screen_shake(8.0, 0.3)
    AudioManager.play_sfx("fanfare")
    await get_tree().create_timer(3.0).timeout
    celebration_ended.emit()

func play_star_earned(position: Vector2) -> void:
    celebration_started.emit("star_earned")
    _spawn_confetti(position, 50)
    _screen_shake(5.0, 0.2)
    AudioManager.play_sfx("star_chime")
    await get_tree().create_timer(4.0).timeout
    celebration_ended.emit()

func play_final_victory(winner_index: int) -> void:
    celebration_started.emit("final_victory")
    _spawn_confetti(Vector2(640, 360), 100)
    _screen_shake(12.0, 0.5)
    AudioManager.play_sfx("victory_theme")
    await get_tree().create_timer(10.0).timeout
    celebration_ended.emit()

func play_item_effect(position: Vector2, item_type: Enums.ItemType) -> void:
    celebration_started.emit("item_effect")
    _screen_shake(3.0, 0.15)
    AudioManager.play_sfx("item_use")
    await get_tree().create_timer(2.0).timeout
    celebration_ended.emit()

func _spawn_confetti(position: Vector2, count: int) -> void:
    for i: int in range(count):
        var confetti: Node2D = confetti_scene.instantiate() as Node2D
        confetti.position = position + Vector2(randf_range(-50, 50), randf_range(-50, 50))
        get_tree().root.add_child(confetti)

func _screen_shake(intensity: float, duration: float) -> void:
    if screen_shake_node == null:
        return
    var original_pos: Vector2 = screen_shake_node.position
    var shake_timer: float = 0.0
    while shake_timer < duration:
        var offset: Vector2 = Vector2(
            randf_range(-intensity, intensity),
            randf_range(-intensity, intensity)
        )
        screen_shake_node.position = original_pos + offset
        shake_timer += get_process_delta_time()
        await get_tree().process_frame
    screen_shake_node.position = original_pos
```

---

## Scoreboard UI (ScoreboardUI.gd)

```gdscript
extends Control
class_name ScoreboardUI

@onready var player_panels: Array[Control] = [
    $Player1Panel, $Player2Panel, $Player3Panel, $Player4Panel
]

var _tween: Tween = null

func _ready() -> void:
    PlayerManager.coins_changed.connect(_on_coins_changed)
    PlayerManager.stars_changed.connect(_on_stars_changed)
    GameManager.phase_changed.connect(_on_phase_changed)
    _refresh_all()

func _refresh_all() -> void:
    for i: int in range(PlayerManager.get_player_count()):
        _update_panel(i)

    # Hide unused panels
    for i: int in range(PlayerManager.get_player_count(), player_panels.size()):
        player_panels[i].visible = false

func _update_panel(player_index: int) -> void:
    var panel: Control = player_panels[player_index]
    var player: PlayerData = PlayerManager.get_player(player_index)
    if player == null:
        return

    var name_label: Label = panel.get_node("NameLabel") as Label
    var coins_label: Label = panel.get_node("CoinsLabel") as Label
    var stars_label: Label = panel.get_node("StarsLabel") as Label
    var avatar: TextureRect = panel.get_node("Avatar") as TextureRect

    name_label.text = player.character.character_name
    coins_label.text = str(player.coins)
    stars_label.text = str(player.stars)
    avatar.texture = player.character.token_texture

    # Colour-code panel
    var style: StyleBoxFlat = StyleBoxFlat.new()
    style.bg_color = player.character.color
    style.bg_color.a = 0.3
    panel.add_theme_stylebox_override("panel", style)

func _on_coins_changed(player_index: int, new_amount: int, delta: int) -> void:
    _update_panel(player_index)
    _animate_value_change(player_index, "coins", delta)

func _on_stars_changed(player_index: int, new_amount: int) -> void:
    _update_panel(player_index)
    _animate_value_change(player_index, "stars", 1)

func _animate_value_change(player_index: int, stat_type: String, delta: int) -> void:
    var panel: Control = player_panels[player_index]
    var label_name: String = "CoinsLabel" if stat_type == "coins" else "StarsLabel"
    var label: Label = panel.get_node(label_name) as Label

    # Pop animation
    if _tween != null:
        _tween.kill()
    _tween = create_tween()
    _tween.tween_property(label, "scale", Vector2(1.3, 1.3), 0.1)
    _tween.tween_property(label, "scale", Vector2(1.0, 1.0), 0.2)

    # Colour flash
    if delta > 0:
        label.modulate = Color.GREEN
    elif delta < 0:
        label.modulate = Color.RED
    _tween.tween_property(label, "modulate", Color.WHITE, 0.5)

func _on_phase_changed(new_phase: Enums.GamePhase) -> void:
    match new_phase:
        Enums.GamePhase.MINIGAME_PLAYING:
            _minimize()
        Enums.GamePhase.BOARD_TURN:
            _maximize()

func _minimize() -> void:
    var tween: Tween = create_tween()
    tween.tween_property(self, "scale", Vector2(0.6, 0.6), 0.3)

func _maximize() -> void:
    var tween: Tween = create_tween()
    tween.tween_property(self, "scale", Vector2(1.0, 1.0), 0.3)
```

---

## Results Screen UI (ResultsUI.gd)

```gdscript
extends Control
class_name ResultsUI

signal results_acknowledged()

@export var reveal_delay: float = 0.5

@onready var results_container: VBoxContainer = $ResultsContainer
@onready var title_label: Label = $TitleLabel
@onready var continue_button: Button = $ContinueButton

var _result_labels: Array[Label] = []

func _ready() -> void:
    continue_button.pressed.connect(func() -> void: results_acknowledged.emit())
    visible = false

func show_minigame_results(results: Array[Dictionary]) -> void:
    title_label.text = "MINIGAME RESULTS"
    _clear_results()
    visible = true

    for i: int in range(results.size()):
        await get_tree().create_timer(reveal_delay).timeout
        _add_result_row(results[i], i + 1)

    continue_button.visible = true

func show_final_results(rankings: Array[Dictionary]) -> void:
    title_label.text = "FINAL STANDINGS"
    _clear_results()
    visible = true

    # Reverse reveal (4th to 1st for drama)
    var reversed: Array[Dictionary] = rankings.duplicate()
    reversed.reverse()

    for i: int in range(reversed.size()):
        await get_tree().create_timer(1.0).timeout
        var rank: int = rankings.size() - i
        _add_final_result_row(reversed[i], rank)

    continue_button.visible = true

func _add_result_row(result: Dictionary, placement: int) -> void:
    var row: HBoxContainer = HBoxContainer.new()

    var placement_label: Label = Label.new()
    var suffix: String = "th"
    if placement == 1:
        suffix = "st"
    elif placement == 2:
        suffix = "nd"
    elif placement == 3:
        suffix = "rd"
    placement_label.text = str(placement) + suffix

    var player: PlayerData = PlayerManager.get_player(result["player_index"] as int)
    var name_label: Label = Label.new()
    name_label.text = player.character.character_name

    var score_label: Label = Label.new()
    score_label.text = "Score: " + str(result["score"])

    var coin_label: Label = Label.new()
    var coin_awards: Array[int] = [
        GameManager.config.first_place_coins,
        GameManager.config.second_place_coins,
        GameManager.config.third_place_coins,
        GameManager.config.fourth_place_coins
    ]
    var coins: int = coin_awards[placement - 1] if placement <= coin_awards.size() else 0
    coin_label.text = "+" + str(coins) + " coins"

    row.add_child(placement_label)
    row.add_child(name_label)
    row.add_child(score_label)
    row.add_child(coin_label)

    results_container.add_child(row)
    _result_labels.append(placement_label)

    # Entrance animation
    row.modulate.a = 0.0
    var tween: Tween = create_tween()
    tween.tween_property(row, "modulate:a", 1.0, 0.3)

func _add_final_result_row(result: Dictionary, rank: int) -> void:
    var row: HBoxContainer = HBoxContainer.new()
    var player: PlayerData = PlayerManager.get_player(result["index"] as int)

    var rank_label: Label = Label.new()
    rank_label.text = str(rank) + ". "

    var name_label: Label = Label.new()
    name_label.text = player.character.character_name

    var stars_label: Label = Label.new()
    stars_label.text = str(result["stars"]) + " Stars"

    var coins_label: Label = Label.new()
    coins_label.text = str(result["coins"]) + " Coins"

    row.add_child(rank_label)
    row.add_child(name_label)
    row.add_child(stars_label)
    row.add_child(coins_label)
    results_container.add_child(row)

    # Dramatic reveal animation
    row.modulate.a = 0.0
    row.scale = Vector2(1.5, 1.5)
    var tween: Tween = create_tween()
    tween.set_parallel(true)
    tween.tween_property(row, "modulate:a", 1.0, 0.5)
    tween.tween_property(row, "scale", Vector2(1.0, 1.0), 0.5).set_ease(Tween.EASE_OUT).set_trans(Tween.TRANS_ELASTIC)

func _clear_results() -> void:
    for child: Node in results_container.get_children():
        child.queue_free()
    _result_labels.clear()
    continue_button.visible = false
```

---

## UI Scene Trees

### Scoreboard (ScoreboardUI.tscn)

```
ScoreboardUI (Control)
+-- Player1Panel (PanelContainer)
|   +-- Avatar (TextureRect)
|   +-- NameLabel (Label)
|   +-- CoinsLabel (Label)
|   +-- StarsLabel (Label)
+-- Player2Panel (PanelContainer)
+-- Player3Panel (PanelContainer)
+-- Player4Panel (PanelContainer)
```

### Results Screen (ResultsUI.tscn)

```
ResultsUI (Control)
+-- TitleLabel (Label)
+-- ResultsContainer (VBoxContainer)
+-- ContinueButton (Button)
```

---

## Bonus Star System

At game end, bonus stars are awarded based on session statistics:

| Bonus Star | Criteria | Stat Key |
|-----------|----------|----------|
| Minigame Star | Most minigame wins | `minigame_wins` |
| Coin Star | Most total coins earned | `total_coins_earned` |
| Event Star | Most event spaces landed on | `events_triggered` |

Bonus stars can change final rankings dramatically, creating tension at the end of each session.

---

## Testing Checklist

### Player Manager / Economy
- [ ] Players can be added (human and AI) up to max
- [ ] Starting coins set correctly from config
- [ ] Coins add/subtract correctly with floor at 0
- [ ] Stars add correctly
- [ ] Items can be given up to max per player
- [ ] Item effects apply correctly (mushroom, shield, steal, etc.)
- [ ] Rankings sort by stars first, then coins
- [ ] Statistics track correctly across turns

### Celebrations
- [ ] Minigame win celebration plays confetti and sound
- [ ] Star earned celebration plays with correct effects
- [ ] Final victory celebration is appropriately dramatic
- [ ] Screen shake works without breaking camera position
- [ ] Celebrations have correct duration before auto-ending

### Scoreboard UI
- [ ] All player panels display correct names, coins, stars
- [ ] Unused panels hidden when fewer than 4 players
- [ ] Coin changes animate with pop effect
- [ ] Star changes animate with pop effect
- [ ] Green flash for gains, red flash for losses
- [ ] Scoreboard minimizes during minigames
- [ ] Scoreboard maximizes during board turns

### Results Screen
- [ ] Minigame results reveal sequentially with correct placements
- [ ] Final results reveal in reverse order (4th to 1st)
- [ ] Dramatic animation on final results reveal
- [ ] Continue button appears after all results shown
- [ ] Bonus stars displayed in final results

---

*This document covers metagame systems for party games in Godot 4.6 / 4.7. See the gameplay file for core systems, board mechanics, minigames, and AI.*
