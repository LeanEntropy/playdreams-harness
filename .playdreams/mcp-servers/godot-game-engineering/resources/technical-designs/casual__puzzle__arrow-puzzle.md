# Arrow Puzzle - Core Technical Implementation

Core systems for arrow/path-clearing puzzle games in Godot 4.6 / 4.7: grid management, tap-to-clear mechanic, snake exit animations, and procedural level generation.

**Related Documents:**
- [arrow-puzzle_metagame.md](casual__puzzle__arrow-puzzle_metagame.md) - Progression, persistence, UI flow, level editor

---

## 1. Project Configuration

### 1.1 Godot Version
- **Engine:** Godot 4.6 / 4.7
- **Renderer:** Mobile (Compatibility)
- **Viewport:** 720x1280 portrait, canvas_items stretch, keep_width aspect

### 1.2 Core Features
- Grid-based puzzle: tap arrows to slide them off when exit path is clear
- Multi-cell arrows with arbitrary waypoint paths (L-shapes, zigzags)
- Hearts/lives system (lose heart on first wrong tap per arrow)
- Non-rectangular grid shapes via active cell masks
- Two visual themes: minimal (sharp) and pastel (rounded)
- Procedural level generation via Hamiltonian path algorithm
- Built-in level editor tool

### 1.3 No Physics
This genre uses **no physics engine at all**. No collision layers, no RigidBody, no CharacterBody. Everything is grid math + custom `_draw()` rendering + tween animations.

---

## 2. Architecture

### 2.1 Design Principles

1. **Grid-Logic Separation**: `GridSystem` (RefCounted) tracks cell occupancy; `GameBoard` (Node2D) handles visuals and input
2. **Custom Drawing**: All arrows use `_draw()` override -- no sprites, no textures for gameplay elements
3. **Theme Dictionary**: All colors/styles read from `Config.get_theme()` at runtime, switching theme is a constant change + relaunch
4. **Signal-Driven Flow**: Main scene wires all screen transitions through signals, no direct cross-references

### 2.2 Directory Structure

```
arrow_puzzle/
├── scripts/
│   ├── config.gd            # Constants, theme system, geometry ratios
│   ├── main.gd              # Screen flow orchestrator
│   ├── game_board.gd        # Core gameplay (tap, exit, zoom, pan)
│   ├── arrow.gd             # Arrow entity (drawing, animation)
│   ├── grid_system.gd       # Grid data (occupancy, path checks)
│   ├── level_generator.gd   # Hamiltonian path procedural gen
│   ├── game_manager.gd      # Autoload: progress persistence
│   ├── audio_manager.gd     # Autoload: sound + haptics
│   ├── hud.gd               # In-game UI overlay
│   ├── start_screen.gd      # Home screen
│   ├── victory_screen.gd    # Level complete overlay
│   ├── settings_screen.gd   # Settings toggles
│   ├── generator_screen.gd  # Level editor tool
│   └── trail_effect.gd      # Fade-out dots on exit path
├── scenes/
│   ├── main.tscn             # Root scene
│   ├── game_board.tscn       # Game area
│   ├── arrow.tscn            # Arrow prefab (Area2D + CollisionShape2D)
│   ├── start_screen.tscn
│   ├── settings_screen.tscn
│   ├── victory_screen.tscn
│   ├── hud.tscn
│   └── generator_screen.tscn
├── data/
│   ├── levels.json           # Pre-designed levels
│   └── generator_rules.json  # Tier definitions for procedural gen
└── assets/
    └── audio/                # OGG sound effects
```

### 2.3 Autoload Order

```
GameManager = "res://scripts/game_manager.gd"   # First: loads levels + progress
AudioManager = "res://scripts/audio_manager.gd"  # Second: preloads sounds
```

---

## 3. Data Structures

### 3.1 Grid Cell Values

```gdscript
# GridSystem.grid[row][col] values:
# -2  = Inactive cell (outside non-rectangular shape boundary)
# -1  = Empty active cell (no arrow occupying it)
# 0+  = Arrow ID occupying this cell
```

### 3.2 Arrow Data

```gdscript
# In Arrow (Area2D):
var arrow_id: int          # Unique ID assigned during level load
var cells: Array[Vector2i] # All grid cells this arrow occupies (col, row)
var head_cell: Vector2i    # The cell with the arrowhead (exit origin)
var direction: String      # "U", "D", "L", "R"
var dir_vector: Vector2i   # Config.DIR_VECTORS[direction]
var is_multi_cell: bool    # cells.size() > 1
var is_exiting: bool       # Currently in exit animation
var is_failed: bool        # Has been tapped while blocked (costs heart once)
```

### 3.3 Level Data (JSON)

```json
{
  "name": "Cross Roads",
  "columns": 5,
  "rows": 5,
  "arrows": [
    {"path": [[0,2], [2,2], [2,0]], "dir": "U"},
    {"col": 3, "row": 1, "dir": "R"},
    {"col": 1, "row": 3, "dir": "L", "length": 3}
  ],
  "shape": [[0,0], [1,0], [2,0], [0,1], [1,1]],
  "tutorial": false
}
```

**Arrow definition formats (all three supported):**

| Format | Fields | Use Case |
|--------|--------|----------|
| Waypoint path | `path: [[col,row],...], dir` | Multi-cell with bends (L-shapes, zigzags) |
| Single cell | `col, row, dir` | Single-cell arrow |
| Multi-cell straight | `col, row, dir, length` | Multi-cell in one direction |

`shape` is optional. If omitted, the grid is a full rectangle.

### 3.4 Direction Vectors

```gdscript
const DIR_VECTORS := {
    "U": Vector2i(0, -1),
    "D": Vector2i(0, 1),
    "L": Vector2i(-1, 0),
    "R": Vector2i(1, 0),
}
```

---

## 4. Core Systems

### 4.1 GridSystem (Path Checking)

The heart of gameplay. A `RefCounted` class that tracks which cells are occupied.

```gdscript
class_name GridSystem
extends RefCounted

var columns: int
var rows: int
var grid: Array        # 2D array: grid[row][col] = int
var arrow_count: int = 0

func _init(cols: int, r: int, active_cells: Array = []) -> void:
    # If active_cells is empty: all cells are active (-1)
    # If active_cells is provided: only those cells are active, rest are -2

func is_path_clear(arrow_id: int, head_cell: Vector2i, direction: Vector2i) -> bool:
    # Walk from head_cell + direction to grid edge
    # Return true if every cell is: empty (-1), inactive (-2), or belongs to this arrow
    # Return false if any cell belongs to a different arrow

func find_blocking_cell(arrow_id: int, head_cell: Vector2i, direction: Vector2i) -> Vector2i:
    # Same walk as is_path_clear, but returns the first blocking cell position
    # Returns Vector2i(-1, -1) if path is clear
```

**Key insight**: Inactive cells (-2) count as "clear" -- the arrow exits the shape boundary, which is valid. This enables non-rectangular grids.

### 4.2 Tap Handling (GameBoard)

```gdscript
func _process_tap(pos: Vector2) -> void:
    var col := floori((pos.x - grid_origin.x) / cell_size)
    var row := floori((pos.y - grid_origin.y) / cell_size)
    var arrow_id := grid_system.get_arrow_at(col, row)
    if arrow_id < 0:
        return
    _handle_arrow_tap(arrow_id)

func _handle_arrow_tap(arrow_id: int) -> void:
    var arrow: Arrow = arrows[arrow_id]
    if arrow.is_exiting:
        return

    if grid_system.is_path_clear(arrow_id, arrow.head_cell, arrow.dir_vector):
        # SUCCESS: remove from grid, spawn trail, animate exit
        move_count += 1
        grid_system.remove_arrow(arrow_id, arrow.cells)
        _spawn_trail(arrow)
        _exiting_count += 1
        arrow.animate_exit()
        AudioManager.play("tap_arrow")
    else:
        # BLOCKED: nudge toward blocker, lose heart (first time only)
        var blocker := grid_system.find_blocking_cell(...)
        arrow.animate_nudge_to(blocker_world_pos)
        if not arrow.is_failed:
            hearts -= 1
            hearts_changed.emit(hearts)
        arrow.is_failed = true
        AudioManager.play("arrow_blocked")
        AudioManager.haptic(30)
```

**Critical sequence**: Remove from grid BEFORE animating exit. The arrow visually slides out over several frames, but other arrows must be able to use its cells immediately.

### 4.3 Level Completion Check

```gdscript
func _on_arrow_exit_finished(arrow_id: int) -> void:
    arrows.erase(arrow_id)
    _exiting_count -= 1
    queue_redraw()
    if grid_system.is_cleared() and _exiting_count <= 0:
        AudioManager.play("level_clear")
        all_arrows_cleared.emit()
```

`is_cleared()` checks `arrow_count <= 0`. Must also check `_exiting_count` because multiple arrows can be exiting simultaneously.

### 4.4 Grid Layout Calculation

```gdscript
func _calculate_grid_layout() -> void:
    var base := Config.FIXED_CELL_SIZE  # 65.0 px

    # Auto-zoom if grid doesn't fit at base size
    var needed_w := base * float(grid_columns)
    var needed_h := base * float(grid_rows)
    var max_w := float(Config.VIEWPORT_WIDTH) - Config.GRID_MARGIN * 2.0
    var max_h := float(Config.VIEWPORT_HEIGHT) * Config.GRID_VERTICAL_RATIO
    var auto_zoom := 1.0
    if needed_w > max_w or needed_h > max_h:
        auto_zoom = minf(max_w / needed_w, max_h / needed_h)

    cell_size = base * auto_zoom * _zoom_level

    # Center on screen, apply pan offset, clamp pan
    grid_origin = centered_position + _pan_offset
```

Arrows always appear the same size on small grids. Large grids automatically zoom out to fit.

---

## 5. Animation Patterns

### 5.1 Exit Animation (Snake)

Multi-cell arrows exit as a "snake" -- the head advances in the exit direction while the body follows through the original waypoint path.

```gdscript
# In Arrow._process_exit():
if is_multi_cell:
    _snake_head_advance += Config.EXIT_SPEED * delta  # 4800 px/s
    _update_snake_draw_pos()  # Recompute body positions based on head advance
    queue_redraw()
    # Check if tail has left viewport
else:
    position += dir_f * Config.EXIT_SPEED * delta
    queue_redraw()
```

`_update_snake_draw_pos()` walks backward from the head position through the original path waypoints, placing the body along the path up to `body_length` pixels behind the head.

### 5.2 Nudge Animation (Blocked Feedback)

Multi-cell arrows use a physics-inspired oscillation:

```gdscript
# Forward phase: lunge toward blocker
_snake_head_advance += speed * delta

# Return phase: decaying sine wave
_snake_head_advance = distance * exp(-DECAY * t) * cos(FREQ * t)
# FREQ = 35 rad/s, DECAY = 7.0
```

Single-cell arrows use a simple tween: forward 40% duration, back 60% duration.

### 5.3 Entrance Animation

Staggered scale-up from zero:

```gdscript
func animate_entrance(delay: float) -> void:
    scale = Vector2.ZERO
    var tween := create_tween()
    tween.tween_interval(delay)
    tween.tween_property(self, "scale", Vector2.ONE, 0.3) \
        .set_ease(Tween.EASE_OUT).set_trans(Tween.TRANS_BACK)
```

Each arrow delays by `index * 0.05` seconds, creating a cascading pop-in effect.

---

## 6. Drawing System

### 6.1 Theme Dispatch

```gdscript
func _draw() -> void:
    var theme: Dictionary = Config.get_theme()
    if theme["arrow_style"] == "rounded":
        _draw_rounded()
    else:
        _draw_sharp()
```

### 6.2 Sharp Style (Minimal Theme)

- **Body**: Filled rectangle polygon along movement axis, width = `cell_size * 0.20`
- **Head**: Triangle polygon, width = `cell_size * 0.38`, length = `cell_size * 0.25`
- **Multi-cell bends**: Corner fill rectangles at direction-change cells
- **Colors**: Black normal, blue exit, red failed

### 6.3 Rounded Style (Pastel Theme)

- **Body segments**: Rounded rectangles (pill capsules) with gap between cells
- **Shadow**: Darkened copy offset by `Vector2(0, 6)` drawn first
- **Chevron**: White V-shape on head cell indicating direction
- **Per-arrow colors**: Rotating 8-color pastel palette assigned at setup
- **Corner cells**: Square rounded-rect fills at path direction changes

### 6.4 Board Drawing

The `GameBoard._draw()` renders:
1. Guide lines (if enabled): rectangle polygon from head to viewport edge
2. Dot markers on empty active cells: small circles at cell centers

---

## 7. Procedural Level Generation

### 7.1 Algorithm Overview

```
1. Find Hamiltonian path through all active cells (Warnsdorf's heuristic + DFS)
2. Split path into N segments (target arrow count)
3. Assign head cell and direction to each segment
4. Verify solvability via recursive solver
5. Compute difficulty metrics (choice width, blocking depth)
```

### 7.2 Hamiltonian Path (Step 1)

```gdscript
func _find_hamiltonian_path() -> Array[Vector2i]:
    # For odd cell count: start from larger bipartite color class
    # Try up to 15 random starting cells
    # DFS with Warnsdorf ordering (visit lowest-degree neighbors first)
    # Budget: 500,000 steps max
```

Warnsdorf's heuristic dramatically reduces search space. Random tiebreaking produces varied levels from different seeds.

### 7.3 Path Splitting (Step 2)

```gdscript
func _split_path(path: Array[Vector2i], count: int) -> Array:
    # Minimum segment size: 3 cells (falls back to 2 if needed)
    # Distribute remaining cells randomly across segments
```

### 7.4 Head/Direction Assignment (Step 3)

```gdscript
func _pick_head_and_dir(cells: Array[Vector2i]) -> Dictionary:
    # Head must be at one end of the segment (first or last cell)
    # Direction = vector from second-to-last to last cell
    # Must not self-block: path from head in direction must not cross own cells
```

### 7.5 Solvability Verification (Step 4)

Recursive solver simulates clearing arrows in every possible order:

```gdscript
func _find_solve_order() -> Array:
    # At each step, find all currently clearable arrows
    # Try each one: remove from grid, recurse
    # If all arrows cleared: return the order
    # Budget: 50,000 iterations max
```

### 7.6 Tier Definitions

Defined in `generator_rules.json`:

| Tier | Grid Size | Arrow Count | Avg Choice Width |
|------|-----------|-------------|------------------|
| Easy | 3x3 - 4x4 | 3-5 | High (many clearable at once) |
| Medium | 4x5 - 5x5 | 5-7 | Medium |
| Hard | 5x6 - 6x6 | 7-10 | Low (tight sequences) |
| Expert | 6x7+ | 10-15 | Very low (often only 1 clearable) |

---

## 8. System Interaction Diagram

```
┌─────────────┐      play_pressed       ┌──────────────┐
│ StartScreen │─────────────────────────>│     Main     │
│             │<─────────────────────────│ (orchestrator)│
│             │      show_screen()       │              │
└─────────────┘                          └──────┬───────┘
                                                │
                    load_level(data)             │
              ┌─────────────────────────────────┘
              ▼
┌──────────────────┐   is_path_clear()   ┌──────────────┐
│    GameBoard     │────────────────────>│  GridSystem   │
│ (tap handling,   │   remove_arrow()    │  (grid data)  │
│  animations,     │<───────────────────│              │
│  zoom/pan)       │                     └──────────────┘
└──────┬───────────┘
       │ all_arrows_cleared
       ▼
┌──────────────┐    advance_requested    ┌──────────────┐
│VictoryScreen │────────────────────────>│     Main     │
└──────────────┘                         │              │
                                         │ complete_    │
                                         │ current_level│
                                         └──────┬───────┘
                                                │
                                                ▼
                                         ┌──────────────┐
                                         │ GameManager  │
                                         │ (autoload)   │
                                         │ save/load    │
                                         └──────────────┘

Audio flow: Any script calls AudioManager.play("sound_name") directly
```

---

## 9. Zoom and Pan Controls

```gdscript
# Mouse wheel: zoom step +-0.1
# Pinch gesture: multiply by gesture.factor
# Drag: accumulate motion.relative into _pan_offset

func _apply_zoom(new_zoom: float) -> void:
    _zoom_level = clampf(new_zoom, 0.5, 2.0)
    _calculate_grid_layout()
    _reposition_arrows()  # Update all arrow positions and cell_size
    queue_redraw()
```

Pan is clamped so at least 25% of the viewport always shows the board (`PAN_VISIBLE_RATIO`).

After zoom/pan, all non-exiting arrows are repositioned:

```gdscript
func _reposition_arrows() -> void:
    for id in arrows:
        var arrow: Arrow = arrows[id]
        if arrow.is_exiting:
            continue
        arrow.position = grid_origin + Vector2(arrow.cells[0]) * cell_size
        arrow.cell_size = cell_size
        arrow._update_collision_shape()
        arrow.queue_redraw()
```

---

## 10. Critical Edge Cases

### 10.1 Remove Before Animate

```gdscript
# WRONG: arrow visually exits but still blocks others
arrow.animate_exit()
grid_system.remove_arrow(arrow_id, arrow.cells)

# RIGHT: free cells immediately, then animate
grid_system.remove_arrow(arrow_id, arrow.cells)
arrow.animate_exit()
```

### 10.2 Exiting Count Gate

```gdscript
# WRONG: triggers completion while arrows still animating off-screen
if grid_system.is_cleared():
    all_arrows_cleared.emit()

# RIGHT: wait for all exit animations to finish
if grid_system.is_cleared() and _exiting_count <= 0:
    all_arrows_cleared.emit()
```

### 10.3 Failed Flag Per Arrow

```gdscript
# Hearts are deducted only on FIRST failed tap per arrow
if not arrow.is_failed:
    hearts -= 1
arrow.is_failed = true  # Subsequent taps on same blocked arrow are free
```

### 10.4 Shape Boundary as Clear

```gdscript
# In GridSystem.is_path_clear:
if cell_val == -2:   # Inactive cell = left the shape = path is clear
    return true
```

An arrow pointing toward a shape boundary can always exit.

---

## 11. Testing Checklist

### Core Mechanics
- [ ] Tap clearable arrow: exits with snake animation
- [ ] Tap blocked arrow: nudge + heart loss + fail color
- [ ] Re-tap same blocked arrow: nudge only, no additional heart loss
- [ ] Clear all arrows: victory screen appears
- [ ] Hearts reach 0: game over dialog appears

### Multi-cell Arrows
- [ ] L-shaped arrows: snake follows bend during exit
- [ ] Zigzag arrows: body segments follow waypoint path
- [ ] Head at either end of path works correctly

### Non-rectangular Grids
- [ ] Arrow pointing toward inactive cells can exit
- [ ] Shape boundary cells display correctly (no dots)
- [ ] Generator produces valid levels with shape masks

### Zoom and Pan
- [ ] Mouse wheel zooms in/out
- [ ] Pinch gesture zooms on mobile
- [ ] Drag pans the board
- [ ] Board stays at least 25% visible after pan
- [ ] Arrow tap detection works correctly at all zoom levels

---

## 12. Common Pitfalls

1. **Grid coordinate order**: GridSystem uses `grid[row][col]` but arrow cells are `Vector2i(col, row)`. Always access as `grid[cell.y][cell.x]`.
2. **Head-to-tail ordering**: `_cells_head_to_tail` must start from `head_cell`. The snake exit traces from head outward. Wrong order = body appears to stretch in wrong direction.
3. **Waypoint expansion**: `_expand_path()` fills in cells between waypoints. If waypoints aren't axis-aligned neighbors, the expansion produces wrong results.
4. **Tween conflicts**: Never start a nudge on an arrow that is already exiting. Check `is_exiting` before any animation.
5. **queue_redraw() after state changes**: GridSystem changes are invisible until `_draw()` runs. Call `queue_redraw()` on GameBoard after removing arrows.
6. **Config is RefCounted, not Node**: Cannot use `$Config` or `get_node()`. Access via `Config.CONSTANT` or `Config.get_theme()` static methods.

---

*See [arrow-puzzle_metagame.md](casual__puzzle__arrow-puzzle_metagame.md) for progression, persistence, and UI flow.*
