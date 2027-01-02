# Solitaire & Mahjong Technical Design (Godot 4.6 / 4.7)

## Overview

Technical specification for implementing solitaire card games and mahjong tile-matching games in Godot 4.6 / 4.7. The mahjong section is based on a verified, production-quality implementation with solvable board generation, time-based combo scoring, and layered tile rendering.

---

## Architecture

### Directory Structure

```
scripts/
  enums.gd            - Shared enums, tile dimensions, colors, scoring constants
  game_config.gd      - GameConfig Resource class with @export parameters
  tile_data.gd        - Tile set generation (144 tiles), matching logic, symbols/colors
  board_logic.gd      - Pure free-tile detection, match availability, hint finding
  board_layout.gd     - JSON level loading with caching, layout utilities
  board_manager.gd    - Board orchestration: spawning, clicks, solvable generation
  mahjong_tile.gd     - Single tile: sprite + symbol rendering, selection, free state
  game_manager.gd     - Simple state machine with signal emission
  main.gd             - Root scene: wires all systems, handles state transitions
  score_manager.gd    - Score tracking, combo decay timer, milestone detection
  animation_manager.gd - Match animations, score popups, praise text, particles
  hud.gd              - Timer, score, streak meter, combo label, buttons
  pause_screen.gd     - Pause overlay with countdown timer
  game_finish_screen.gd - Score breakdown (match + combo + time = total)

scenes/
  main.tscn           - Root scene (Node2D + main.gd)
  mahjong_tile.tscn   - Tile scene (Node2D + mahjong_tile.gd)
  hud.tscn            - HUD scene (CanvasLayer + hud.gd)

config/
  game_config.tres    - Tunable parameters (timing, scoring, animation, milestones)
  levels.json         - Level layouts: array of {id, name, difficulty, positions: [[x,y,z]...]}
```

---

## Core Coordinate System

The half-tile grid is the foundation of all spatial logic:

- **X, Y**: Half-tile grid units. Each tile occupies a 2x2 area. Tiles at positions (0,0) and (2,0) are adjacent; (0,0) and (1,0) overlap.
- **Z**: Layer depth. 0 = bottom layer, higher = stacked on top.
- **Grid step**: 86x104 pixels (tile_width + 4px gap, tile_height + 4px gap).
- **Layer offset**: (-4, -6) pixels per Z level, creating the 3D stacking illusion.

```gdscript
# Grid-to-screen conversion
func _grid_to_screen(pos: Vector3i) -> Vector2:
    var layer_off: Vector2 = LAYER_OFFSET * pos.z
    return Vector2(
        pos.x / 2.0 * GRID_STEP_X + layer_off.x,
        pos.y / 2.0 * GRID_STEP_Y + layer_off.y
    ) + _board_offset
```

---

## Solitaire Systems

### 1. Card Data

```gdscript
extends Resource
class_name CardData

enum Suit { HEARTS, DIAMONDS, CLUBS, SPADES }
enum Rank { ACE = 1, TWO, THREE, FOUR, FIVE, SIX, SEVEN, EIGHT, NINE, TEN, JACK, QUEEN, KING }

@export var suit: Suit
@export var rank: Rank

func get_color() -> String:
    return "red" if suit in [Suit.HEARTS, Suit.DIAMONDS] else "black"

func can_stack_on(other: CardData, rule: String) -> bool:
    match rule:
        "tableau":  # Alternating colors, descending
            return get_color() != other.get_color() and rank == other.rank - 1
        "foundation":  # Same suit, ascending
            return suit == other.suit and rank == other.rank + 1
        _:
            return false
```

### 2. Card Node

```gdscript
extends Node2D
class_name Card

signal clicked(card: Card)
signal drag_started(card: Card)
signal drag_ended(card: Card, position: Vector2)

var card_data: CardData
var is_face_up: bool = false
var is_dragging: bool = false
var drag_offset: Vector2
var pile: Pile

@onready var sprite: Sprite2D = $Sprite

func setup(data: CardData) -> void:
    card_data = data
    _update_texture()

func flip(face_up: bool, animate: bool = true) -> void:
    is_face_up = face_up
    if animate:
        var tween = create_tween()
        tween.tween_property(self, "scale:x", 0.0, 0.1)
        tween.tween_callback(_update_texture)
        tween.tween_property(self, "scale:x", 1.0, 0.1)
    else:
        _update_texture()
```

### 3. Pile System

```gdscript
extends Node2D
class_name Pile

enum PileType { STOCK, WASTE, FOUNDATION, TABLEAU }

signal card_added(card: Card)
signal card_removed(card: Card)

@export var pile_type: PileType
@export var card_offset: Vector2 = Vector2(0, 30)

var cards: Array[Card] = []

func add_card(card: Card, animate: bool = true) -> void:
    cards.append(card)
    card.pile = self
    card.get_parent().remove_child(card)
    add_child(card)
    var target_pos = _get_card_position(cards.size() - 1)
    if animate:
        var tween = create_tween()
        tween.tween_property(card, "position", target_pos, 0.2)
    else:
        card.position = target_pos
    card_added.emit(card)

func can_accept(card: Card) -> bool:
    match pile_type:
        PileType.FOUNDATION:
            if cards.is_empty():
                return card.card_data.rank == CardData.Rank.ACE
            return card.card_data.can_stack_on(get_top_card().card_data, "foundation")
        PileType.TABLEAU:
            if cards.is_empty():
                return card.card_data.rank == CardData.Rank.KING
            return card.card_data.can_stack_on(get_top_card().card_data, "tableau")
        _:
            return false
```

---

## Mahjong Systems

### 1. Free Tile Detection (Critical Algorithm)

A tile is **free** (clickable) when:
1. **Not covered**: No tile on the layer directly above overlaps its 2x2 grid area
2. **At least one side open**: Not blocked on both left AND right by same-layer tiles

```gdscript
class_name BoardLogic
extends RefCounted

var active_positions: Array[Vector3i] = []
var tile_data: Dictionary = {}  # Vector3i -> {suit, value}

func is_tile_free(pos: Vector3i) -> bool:
    if pos not in active_positions:
        return false
    if _is_covered(pos):
        return false
    var left_blocked: bool = _has_left_neighbor(pos)
    var right_blocked: bool = _has_right_neighbor(pos)
    return not left_blocked or not right_blocked

func _is_covered(pos: Vector3i) -> bool:
    var above_z: int = pos.z + 1
    for other in active_positions:
        if other.z != above_z:
            continue
        # Two tiles overlap when both dx < 2 and dy < 2 in half-tile coords
        if abs(other.x - pos.x) < 2 and abs(other.y - pos.y) < 2:
            return true
    return false

func _has_left_neighbor(pos: Vector3i) -> bool:
    for other in active_positions:
        if other.z != pos.z:
            continue
        # Adjacent tile is exactly 2 units left, within 1 unit vertically
        if other.x == pos.x - 2 and abs(other.y - pos.y) < 2:
            return true
    return false

func _has_right_neighbor(pos: Vector3i) -> bool:
    for other in active_positions:
        if other.z != pos.z:
            continue
        if other.x == pos.x + 2 and abs(other.y - pos.y) < 2:
            return true
    return false

func get_all_free_tiles() -> Array[Vector3i]:
    var free_tiles: Array[Vector3i] = []
    for pos in active_positions:
        if is_tile_free(pos):
            free_tiles.append(pos)
    return free_tiles

func has_available_matches() -> bool:
    var free_tiles: Array[Vector3i] = get_all_free_tiles()
    for i in range(free_tiles.size()):
        for j in range(i + 1, free_tiles.size()):
            var a: Dictionary = tile_data[free_tiles[i]]
            var b: Dictionary = tile_data[free_tiles[j]]
            if MahjongTileData.tiles_match(a, b):
                return true
    return false

func find_hint() -> Array[Vector3i]:
    var free_tiles: Array[Vector3i] = get_all_free_tiles()
    for i in range(free_tiles.size()):
        for j in range(i + 1, free_tiles.size()):
            if MahjongTileData.tiles_match(tile_data[free_tiles[i]], tile_data[free_tiles[j]]):
                return [free_tiles[i], free_tiles[j]]
    return []
```

### 2. Solvable Board Generation (Reverse Construction)

The naive approach of shuffling 144 tiles onto positions frequently creates unsolvable boards (estimated 15-30% failure rate). Reverse construction guarantees solvability:

**Algorithm:**
1. Start with all layout positions filled
2. Find all currently free tiles
3. Randomly pick 2 free tiles and remove them as a pair
4. Repeat until board is empty
5. If stuck (< 2 free tiles remain), retry with different random choices (max 20 attempts)
6. Assign matching tile types to each removal pair

```gdscript
func _generate_solvable_set(layout: Array[Vector3i]) -> Array[Dictionary]:
    var removal_pairs: Array[Array] = _build_removal_sequence(layout)
    if removal_pairs.is_empty():
        # Fallback: shuffled pool (not guaranteed solvable)
        var fallback: Array[Dictionary] = _generate_tile_pool(layout.size())
        fallback.shuffle()
        return fallback

    var pos_to_data: Dictionary = {}
    var pair_types: Array[Dictionary] = _generate_tile_pool(removal_pairs.size() * 2)
    for i in range(removal_pairs.size()):
        pos_to_data[removal_pairs[i][0]] = pair_types[i * 2]
        pos_to_data[removal_pairs[i][1]] = pair_types[i * 2 + 1]

    var result: Array[Dictionary] = []
    for pos in layout:
        result.append(pos_to_data.get(pos, {"suit": 0, "value": 1}))
    return result

func _build_removal_sequence(layout: Array[Vector3i]) -> Array[Array]:
    for _attempt in range(20):
        var remaining: Array[Vector3i] = layout.duplicate()
        var pairs: Array[Array] = []
        var stuck: bool = false
        while remaining.size() >= 2:
            var free_tiles: Array[Vector3i] = _find_free_tiles(remaining)
            if free_tiles.size() < 2:
                stuck = true
                break
            free_tiles.shuffle()
            pairs.append([free_tiles[0], free_tiles[1]])
            remaining.erase(free_tiles[0])
            remaining.erase(free_tiles[1])
        if not stuck and remaining.is_empty():
            return pairs
    return []
```

**Why pairs must be matching:** Each removal pair during generation maps to tiles the player will remove together during play. By assigning matching types to each pair, the reverse removal order becomes a valid solution path.

### 3. Tile Matching Rules

Standard 144-tile mahjong set with typed matching:

```gdscript
class_name MahjongTileData
extends RefCounted

static func tiles_match(a: Dictionary, b: Dictionary) -> bool:
    if a["suit"] != b["suit"]:
        return false
    # Seasons and Flowers: any tile in the suit matches any other
    if a["suit"] == Enums.TileSuit.SEASON or a["suit"] == Enums.TileSuit.FLOWER:
        return true
    # All other suits: must match both suit AND value
    return a["value"] == b["value"]
```

| Suit | Count | Copies | Match Rule |
|------|-------|--------|------------|
| Dots (1-9) | 36 | 4 each | Same suit + same value |
| Bamboo (1-9) | 36 | 4 each | Same suit + same value |
| Characters (1-9) | 36 | 4 each | Same suit + same value |
| Winds (E/S/W/N) | 16 | 4 each | Same suit + same value |
| Dragons (R/G/W) | 12 | 4 each | Same suit + same value |
| Seasons (1-4) | 4 | 1 each | Any season matches any season |
| Flowers (1-4) | 4 | 1 each | Any flower matches any flower |
| **Total** | **144** | | |

### 4. Combo Streak Scoring

Time-based combo system where rapid matches earn escalating bonuses:

```gdscript
class_name ScoreManager
extends Node

signal score_changed(new_score: int)
signal combo_changed(new_combo: int)
signal milestone_reached(combo_level: int, bonus: int, message: String)

var score: int = 0
var combo: int = 0
var match_points: int = 0    # Base match score accumulator
var combo_points: int = 0    # Combo bonus accumulator
var milestone_points: int = 0 # Milestone bonus accumulator

var _combo_timer: float = 0.0
var _current_streak_duration: float = 2.0

func _process(delta: float) -> void:
    if combo > 0:
        _combo_timer -= delta
        if _combo_timer <= 0.0:
            combo = 0
            _combo_timer = 0.0
            combo_changed.emit(combo)

func add_match() -> void:
    combo += 1
    # Streak window shrinks: max_time -> min_time over ramp_steps
    _current_streak_duration = _compute_streak_duration()
    _combo_timer = _current_streak_duration

    var combo_bonus: int = (combo - 1) * config.combo_score_step
    match_points += config.base_match_score
    combo_points += combo_bonus
    score = match_points + combo_points + milestone_points

    score_changed.emit(score)
    combo_changed.emit(combo)
    _check_milestones()
```

**Score breakdown at game end:** match_points + combo_points + milestone_points + time_bonus = total. Separate tracking enables the score breakdown screen.

### 5. Match Animation (Windup-Collide-Burst)

Satisfying match animation in 3 phases:

```gdscript
func animate_match(tile_a: Node2D, tile_b: Node2D, on_complete: Callable) -> void:
    var midpoint: Vector2 = (tile_a.global_position + tile_b.global_position) / 2.0

    # Reparent to animation layer (renders above board)
    var pos_a: Vector2 = tile_a.global_position
    var pos_b: Vector2 = tile_b.global_position
    tile_a.reparent(self)
    tile_b.reparent(self)
    tile_a.global_position = pos_a
    tile_b.global_position = pos_b
    tile_a.z_index = 200
    tile_b.z_index = 200

    # Phase 1: Wind up (pull apart)
    var dir_a: Vector2 = (pos_a - midpoint).normalized()
    var dir_b: Vector2 = (pos_b - midpoint).normalized()
    var windup_a: Vector2 = pos_a + dir_a * 35.0
    var windup_b: Vector2 = pos_b + dir_b * 35.0

    # Phase 2: Collide (fly to midpoint)
    var tw_a: Tween = create_tween()
    tw_a.tween_property(tile_a, "global_position", windup_a, 0.15)
    tw_a.tween_property(tile_a, "global_position", midpoint, 0.2)

    var tw_b: Tween = create_tween()
    tw_b.tween_property(tile_b, "global_position", windup_b, 0.15)
    tw_b.tween_property(tile_b, "global_position", midpoint, 0.2)

    # Phase 3: Burst (particles + cleanup)
    tw_a.tween_callback(func():
        _spawn_match_particles(midpoint)
        tile_a.queue_free()
        tile_b.queue_free()
        on_complete.call()
    )
```

### 6. Board Click Handling

Click detection must handle layered tiles correctly (topmost tile wins):

```gdscript
func _handle_click(click_pos: Vector2) -> void:
    var clicked_tile: MahjongTile = null
    var highest_z: int = -1
    for pos in _tiles:
        var tile: MahjongTile = _tiles[pos]
        var rect: Rect2 = tile.get_click_rect()
        if rect.has_point(click_pos) and pos.z > highest_z:
            clicked_tile = tile
            highest_z = pos.z

    if clicked_tile == null:
        _deselect()
        return
    if not clicked_tile.is_free:
        return  # Blocked tiles are not interactive

    if _selected_tile == null:
        _selected_tile = clicked_tile
        _selected_tile.set_selected(true)
    elif _selected_tile == clicked_tile:
        _deselect()
    else:
        var data_a: Dictionary = _logic.tile_data[_selected_tile.grid_pos]
        var data_b: Dictionary = _logic.tile_data[clicked_tile.grid_pos]
        if MahjongTileData.tiles_match(data_a, data_b):
            _resolve_match(_selected_tile, clicked_tile)
        else:
            _selected_tile.set_selected(false)
            _selected_tile = clicked_tile
            _selected_tile.set_selected(true)
```

---

## Scene Structure

### Solitaire

```
Solitaire
+-- Stock (Pile)
+-- Waste (Pile)
+-- Foundations (4 Piles)
+-- Tableau (7 Piles)
+-- UI (CanvasLayer)
|   +-- ScoreDisplay
|   +-- TimerDisplay
|   +-- Buttons (Undo, Hint, NewGame)
+-- Cards
```

### Mahjong Solitaire

```
Main (Node2D)
+-- GameBackground (Node2D) -> gradient + ambient particles
+-- BoardManager (Node2D) -> tile spawning, click handling, board state
+-- AnimationManager (Node2D) -> match tweens, particles, score popups
+-- ScoreManager (Node) -> scoring, combos, milestones
+-- GameManager (Node) -> state machine (READY/PLAYING/PAUSED/WON/LOST)
+-- HUD (CanvasLayer) -> timer, score, streak meter, buttons
+-- PauseScreen (CanvasLayer, layer=10) -> pause overlay with countdown
+-- GameFinishScreen (CanvasLayer, layer=10) -> score breakdown display
```

---

## Signal Flow

### Match Resolution

```
click -> BoardManager._handle_click()
  -> [first click] tile.set_selected(true)
  -> [second click + match] _resolve_match()
     -> match_made signal -> main._on_match_made()
        -> score.add_match() -> score_changed -> hud.update_score()
        -> anim.animate_match() (windup -> collide -> particles + popup)
        -> hud.flash_match() + trigger_streak()
     -> _update_free_states()
     -> board_cleared / no_moves_available (if applicable)
```

### Game State

```
GameManager.change_state() -> state_changed signal -> main._on_state_changed()
  PLAYING: enable input, start timer
  PAUSED: show pause overlay, disable input
  WON/LOST: disable input, show finish screen
```

---

## Level Layout Format

```json
{
  "levels": [
    {
      "id": "garden",
      "name": "Garden",
      "difficulty": "easy",
      "description": "A gentle introduction with wide layers",
      "positions": [[0,0,0], [2,0,0], [4,0,0], ...]
    }
  ]
}
```

Each position is `[x, y, z]` in half-tile grid coordinates. Total positions must be even (144 is standard for a full mahjong set). Positions use 2-unit steps for adjacent tiles (e.g., [0,0,0] and [2,0,0] are side-by-side; [0,0,0] and [1,1,1] overlaps from above).

---

## Configuration (GameConfig Resource)

| Parameter | Default | Description |
|-----------|---------|-------------|
| match_time | 180.0 | Seconds for timed gameplay |
| base_match_score | 100 | Points per match |
| combo_score_step | 30 | Additional points per combo level |
| streak_max_time | 6.0 | Combo decay time at combo 1 |
| streak_min_time | 2.0 | Combo decay time at max ramp |
| streak_ramp_steps | 4 | Steps from max to min decay time |
| starting_level | "garden" | Default level ID |
| pause_max_time | 60.0 | Auto-resume countdown in pause |
| time_bonus_per_second | 10.0 | Points per second remaining at win |
| windup_distance | 35.0 | Match animation pullback distance (px) |
| windup_duration | 0.15 | Match animation pullback time (s) |
| collision_duration | 0.2 | Match animation collision time (s) |
| particle_count | 20 | Match burst particle count |
| particle_lifetime | 0.8 | Particle lifetime (s) |

---

## Critical Implementation Notes

1. **Solvable generation must use the same free-tile rules as gameplay.** If _is_free_in_set (generation) and is_tile_free (gameplay) differ, boards may appear unsolvable despite being generated correctly.

2. **Disable input during match animation.** Set _input_enabled = false before emitting match_made and restore it after the animation callback. Otherwise players can select tiles that are mid-removal.

3. **Click detection must check Z-ordering.** When tiles overlap across layers, always pick the tile with the highest z value at the click position. Do not use Area2D/input_event signals (they don't respect z-order for overlapping Node2D children).

4. **Tile count must be even.** An odd number of positions means one tile has no match. Validate and warn at level load time.

5. **Combo decay runs in _process.** The ScoreManager must be in the scene tree for _process to fire. Do not instantiate it as a standalone RefCounted.

---

## Testing Checklist

- [ ] All tiles display with correct suit symbols and colors
- [ ] Free tiles are visually distinct from blocked tiles
- [ ] Clicking a free tile selects it; clicking again deselects
- [ ] Matching pair removes both tiles with animation
- [ ] Non-matching second click switches selection
- [ ] Blocked tiles cannot be selected
- [ ] Board is always solvable (test 100 generations)
- [ ] Win condition fires when board is cleared
- [ ] Loss condition fires when no matches remain
- [ ] Hint highlights a valid pair for ~1 second
- [ ] Combo counter increments on rapid matches
- [ ] Combo resets after streak timer expires
- [ ] Timer counts down and triggers loss at 0
- [ ] Score breakdown shows correct match/combo/time components
- [ ] Pause overlay hides board and counts down
- [ ] Board centering works for layouts of different sizes

---

*This document provides verified implementation patterns for solitaire and mahjong games in Godot 4.6 / 4.7, based on production-quality reference implementations.*
