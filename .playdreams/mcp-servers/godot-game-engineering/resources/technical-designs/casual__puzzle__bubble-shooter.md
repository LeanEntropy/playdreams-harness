# Bubble Shooter - Technical Design Document

This document provides complete technical specifications for recreating the Bubble Shooter game in Godot 4.6 / 4.7.

---

## 1. Project Configuration

### 1.1 Godot Version
- **Engine:** Godot 4.6 / 4.7
- **Renderer:** Mobile (Forward+)

### 1.2 Display Settings
```
Viewport: 720 x 1280
Stretch Mode: canvas_items
Aspect: keep_width
Orientation: Portrait
```

### 1.3 Autoloads (Global Singletons)
Two autoloads must be registered in project.godot:
```ini
[autoload]
Config="*res://scripts/config.gd"
GameState="*res://scripts/game_state.gd"
```

---

## 2. Configuration System (config.gd)

All tunable parameters are centralized in the Config autoload. This allows easy iteration on game feel.

```gdscript
extends Node

# SCREEN
const SCREEN_WIDTH: float = 720.0
const SCREEN_HEIGHT: float = 1280.0

# GRID STRUCTURE
const GRID_COLUMNS: int = 11        # Max columns (non-offset rows)
const GRID_ROWS: int = 16           # Maximum rows
const INITIAL_ROWS: int = 6         # Starting rows of bubbles

# Derived values (calculated at runtime)
var TILE_WIDTH: float               # = SCREEN_WIDTH / GRID_COLUMNS
var TILE_HEIGHT: float              # = TILE_WIDTH * 0.866 (hex packing)
var ROW_OFFSET_PX: float            # = TILE_WIDTH / 2.0
var BUBBLE_RADIUS: float            # = TILE_WIDTH / 2.0
var LEFT_WALL: float                # = BUBBLE_RADIUS
var RIGHT_WALL: float               # = SCREEN_WIDTH - BUBBLE_RADIUS

# MOVEMENT SPEEDS
const SHOOT_SPEED: float = 1800.0
const FALL_ACCELERATION: float = 2400.0
const ROW_SLIDE_DURATION: float = 0.15

# COLLISION
const COLLISION_FACTOR: float = 1.4  # Allows bubbles through visual gaps

# AIMING
const MIN_AIM_ANGLE: float = 10.0    # degrees from horizontal
const MAX_AIM_ANGLE: float = 170.0   # degrees from horizontal

# GAME RULES
const GAME_DURATION: float = 180.0   # 3 minutes
const TURNS_UNTIL_NEW_LINE: int = 4
const MIN_MATCH_COUNT: int = 3

# SCORING
const BASE_BUBBLE_SCORE: int = 10
const COMBO_BONUS_PER_BUBBLE: int = 15
const DROP_BONUS: int = 20
const TIME_BONUS_MULTIPLIER: int = 100

# UI / LAUNCHER
const LAUNCHER_RADIUS: float = 70.0
const NEXT_BUBBLE_SCALE: float = 0.75

# ANIMATIONS
const BUBBLE_SWAP_DURATION: float = 0.2
const BUBBLE_ADVANCE_DURATION: float = 0.15
const POP_ANIMATION_DURATION: float = 0.12
const FALL_SQUASH_DURATION: float = 0.08

func _ready() -> void:
    _calculate_derived_values()

func _calculate_derived_values() -> void:
    TILE_WIDTH = SCREEN_WIDTH / GRID_COLUMNS
    TILE_HEIGHT = TILE_WIDTH * 0.866
    ROW_OFFSET_PX = TILE_WIDTH / 2.0
    BUBBLE_RADIUS = TILE_WIDTH / 2.0
    LEFT_WALL = BUBBLE_RADIUS
    RIGHT_WALL = SCREEN_WIDTH - BUBBLE_RADIUS
```

---

## 3. Grid System

### 3.1 Hexagonal Grid with Alternating Column Counts

The grid uses **offset hexagonal coordinates** where:
- **Non-offset rows:** 11 bubbles (flush left, no X offset)
- **Offset rows:** 10 bubbles (shifted right by half tile width)

This creates the staggered hex pattern without half-bubbles at edges.

```
Row 0 (11 bubbles): O O O O O O O O O O O  (no offset)
Row 1 (10 bubbles):  O O O O O O O O O O   (offset by ROW_OFFSET_PX)
Row 2 (11 bubbles): O O O O O O O O O O O  (no offset)
Row 3 (10 bubbles):  O O O O O O O O O O   (offset)
```

### 3.2 Row Offset Toggle

The `row_offset` variable (0 or 1) determines which rows are visually offset:

```gdscript
var row_offset: int = 0

func is_row_offset(row: int) -> bool:
    return (row + row_offset) % 2 == 1

func get_row_columns(row: int) -> int:
    # Offset rows have one fewer bubble
    return Config.GRID_COLUMNS - 1 if is_row_offset(row) else Config.GRID_COLUMNS
```

### 3.3 Coordinate Conversion

**Grid to World:**
```gdscript
func grid_to_world(col: int, row: int) -> Vector2:
    var x = col * Config.TILE_WIDTH + Config.TILE_WIDTH / 2.0
    if is_row_offset(row):
        x += Config.ROW_OFFSET_PX
    return Vector2(x, row * Config.TILE_HEIGHT + Config.TILE_WIDTH / 2.0)
```

**World to Grid:**
```gdscript
func world_to_grid(world_pos: Vector2) -> Vector2i:
    var row = clampi(int(round((world_pos.y - Config.TILE_WIDTH / 2.0) / Config.TILE_HEIGHT)), 0, Config.GRID_ROWS - 1)
    var x_offset = Config.ROW_OFFSET_PX if is_row_offset(row) else 0.0
    var col = clampi(int(round((world_pos.x - Config.TILE_WIDTH / 2.0 - x_offset) / Config.TILE_WIDTH)), 0, get_row_columns(row) - 1)
    return Vector2i(col, row)
```

### 3.4 Position Validation

```gdscript
func is_valid_position(col: int, row: int) -> bool:
    if row < 0 or row >= Config.GRID_ROWS:
        return false
    if col < 0 or col >= get_row_columns(row):
        return false
    return true
```

---

## 4. Neighbor System

### 4.1 Hexagonal Neighbor Offsets

Different offsets apply based on visual row offset:

```gdscript
# For rows where is_row_offset(row) == false (11 bubbles, no visual offset)
const NEIGHBORS_EVEN: Array[Vector2i] = [
    Vector2i(1, 0),   # Right
    Vector2i(0, 1),   # Bottom-right
    Vector2i(-1, 1),  # Bottom-left
    Vector2i(-1, 0),  # Left
    Vector2i(-1, -1), # Top-left
    Vector2i(0, -1),  # Top-right
]

# For rows where is_row_offset(row) == true (10 bubbles, visually offset)
const NEIGHBORS_ODD: Array[Vector2i] = [
    Vector2i(1, 0),   # Right
    Vector2i(1, 1),   # Bottom-right
    Vector2i(0, 1),   # Bottom-left
    Vector2i(-1, 0),  # Left
    Vector2i(0, -1),  # Top-left
    Vector2i(1, -1),  # Top-right
]
```

### 4.2 Get Neighbors Function

```gdscript
func get_neighbors(col: int, row: int) -> Array[Vector2i]:
    var neighbors: Array[Vector2i] = []
    var offsets = NEIGHBORS_ODD if is_row_offset(row) else NEIGHBORS_EVEN
    for offset in offsets:
        var n_col = col + offset.x
        var n_row = row + offset.y
        if is_valid_position(n_col, n_row):
            neighbors.append(Vector2i(n_col, n_row))
    return neighbors
```

---

## 5. Collision Detection

### 5.1 Bubble-to-Grid Collision

Uses `COLLISION_FACTOR` (1.4) to allow bubbles through visual gaps:

```gdscript
func check_collision(world_pos: Vector2) -> Vector2i:
    for row in range(Config.GRID_ROWS):
        for col in range(get_row_columns(row)):
            if grid[row][col] == null:
                continue
            if world_pos.distance_to(grid_to_world(col, row)) < Config.BUBBLE_RADIUS * Config.COLLISION_FACTOR:
                return Vector2i(col, row)
    return Vector2i(-1, -1)
```

### 5.2 Ceiling Collision

```gdscript
func check_ceiling_collision(world_pos: Vector2) -> bool:
    return world_pos.y <= Config.TILE_WIDTH / 2.0 + 5
```

### 5.3 Wall Collision (in main.gd)

```gdscript
func check_wall_collision(bubble: Bubble) -> void:
    if bubble.global_position.x <= Config.LEFT_WALL:
        bubble.global_position.x = Config.LEFT_WALL
        bubble.reflect_horizontal()
    elif bubble.global_position.x >= Config.RIGHT_WALL:
        bubble.global_position.x = Config.RIGHT_WALL
        bubble.reflect_horizontal()
```

---

## 6. Snap Position Finding

When a bubble lands, it snaps to the nearest valid empty cell:

```gdscript
func find_snap_position(world_pos: Vector2) -> Vector2i:
    var base_pos = world_to_grid(world_pos)
    var candidates: Array[Vector2i] = []

    if is_valid_position(base_pos.x, base_pos.y):
        candidates.append(base_pos)
        candidates.append_array(get_neighbors(base_pos.x, base_pos.y))

    # Extend search to neighbors of neighbors
    var extended: Array[Vector2i] = []
    for pos in candidates:
        if is_valid_position(pos.x, pos.y):
            for neighbor in get_neighbors(pos.x, pos.y):
                if not extended.has(neighbor) and not candidates.has(neighbor):
                    extended.append(neighbor)
    candidates.append_array(extended)

    # Fallback: search nearby rows
    if candidates.is_empty():
        for row in range(maxi(0, base_pos.y - 2), mini(Config.GRID_ROWS, base_pos.y + 3)):
            for col in range(get_row_columns(row)):
                candidates.append(Vector2i(col, row))

    # Find closest empty cell
    var best_pos = Vector2i(-1, -1)
    var min_dist = INF
    for pos in candidates:
        if not is_valid_position(pos.x, pos.y) or grid[pos.y][pos.x] != null:
            continue
        var dist = world_pos.distance_squared_to(grid_to_world(pos.x, pos.y))
        if dist < min_dist:
            min_dist = dist
            best_pos = pos
    return best_pos
```

---

## 7. Cluster Detection (BFS)

### 7.1 Find Same-Color Cluster

```gdscript
func find_cluster(start_col: int, start_row: int, match_color: bool) -> Array[Vector2i]:
    var cluster: Array[Vector2i] = []
    var processed: Dictionary = {}
    var queue: Array[Vector2i] = [Vector2i(start_col, start_row)]
    var target_color: int = -1

    if match_color and is_valid_position(start_col, start_row) and grid[start_row][start_col] != null:
        target_color = grid[start_row][start_col].bubble_color

    while not queue.is_empty():
        var pos = queue.pop_front()
        var key = "%d,%d" % [pos.x, pos.y]
        if processed.has(key):
            continue
        processed[key] = true

        if not is_valid_position(pos.x, pos.y) or grid[pos.y][pos.x] == null:
            continue
        if match_color and grid[pos.y][pos.x].bubble_color != target_color:
            continue

        cluster.append(pos)
        for n in get_neighbors(pos.x, pos.y):
            if not processed.has("%d,%d" % [n.x, n.y]):
                queue.append(n)
    return cluster
```

### 7.2 Find Floating Clusters

Bubbles not connected to row 0 (ceiling) are floating:

```gdscript
func find_floating_clusters() -> Array[Vector2i]:
    var floating: Array[Vector2i] = []
    var processed: Dictionary = {}

    for row in range(Config.GRID_ROWS):
        for col in range(get_row_columns(row)):
            if grid[row][col] == null:
                continue
            var key = "%d,%d" % [col, row]
            if processed.has(key):
                continue

            var cluster = find_cluster(col, row, false)  # Ignore color
            for pos in cluster:
                processed["%d,%d" % [pos.x, pos.y]] = true

            var anchored = cluster.any(func(pos): return pos.y == 0)
            if not anchored:
                floating.append_array(cluster)
    return floating
```

---

## 8. Active Colors System

The shooter only spawns bubbles with colors that exist on the board. When a color is completely cleared, any shooter bubbles of that color immediately change.

### 8.1 Tracking Active Colors (bubble_grid.gd)

```gdscript
signal active_colors_changed(colors: Array[Bubble.BubbleColor])
var active_colors: Array[Bubble.BubbleColor] = []

func update_active_colors() -> void:
    active_colors.clear()
    var color_set: Dictionary = {}
    for row in range(Config.GRID_ROWS):
        for col in range(get_row_columns(row)):
            if grid[row][col] != null:
                color_set[grid[row][col].bubble_color] = true
    for color in color_set.keys():
        active_colors.append(color)
    if active_colors.is_empty():
        active_colors = [Bubble.BubbleColor.RED, Bubble.BubbleColor.BLUE, Bubble.BubbleColor.GREEN]
    active_colors_changed.emit(active_colors)

func get_active_colors() -> Array[Bubble.BubbleColor]:
    return active_colors
```

### 8.2 Responding to Color Changes (shooter.gd)

```gdscript
func setup(bubble_grid: BubbleGrid, _screen_width: float = 720.0) -> void:
    grid = bubble_grid
    # ... other setup ...
    grid.active_colors_changed.connect(_on_active_colors_changed)
    prepare_bubbles()

func _on_active_colors_changed(colors: Array[Bubble.BubbleColor]) -> void:
    if current_bubble != null and current_bubble.bubble_color not in colors:
        current_bubble.set_bubble_color(Bubble.get_random_color_from_set(colors))
    if next_bubble != null and next_bubble.bubble_color not in colors:
        next_bubble.set_bubble_color(Bubble.get_random_color_from_set(colors))
```

---

## 9. Adding New Rows at Top

When 4 consecutive shots don't remove bubbles, a new row slides in from the top.

### 9.1 Algorithm

```gdscript
func add_row_at_top() -> void:
    # 1. Clear bottom row (bubbles pushed off)
    for col in range(get_row_columns(Config.GRID_ROWS - 1)):
        if grid[Config.GRID_ROWS - 1][col] != null:
            grid[Config.GRID_ROWS - 1][col].queue_free()
            grid[Config.GRID_ROWS - 1][col] = null

    # 2. Shift all rows down
    for row in range(Config.GRID_ROWS - 1, 0, -1):
        for col in range(Config.GRID_COLUMNS):
            grid[row][col] = grid[row - 1][col]
            if grid[row][col] != null:
                grid[row][col].grid_position.y = row

    # 3. Clear top row
    for col in range(Config.GRID_COLUMNS):
        grid[0][col] = null

    # 4. Toggle row offset (KEY STEP!)
    row_offset = 1 - row_offset

    # 5. Create new bubbles at row 0 (start above visible area)
    for col in range(get_row_columns(0)):
        var bubble = bubble_scene.instantiate() as Bubble
        add_child(bubble)
        bubble.set_bubble_color(Bubble.get_random_color())
        bubble.grid_position = Vector2i(col, 0)
        bubble.is_attached = true
        grid[0][col] = bubble
        var target_pos = grid_to_world(col, 0)
        bubble.position = Vector2(target_pos.x, target_pos.y - Config.TILE_HEIGHT)

    # 6. Animate all bubbles to new positions
    for row in range(Config.GRID_ROWS):
        for col in range(get_row_columns(row)):
            if grid[row][col] != null:
                var tween = grid[row][col].create_tween()
                tween.tween_property(grid[row][col], "position", grid_to_world(col, row), Config.ROW_SLIDE_DURATION).set_ease(Tween.EASE_OUT)

    update_active_colors()
    get_tree().create_timer(Config.ROW_SLIDE_DURATION).timeout.connect(check_danger_line)
```

### 9.2 Why row_offset Toggle Works

When `row_offset` toggles:
- What was row 0 (non-offset, 11 bubbles) becomes row 1 (still non-offset, but shifted down)
- The new row 0 becomes offset (10 bubbles)
- All bubbles animate to their new world positions
- The hex pattern remains intact

---

## 10. Shooting Mechanics

### 10.1 Bubble Movement (bubble.gd)

```gdscript
func _physics_process(delta: float) -> void:
    if is_shooting:
        position += Vector2(cos(angle), -sin(angle)) * speed * delta
    elif is_falling:
        fall_velocity += Config.FALL_ACCELERATION * delta
        position.y += fall_velocity * delta
        position.x += randf_range(-20, 20) * delta
        if position.y > Config.SCREEN_HEIGHT + 100:
            queue_free()
```

### 10.2 Aim Angle Calculation (shooter.gd)

```gdscript
func update_aim() -> void:
    var mouse_pos = get_global_mouse_position()
    var shooter_pos = current_bubble_pos.global_position
    var direction = mouse_pos - shooter_pos
    var min_rad = deg_to_rad(Config.MIN_AIM_ANGLE)
    var max_rad = deg_to_rad(Config.MAX_AIM_ANGLE)
    current_angle = clampf(atan2(-direction.y, direction.x), min_rad, max_rad)

    var trajectory = calculate_trajectory(shooter_pos, current_angle)
    aim_line.clear_points()
    for point in trajectory:
        aim_line.add_point(to_local(point))
```

### 10.3 Wall Reflection

```gdscript
func reflect_horizontal() -> void:
    angle = PI - angle
```

### 10.4 Trajectory Calculation

The aim line shows the exact path including wall bounces:

```gdscript
func calculate_trajectory(start_pos: Vector2, angle: float) -> Array[Vector2]:
    var points: Array[Vector2] = [start_pos]
    var current_pos = start_pos
    var current_angle = angle
    var total_distance: float = 0.0

    while total_distance < MAX_TRAJECTORY_LENGTH:
        var direction = Vector2(cos(current_angle), -sin(current_angle))
        var next_pos = current_pos + direction * TRAJECTORY_STEP
        total_distance += TRAJECTORY_STEP

        # Wall bounce
        if next_pos.x <= left_wall:
            var t = (left_wall - current_pos.x) / direction.x
            next_pos = current_pos + direction * t
            next_pos.x = left_wall
            points.append(next_pos)
            current_angle = PI - current_angle
            current_pos = next_pos
            continue
        elif next_pos.x >= right_wall:
            var t = (right_wall - current_pos.x) / direction.x
            next_pos = current_pos + direction * t
            next_pos.x = right_wall
            points.append(next_pos)
            current_angle = PI - current_angle
            current_pos = next_pos
            continue

        # Ceiling collision
        if next_pos.y <= ceiling_y + Config.BUBBLE_RADIUS:
            var t = (ceiling_y + Config.BUBBLE_RADIUS - current_pos.y) / direction.y
            if t > 0:
                next_pos = current_pos + direction * t
            next_pos.y = ceiling_y + Config.BUBBLE_RADIUS
            points.append(next_pos)
            break

        # Grid bubble collision
        var local_pos = grid.to_local(next_pos)
        if grid.check_collision(local_pos).x >= 0:
            points.append(next_pos)
            break

        current_pos = next_pos

    if points.size() == 1:
        points.append(start_pos + Vector2(cos(angle), -sin(angle)) * 100)
    return points
```

---

## 11. Bubble Entity (bubble.gd)

### 11.1 Color Enum and Values

```gdscript
enum BubbleColor { RED, BLUE, GREEN, YELLOW, PURPLE, ORANGE }

const COLOR_VALUES: Dictionary = {
    BubbleColor.RED: Color("#FF4444"),
    BubbleColor.BLUE: Color("#4477FF"),
    BubbleColor.GREEN: Color("#44DD44"),
    BubbleColor.YELLOW: Color("#FFDD44"),
    BubbleColor.PURPLE: Color("#DD44DD"),
    BubbleColor.ORANGE: Color("#FF8844"),
}
```

### 11.2 State Variables

```gdscript
var angle: float = 0.0
var speed: float = 0.0
var is_shooting: bool = false
var is_falling: bool = false
var is_attached: bool = false
var fall_velocity: float = 0.0
var grid_position: Vector2i = Vector2i(-1, -1)
```

### 11.3 Animations

**Pop Animation:**
```gdscript
func pop() -> void:
    is_attached = false
    is_shooting = false
    is_falling = false
    popped.emit(self)
    var tween = create_tween()
    tween.set_parallel(true)
    tween.tween_property(self, "scale", Vector2(1.5, 1.5), Config.POP_ANIMATION_DURATION).set_ease(Tween.EASE_OUT)
    tween.tween_property(self, "modulate:a", 0.0, Config.POP_ANIMATION_DURATION)
    tween.set_parallel(false)
    tween.tween_callback(queue_free)
```

**Fall Animation:**
```gdscript
func start_falling() -> void:
    is_attached = false
    is_shooting = false
    is_falling = true
    fall_velocity = 0.0
    var tween = create_tween()
    tween.tween_property(self, "scale", Vector2(1.2, 0.8), Config.FALL_SQUASH_DURATION)
    tween.tween_property(self, "scale", Vector2.ONE, Config.FALL_SQUASH_DURATION)
```

### 11.4 Random Color Selection

```gdscript
static func get_random_color() -> BubbleColor:
    return BubbleColor.values()[randi() % BubbleColor.size()]

static func get_random_color_from_set(colors: Array[Bubble.BubbleColor]) -> BubbleColor:
    if colors.is_empty():
        return get_random_color()
    return colors[randi() % colors.size()]
```

---

## 12. Game State (game_state.gd)

### 12.1 Signals

```gdscript
signal score_changed(new_score: int)
signal time_changed(time_left: float)
signal turns_without_match_changed(turns: int)
signal game_over(won: bool, final_score: int)
signal game_started
```

### 12.2 Scoring System

```gdscript
func add_score(bubbles_popped: int, dropped_bubbles: int = 0) -> void:
    if bubbles_popped <= 0:
        return
    var points = bubbles_popped * Config.BASE_BUBBLE_SCORE
    if bubbles_popped > Config.MIN_MATCH_COUNT:
        points += (bubbles_popped - Config.MIN_MATCH_COUNT) * Config.COMBO_BONUS_PER_BUBBLE
    points += dropped_bubbles * Config.DROP_BONUS
    score += points
    score_changed.emit(score)
```

### 12.3 Turn Tracking

```gdscript
func register_shot(removed_bubbles: bool) -> bool:
    if removed_bubbles:
        turns_without_match = 0
        turns_without_match_changed.emit(turns_without_match)
        return false
    turns_without_match += 1
    turns_without_match_changed.emit(turns_without_match)
    if turns_without_match >= Config.TURNS_UNTIL_NEW_LINE:
        turns_without_match = 0
        turns_without_match_changed.emit(turns_without_match)
        return true  # Signal to add new row
    return false
```

### 12.4 Leaderboard Persistence

Stored at `user://leaderboard.json`:
```gdscript
func save_leaderboard() -> void:
    var file = FileAccess.open(LEADERBOARD_FILE, FileAccess.WRITE)
    if file:
        file.store_string(JSON.stringify(leaderboard))
        file.close()

func load_leaderboard() -> void:
    if FileAccess.file_exists(LEADERBOARD_FILE):
        var file = FileAccess.open(LEADERBOARD_FILE, FileAccess.READ)
        if file:
            var json = JSON.new()
            if json.parse(file.get_as_text()) == OK:
                leaderboard.assign(json.data)
            file.close()
```

---

## 13. Main Game Controller (main.gd)

### 13.1 Signal Connections

```gdscript
func _ready() -> void:
    randomize()
    score_popup_scene = preload("res://scenes/score_popup.tscn")

    shooter.shot_fired.connect(_on_shot_fired)
    bubble_grid.bubbles_popped.connect(_on_bubbles_popped)
    bubble_grid.bubble_landed.connect(_on_bubble_landed)
    bubble_grid.board_cleared.connect(_on_board_cleared)
    bubble_grid.danger_line_reached.connect(_on_danger_line_reached)
    game_over_screen.play_again_pressed.connect(_on_play_again)
    game_over_screen.leaderboard_pressed.connect(_on_show_leaderboard)
    leaderboard_screen.back_pressed.connect(_on_leaderboard_back)
    clear_board_celebration.celebration_finished.connect(_on_celebration_finished)
    GameState.game_over.connect(_on_game_over)

    shooter.setup(bubble_grid, Config.SCREEN_WIDTH)
    start_game()
```

### 13.2 Bubble Flight Tracking

```gdscript
func _physics_process(_delta: float) -> void:
    if flying_bubble == null or not is_instance_valid(flying_bubble) or not flying_bubble.is_shooting:
        return

    var bubble_local_pos = bubble_grid.to_local(flying_bubble.global_position)
    check_wall_collision(flying_bubble)

    if bubble_grid.check_ceiling_collision(bubble_local_pos):
        land_bubble(bubble_local_pos)
        return

    if bubble_grid.check_collision(bubble_local_pos).x >= 0:
        land_bubble(bubble_local_pos)
```

### 13.3 Bubble Landing

```gdscript
func land_bubble(local_pos: Vector2) -> void:
    if flying_bubble == null:
        return

    var bubble = flying_bubble
    flying_bubble = null

    bubble.get_parent().remove_child(bubble)
    bubble_grid.add_child(bubble)
    bubble.position = local_pos

    if bubble_grid.place_bubble(bubble, local_pos):
        bubble_grid.process_bubble_placement(bubble)
    else:
        bubble.queue_free()
        shooter.set_can_shoot(true)
```

---

## 14. File Structure

```
bubbleshooter/
├── project.godot
├── CLAUDE.md
├── docs/
│   └── TECHNICAL_DESIGN.md
├── scenes/
│   ├── main.tscn           # Main game scene (Node2D root)
│   ├── bubble.tscn         # Bubble entity (Area2D with outline + sprite)
│   ├── shooter.tscn        # Shooter (Node2D with markers and Line2D)
│   ├── score_popup.tscn    # Floating score text
│   └── ui/
│       ├── hud.tscn        # HUD (CanvasLayer)
│       ├── game_over.tscn  # Game over screen (CanvasLayer)
│       ├── leaderboard.tscn # Leaderboard (CanvasLayer)
│       └── clear_board_celebration.tscn
├── scripts/
│   ├── config.gd           # Config autoload
│   ├── game_state.gd       # GameState autoload
│   ├── main.gd             # Main controller
│   ├── bubble.gd           # Bubble entity
│   ├── bubble_grid.gd      # Grid management
│   ├── shooter.gd          # Aiming and shooting
│   ├── score_popup.gd      # Score popup animation
│   └── ui/
│       ├── hud.gd
│       ├── game_over_screen.gd
│       ├── leaderboard_screen.gd
│       └── clear_board_celebration.gd
└── assets/
    └── sprites/
        └── bubble.svg
```

---

## 15. Scene Hierarchy

### 15.1 main.tscn

```
Main (Node2D)
├── BubbleGrid (Node2D) - script: bubble_grid.gd
├── Shooter (Node2D) - script: shooter.gd
│   ├── CurrentBubblePos (Marker2D)
│   ├── NextBubblePos (Marker2D)
│   ├── BubbleContainer (Node2D)
│   └── AimLine (Line2D)
├── ScorePopupContainer (Node2D)
├── HUD (CanvasLayer) - script: hud.gd
├── GameOverScreen (CanvasLayer) - script: game_over_screen.gd
├── LeaderboardScreen (CanvasLayer) - script: leaderboard_screen.gd
└── ClearBoardCelebration (CanvasLayer) - script: clear_board_celebration.gd
```

### 15.2 bubble.tscn

```
Bubble (Area2D) - script: bubble.gd
├── Outline (Sprite2D) - black circle behind main sprite for outline effect
├── Sprite2D (circle texture, modulated by color)
└── CollisionShape2D (CircleShape2D)
```

**Outline Implementation:**
The bubble uses a layered sprite approach for the outline:
- `Outline`: Same bubble texture scaled at 0.51, modulated black (70% opacity)
- `Sprite2D`: Bubble texture scaled at 0.46, modulated with bubble color

This creates a visible black border around each bubble without shader clipping issues.

### 15.3 shooter.tscn

```
Shooter (Node2D) - script: shooter.gd
├── CurrentBubblePos (Marker2D) - position for current bubble
├── NextBubblePos (Marker2D) - position for next bubble (slightly offset/scaled)
├── BubbleContainer (Node2D) - holds current/next bubbles
└── AimLine (Line2D) - trajectory preview
```

---

## 16. Input Handling

### 16.1 Mouse Controls (shooter.gd)

```gdscript
func _input(event: InputEvent) -> void:
    if not can_shoot:
        return

    # Keyboard swap
    if event.is_action_pressed("ui_left") or event.is_action_pressed("ui_right"):
        swap_bubbles()
        return

    # Mouse input
    if event is InputEventMouseButton and event.button_index == MOUSE_BUTTON_LEFT:
        if event.pressed:
            var local_pos = to_local(event.global_position)
            if local_pos.length() < Config.LAUNCHER_RADIUS and local_pos.y > -30:
                swap_bubbles()  # Click on launcher = swap
            else:
                start_aiming()
        elif is_aiming:
            shoot()
    elif event is InputEventMouseMotion and is_aiming:
        update_aim()

    # Space bar for shooting
    if event.is_action_pressed("ui_accept") and not is_aiming:
        start_aiming()
    elif event.is_action_released("ui_accept") and is_aiming:
        shoot()
```

---

## 17. Danger Line Detection

Game ends if bubbles reach the bottom two rows:

```gdscript
func check_danger_line() -> void:
    for row in range(Config.GRID_ROWS - 2, Config.GRID_ROWS):
        for col in range(get_row_columns(row)):
            if grid[row][col] != null:
                danger_line_reached.emit()
                return
```

---

## 18. Key Implementation Notes

### 18.1 Why COLLISION_FACTOR < 2.0

A factor of 2.0 means bubbles collide when centers are 2 radii apart (touching edges). Using 1.4 allows bubbles to pass through visual gaps where the geometry would otherwise block them, creating more satisfying gameplay.

### 18.2 Why Alternating 11-10 Column Pattern

Having exactly 11 bubbles in non-offset rows and 10 in offset rows ensures:
- No half-bubbles visible at screen edges
- Edge-to-edge bubble coverage
- Correct hex packing geometry

### 18.3 Why row_offset Toggle Works

Instead of moving data between rows with different column counts:
- Keep uniform array structure (all rows sized for max columns)
- Toggle visual offset interpretation
- Animate all bubbles to new world positions
- Hex pattern remains consistent

---

## 19. Win/Lose Conditions

| Condition | Trigger | Result |
|-----------|---------|--------|
| **Win** | All bubbles cleared | Time bonus added, celebration shown |
| **Lose (Time)** | Timer reaches 0 | Game over screen |
| **Lose (Danger)** | Bubble in bottom 2 rows | Game over screen |

---

## 20. Signal Flow Summary

```
Shooter.shot_fired -> Main tracks flying_bubble
Main._physics_process -> checks collisions
Main.land_bubble -> BubbleGrid.place_bubble + process_bubble_placement
BubbleGrid.bubbles_popped -> Main._on_bubbles_popped -> GameState.add_score
BubbleGrid.bubble_landed -> Main._on_bubble_landed -> GameState.register_shot
GameState.register_shot (returns true) -> BubbleGrid.add_row_at_top
BubbleGrid.active_colors_changed -> Shooter._on_active_colors_changed
BubbleGrid.board_cleared -> ClearBoardCelebration -> GameState.board_cleared
BubbleGrid.danger_line_reached -> GameState.end_game(false)
GameState.game_over -> GameOverScreen.show_game_over
```

---

This document provides complete specifications for recreating the Bubble Shooter game. All algorithms, constants, and behaviors are documented to ensure identical implementation.
