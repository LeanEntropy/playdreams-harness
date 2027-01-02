# Match-3 - Core Technical Implementation

Core systems for match-3 puzzle games in Godot 4.6 / 4.7: grid management, match detection, gravity, visuals, and game flow.

**Related Documents:**
- [match-3-specials.md](match-3-specials.md) - Special gems, combinations, boosters
- [match-3-config.md](match-3-config.md) - Configuration system, themes, levels

---

## 1. Project Configuration

### 1.1 Godot Version
- **Engine:** Godot 4.6 / 4.7
- **Renderer:** Mobile (Forward+)

### 1.2 Core Features
- 8x8 grid-based puzzle gameplay
- Minimum 3-in-a-row matching
- Special gems (Striped, Wrapped, Color Bomb)
- Cascade/chain reaction system
- Responsive portrait/landscape layout

---

## 2. Architecture

### 2.1 Design Principles

1. **Separation of Concerns**: Game logic (GameManager) is separate from visual representation (GameBoard, Gem)
2. **Configuration-Driven**: All gameplay parameters are externalized to resource files
3. **Signal-Based Communication**: Loose coupling between components via Godot signals
4. **Autoload Singletons**: Global managers accessible from anywhere

### 2.2 Directory Structure

```
your_match3_project/
├── config/
│   ├── game_config.tres      # Gameplay settings resource
│   └── theme_default.tres    # Visual theme resource
├── scripts/
│   ├── autoload/
│   │   ├── ConfigManager.gd  # Configuration access singleton
│   │   ├── GameManager.gd    # Core game state & logic singleton
│   │   └── BoosterManager.gd # Booster inventory singleton
│   ├── board/
│   │   ├── GameBoard.gd      # Visual board, animations, input
│   │   ├── Gem.gd            # Individual gem visuals & input
│   │   └── SpecialCombinations.gd  # Special gem combo logic
│   ├── config/
│   │   ├── GameConfig.gd     # Game settings resource class
│   │   └── ThemeConfig.gd    # Theme resource class
│   ├── Enums.gd              # Global enumerations
│   └── Main.gd               # Main scene controller, UI
├── scenes/
│   ├── Main.tscn             # Main game scene
│   ├── GameBoard.tscn        # Board scene
│   └── Gem.tscn              # Gem prefab scene
└── assets/
    ├── gems/                 # Gem textures
    ├── backgrounds/
    ├── ui/
    └── audio/
```

### 2.3 Autoload Order

```gdscript
ConfigManager = "res://scripts/autoload/ConfigManager.gd"  # First
GameManager = "res://scripts/autoload/GameManager.gd"
BoosterManager = "res://scripts/autoload/BoosterManager.gd"
```

---

## 3. Data Structures

### 3.1 Enums

```gdscript
class_name Enums

enum GemColor {
    NONE = 0,    # Empty cell
    RED = 1,
    ORANGE = 2,
    YELLOW = 3,
    GREEN = 4,
    BLUE = 5,
    PURPLE = 6
}

enum SpecialType {
    NONE = 0,
    STRIPED_H = 1,   # Horizontal striped - clears row
    STRIPED_V = 2,   # Vertical striped - clears column
    WRAPPED = 3,     # Wrapped - 3x3 explosion
    COLOR_BOMB = 4   # Color bomb - clears all of one color
}
```

### 3.2 Grid Data Structure

```gdscript
var grid: Array[Array] = []  # grid[x][y]

# Each cell contains:
{
    "color": Enums.GemColor,    # Gem color (NONE = empty)
    "special": Enums.SpecialType  # Special type (NONE = regular)
}
```

**Coordinate System:**
- Origin (0,0) is top-left
- X increases rightward (columns)
- Y increases downward (rows)

### 3.3 Match Data Structure

```gdscript
{
    "cells": Array[Vector2i],  # All positions in the match
    "direction": String,       # "horizontal" or "vertical"
    "length": int              # Number of gems matched
}
```

---

## 4. Core Systems

### 4.1 Grid Initialization

```gdscript
func start_new_game() -> void:
    grid.clear()
    for x in range(grid_width):
        var column: Array[Dictionary] = []
        for y in range(grid_height):
            column.append({"color": Enums.GemColor.NONE, "special": Enums.SpecialType.NONE})
        grid.append(column)

    # Fill with random colors (no initial matches)
    for x in range(grid_width):
        for y in range(grid_height):
            grid[x][y]["color"] = _get_random_color_no_match(x, y)

    # Ensure at least one valid move exists
    if not has_possible_moves():
        shuffle_board()

    score = 0
    moves_left = starting_moves
    combo_count = 0
```

### 4.2 Random Color Without Match

```gdscript
func _get_random_color_no_match(x: int, y: int) -> Enums.GemColor:
    var available_colors: Array[Enums.GemColor] = [
        Enums.GemColor.RED, Enums.GemColor.ORANGE, Enums.GemColor.YELLOW,
        Enums.GemColor.GREEN, Enums.GemColor.BLUE, Enums.GemColor.PURPLE
    ]

    # Remove colors that would create horizontal match
    if x >= 2:
        var c1 = grid[x-1][y]["color"]
        var c2 = grid[x-2][y]["color"]
        if c1 == c2 and c1 in available_colors:
            available_colors.erase(c1)

    # Remove colors that would create vertical match
    if y >= 2:
        var c1 = grid[x][y-1]["color"]
        var c2 = grid[x][y-2]["color"]
        if c1 == c2 and c1 in available_colors:
            available_colors.erase(c1)

    return available_colors[randi() % available_colors.size()]
```

### 4.3 Match Detection Algorithm

```gdscript
func find_matches() -> Array[Dictionary]:
    var matches: Array[Dictionary] = []

    # Scan horizontal matches
    for y in range(grid_height):
        var x = 0
        while x < grid_width:
            var color = grid[x][y]["color"]
            if color == Enums.GemColor.NONE:
                x += 1
                continue

            var match_length = 1
            while x + match_length < grid_width and grid[x + match_length][y]["color"] == color:
                match_length += 1

            if match_length >= min_match:
                var cells: Array[Vector2i] = []
                for i in range(match_length):
                    cells.append(Vector2i(x + i, y))
                matches.append({
                    "cells": cells,
                    "direction": "horizontal",
                    "length": match_length
                })

            x += max(1, match_length)

    # Scan vertical matches (same logic, swapped axes)
    for x in range(grid_width):
        var y = 0
        while y < grid_height:
            var color = grid[x][y]["color"]
            if color == Enums.GemColor.NONE:
                y += 1
                continue

            var match_length = 1
            while y + match_length < grid_height and grid[x][y + match_length]["color"] == color:
                match_length += 1

            if match_length >= min_match:
                var cells: Array[Vector2i] = []
                for i in range(match_length):
                    cells.append(Vector2i(x, y + i))
                matches.append({
                    "cells": cells,
                    "direction": "vertical",
                    "length": match_length
                })

            y += max(1, match_length)

    return matches
```

### 4.4 Gravity System

```gdscript
func apply_gravity() -> Array[Dictionary]:
    var movements: Array[Dictionary] = []

    for x in range(grid_width):
        var write_y = grid_height - 1

        for read_y in range(grid_height - 1, -1, -1):
            if grid[x][read_y]["color"] != Enums.GemColor.NONE:
                if read_y != write_y:
                    movements.append({
                        "from": Vector2i(x, read_y),
                        "to": Vector2i(x, write_y)
                    })
                    grid[x][write_y] = grid[x][read_y].duplicate()
                    grid[x][read_y] = {"color": Enums.GemColor.NONE, "special": Enums.SpecialType.NONE}
                write_y -= 1

    return movements

func fill_empty_spaces() -> Array[Vector2i]:
    var filled: Array[Vector2i] = []

    for x in range(grid_width):
        for y in range(grid_height):
            if grid[x][y]["color"] == Enums.GemColor.NONE:
                grid[x][y]["color"] = _get_random_color()
                grid[x][y]["special"] = Enums.SpecialType.NONE
                filled.append(Vector2i(x, y))

    return filled
```

### 4.5 Move Validation

```gdscript
func can_swap(pos1: Vector2i, pos2: Vector2i) -> bool:
    var diff = (pos1 - pos2).abs()
    if diff.x + diff.y != 1:
        return false
    if not _is_valid_position(pos1) or not _is_valid_position(pos2):
        return false
    return true

func has_possible_moves() -> bool:
    for x in range(grid_width):
        for y in range(grid_height):
            if x < grid_width - 1:
                if _would_create_match(Vector2i(x, y), Vector2i(x + 1, y)):
                    return true
            if y < grid_height - 1:
                if _would_create_match(Vector2i(x, y), Vector2i(x, y + 1)):
                    return true
    return false

func _would_create_match(pos1: Vector2i, pos2: Vector2i) -> bool:
    # Temporarily swap
    var temp = grid[pos1.x][pos1.y].duplicate()
    grid[pos1.x][pos1.y] = grid[pos2.x][pos2.y].duplicate()
    grid[pos2.x][pos2.y] = temp

    var has_match = not find_matches().is_empty()

    # Swap back
    temp = grid[pos1.x][pos1.y].duplicate()
    grid[pos1.x][pos1.y] = grid[pos2.x][pos2.y].duplicate()
    grid[pos2.x][pos2.y] = temp

    return has_match
```

---

## 5. Visual System

### 5.1 Board Layout Calculation

```gdscript
func _calculate_layout() -> void:
    var viewport_size := get_viewport_rect().size
    var margins := ConfigManager.get_margins(viewport_size)

    var available_width: float = viewport_size.x - margins["sides"] * 2
    var available_height: float = viewport_size.y - margins["top"] - margins["bottom"]

    tile_size = min(
        available_width / GameManager.grid_width,
        available_height / GameManager.grid_height
    )
    tile_size = clamp(tile_size, ConfigManager.get_min_tile_size(), ConfigManager.get_max_tile_size())

    var board_size := Vector2(tile_size * GameManager.grid_width, tile_size * GameManager.grid_height)
    grid_offset = Vector2(
        (viewport_size.x - board_size.x) / 2.0,
        margins["top"] + (available_height - board_size.y) / 2.0
    )
```

### 5.2 Gem Visual Management

```gdscript
func _update_visual() -> void:
    var theme_texture := ConfigManager.get_gem_texture(gem_color)
    if theme_texture:
        sprite.texture = theme_texture
        var tex_size := float(theme_texture.get_width())
        var target_size := float(ConfigManager.get_base_gem_size()) * _tile_scale
        _sprite_scale = target_size / tex_size
        sprite.scale = Vector2(_sprite_scale, _sprite_scale)
    else:
        # Fallback: procedurally generated colored circle
        sprite.texture = _create_circle_texture()
        sprite.modulate = ConfigManager.get_gem_fallback_color(gem_color)
        _sprite_scale = _tile_scale
        sprite.scale = Vector2(_sprite_scale, _sprite_scale)
```

### 5.3 Animation System

```gdscript
# Swap animation
func animate_swap_to(target_pos: Vector2, duration: float) -> Tween:
    var tween := create_tween()
    tween.tween_property(self, "position", target_pos, duration).set_ease(Tween.EASE_IN_OUT)
    return tween

# Destroy animation
func animate_destroy() -> Tween:
    var tween := create_tween()
    tween.set_parallel(true)
    tween.tween_property(sprite, "scale", Vector2.ZERO, duration)
    tween.tween_property(sprite, "rotation", TAU, duration)
    tween.tween_property(self, "modulate:a", 0.0, duration)
    return tween

# Drop animation
func animate_to_position(target_pos: Vector2, duration: float) -> Tween:
    var tween := create_tween()
    tween.tween_property(self, "position", target_pos, duration).set_ease(Tween.EASE_OUT)
    return tween

# Spawn animation
func animate_spawn() -> Tween:
    sprite.scale = Vector2.ZERO
    var tween := create_tween()
    tween.tween_property(sprite, "scale", Vector2(_sprite_scale, _sprite_scale), duration)
        .set_ease(Tween.EASE_OUT).set_trans(Tween.TRANS_BACK)
    return tween
```

### 5.4 Input Handling

```gdscript
func _input(event: InputEvent) -> void:
    if not (event is InputEventMouseButton and event.button_index == MOUSE_BUTTON_LEFT):
        return

    if event.pressed:
        var local_pos := to_local(event.global_position)
        if _get_click_rect().has_point(local_pos):
            _swipe_start_pos = event.global_position
            _touch_started = true
    elif _touch_started:
        var swipe_vector: Vector2 = event.global_position - _swipe_start_pos
        if swipe_vector.length() >= SWIPE_THRESHOLD:
            swiped.emit(self, _get_swipe_direction(swipe_vector))
        else:
            clicked.emit(self)
        _touch_started = false

func _get_swipe_direction(swipe_vector: Vector2) -> Vector2:
    if abs(swipe_vector.x) > abs(swipe_vector.y):
        return Vector2(sign(swipe_vector.x), 0)
    else:
        return Vector2(0, sign(swipe_vector.y))
```

---

## 6. Game Flow State Machine

```
┌─────────────────────────────────────────────────────────────┐
│                         IDLE                                 │
│  - Waiting for player input                                  │
│  - Can select gems, activate boosters                        │
└─────────────────────┬───────────────────────────────────────┘
                      │ Player swaps gems
                      ▼
┌─────────────────────────────────────────────────────────────┐
│                      PROCESSING                              │
│  - GameManager.processing_moves = true                       │
│  - Input is blocked                                          │
└─────────────────────┬───────────────────────────────────────┘
                      │
          ┌───────────┴───────────┐
          ▼                       ▼
┌─────────────────┐     ┌─────────────────┐
│  SWAP ANIMATION │     │ SPECIAL COMBO   │
└────────┬────────┘     └────────┬────────┘
         │                       │
         ▼                       ▼
┌─────────────────────────────────────────────────────────────┐
│                    CHECK MATCHES                             │
└─────────────────────┬───────────────────────────────────────┘
         │                       │
    No matches              Has matches
         │                       │
         ▼                       ▼
┌─────────────────┐     ┌─────────────────────────────────────┐
│  REVERT SWAP    │     │            CASCADE LOOP              │
└────────┬────────┘     │  1. Increment combo                  │
         │              │  2. Highlight matches                │
         │              │  3. Activate special gems            │
         │              │  4. Remove & score matches           │
         │              │  5. Create special if pattern found  │
         │              │  6. Animate destruction              │
         │              │  7. Apply gravity                    │
         │              │  8. Refill from top                  │
         │              │  9. Check for new matches → repeat   │
         │              └─────────────────┬───────────────────┘
         │                                │
         └────────────────┬───────────────┘
                          ▼
┌─────────────────────────────────────────────────────────────┐
│                    CHECK GAME STATE                          │
│  - No moves left + score < target → GAME OVER               │
│  - Score >= target → WIN                                     │
│  - No possible moves → SHUFFLE                               │
└─────────────────────┬───────────────────────────────────────┘
                      ▼
┌─────────────────────────────────────────────────────────────┐
│                         IDLE                                 │
└─────────────────────────────────────────────────────────────┘
```

---

## 7. Scoring Formula

```gdscript
func add_score(gem_count: int) -> void:
    var base_score = gem_count * score_per_gem
    var combo_bonus = pow(combo_multiplier, combo_count)
    var total = int(base_score * combo_bonus)
    score += total
    score_changed.emit(score)
```

| Gems | Combo | Multiplier | Score |
|------|-------|------------|-------|
| 3    | 0     | 1.0x       | 30    |
| 3    | 1     | 1.5x       | 45    |
| 3    | 2     | 2.25x      | 67    |
| 4    | 0     | 1.0x       | 40    |
| 5    | 0     | 1.0x       | 50    |

---

## 8. Critical Edge Cases

### 8.1 Data/Visual Synchronization

```gdscript
# WRONG:
gems[x][y].queue_free()

# RIGHT:
GameManager.set_gem_data(pos, Enums.GemColor.NONE)
gems[x][y].queue_free()
gems[x][y] = null
```

### 8.2 Preventing Invalid Board States

```gdscript
func _finish_move() -> void:
    GameManager.processing_moves = false

    if not GameManager.has_possible_moves():
        await _shuffle_until_valid()

    board_idle.emit()

func _shuffle_until_valid() -> void:
    for attempt in 100:
        GameManager.shuffle_board()
        if GameManager.find_matches().is_empty() and GameManager.has_possible_moves():
            break
    _sync_visuals_to_grid()
```

### 8.3 Animation Safety

```gdscript
func _can_animate() -> bool:
    return not is_queued_for_deletion() and is_inside_tree()

func animate_destroy() -> Tween:
    if not _can_animate():
        return null
    # ... create tween
```

### 8.4 Combo Counter Timing

```gdscript
# Player initiates swap:
GameManager.reset_combo()  # combo = 0

# First cascade match:
GameManager.increment_combo()  # combo = 1

# Second cascade:
GameManager.increment_combo()  # combo = 2
```

---

## 9. Testing Checklist

### Basic Mechanics
- [ ] Horizontal 3-match works
- [ ] Vertical 3-match works
- [ ] Invalid swaps revert
- [ ] No-moves triggers shuffle
- [ ] Game over at 0 moves
- [ ] Win at target score

### Cascade System
- [ ] Chain reactions trigger correctly
- [ ] Combo counter increments
- [ ] Gravity fills gaps properly
- [ ] New gems spawn from top
- [ ] Screen resize adapts layout

---

## 10. Common Pitfalls

1. **Async/Await**: Always `await` animation tweens before modifying state
2. **Grid vs Visual**: Keep grid data and visuals in sync
3. **Texture Scaling**: Theme textures may be any size - scale based on actual dimensions
4. **Signal Order**: Ensure signals are connected in `_ready()` before game starts
5. **is_instance_valid()**: Always check before accessing potentially-freed gems
6. **Cascade Depth Limit**: Use a safety limit (e.g., 50) to prevent infinite loops

---

*See [match-3-specials.md](match-3-specials.md) for special gems and boosters, [match-3-config.md](match-3-config.md) for configuration.*
