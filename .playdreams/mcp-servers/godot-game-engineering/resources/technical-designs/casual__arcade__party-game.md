# Party Game Technical Design Document (Godot 4.6 / 4.7)

> **Related:** See [casual__arcade__party-game_metagame.md](casual__arcade__party-game_metagame.md) for player management, economy, celebrations, scoreboard UI, and results screen systems.

## Overview

This document provides a complete technical specification for implementing a party game in Godot 4.6 / 4.7. It covers:

- Board game mechanics with dice, spaces, items, and stars
- Minigame framework with rotation, selection, and scoring
- AI opponent system with difficulty levels
- Session management

---

## Architecture

### Design Principles

1. **Modular Minigames**: Each minigame is a self-contained scene with a standard interface
2. **Signal-Based Events**: Loose coupling between board, minigames, and UI
3. **Data-Driven Configuration**: Board layouts, minigame lists, and scoring in resources
4. **State Machine Core**: Game flow managed by a central state machine
5. **Player Abstraction**: Human and AI players share the same interface

### Recommended Directory Structure

```
your_party_game/
+-- config/
|   +-- game_config.tres
|   +-- boards/
|   |   +-- tropical_island.tres
|   |   +-- haunted_mansion.tres
|   +-- minigames/
|   |   +-- button_blitz.tres
|   |   +-- obstacle_dash.tres
|   |   +-- coin_scramble.tres
|   +-- items/
|   |   +-- mushroom.tres
|   |   +-- warp_pipe.tres
|   +-- characters/
|       +-- character_red.tres
|       +-- character_blue.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- PlayerManager.gd
|   |   +-- MinigameManager.gd
|   |   +-- AudioManager.gd
|   +-- board/
|   |   +-- BoardController.gd
|   |   +-- BoardSpace.gd
|   |   +-- Dice.gd
|   |   +-- BoardToken.gd
|   |   +-- StarSpace.gd
|   +-- minigames/
|   |   +-- MinigameBase.gd
|   |   +-- MinigameLoader.gd
|   |   +-- minigame_types/
|   |       +-- ReflexMinigame.gd
|   |       +-- RacingMinigame.gd
|   |       +-- CollectionMinigame.gd
|   |       +-- SurvivalMinigame.gd
|   |       +-- PuzzleMinigame.gd
|   +-- players/
|   |   +-- PlayerBase.gd
|   |   +-- HumanPlayer.gd
|   |   +-- AIPlayer.gd
|   |   +-- PlayerData.gd
|   +-- items/
|   |   +-- ItemBase.gd
|   |   +-- ItemInventory.gd
|   +-- ui/
|   |   +-- ScoreboardUI.gd
|   |   +-- DiceUI.gd
|   |   +-- MinigameInstructionUI.gd
|   |   +-- ResultsUI.gd
|   |   +-- TurnIndicatorUI.gd
|   +-- effects/
|       +-- CelebrationManager.gd
|       +-- ScreenShake.gd
+-- scenes/
|   +-- Main.tscn
|   +-- board/
|   |   +-- BoardMap.tscn
|   |   +-- BoardSpace.tscn
|   |   +-- Dice.tscn
|   +-- minigames/
|   |   +-- button_blitz/
|   |   |   +-- ButtonBlitz.tscn
|   |   +-- obstacle_dash/
|   |   |   +-- ObstacleDash.tscn
|   |   +-- coin_scramble/
|   |       +-- CoinScramble.tscn
|   +-- characters/
|   +-- ui/
+-- assets/
    +-- sprites/
    +-- audio/
    +-- fonts/
```

### Autoload Order

```gdscript
AudioManager = "res://scripts/autoload/AudioManager.gd"
PlayerManager = "res://scripts/autoload/PlayerManager.gd"
GameManager = "res://scripts/autoload/GameManager.gd"
MinigameManager = "res://scripts/autoload/MinigameManager.gd"
```

---

## Data Structures

### Enums

```gdscript
class_name Enums

enum GamePhase {
    MENU,
    CHARACTER_SELECT,
    BOARD_SETUP,
    BOARD_TURN,
    DICE_ROLL,
    TOKEN_MOVING,
    SPACE_EVENT,
    MINIGAME_SELECT,
    MINIGAME_INSTRUCTION,
    MINIGAME_PLAYING,
    MINIGAME_RESULTS,
    BONUS_EVENT,
    GAME_END,
    FINAL_RESULTS
}

enum SpaceType {
    BLUE,
    RED,
    EVENT,
    ITEM,
    STAR,
    WARP,
    BATTLE,
    SHOP,
    BOSS,
    START
}

enum MinigameType {
    FREE_FOR_ALL,
    ONE_VS_THREE,
    TWO_VS_TWO,
    DUEL,
    BATTLE,
    COOP,
    BOSS
}

enum MinigameCategory {
    REFLEX,
    RACING,
    PUZZLE,
    RHYTHM,
    TRIVIA,
    SURVIVAL,
    COLLECTION,
    AIM,
    MEMORY,
    DEXTERITY
}

enum ItemType {
    MUSHROOM,
    WARP_PIPE,
    STAR_STEAL,
    SHIELD,
    COIN_MAGNET,
    GOLDEN_PIPE,
    CHAOS_CARD,
    SLOW_DICE
}

enum AIPersonality {
    FRIENDLY,
    BALANCED,
    AGGRESSIVE,
    CHAOTIC,
    STRATEGIC
}

enum AIDifficulty {
    EASY,
    NORMAL,
    HARD,
    EXPERT
}
```

### Game Configuration Resource

```gdscript
extends Resource
class_name GameConfig

@export var game_name: String = "Party Game"
@export var max_players: int = 4
@export var min_players: int = 2

# Session settings
@export var default_turn_count: int = 15
@export var turn_count_options: Array[int] = [10, 15, 20, 30]
@export var bonus_turns_start: int = 5  # Last N turns get bonus events

# Economy
@export var starting_coins: int = 10
@export var blue_space_coins: int = 3
@export var red_space_coins: int = -3
@export var star_cost: int = 20

# Minigame rewards
@export var first_place_coins: int = 10
@export var second_place_coins: int = 5
@export var third_place_coins: int = 2
@export var fourth_place_coins: int = 0

# Items
@export var max_items_per_player: int = 2

# Timing
@export var dice_roll_duration: float = 1.5
@export var token_move_speed: float = 0.3  # seconds per space
@export var instruction_display_time: float = 5.0
@export var results_display_time: float = 4.0
```

### Board Configuration Resource

```gdscript
extends Resource
class_name BoardConfig

@export var board_name: String = "Board"
@export var board_theme: String = "tropical"
@export var spaces: Array[BoardSpaceConfig] = []
@export var star_positions: Array[int] = []  # Indices of star-eligible spaces
@export var start_position: int = 0
@export var is_loop: bool = true  # Does the board loop back to start?
@export var branch_points: Array[BranchConfig] = []  # Fork locations
```

```gdscript
extends Resource
class_name BoardSpaceConfig

@export var space_type: Enums.SpaceType = Enums.SpaceType.BLUE
@export var position: Vector2 = Vector2.ZERO
@export var connections: Array[int] = []  # Indices of connected spaces
@export var event_id: String = ""  # For event spaces
@export var shop_items: Array[ItemConfig] = []  # For shop spaces
```

```gdscript
extends Resource
class_name BranchConfig

@export var fork_space_index: int = 0
@export var path_a_indices: Array[int] = []
@export var path_b_indices: Array[int] = []
@export var merge_space_index: int = 0
```

### Minigame Configuration Resource

```gdscript
extends Resource
class_name MinigameConfig

@export var minigame_name: String = "Minigame"
@export var description: String = ""
@export var instruction_text: String = ""
@export var minigame_type: Enums.MinigameType = Enums.MinigameType.FREE_FOR_ALL
@export var category: Enums.MinigameCategory = Enums.MinigameCategory.REFLEX
@export var scene_path: String = ""
@export var duration: float = 30.0
@export var min_players: int = 2
@export var max_players: int = 4
@export var control_complexity: int = 1  # 1-4 scale
@export var icon: Texture2D
@export var preview_image: Texture2D
```

### Item Configuration Resource

```gdscript
extends Resource
class_name ItemConfig

@export var item_name: String = "Item"
@export var item_type: Enums.ItemType
@export var description: String = ""
@export var cost: int = 5
@export var rarity: float = 1.0  # Lower = rarer
@export var icon: Texture2D
@export var target_self: bool = false
@export var target_other: bool = false
@export var target_space: bool = false
```

### Character Configuration Resource

```gdscript
extends Resource
class_name CharacterConfig

@export var character_name: String = "Character"
@export var color: Color = Color.RED
@export var sprite_sheet: Texture2D
@export var token_texture: Texture2D
@export var voice_clips: Array[AudioStream] = []
@export var victory_animation: String = "dance"
@export var lose_animation: String = "sad"
```

---

## Core Systems

### 1. Game Manager (Autoload)

```gdscript
extends Node
class_name GameManagerClass

signal phase_changed(new_phase: Enums.GamePhase)
signal turn_started(turn_number: int, player_index: int)
signal turn_ended(turn_number: int)
signal game_started()
signal game_ended(final_rankings: Array[Dictionary])

@export var config: GameConfig

var current_phase: Enums.GamePhase = Enums.GamePhase.MENU
var current_turn: int = 0
var max_turns: int = 15
var current_player_index: int = 0
var player_order: Array[int] = []
var is_bonus_phase: bool = false

func start_game(turn_count: int, board: BoardConfig) -> void:
    max_turns = turn_count
    current_turn = 1
    current_player_index = 0
    player_order = _determine_player_order()
    _change_phase(Enums.GamePhase.BOARD_TURN)
    game_started.emit()

func _determine_player_order() -> Array[int]:
    var order: Array[int] = []
    for i: int in range(PlayerManager.get_player_count()):
        order.append(i)
    order.shuffle()
    return order

func _change_phase(new_phase: Enums.GamePhase) -> void:
    current_phase = new_phase
    phase_changed.emit(new_phase)

func advance_to_next_player() -> void:
    current_player_index += 1
    if current_player_index >= PlayerManager.get_player_count():
        current_player_index = 0
        _end_turn()
    else:
        _change_phase(Enums.GamePhase.DICE_ROLL)
        turn_started.emit(current_turn, player_order[current_player_index])

func _end_turn() -> void:
    turn_ended.emit(current_turn)
    current_turn += 1

    if current_turn > max_turns:
        _change_phase(Enums.GamePhase.GAME_END)
        _calculate_bonus_stars()
        return

    is_bonus_phase = current_turn > (max_turns - config.bonus_turns_start)

    # Select and start minigame after all players move
    _change_phase(Enums.GamePhase.MINIGAME_SELECT)

func _calculate_bonus_stars() -> void:
    var rankings: Array[Dictionary] = []
    var players: Array = PlayerManager.get_all_players()

    # Minigame Star: most minigame wins
    var most_wins_player: int = _get_stat_leader("minigame_wins")
    if most_wins_player >= 0:
        PlayerManager.add_stars(most_wins_player, 1)

    # Coin Star: most coins earned total
    var most_coins_player: int = _get_stat_leader("total_coins_earned")
    if most_coins_player >= 0:
        PlayerManager.add_stars(most_coins_player, 1)

    # Event Star: most event spaces landed
    var most_events_player: int = _get_stat_leader("events_triggered")
    if most_events_player >= 0:
        PlayerManager.add_stars(most_events_player, 1)

    # Build final rankings
    for i: int in range(players.size()):
        rankings.append({
            "player_index": i,
            "stars": players[i].stars,
            "coins": players[i].coins
        })

    rankings.sort_custom(func(a: Dictionary, b: Dictionary) -> bool:
        if a["stars"] != b["stars"]:
            return a["stars"] > b["stars"]
        return a["coins"] > b["coins"]
    )

    _change_phase(Enums.GamePhase.FINAL_RESULTS)
    game_ended.emit(rankings)

func _get_stat_leader(stat_name: String) -> int:
    var best_value: int = -1
    var best_player: int = -1
    var players: Array = PlayerManager.get_all_players()
    for i: int in range(players.size()):
        var value: int = players[i].stats.get(stat_name, 0)
        if value > best_value:
            best_value = value
            best_player = i
    return best_player

func get_current_player_id() -> int:
    return player_order[current_player_index]
```

### 2. Board Controller

```gdscript
extends Node2D
class_name BoardController

signal dice_rolled(player_index: int, value: int)
signal token_arrived(player_index: int, space_index: int)
signal space_event_triggered(player_index: int, space: BoardSpaceConfig)
signal star_available(player_index: int, space_index: int)
signal board_turn_complete()

@export var board_config: BoardConfig

var spaces: Array[BoardSpace] = []
var tokens: Array[BoardToken] = []
var current_star_index: int = -1
var _moving_token: BoardToken = null

func _ready() -> void:
    _setup_board()
    _place_star()

func _setup_board() -> void:
    for i: int in range(board_config.spaces.size()):
        var space_config: BoardSpaceConfig = board_config.spaces[i]
        var space_node: BoardSpace = preload("res://scenes/board/BoardSpace.tscn").instantiate()
        space_node.setup(i, space_config)
        space_node.position = space_config.position
        add_child(space_node)
        spaces.append(space_node)

func _place_star() -> void:
    if board_config.star_positions.is_empty():
        return
    var available: Array[int] = board_config.star_positions.duplicate()
    available.shuffle()
    current_star_index = available[0]
    spaces[current_star_index].set_has_star(true)

func spawn_token(player_index: int, character: CharacterConfig) -> void:
    var token: BoardToken = preload("res://scenes/board/BoardToken.tscn").instantiate() as BoardToken
    token.setup(player_index, character)
    token.position = spaces[board_config.start_position].position
    add_child(token)
    tokens.append(token)

func roll_dice(player_index: int) -> int:
    var player: PlayerData = PlayerManager.get_player(player_index)
    var min_val: int = 1
    var max_val: int = 6

    if "double_dice" in player.active_effects:
        max_val = 12
        player.active_effects.erase("double_dice")
    elif "slow_dice" in player.active_effects:
        max_val = 3
        player.active_effects.erase("slow_dice")

    var value: int = randi_range(min_val, max_val)
    dice_rolled.emit(player_index, value)
    return value

func move_token(player_index: int, spaces_to_move: int) -> void:
    var player: PlayerData = PlayerManager.get_player(player_index)
    var current_space: int = player.board_position
    _moving_token = tokens[player_index]

    for i: int in range(spaces_to_move):
        var next_space: int = _get_next_space(current_space)

        if _is_branch_point(current_space):
            if player.is_human:
                # Wait for player choice (handled by UI)
                return
            else:
                next_space = _ai_choose_branch(player_index, current_space)

        current_space = next_space
        var target_pos: Vector2 = spaces[current_space].position
        var tween: Tween = create_tween()
        tween.tween_property(_moving_token, "position", target_pos, GameManager.config.token_move_speed)
        await tween.finished

    player.board_position = current_space
    player.stats["spaces_moved"] = player.stats.get("spaces_moved", 0) + spaces_to_move
    token_arrived.emit(player_index, current_space)
    _process_space(player_index, current_space)

func _get_next_space(current: int) -> int:
    var connections: Array[int] = board_config.spaces[current].connections
    if connections.is_empty():
        if board_config.is_loop:
            return 0
        return current
    return connections[0]

func _is_branch_point(space_index: int) -> bool:
    return board_config.spaces[space_index].connections.size() > 1

func _ai_choose_branch(player_index: int, space_index: int) -> int:
    var connections: Array[int] = board_config.spaces[space_index].connections
    var player: PlayerData = PlayerManager.get_player(player_index)

    match player.ai_personality:
        Enums.AIPersonality.STRATEGIC:
            return _ai_find_path_toward_star(connections)
        Enums.AIPersonality.CHAOTIC:
            return connections[randi() % connections.size()]
        _:
            return connections[0]

func _ai_find_path_toward_star(connections: Array[int]) -> int:
    if current_star_index < 0:
        return connections[0]
    var best_connection: int = connections[0]
    var best_distance: float = INF
    for conn: int in connections:
        var dist: float = spaces[conn].position.distance_to(spaces[current_star_index].position)
        if dist < best_distance:
            best_distance = dist
            best_connection = conn
    return best_connection

func _process_space(player_index: int, space_index: int) -> void:
    var space_config: BoardSpaceConfig = board_config.spaces[space_index]
    var player: PlayerData = PlayerManager.get_player(player_index)

    match space_config.space_type:
        Enums.SpaceType.BLUE:
            var amount: int = GameManager.config.blue_space_coins
            if GameManager.is_bonus_phase:
                amount *= 2
            PlayerManager.add_coins(player_index, amount)

        Enums.SpaceType.RED:
            if "shield" in player.active_effects:
                player.active_effects.erase("shield")
            else:
                PlayerManager.add_coins(player_index, GameManager.config.red_space_coins)

        Enums.SpaceType.EVENT:
            _trigger_random_event(player_index)
            player.stats["events_triggered"] = player.stats.get("events_triggered", 0) + 1

        Enums.SpaceType.ITEM:
            _give_random_item(player_index)

        Enums.SpaceType.STAR:
            if space_index == current_star_index:
                star_available.emit(player_index, space_index)

        Enums.SpaceType.WARP:
            var warp_target: int = randi() % spaces.size()
            player.board_position = warp_target
            tokens[player_index].position = spaces[warp_target].position

    space_event_triggered.emit(player_index, space_config)
    board_turn_complete.emit()

func buy_star(player_index: int) -> bool:
    var player: PlayerData = PlayerManager.get_player(player_index)
    if player.coins >= GameManager.config.star_cost:
        PlayerManager.add_coins(player_index, -GameManager.config.star_cost)
        PlayerManager.add_stars(player_index, 1)
        spaces[current_star_index].set_has_star(false)
        _place_star()
        return true
    return false

func _trigger_random_event(player_index: int) -> void:
    var events: Array[String] = ["bonus_coins", "steal_coins", "gift_coins", "swap_position"]
    var chosen: String = events[randi() % events.size()]
    match chosen:
        "bonus_coins":
            PlayerManager.add_coins(player_index, randi_range(5, 15))
        "steal_coins":
            var target: int = _random_other_player(player_index)
            var amount: int = mini(5, PlayerManager.get_player(target).coins)
            PlayerManager.add_coins(target, -amount)
            PlayerManager.add_coins(player_index, amount)
        "gift_coins":
            for i: int in range(PlayerManager.get_player_count()):
                PlayerManager.add_coins(i, 5)

func _give_random_item(player_index: int) -> void:
    # Weighted random item selection
    var item_weights: Array[Dictionary] = [
        {"type": Enums.ItemType.MUSHROOM, "weight": 30},
        {"type": Enums.ItemType.SHIELD, "weight": 25},
        {"type": Enums.ItemType.COIN_MAGNET, "weight": 20},
        {"type": Enums.ItemType.SLOW_DICE, "weight": 15},
        {"type": Enums.ItemType.WARP_PIPE, "weight": 10},
        {"type": Enums.ItemType.STAR_STEAL, "weight": 3},
        {"type": Enums.ItemType.GOLDEN_PIPE, "weight": 2},
        {"type": Enums.ItemType.CHAOS_CARD, "weight": 5},
    ]

    # Trailing player bonus: increase rare item chance
    var rank: int = _get_player_rank(player_index)
    if rank >= PlayerManager.get_player_count() - 1:
        for w: Dictionary in item_weights:
            if w["type"] in [Enums.ItemType.STAR_STEAL, Enums.ItemType.GOLDEN_PIPE]:
                w["weight"] = w["weight"] * 3

    var total_weight: int = 0
    for w: Dictionary in item_weights:
        total_weight += w["weight"] as int
    var roll: int = randi() % total_weight
    var cumulative: int = 0
    for w: Dictionary in item_weights:
        cumulative += w["weight"] as int
        if roll < cumulative:
            # Find matching ItemConfig and give to player
            break

func _get_player_rank(player_index: int) -> int:
    var rankings: Array[Dictionary] = PlayerManager.get_rankings()
    for i: int in range(rankings.size()):
        if rankings[i]["index"] == player_index:
            return i
    return 0

func _random_other_player(exclude: int) -> int:
    var others: Array[int] = []
    for i: int in range(PlayerManager.get_player_count()):
        if i != exclude:
            others.append(i)
    return others[randi() % others.size()]
```

### 3. Minigame Manager (Autoload)

```gdscript
extends Node
class_name MinigameManagerClass

signal minigame_selected(config: MinigameConfig)
signal minigame_started(config: MinigameConfig)
signal minigame_ended(results: Array[Dictionary])
signal instruction_phase_started(config: MinigameConfig)

var available_minigames: Array[MinigameConfig] = []
var played_minigames: Array[String] = []
var current_minigame: MinigameConfig = null
var current_minigame_scene: Node = null

func _ready() -> void:
    _load_minigame_configs()

func _load_minigame_configs() -> void:
    var config_dir: String = "res://config/minigames/"
    var dir: DirAccess = DirAccess.open(config_dir)
    if dir == null:
        return
    dir.list_dir_begin()
    var file_name: String = dir.get_next()
    while file_name != "":
        if file_name.ends_with(".tres"):
            var config: MinigameConfig = load(config_dir + file_name) as MinigameConfig
            if config != null:
                available_minigames.append(config)
        file_name = dir.get_next()
    dir.list_dir_end()

func select_random_minigame() -> MinigameConfig:
    var unplayed: Array[MinigameConfig] = []
    for mg: MinigameConfig in available_minigames:
        if mg.minigame_name not in played_minigames:
            unplayed.append(mg)

    if unplayed.is_empty():
        played_minigames.clear()
        unplayed = available_minigames.duplicate()

    var chosen: MinigameConfig = unplayed[randi() % unplayed.size()]
    current_minigame = chosen
    played_minigames.append(chosen.minigame_name)
    minigame_selected.emit(chosen)
    return chosen

func get_vote_options(count: int = 3) -> Array[MinigameConfig]:
    var options: Array[MinigameConfig] = []
    var pool: Array[MinigameConfig] = available_minigames.duplicate()
    pool.shuffle()
    for i: int in range(mini(count, pool.size())):
        options.append(pool[i])
    return options

func start_minigame() -> void:
    if current_minigame == null:
        return

    instruction_phase_started.emit(current_minigame)
    await get_tree().create_timer(GameManager.config.instruction_display_time).timeout

    var scene: PackedScene = load(current_minigame.scene_path) as PackedScene
    current_minigame_scene = scene.instantiate()
    get_tree().root.add_child(current_minigame_scene)

    if current_minigame_scene.has_method("start_minigame"):
        current_minigame_scene.call("start_minigame", PlayerManager.get_all_players())

    minigame_started.emit(current_minigame)

func end_minigame(results: Array[Dictionary]) -> void:
    # results = [{ "player_index": 0, "score": 10, "placement": 1 }, ...]
    _award_coins(results)
    _update_stats(results)

    if current_minigame_scene != null:
        current_minigame_scene.queue_free()
        current_minigame_scene = null

    current_minigame = null
    minigame_ended.emit(results)

func _award_coins(results: Array[Dictionary]) -> void:
    var coin_awards: Array[int] = [
        GameManager.config.first_place_coins,
        GameManager.config.second_place_coins,
        GameManager.config.third_place_coins,
        GameManager.config.fourth_place_coins
    ]

    for result: Dictionary in results:
        var placement: int = result["placement"] as int
        if placement > 0 and placement <= coin_awards.size():
            var coins: int = coin_awards[placement - 1]
            if GameManager.is_bonus_phase:
                coins *= 2
            PlayerManager.add_coins(result["player_index"] as int, coins)

func _update_stats(results: Array[Dictionary]) -> void:
    for result: Dictionary in results:
        if result["placement"] == 1:
            var player: PlayerData = PlayerManager.get_player(result["player_index"] as int)
            player.stats["minigame_wins"] = player.stats.get("minigame_wins", 0) + 1
```

### 4. Minigame Base Class

```gdscript
extends Node2D
class_name MinigameBase

signal minigame_finished(results: Array[Dictionary])

@export var config: MinigameConfig

var players: Array[PlayerData] = []
var scores: Dictionary = {}  # player_index -> score
var timer: float = 0.0
var is_active: bool = false
var is_finished: bool = false

func start_minigame(player_list: Array[PlayerData]) -> void:
    players = player_list
    for player: PlayerData in players:
        scores[player.player_index] = 0
    timer = config.duration
    is_active = true
    _on_minigame_start()

func _process(delta: float) -> void:
    if not is_active:
        return

    timer -= delta
    if timer <= 0.0:
        finish_minigame()

func _on_minigame_start() -> void:
    # Override in subclass
    pass

func add_score(player_index: int, amount: int) -> void:
    if player_index in scores:
        scores[player_index] += amount

func finish_minigame() -> void:
    if is_finished:
        return
    is_finished = true
    is_active = false

    var results: Array[Dictionary] = _calculate_results()
    minigame_finished.emit(results)
    MinigameManager.end_minigame(results)

func _calculate_results() -> Array[Dictionary]:
    var sorted_scores: Array[Dictionary] = []
    for player_index: int in scores:
        sorted_scores.append({
            "player_index": player_index,
            "score": scores[player_index]
        })

    sorted_scores.sort_custom(func(a: Dictionary, b: Dictionary) -> bool:
        return a["score"] > b["score"]
    )

    var results: Array[Dictionary] = []
    for i: int in range(sorted_scores.size()):
        sorted_scores[i]["placement"] = i + 1
        results.append(sorted_scores[i])

    return results

func get_time_remaining() -> float:
    return maxf(0.0, timer)
```

### 5. Example Minigame: Coin Scramble

```gdscript
extends MinigameBase

var coin_scene: PackedScene = preload("res://scenes/minigames/coin_scramble/Coin.tscn")
var player_characters: Dictionary = {}  # player_index -> CharacterBody2D
var arena_bounds: Rect2 = Rect2(-400, -300, 800, 600)
var coin_spawn_timer: float = 0.0
var coin_spawn_interval: float = 0.5

func _on_minigame_start() -> void:
    _spawn_player_characters()
    _spawn_initial_coins()

func _spawn_player_characters() -> void:
    var spawn_positions: Array[Vector2] = [
        Vector2(-200, 0), Vector2(200, 0),
        Vector2(0, -200), Vector2(0, 200)
    ]

    for i: int in range(players.size()):
        var character: CharacterBody2D = _create_player_character(players[i])
        character.position = spawn_positions[i]
        add_child(character)
        player_characters[players[i].player_index] = character

func _create_player_character(player: PlayerData) -> CharacterBody2D:
    var character: CharacterBody2D = CharacterBody2D.new()
    var sprite: Sprite2D = Sprite2D.new()
    sprite.texture = player.character.token_texture
    character.add_child(sprite)

    var collision: CollisionShape2D = CollisionShape2D.new()
    var shape: CircleShape2D = CircleShape2D.new()
    shape.radius = 16.0
    collision.shape = shape
    character.add_child(collision)

    var area: Area2D = Area2D.new()
    var area_collision: CollisionShape2D = CollisionShape2D.new()
    var area_shape: CircleShape2D = CircleShape2D.new()
    area_shape.radius = 24.0
    area_collision.shape = area_shape
    area.add_child(area_collision)
    character.add_child(area)
    area.area_entered.connect(_on_coin_collected.bind(player.player_index))

    character.set_meta("player_index", player.player_index)
    return character

func _process(delta: float) -> void:
    super._process(delta)
    if not is_active:
        return

    _handle_player_input(delta)
    _handle_ai_movement(delta)

    coin_spawn_timer += delta
    if coin_spawn_timer >= coin_spawn_interval:
        coin_spawn_timer = 0.0
        _spawn_coin()

func _handle_player_input(delta: float) -> void:
    for player: PlayerData in players:
        if not player.is_human:
            continue
        var character: CharacterBody2D = player_characters.get(player.player_index)
        if character == null:
            continue

        var input_dir: Vector2 = Vector2.ZERO
        # Player 1 input (extend for multiple local players)
        if player.player_index == 0:
            input_dir = Input.get_vector("ui_left", "ui_right", "ui_up", "ui_down")

        character.velocity = input_dir * 300.0
        character.move_and_slide()

func _handle_ai_movement(delta: float) -> void:
    for player: PlayerData in players:
        if player.is_human:
            continue
        var character: CharacterBody2D = player_characters.get(player.player_index)
        if character == null:
            continue

        var target: Node2D = _find_nearest_coin(character.position)
        if target != null:
            var direction: Vector2 = (target.position - character.position).normalized()
            var speed: float = _get_ai_speed(player.ai_difficulty)
            character.velocity = direction * speed
            character.move_and_slide()

func _find_nearest_coin(from: Vector2) -> Node2D:
    var nearest: Node2D = null
    var nearest_dist: float = INF
    for child: Node in get_children():
        if child.is_in_group("coins"):
            var dist: float = from.distance_to(child.position)
            if dist < nearest_dist:
                nearest_dist = dist
                nearest = child
    return nearest

func _get_ai_speed(difficulty: Enums.AIDifficulty) -> float:
    match difficulty:
        Enums.AIDifficulty.EASY:
            return 200.0
        Enums.AIDifficulty.NORMAL:
            return 260.0
        Enums.AIDifficulty.HARD:
            return 290.0
        Enums.AIDifficulty.EXPERT:
            return 310.0
    return 260.0

func _spawn_initial_coins() -> void:
    for i: int in range(10):
        _spawn_coin()

func _spawn_coin() -> void:
    var coin: Area2D = coin_scene.instantiate() as Area2D
    coin.position = Vector2(
        randf_range(arena_bounds.position.x, arena_bounds.end.x),
        randf_range(arena_bounds.position.y, arena_bounds.end.y)
    )
    coin.add_to_group("coins")

    # 10% chance of golden coin (3x value)
    var is_golden: bool = randf() < 0.1
    if is_golden:
        coin.set_meta("value", 3)
    else:
        coin.set_meta("value", 1)

    add_child(coin)

func _on_coin_collected(area: Area2D, player_index: int) -> void:
    if area.is_in_group("coins"):
        var value: int = area.get_meta("value", 1) as int
        add_score(player_index, value)
        area.queue_free()
```

### 6. Dice System

```gdscript
extends Node2D
class_name DiceController

signal roll_started()
signal roll_finished(value: int)

@export var roll_duration: float = 1.5
@export var spin_speed: float = 20.0

var is_rolling: bool = false
var roll_timer: float = 0.0
var final_value: int = 1
var display_value: int = 1

@onready var label: Label = $ValueLabel
@onready var sprite: Sprite2D = $DiceSprite
@onready var animation_player: AnimationPlayer = $AnimationPlayer

func roll(min_val: int = 1, max_val: int = 6) -> void:
    final_value = randi_range(min_val, max_val)
    is_rolling = true
    roll_timer = 0.0
    roll_started.emit()

    if animation_player.has_animation("roll"):
        animation_player.play("roll")

func _process(delta: float) -> void:
    if not is_rolling:
        return

    roll_timer += delta

    # Show random values during roll
    var speed_factor: float = 1.0 - (roll_timer / roll_duration)
    if speed_factor > 0.1:
        display_value = randi_range(1, 6)
        label.text = str(display_value)

    if roll_timer >= roll_duration:
        is_rolling = false
        display_value = final_value
        label.text = str(final_value)
        roll_finished.emit(final_value)
```

### 7. AI Player Controller

```gdscript
extends Node
class_name AIPlayerController

var player_data: PlayerData
var reaction_time_range: Vector2 = Vector2(0.3, 0.8)
var accuracy: float = 0.7

func setup(data: PlayerData) -> void:
    player_data = data
    match data.ai_difficulty:
        Enums.AIDifficulty.EASY:
            reaction_time_range = Vector2(0.5, 0.8)
            accuracy = 0.45
        Enums.AIDifficulty.NORMAL:
            reaction_time_range = Vector2(0.3, 0.5)
            accuracy = 0.65
        Enums.AIDifficulty.HARD:
            reaction_time_range = Vector2(0.15, 0.3)
            accuracy = 0.85
        Enums.AIDifficulty.EXPERT:
            reaction_time_range = Vector2(0.1, 0.2)
            accuracy = 0.95

func decide_item_use() -> Dictionary:
    if player_data.items.is_empty():
        return {}

    match player_data.ai_personality:
        Enums.AIPersonality.AGGRESSIVE:
            return _aggressive_item_strategy()
        Enums.AIPersonality.FRIENDLY:
            return _defensive_item_strategy()
        Enums.AIPersonality.STRATEGIC:
            return _strategic_item_strategy()
        Enums.AIPersonality.CHAOTIC:
            return _chaotic_item_strategy()
        _:
            return _balanced_item_strategy()

func _aggressive_item_strategy() -> Dictionary:
    for i: int in range(player_data.items.size()):
        var item: ItemConfig = player_data.items[i]
        if item.target_other:
            var leader: int = _find_leader()
            if leader != player_data.player_index:
                return {"item_index": i, "target": leader}
    return {}

func _defensive_item_strategy() -> Dictionary:
    for i: int in range(player_data.items.size()):
        var item: ItemConfig = player_data.items[i]
        if item.target_self:
            return {"item_index": i, "target": player_data.player_index}
    return {}

func _strategic_item_strategy() -> Dictionary:
    var my_rank: int = _get_my_rank()
    if my_rank <= 1:
        return _defensive_item_strategy()
    else:
        return _aggressive_item_strategy()

func _chaotic_item_strategy() -> Dictionary:
    if player_data.items.is_empty():
        return {}
    var random_item: int = randi() % player_data.items.size()
    var random_target: int = randi() % PlayerManager.get_player_count()
    return {"item_index": random_item, "target": random_target}

func _balanced_item_strategy() -> Dictionary:
    if randf() > 0.5:
        return _aggressive_item_strategy()
    return _defensive_item_strategy()

func _find_leader() -> int:
    var rankings: Array[Dictionary] = PlayerManager.get_rankings()
    if rankings.is_empty():
        return 0
    return rankings[0]["index"] as int

func _get_my_rank() -> int:
    var rankings: Array[Dictionary] = PlayerManager.get_rankings()
    for i: int in range(rankings.size()):
        if rankings[i]["index"] == player_data.player_index:
            return i
    return 0

func decide_star_purchase() -> bool:
    if player_data.coins < GameManager.config.star_cost:
        return false

    match player_data.ai_personality:
        Enums.AIPersonality.STRATEGIC:
            # Always buy if can afford
            return true
        Enums.AIPersonality.AGGRESSIVE:
            return true
        Enums.AIPersonality.CHAOTIC:
            return randf() > 0.3
        _:
            return player_data.coins >= GameManager.config.star_cost + 5

func get_reaction_delay() -> float:
    return randf_range(reaction_time_range.x, reaction_time_range.y)

func should_succeed_action() -> bool:
    return randf() < accuracy
```

---

## Scene Trees

### Main Scene

```
Main (Node2D)
+-- Camera2D
+-- BoardController
|   +-- BoardSpaces (Node2D)
|   +-- Tokens (Node2D)
|   +-- StarIndicator (Sprite2D)
+-- MinigameContainer (Node2D)
+-- UI (CanvasLayer)
|   +-- ScoreboardUI
|   +-- DiceUI
|   +-- TurnIndicatorUI
|   +-- MinigameInstructionUI
|   +-- ResultsUI
|   +-- ItemMenuUI
|   +-- PauseMenuUI
+-- CelebrationManager
+-- AudioManager
```

### Board Space Scene

```
BoardSpace (Node2D)
+-- Sprite2D (space visual)
+-- SpaceTypeIndicator (Sprite2D)
+-- StarIcon (Sprite2D) [hidden by default]
+-- AnimationPlayer
+-- Area2D
    +-- CollisionShape2D
```

### Minigame Base Scene

```
MinigameScene (Node2D)
+-- Arena (Node2D)
|   +-- Bounds (StaticBody2D)
|   +-- Background (Sprite2D)
+-- Players (Node2D)
+-- Objects (Node2D)
+-- UI (CanvasLayer)
|   +-- TimerLabel
|   +-- ScoreLabels (HBoxContainer)
|   +-- InstructionOverlay
+-- AudioStreamPlayer (music)
```

---

## Signal Flow

```
BOARD PHASE SIGNAL FLOW:

GameManager.turn_started
    -> TurnIndicatorUI updates
    -> BoardController.start_player_turn()
        -> DiceController.roll()
            -> DiceUI animates
        -> DiceController.roll_finished
            -> BoardController.move_token()
                -> BoardToken moves (tween)
                -> BoardController.token_arrived
                    -> BoardController._process_space()
                        -> PlayerManager.add_coins / add_stars
                            -> ScoreboardUI updates
                        -> BoardController.space_event_triggered
                            -> EventUI shows effect
                -> BoardController.board_turn_complete
                    -> GameManager.advance_to_next_player()

MINIGAME PHASE SIGNAL FLOW:

GameManager.phase_changed(MINIGAME_SELECT)
    -> MinigameManager.select_random_minigame()
        -> MinigameManager.minigame_selected
            -> MinigameInstructionUI shows instructions
    -> MinigameManager.start_minigame()
        -> MinigameManager.minigame_started
            -> ScoreboardUI minimizes
            -> MinigameScene loaded and started
                -> MinigameBase._on_minigame_start()
                    -> Players play minigame
                -> MinigameBase.finish_minigame()
                    -> MinigameManager.end_minigame()
                        -> MinigameManager.minigame_ended
                            -> ResultsUI.show_minigame_results()
                            -> CelebrationManager.play_minigame_win()
                            -> ScoreboardUI maximizes
                        -> GameManager.phase_changed(BOARD_TURN)
```

---

## Input Mapping

### Recommended Input Actions

```
# project.godot input map

[input]
player1_left = Key.A, Joypad Axis 0 (-)
player1_right = Key.D, Joypad Axis 0 (+)
player1_up = Key.W, Joypad Axis 1 (-)
player1_down = Key.S, Joypad Axis 1 (+)
player1_action = Key.Space, Joypad Button 0
player1_secondary = Key.E, Joypad Button 1
player1_confirm = Key.Enter, Joypad Button 0
player1_cancel = Key.Escape, Joypad Button 1

player2_left = Key.Left, Joypad Axis 0 (-) [device 1]
player2_right = Key.Right, Joypad Axis 0 (+) [device 1]
player2_up = Key.Up, Joypad Axis 1 (-) [device 1]
player2_down = Key.Down, Joypad Axis 1 (+) [device 1]
player2_action = Key.RightShift, Joypad Button 0 [device 1]
player2_secondary = Key.RightControl, Joypad Button 1 [device 1]
```

---

## Performance Considerations

| System | Concern | Solution |
|--------|---------|---------|
| Confetti particles | Many particles at once | Object pooling, max 100 |
| Board animation | Many tweens simultaneously | Queue animations, one at a time |
| Minigame objects | Spawning/despawning coins | Object pooling |
| AI decision-making | Frame drops during AI turn | Spread AI calculations over frames |
| Audio | Overlapping sound effects | Priority system, max concurrent SFX |
| UI updates | Frequent score changes | Batch updates, throttle animations |
