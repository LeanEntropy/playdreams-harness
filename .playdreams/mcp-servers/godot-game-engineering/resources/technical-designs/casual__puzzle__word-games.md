# Word Game Technical Design (Godot 4.6 / 4.7)

## Overview

Technical specification for implementing word games in Godot 4.6 / 4.7. Covers Scrabble-style, Wordle-style, and word search games.

---

## Architecture

### Directory Structure

```
word_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── Dictionary.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── WordBoard.gd
│   │   ├── Tile.gd
│   │   ├── TileRack.gd
│   │   └── WordValidator.gd
│   └── ui/
│       ├── BoardUI.gd
│       ├── TileUI.gd
│       └── RackUI.gd
├── scenes/
│   ├── scrabble/
│   │   └── ScrabbleGame.tscn
│   ├── wordle/
│   │   └── WordleGame.tscn
│   └── wordsearch/
│       └── WordSearch.tscn
└── resources/
    └── dictionaries/
```

---

## Dictionary System

### 1. Dictionary Manager

```gdscript
extends Node

var words: Dictionary = {}  # word -> true (for fast lookup)
var words_by_length: Dictionary = {}  # length -> Array of words
var trie: TrieNode

func _ready() -> void:
    _load_dictionary()
    _build_trie()

func _load_dictionary() -> void:
    var file = FileAccess.open("res://resources/dictionaries/english.txt", FileAccess.READ)
    if file:
        while not file.eof_reached():
            var word = file.get_line().strip_edges().to_upper()
            if word.length() >= 2:
                words[word] = true

                var len = word.length()
                if not words_by_length.has(len):
                    words_by_length[len] = []
                words_by_length[len].append(word)

func is_valid_word(word: String) -> bool:
    return words.has(word.to_upper())

func get_words_of_length(length: int) -> Array:
    return words_by_length.get(length, [])

func get_random_word(length: int) -> String:
    var word_list = get_words_of_length(length)
    if word_list.is_empty():
        return ""
    return word_list[randi() % word_list.size()]

func find_anagrams(letters: String) -> Array:
    var result = []
    var sorted_letters = _sort_string(letters.to_upper())

    for word in words:
        if word.length() <= letters.length():
            if _can_form_word(word, letters.to_upper()):
                result.append(word)

    return result

func _can_form_word(word: String, available: String) -> bool:
    var letter_count = {}
    for c in available:
        letter_count[c] = letter_count.get(c, 0) + 1

    for c in word:
        if letter_count.get(c, 0) <= 0:
            return false
        letter_count[c] -= 1

    return true

func _sort_string(s: String) -> String:
    var chars = s.split("")
    chars.sort()
    return "".join(chars)

func _build_trie() -> void:
    trie = TrieNode.new()
    for word in words:
        trie.insert(word)

func is_prefix(prefix: String) -> bool:
    return trie.starts_with(prefix.to_upper())

class TrieNode:
    var children: Dictionary = {}
    var is_word: bool = false

    func insert(word: String) -> void:
        var node = self
        for c in word:
            if not node.children.has(c):
                node.children[c] = TrieNode.new()
            node = node.children[c]
        node.is_word = true

    func starts_with(prefix: String) -> bool:
        var node = self
        for c in prefix:
            if not node.children.has(c):
                return false
            node = node.children[c]
        return true
```

---

## Scrabble-Style Game

### 2. Word Board

```gdscript
extends Node2D
class_name WordBoard

signal word_placed(word: String, score: int)
signal invalid_placement(reason: String)

const BOARD_SIZE = 15
const CELL_SIZE = 40

var board: Array = []  # 2D array of placed tiles
var bonus_map: Array = []  # 2D array of bonus types
var placed_this_turn: Array = []  # Tiles placed this turn

enum Bonus { NONE, DL, TL, DW, TW, CENTER }

func _ready() -> void:
    _initialize_board()
    _setup_bonus_squares()

func _initialize_board() -> void:
    board.clear()
    for y in range(BOARD_SIZE):
        var row = []
        for x in range(BOARD_SIZE):
            row.append(null)
        board.append(row)

func _setup_bonus_squares() -> void:
    bonus_map.clear()
    for y in range(BOARD_SIZE):
        var row = []
        for x in range(BOARD_SIZE):
            row.append(_get_bonus_type(x, y))
        bonus_map.append(row)

func _get_bonus_type(x: int, y: int) -> Bonus:
    # Standard Scrabble bonus layout
    if x == 7 and y == 7:
        return Bonus.CENTER

    # Triple Word
    if (x == 0 or x == 7 or x == 14) and (y == 0 or y == 7 or y == 14):
        if not (x == 7 and y == 7):
            return Bonus.TW

    # Double Word
    if x == y or x == 14 - y:
        if x >= 1 and x <= 5:
            return Bonus.DW

    # Triple Letter
    var triple_letter = [[1,5], [1,9], [5,1], [5,5], [5,9], [5,13],
                         [9,1], [9,5], [9,9], [9,13], [13,5], [13,9]]
    if [x, y] in triple_letter:
        return Bonus.TL

    # Double Letter
    var double_letter = [[0,3], [0,11], [2,6], [2,8], [3,0], [3,7], [3,14],
                         [6,2], [6,6], [6,8], [6,12], [7,3], [7,11],
                         [8,2], [8,6], [8,8], [8,12], [11,0], [11,7], [11,14],
                         [12,6], [12,8], [14,3], [14,11]]
    if [x, y] in double_letter:
        return Bonus.DL

    return Bonus.NONE

func place_tile(tile: Tile, pos: Vector2i) -> bool:
    if not _is_valid_position(pos):
        return false
    if board[pos.y][pos.x] != null:
        return false

    board[pos.y][pos.x] = tile
    placed_this_turn.append({"tile": tile, "pos": pos})
    tile.position = Vector2(pos) * CELL_SIZE
    return true

func remove_tile(pos: Vector2i) -> Tile:
    if not _is_valid_position(pos):
        return null

    var tile = board[pos.y][pos.x]
    board[pos.y][pos.x] = null

    # Remove from placed_this_turn
    for i in range(placed_this_turn.size() - 1, -1, -1):
        if placed_this_turn[i].pos == pos:
            placed_this_turn.remove_at(i)

    return tile

func validate_placement() -> Dictionary:
    if placed_this_turn.is_empty():
        return {"valid": false, "reason": "No tiles placed"}

    # Check if tiles are in line
    if not _tiles_in_line():
        return {"valid": false, "reason": "Tiles must be in a line"}

    # Check if connected to existing words or center
    if not _is_connected():
        return {"valid": false, "reason": "Must connect to existing words"}

    # Get all formed words
    var words = _get_formed_words()
    var total_score = 0

    for word_data in words:
        if not Dictionary.is_valid_word(word_data.word):
            return {"valid": false, "reason": "Invalid word: " + word_data.word}
        total_score += word_data.score

    # Bingo bonus
    if placed_this_turn.size() == 7:
        total_score += 50

    return {"valid": true, "words": words, "score": total_score}

func _tiles_in_line() -> bool:
    if placed_this_turn.size() <= 1:
        return true

    var first_pos = placed_this_turn[0].pos
    var same_row = true
    var same_col = true

    for placement in placed_this_turn:
        if placement.pos.y != first_pos.y:
            same_row = false
        if placement.pos.x != first_pos.x:
            same_col = false

    return same_row or same_col

func _is_connected() -> bool:
    # First move must use center
    var has_existing = false
    for row in board:
        for cell in row:
            if cell != null and cell not in _get_placed_tiles():
                has_existing = true
                break

    if not has_existing:
        # First move - check center
        for placement in placed_this_turn:
            if placement.pos == Vector2i(7, 7):
                return true
        return false

    # Check if any placed tile is adjacent to existing
    for placement in placed_this_turn:
        for offset in [Vector2i(1, 0), Vector2i(-1, 0), Vector2i(0, 1), Vector2i(0, -1)]:
            var check_pos = placement.pos + offset
            if _is_valid_position(check_pos):
                var tile = board[check_pos.y][check_pos.x]
                if tile != null and tile not in _get_placed_tiles():
                    return true

    return false

func _get_placed_tiles() -> Array:
    var tiles = []
    for p in placed_this_turn:
        tiles.append(p.tile)
    return tiles

func _get_formed_words() -> Array:
    var words = []
    var checked_starts = []

    for placement in placed_this_turn:
        # Check horizontal word
        var h_word = _get_word_at(placement.pos, Vector2i(1, 0))
        if h_word.word.length() >= 2:
            var start_key = str(h_word.start) + "_h"
            if start_key not in checked_starts:
                checked_starts.append(start_key)
                words.append(h_word)

        # Check vertical word
        var v_word = _get_word_at(placement.pos, Vector2i(0, 1))
        if v_word.word.length() >= 2:
            var start_key = str(v_word.start) + "_v"
            if start_key not in checked_starts:
                checked_starts.append(start_key)
                words.append(v_word)

    return words

func _get_word_at(pos: Vector2i, direction: Vector2i) -> Dictionary:
    # Find start of word
    var start = pos
    while _is_valid_position(start - direction) and board[(start - direction).y][(start - direction).x] != null:
        start -= direction

    # Build word and calculate score
    var word = ""
    var score = 0
    var word_mult = 1
    var current = start

    while _is_valid_position(current) and board[current.y][current.x] != null:
        var tile = board[current.y][current.x]
        word += tile.letter

        var letter_score = tile.value
        var is_new = _is_newly_placed(current)

        if is_new:
            match bonus_map[current.y][current.x]:
                Bonus.DL:
                    letter_score *= 2
                Bonus.TL:
                    letter_score *= 3
                Bonus.DW, Bonus.CENTER:
                    word_mult *= 2
                Bonus.TW:
                    word_mult *= 3

        score += letter_score
        current += direction

    score *= word_mult

    return {"word": word, "score": score, "start": start}

func _is_newly_placed(pos: Vector2i) -> bool:
    for p in placed_this_turn:
        if p.pos == pos:
            return true
    return false

func _is_valid_position(pos: Vector2i) -> bool:
    return pos.x >= 0 and pos.x < BOARD_SIZE and pos.y >= 0 and pos.y < BOARD_SIZE

func confirm_placement() -> int:
    var result = validate_placement()
    if not result.valid:
        invalid_placement.emit(result.reason)
        return 0

    placed_this_turn.clear()
    word_placed.emit(result.words[0].word, result.score)
    return result.score
```

### 3. Tile System

```gdscript
extends Node2D
class_name Tile

signal picked_up(tile: Tile)
signal dropped(tile: Tile, position: Vector2)

@export var letter: String = ""
@export var value: int = 0
@export var is_blank: bool = false

var is_dragging: bool = false
var drag_offset: Vector2

@onready var label: Label = $Label
@onready var value_label: Label = $ValueLabel

func setup(l: String, v: int, blank: bool = false) -> void:
    letter = l
    value = v
    is_blank = blank
    _update_display()

func _update_display() -> void:
    label.text = letter
    value_label.text = str(value) if not is_blank else ""

func _input_event(viewport: Object, event: InputEvent, shape_idx: int) -> void:
    if event is InputEventMouseButton:
        if event.button_index == MOUSE_BUTTON_LEFT:
            if event.pressed:
                is_dragging = true
                drag_offset = global_position - get_global_mouse_position()
                picked_up.emit(self)
            else:
                is_dragging = false
                dropped.emit(self, global_position)

func _process(_delta: float) -> void:
    if is_dragging:
        global_position = get_global_mouse_position() + drag_offset

static func get_value(letter: String) -> int:
    var values = {
        "A": 1, "B": 3, "C": 3, "D": 2, "E": 1, "F": 4, "G": 2, "H": 4,
        "I": 1, "J": 8, "K": 5, "L": 1, "M": 3, "N": 1, "O": 1, "P": 3,
        "Q": 10, "R": 1, "S": 1, "T": 1, "U": 1, "V": 4, "W": 4, "X": 8,
        "Y": 4, "Z": 10
    }
    return values.get(letter.to_upper(), 0)
```

---

## Wordle-Style Game

### 4. Wordle Game

```gdscript
extends Node
class_name WordleGame

signal guess_made(guess: String, result: Array)
signal game_won(attempts: int)
signal game_lost(answer: String)

const WORD_LENGTH = 5
const MAX_GUESSES = 6

var target_word: String = ""
var guesses: Array = []
var current_guess: String = ""

enum LetterState { WRONG, MISPLACED, CORRECT }

func start_game() -> void:
    target_word = Dictionary.get_random_word(WORD_LENGTH)
    guesses.clear()
    current_guess = ""

func add_letter(letter: String) -> bool:
    if current_guess.length() >= WORD_LENGTH:
        return false
    current_guess += letter.to_upper()
    return true

func remove_letter() -> bool:
    if current_guess.is_empty():
        return false
    current_guess = current_guess.substr(0, current_guess.length() - 1)
    return true

func submit_guess() -> Dictionary:
    if current_guess.length() != WORD_LENGTH:
        return {"valid": false, "reason": "Word must be 5 letters"}

    if not Dictionary.is_valid_word(current_guess):
        return {"valid": false, "reason": "Not in word list"}

    var result = _evaluate_guess(current_guess)
    guesses.append({"word": current_guess, "result": result})
    guess_made.emit(current_guess, result)

    current_guess = ""

    # Check win/lose
    if _is_correct(result):
        game_won.emit(guesses.size())
        return {"valid": true, "won": true}

    if guesses.size() >= MAX_GUESSES:
        game_lost.emit(target_word)
        return {"valid": true, "lost": true}

    return {"valid": true}

func _evaluate_guess(guess: String) -> Array:
    var result = []
    var target_letters = {}

    # Count letters in target
    for c in target_word:
        target_letters[c] = target_letters.get(c, 0) + 1

    # First pass: mark correct letters
    for i in range(WORD_LENGTH):
        if guess[i] == target_word[i]:
            result.append(LetterState.CORRECT)
            target_letters[guess[i]] -= 1
        else:
            result.append(LetterState.WRONG)

    # Second pass: mark misplaced letters
    for i in range(WORD_LENGTH):
        if result[i] == LetterState.WRONG:
            if target_letters.get(guess[i], 0) > 0:
                result[i] = LetterState.MISPLACED
                target_letters[guess[i]] -= 1

    return result

func _is_correct(result: Array) -> bool:
    for state in result:
        if state != LetterState.CORRECT:
            return false
    return true

func get_keyboard_state() -> Dictionary:
    var state = {}
    for guess_data in guesses:
        for i in range(WORD_LENGTH):
            var letter = guess_data.word[i]
            var letter_state = guess_data.result[i]

            if not state.has(letter) or letter_state > state[letter]:
                state[letter] = letter_state

    return state
```

---

## Word Search

### 5. Word Search Generator

```gdscript
extends Node
class_name WordSearchGenerator

const DIRECTIONS = [
    Vector2i(1, 0),   # Right
    Vector2i(-1, 0),  # Left
    Vector2i(0, 1),   # Down
    Vector2i(0, -1),  # Up
    Vector2i(1, 1),   # Diagonal DR
    Vector2i(-1, -1), # Diagonal UL
    Vector2i(1, -1),  # Diagonal UR
    Vector2i(-1, 1)   # Diagonal DL
]

func generate(width: int, height: int, words: Array) -> Dictionary:
    var grid = _create_empty_grid(width, height)
    var placed_words = []

    # Sort words by length (longest first)
    words.sort_custom(func(a, b): return a.length() > b.length())

    for word in words:
        var placement = _try_place_word(grid, word.to_upper(), width, height)
        if placement:
            placed_words.append(placement)

    # Fill remaining with random letters
    _fill_random(grid, width, height)

    return {
        "grid": grid,
        "words": placed_words
    }

func _create_empty_grid(width: int, height: int) -> Array:
    var grid = []
    for y in range(height):
        var row = []
        for x in range(width):
            row.append("")
        grid.append(row)
    return grid

func _try_place_word(grid: Array, word: String, width: int, height: int) -> Dictionary:
    var attempts = 100

    for i in range(attempts):
        var direction = DIRECTIONS[randi() % DIRECTIONS.size()]
        var start_x = randi() % width
        var start_y = randi() % height

        if _can_place_word(grid, word, Vector2i(start_x, start_y), direction, width, height):
            _place_word(grid, word, Vector2i(start_x, start_y), direction)
            return {
                "word": word,
                "start": Vector2i(start_x, start_y),
                "direction": direction
            }

    return {}

func _can_place_word(grid: Array, word: String, start: Vector2i, dir: Vector2i, width: int, height: int) -> bool:
    var pos = start

    for i in range(word.length()):
        if pos.x < 0 or pos.x >= width or pos.y < 0 or pos.y >= height:
            return false

        var current = grid[pos.y][pos.x]
        if current != "" and current != word[i]:
            return false

        pos += dir

    return true

func _place_word(grid: Array, word: String, start: Vector2i, dir: Vector2i) -> void:
    var pos = start
    for i in range(word.length()):
        grid[pos.y][pos.x] = word[i]
        pos += dir

func _fill_random(grid: Array, width: int, height: int) -> void:
    var letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    for y in range(height):
        for x in range(width):
            if grid[y][x] == "":
                grid[y][x] = letters[randi() % letters.length()]
```

---

## Scene Structure

### Scrabble

```
ScrabbleGame
├── WordBoard
│   └── Cells (15x15)
├── TileRack
│   └── Tiles (7)
├── UI (CanvasLayer)
│   ├── ScoreDisplay
│   ├── TileBag
│   └── ActionButtons
└── Managers
```

### Wordle

```
WordleGame
├── GuessGrid (6 rows × 5 cols)
├── Keyboard
│   └── KeyButtons
├── UI (CanvasLayer)
│   ├── Title
│   └── ResultPopup
└── GameController
```

---

## Testing Checklist

- [ ] Dictionary loads correctly
- [ ] Word validation works
- [ ] Scoring calculates properly
- [ ] Tile placement validates
- [ ] Multiplayer syncs correctly
- [ ] Keyboard input works
- [ ] Word search generates solvable
- [ ] Wordle feedback accurate

---

*This document provides implementation patterns for word games in Godot 4.6 / 4.7.*
