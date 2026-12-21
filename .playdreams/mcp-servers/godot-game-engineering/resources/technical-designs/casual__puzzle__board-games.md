# Digital Board Games Technical Design (Godot 4.6 / 4.7)

## Overview

Technical specification for implementing digital board games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
board_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── TurnManager.gd
│   │   └── NetworkManager.gd
│   ├── core/
│   │   ├── Board.gd
│   │   ├── Piece.gd
│   │   ├── Player.gd
│   │   └── Rules.gd
│   ├── ai/
│   │   ├── AIController.gd
│   │   └── MoveEvaluator.gd
│   └── ui/
│       ├── BoardUI.gd
│       ├── HandUI.gd
│       └── GameLog.gd
├── scenes/
│   ├── main/
│   │   └── Game.tscn
│   ├── board/
│   │   ├── Board.tscn
│   │   └── Tile.tscn
│   └── pieces/
│       └── Piece.tscn
└── resources/
    ├── rules/
    └── ai_configs/
```

---

## Core Systems

### 1. Game State Manager

```gdscript
extends Node
class_name GameStateManager

signal state_changed(new_state: Dictionary)
signal turn_started(player_id: int)
signal turn_ended(player_id: int)
signal game_over(winner_id: int)

var game_state: Dictionary = {}
var history: Array[Dictionary] = []
var current_player_index: int = 0
var players: Array[Player] = []

func initialize_game(player_configs: Array) -> void:
    game_state = {
        "board": _create_initial_board(),
        "players": [],
        "turn": 0,
        "phase": "setup",
        "winner": -1
    }

    for i in range(player_configs.size()):
        var player = Player.new()
        player.id = i
        player.name = player_configs[i].name
        player.is_ai = player_configs[i].is_ai
        player.resources = _get_starting_resources()
        players.append(player)
        game_state.players.append(player.to_dict())

    current_player_index = 0
    history.clear()
    _save_state()

func _create_initial_board() -> Dictionary:
    # Override in specific game implementations
    return {}

func _get_starting_resources() -> Dictionary:
    return {}

func get_current_player() -> Player:
    return players[current_player_index]

func execute_action(action: GameAction) -> bool:
    if not _validate_action(action):
        return false

    _save_state()

    var result = action.execute(game_state)
    if result.success:
        state_changed.emit(game_state)
        _check_win_conditions()
    else:
        _restore_state()

    return result.success

func _validate_action(action: GameAction) -> bool:
    if action.player_id != get_current_player().id:
        return false
    return action.is_valid(game_state)

func end_turn() -> void:
    turn_ended.emit(current_player_index)

    current_player_index = (current_player_index + 1) % players.size()
    game_state.turn += 1

    turn_started.emit(current_player_index)

func _check_win_conditions() -> void:
    var winner = Rules.check_winner(game_state)
    if winner >= 0:
        game_state.winner = winner
        game_over.emit(winner)

func _save_state() -> void:
    history.append(game_state.duplicate(true))

func _restore_state() -> void:
    if history.size() > 0:
        game_state = history.pop_back()

func undo() -> bool:
    if history.size() <= 1:
        return false
    _restore_state()
    state_changed.emit(game_state)
    return true

func get_valid_actions(player_id: int) -> Array[GameAction]:
    return Rules.get_valid_actions(game_state, player_id)
```

### 2. Turn Manager

```gdscript
extends Node
class_name TurnManager

signal phase_changed(phase: String)
signal timer_updated(seconds_remaining: float)
signal time_expired

@export var turn_time_limit: float = 60.0
@export var phases: Array[String] = ["draw", "main", "end"]

var current_phase_index: int = 0
var time_remaining: float = 0.0
var timer_active: bool = false

func _process(delta: float) -> void:
    if timer_active and turn_time_limit > 0:
        time_remaining -= delta
        timer_updated.emit(time_remaining)
        if time_remaining <= 0:
            time_expired.emit()
            _force_end_turn()

func start_turn() -> void:
    current_phase_index = 0
    time_remaining = turn_time_limit
    timer_active = true
    _enter_phase(phases[0])

func advance_phase() -> bool:
    current_phase_index += 1
    if current_phase_index >= phases.size():
        return false
    _enter_phase(phases[current_phase_index])
    return true

func _enter_phase(phase: String) -> void:
    phase_changed.emit(phase)
    match phase:
        "draw":
            _handle_draw_phase()
        "main":
            _handle_main_phase()
        "end":
            _handle_end_phase()

func _handle_draw_phase() -> void:
    # Auto-draw cards if applicable
    pass

func _handle_main_phase() -> void:
    # Enable player input
    pass

func _handle_end_phase() -> void:
    # Cleanup, discard excess, etc.
    pass

func _force_end_turn() -> void:
    timer_active = false
    GameStateManager.end_turn()

func pause_timer() -> void:
    timer_active = false

func resume_timer() -> void:
    timer_active = true

func get_current_phase() -> String:
    return phases[current_phase_index]
```

### 3. Board System

```gdscript
extends Node2D
class_name Board

signal tile_clicked(position: Vector2i)
signal piece_moved(piece: Piece, from: Vector2i, to: Vector2i)

@export var board_width: int = 8
@export var board_height: int = 8
@export var tile_size: Vector2 = Vector2(64, 64)
@export var tile_scene: PackedScene

var tiles: Dictionary = {}  # Vector2i -> Tile
var pieces: Dictionary = {}  # Vector2i -> Piece

func _ready() -> void:
    _create_board()

func _create_board() -> void:
    for y in range(board_height):
        for x in range(board_width):
            var pos = Vector2i(x, y)
            var tile = tile_scene.instantiate()
            tile.position = Vector2(x, y) * tile_size
            tile.grid_position = pos
            tile.clicked.connect(_on_tile_clicked.bind(pos))
            add_child(tile)
            tiles[pos] = tile

func _on_tile_clicked(pos: Vector2i) -> void:
    tile_clicked.emit(pos)

func place_piece(piece: Piece, pos: Vector2i) -> bool:
    if pieces.has(pos):
        return false

    piece.position = Vector2(pos) * tile_size + tile_size / 2
    piece.grid_position = pos
    add_child(piece)
    pieces[pos] = piece
    return true

func remove_piece(pos: Vector2i) -> Piece:
    if not pieces.has(pos):
        return null

    var piece = pieces[pos]
    pieces.erase(pos)
    return piece

func move_piece(from: Vector2i, to: Vector2i, animate: bool = true) -> bool:
    if not pieces.has(from):
        return false

    var piece = pieces[from]
    pieces.erase(from)
    pieces[to] = piece
    piece.grid_position = to

    if animate:
        var tween = create_tween()
        tween.tween_property(piece, "position", Vector2(to) * tile_size + tile_size / 2, 0.3)
    else:
        piece.position = Vector2(to) * tile_size + tile_size / 2

    piece_moved.emit(piece, from, to)
    return true

func get_piece_at(pos: Vector2i) -> Piece:
    return pieces.get(pos)

func get_valid_moves(pos: Vector2i) -> Array[Vector2i]:
    var piece = get_piece_at(pos)
    if not piece:
        return []
    return piece.get_valid_moves(self)

func highlight_tiles(positions: Array[Vector2i], highlight_type: String = "valid") -> void:
    clear_highlights()
    for pos in positions:
        if tiles.has(pos):
            tiles[pos].set_highlight(highlight_type)

func clear_highlights() -> void:
    for tile in tiles.values():
        tile.clear_highlight()

func screen_to_grid(screen_pos: Vector2) -> Vector2i:
    var local_pos = to_local(screen_pos)
    return Vector2i(int(local_pos.x / tile_size.x), int(local_pos.y / tile_size.y))

func is_valid_position(pos: Vector2i) -> bool:
    return pos.x >= 0 and pos.x < board_width and pos.y >= 0 and pos.y < board_height
```

### 4. Piece System

```gdscript
extends Node2D
class_name Piece

signal selected
signal deselected

@export var piece_type: String
@export var owner_id: int

var grid_position: Vector2i
var is_selected: bool = false

func _input_event(_viewport: Object, event: InputEvent, _shape_idx: int) -> void:
    if event is InputEventMouseButton and event.pressed:
        _on_clicked()

func _on_clicked() -> void:
    if is_selected:
        deselected.emit()
        is_selected = false
    else:
        selected.emit()
        is_selected = true

func get_valid_moves(board: Board) -> Array[Vector2i]:
    # Override in piece subclasses
    return []

func can_capture(target: Piece) -> bool:
    return target.owner_id != owner_id
```

### 5. Chess Piece Example

```gdscript
extends Piece
class_name ChessPiece

enum PieceType { PAWN, ROOK, KNIGHT, BISHOP, QUEEN, KING }

@export var chess_type: PieceType

func get_valid_moves(board: Board) -> Array[Vector2i]:
    var moves: Array[Vector2i] = []

    match chess_type:
        PieceType.PAWN:
            moves = _get_pawn_moves(board)
        PieceType.ROOK:
            moves = _get_rook_moves(board)
        PieceType.KNIGHT:
            moves = _get_knight_moves(board)
        PieceType.BISHOP:
            moves = _get_bishop_moves(board)
        PieceType.QUEEN:
            moves = _get_queen_moves(board)
        PieceType.KING:
            moves = _get_king_moves(board)

    return moves

func _get_pawn_moves(board: Board) -> Array[Vector2i]:
    var moves: Array[Vector2i] = []
    var direction = -1 if owner_id == 0 else 1  # White moves up, black down
    var start_row = 6 if owner_id == 0 else 1

    # Forward move
    var forward = grid_position + Vector2i(0, direction)
    if board.is_valid_position(forward) and not board.get_piece_at(forward):
        moves.append(forward)

        # Double move from start
        if grid_position.y == start_row:
            var double = grid_position + Vector2i(0, direction * 2)
            if not board.get_piece_at(double):
                moves.append(double)

    # Captures
    for dx in [-1, 1]:
        var capture_pos = grid_position + Vector2i(dx, direction)
        if board.is_valid_position(capture_pos):
            var target = board.get_piece_at(capture_pos)
            if target and can_capture(target):
                moves.append(capture_pos)

    return moves

func _get_rook_moves(board: Board) -> Array[Vector2i]:
    return _get_line_moves(board, [Vector2i(1, 0), Vector2i(-1, 0),
                                    Vector2i(0, 1), Vector2i(0, -1)])

func _get_bishop_moves(board: Board) -> Array[Vector2i]:
    return _get_line_moves(board, [Vector2i(1, 1), Vector2i(-1, 1),
                                    Vector2i(1, -1), Vector2i(-1, -1)])

func _get_queen_moves(board: Board) -> Array[Vector2i]:
    return _get_rook_moves(board) + _get_bishop_moves(board)

func _get_knight_moves(board: Board) -> Array[Vector2i]:
    var moves: Array[Vector2i] = []
    var offsets = [
        Vector2i(2, 1), Vector2i(2, -1), Vector2i(-2, 1), Vector2i(-2, -1),
        Vector2i(1, 2), Vector2i(1, -2), Vector2i(-1, 2), Vector2i(-1, -2)
    ]

    for offset in offsets:
        var pos = grid_position + offset
        if board.is_valid_position(pos):
            var target = board.get_piece_at(pos)
            if not target or can_capture(target):
                moves.append(pos)

    return moves

func _get_king_moves(board: Board) -> Array[Vector2i]:
    var moves: Array[Vector2i] = []
    for dx in [-1, 0, 1]:
        for dy in [-1, 0, 1]:
            if dx == 0 and dy == 0:
                continue
            var pos = grid_position + Vector2i(dx, dy)
            if board.is_valid_position(pos):
                var target = board.get_piece_at(pos)
                if not target or can_capture(target):
                    moves.append(pos)
    return moves

func _get_line_moves(board: Board, directions: Array) -> Array[Vector2i]:
    var moves: Array[Vector2i] = []

    for dir in directions:
        var pos = grid_position + dir
        while board.is_valid_position(pos):
            var target = board.get_piece_at(pos)
            if not target:
                moves.append(pos)
            elif can_capture(target):
                moves.append(pos)
                break
            else:
                break
            pos += dir

    return moves
```

### 6. AI Controller

```gdscript
extends Node
class_name AIController

signal move_decided(action: GameAction)

@export var difficulty: int = 1  # 0-3
@export var think_time: float = 1.0

var evaluator: MoveEvaluator

func _ready() -> void:
    evaluator = MoveEvaluator.new()

func decide_move(game_state: Dictionary, player_id: int) -> void:
    # Simulate thinking time
    await get_tree().create_timer(think_time).timeout

    var valid_actions = Rules.get_valid_actions(game_state, player_id)
    if valid_actions.is_empty():
        return

    var best_action: GameAction

    match difficulty:
        0:
            best_action = _random_move(valid_actions)
        1:
            best_action = _basic_evaluation(valid_actions, game_state)
        2:
            best_action = _minimax(valid_actions, game_state, 2)
        3:
            best_action = _minimax(valid_actions, game_state, 4)

    move_decided.emit(best_action)

func _random_move(actions: Array) -> GameAction:
    return actions[randi() % actions.size()]

func _basic_evaluation(actions: Array, state: Dictionary) -> GameAction:
    var best_action = actions[0]
    var best_score = -INF

    for action in actions:
        var test_state = state.duplicate(true)
        action.execute(test_state)
        var score = evaluator.evaluate(test_state, action.player_id)

        # Add some randomness for variety
        score += randf() * 10

        if score > best_score:
            best_score = score
            best_action = action

    return best_action

func _minimax(actions: Array, state: Dictionary, depth: int) -> GameAction:
    var best_action = actions[0]
    var best_score = -INF

    for action in actions:
        var test_state = state.duplicate(true)
        action.execute(test_state)
        var score = _minimax_recursive(test_state, depth - 1, false, action.player_id)

        if score > best_score:
            best_score = score
            best_action = action

    return best_action

func _minimax_recursive(state: Dictionary, depth: int, is_maximizing: bool, player_id: int) -> float:
    if depth == 0 or Rules.check_winner(state) >= 0:
        return evaluator.evaluate(state, player_id)

    var current_player = state.turn % state.players.size()
    var actions = Rules.get_valid_actions(state, current_player)

    if is_maximizing:
        var max_eval = -INF
        for action in actions:
            var test_state = state.duplicate(true)
            action.execute(test_state)
            var eval = _minimax_recursive(test_state, depth - 1, false, player_id)
            max_eval = max(max_eval, eval)
        return max_eval
    else:
        var min_eval = INF
        for action in actions:
            var test_state = state.duplicate(true)
            action.execute(test_state)
            var eval = _minimax_recursive(test_state, depth - 1, true, player_id)
            min_eval = min(min_eval, eval)
        return min_eval
```

### 7. Move Evaluator

```gdscript
extends RefCounted
class_name MoveEvaluator

func evaluate(state: Dictionary, player_id: int) -> float:
    var score = 0.0

    # Material evaluation
    score += _evaluate_material(state, player_id)

    # Position evaluation
    score += _evaluate_position(state, player_id)

    # Mobility evaluation
    score += _evaluate_mobility(state, player_id)

    return score

func _evaluate_material(state: Dictionary, player_id: int) -> float:
    # Count piece values
    # Override for specific game
    return 0.0

func _evaluate_position(state: Dictionary, player_id: int) -> float:
    # Evaluate board position
    # Override for specific game
    return 0.0

func _evaluate_mobility(state: Dictionary, player_id: int) -> float:
    # Count available moves
    var actions = Rules.get_valid_actions(state, player_id)
    return actions.size() * 0.1
```

---

## Scene Structure

```
Game
├── Board
│   ├── Tiles
│   └── Pieces
├── UI (CanvasLayer)
│   ├── PlayerInfo
│   ├── TurnIndicator
│   ├── ActionLog
│   ├── TimerDisplay
│   └── GameOverScreen
├── AIController
└── Managers
    ├── GameStateManager
    └── TurnManager
```

---

## Multiplayer Integration

### Network Sync

```gdscript
extends Node
class_name NetworkSync

func send_action(action: GameAction) -> void:
    var data = action.serialize()
    # Send via your networking solution
    rpc("receive_action", data)

@rpc("any_peer", "reliable")
func receive_action(data: Dictionary) -> void:
    var action = GameAction.deserialize(data)
    GameStateManager.execute_action(action)
```

---

## Testing Checklist

- [ ] All moves validate correctly
- [ ] Turn order functions properly
- [ ] Win conditions trigger
- [ ] AI makes valid moves
- [ ] Undo/redo works
- [ ] UI updates with state
- [ ] Multiplayer syncs correctly
- [ ] Timer functions properly

---

*This document provides implementation patterns for digital board games in Godot 4.6 / 4.7.*
