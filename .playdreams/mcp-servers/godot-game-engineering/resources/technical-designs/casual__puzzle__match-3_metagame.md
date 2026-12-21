# Match-3 - Configuration, Themes & Levels

Configuration system, theme management, and level design for match-3 games in Godot 4.6 / 4.7.

**Related Documents:**
- [match-3.md](match-3.md) - Core systems (grid, matching, gravity)
- [match-3-specials.md](match-3-specials.md) - Special gems, combinations, boosters

---

## 1. GameConfig Resource

All gameplay parameters are externalized to a Resource file:

```gdscript
extends Resource
class_name GameConfig

# Grid dimensions and match rules
@export var grid_width: int = 8
@export var grid_height: int = 8
@export var min_match: int = 3

# Animation timing (seconds)
@export var swap_duration: float = 0.2
@export var drop_duration: float = 0.15      # Per row of gravity
@export var explode_duration: float = 0.3
@export var spawn_duration: float = 0.25
@export var match_highlight_time: float = 0.1

# Scoring
@export var score_per_gem: int = 10
@export var combo_multiplier: float = 1.5    # Exponential per cascade

# Visual sizing
@export var base_gem_size: int = 64          # Reference size for scaling
@export var min_tile_size: float = 40.0
@export var max_tile_size: float = 100.0

# Win/lose conditions
@export var starting_moves: int = 30
@export var target_score: int = 10000

# Responsive margins (varies by orientation)
@export var margin_top_portrait: float = 180.0
@export var margin_bottom_portrait: float = 100.0
@export var margin_sides_portrait: float = 20.0
@export var margin_top_landscape: float = 80.0
@export var margin_bottom_landscape: float = 60.0
@export var margin_sides_landscape: float = 200.0

# Feature toggles
@export var enable_special_combinations: bool = true
@export var combo_striped_striped: bool = true
@export var combo_wrapped_wrapped: bool = true
@export var combo_colorbomb_colorbomb: bool = true
@export var combo_striped_wrapped: bool = true
@export var combo_colorbomb_striped: bool = true
@export var combo_colorbomb_wrapped: bool = true
@export var combo_colorbomb_regular: bool = true

# Booster toggles and starting inventory
@export var enable_boosters: bool = true
@export var booster_lollipop_hammer: bool = true
@export var booster_free_switch: bool = true
@export var booster_shuffle: bool = true
@export var booster_color_bomb_start: bool = true
@export var booster_extra_moves: bool = true
@export var extra_moves_amount: int = 5
@export var start_lollipop_hammer: int = 3
@export var start_free_switch: int = 3
@export var start_shuffle: int = 2
@export var start_color_bomb_start: int = 1
@export var start_extra_moves: int = 2
```

---

## 2. Configuration Philosophy

### What to Configure (externalize to resource files)
- Timing values (animation durations, delays)
- Scoring formulas and multipliers
- Grid dimensions and match rules
- Win/lose conditions (moves, targets)
- Feature toggles (enable/disable mechanics)
- Visual sizing and margins
- Audio volume levels

### What to Keep Hardcoded
- Core algorithm logic (match detection, gravity)
- Coordinate systems and math
- State machine transitions
- Signal names and connections
- Animation easing curves (unless runtime tuning needed)

**Rule of Thumb:** If a designer or artist might want to tweak it without programmer help, make it configurable. If changing it would break game logic, keep it in code.

---

## 3. Theme System

### 3.1 ThemeConfig Resource

```gdscript
extends Resource
class_name ThemeConfig

# Theme identification
@export var theme_name: String = "default"
@export var theme_description: String = ""

# Gem visuals - one texture per color
@export var gem_texture_1: Texture2D  # Maps to GemColor.RED
@export var gem_texture_2: Texture2D  # Maps to GemColor.ORANGE
@export var gem_texture_3: Texture2D  # Maps to GemColor.YELLOW
@export var gem_texture_4: Texture2D  # Maps to GemColor.GREEN
@export var gem_texture_5: Texture2D  # Maps to GemColor.BLUE
@export var gem_texture_6: Texture2D  # Maps to GemColor.PURPLE

# Fallback colors (used when textures are null)
@export var fallback_color_1: Color = Color.RED
@export var fallback_color_2: Color = Color.ORANGE
@export var fallback_color_3: Color = Color.YELLOW
@export var fallback_color_4: Color = Color.GREEN
@export var fallback_color_5: Color = Color.BLUE
@export var fallback_color_6: Color = Color.PURPLE

# Special overlays
@export var striped_h_overlay: Texture2D
@export var striped_v_overlay: Texture2D
@export var wrapped_overlay: Texture2D
@export var color_bomb_texture: Texture2D

# UI colors
@export var ui_panel_color: Color
@export var ui_button_color: Color
@export var ui_text_color: Color
@export var ui_accent_color: Color

# Audio
@export var swap_sound: AudioStream
@export var match_sound: AudioStream
@export var special_sound: AudioStream
@export var cascade_sound: AudioStream

# Background
@export var background_texture: Texture2D
@export var background_color: Color
@export var board_background_color: Color
```

### 3.2 Theme Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     GAME LOGIC LAYER                         │
│  (GameManager, match detection, scoring, win conditions)     │
│  - Knows nothing about textures, colors, or sounds           │
│  - Works with abstract GemColor enum values                  │
└─────────────────────────────────────────────────────────────┘
                              │
                              │ Queries via ConfigManager
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                    CONFIG MANAGER LAYER                      │
│  - Loads and caches theme resources                          │
│  - Provides getters: get_gem_texture(color), get_sound()     │
│  - Handles fallbacks when assets missing                     │
└─────────────────────────────────────────────────────────────┘
                              │
                              │ Loads from
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                     THEME RESOURCE FILES                     │
│  theme_candy.tres, theme_gems.tres, theme_fruit.tres         │
│  - All visual assets: textures, colors, sounds               │
│  - Editable in Godot editor without code                     │
└─────────────────────────────────────────────────────────────┘
```

### 3.3 Runtime Theme Switching

```gdscript
# In ConfigManager
var _current_theme: ThemeConfig

signal theme_changed()

func load_theme(theme_path: String) -> bool:
    var theme = load(theme_path) as ThemeConfig
    if theme:
        _current_theme = theme
        theme_changed.emit()
        return true
    return false

func get_gem_texture(color: Enums.GemColor) -> Texture2D:
    if not _current_theme:
        return null
    match color:
        Enums.GemColor.RED: return _current_theme.gem_texture_1
        Enums.GemColor.ORANGE: return _current_theme.gem_texture_2
        Enums.GemColor.YELLOW: return _current_theme.gem_texture_3
        Enums.GemColor.GREEN: return _current_theme.gem_texture_4
        Enums.GemColor.BLUE: return _current_theme.gem_texture_5
        Enums.GemColor.PURPLE: return _current_theme.gem_texture_6
    return null
```

### 3.4 Critical: Texture Scaling

Theme textures can be ANY size. The Gem must calculate scale factor:

```gdscript
var tex_size := float(texture.get_width())
var target_size := float(base_gem_size) * tile_scale
var sprite_scale := target_size / tex_size
sprite.scale = Vector2(sprite_scale, sprite_scale)
```

This ensures a 226x226 texture displays the same as a 64x64 texture.

---

## 4. Level Configuration System

### 4.1 Level Type Enum

```gdscript
enum LevelType {
    SCORE_TARGET,      # Reach X points
    CLEAR_COUNT,       # Clear X total gems
    COMBO_CHALLENGE,   # Achieve X cascades
    SPECIAL_CREATION,  # Create X special gems
    COLOR_COLLECTION,  # Collect specific colors
    CLEAR_BLOCKERS,    # Remove all blockers
    INGREDIENT_DROP,   # Bring items to exits
    MIXED              # Multiple objectives
}
```

### 4.2 LevelConfig Resource

```gdscript
extends Resource
class_name LevelConfig

# Level identification
@export var level_number: int = 1
@export var level_name: String = ""

# Level type determines win condition
@export var level_type: Enums.LevelType = Enums.LevelType.SCORE_TARGET

# Move budget
@export var max_moves: int = 25

# Goal targets (use based on level_type)
@export var target_score: int = 5000
@export var target_clears: int = 50
@export var target_combos: int = 5
@export var target_specials: int = 3

# Collection goals (for COLOR_COLLECTION type)
@export var target_color_1: Enums.GemColor = Enums.GemColor.RED
@export var target_color_1_count: int = 20
@export var target_color_2: Enums.GemColor = Enums.GemColor.BLUE
@export var target_color_2_count: int = 20

# Difficulty tuning
@export_range(3, 6) var gem_types_count: int = 6  # Fewer colors = easier
@export var grid_width: int = 8
@export var grid_height: int = 8

# Star thresholds
@export var star_1_threshold: int = 1000
@export var star_2_threshold: int = 3000
@export var star_3_threshold: int = 5000

# Human-readable goal description
@export_multiline var goal_description: String = "Reach the target score!"

# Optional: Board layout (for shaped boards)
@export var board_mask: PackedByteArray  # 1 = playable, 0 = blocked

# Optional: Pre-placed pieces
@export var initial_pieces: Array[Dictionary]  # [{pos: Vector2i, color: int, special: int}]

# Optional: Blocker placements
@export var blockers: Array[Dictionary]  # [{pos: Vector2i, type: int, layers: int}]
```

### 4.3 Level File Organization

```
config/
└── levels/
    ├── level_1.tres     # Tutorial: Score Target
    ├── level_2.tres     # Tutorial: Clear Count
    ├── level_3.tres     # Easy challenge
    ├── ...
    └── level_manifest.tres  # Optional: metadata about all levels
```

### 4.4 Level Loading System

```gdscript
# In ConfigManager
const LEVELS_PATH = "res://config/levels/"
var _levels_cache: Dictionary = {}  # level_number -> LevelConfig
var _current_level: LevelConfig

func load_level(level_number: int) -> LevelConfig:
    # Check cache first
    if _levels_cache.has(level_number):
        _current_level = _levels_cache[level_number]
        return _current_level

    # Try to load from file
    var path = LEVELS_PATH + "level_%d.tres" % level_number
    if ResourceLoader.exists(path):
        var level = load(path) as LevelConfig
        if level:
            _levels_cache[level_number] = level
            _current_level = level
            return level

    return null

func get_current_level() -> LevelConfig:
    return _current_level

func get_max_levels() -> int:
    var count = 0
    var dir = DirAccess.open(LEVELS_PATH)
    if dir:
        dir.list_dir_begin()
        var file_name = dir.get_next()
        while file_name != "":
            if file_name.begins_with("level_") and file_name.ends_with(".tres"):
                count += 1
            file_name = dir.get_next()
    return count
```

### 4.5 Win Condition Checking

```gdscript
# In GameManager
func check_level_complete() -> bool:
    var level := ConfigManager.get_current_level()
    if not level:
        return score >= target_score  # Fallback

    match level.level_type:
        Enums.LevelType.SCORE_TARGET:
            return score >= level.target_score
        Enums.LevelType.CLEAR_COUNT:
            return gems_cleared >= level.target_clears
        Enums.LevelType.COMBO_CHALLENGE:
            return combos_achieved >= level.target_combos
        Enums.LevelType.SPECIAL_CREATION:
            return specials_created >= level.target_specials
        Enums.LevelType.COLOR_COLLECTION:
            var c1 = color_gems_collected.get(level.target_color_1, 0)
            var c2 = color_gems_collected.get(level.target_color_2, 0)
            return c1 >= level.target_color_1_count and c2 >= level.target_color_2_count
    return false

func get_goal_progress() -> Dictionary:
    var level := ConfigManager.get_current_level()
    match level.level_type:
        Enums.LevelType.SCORE_TARGET:
            return {current = score, target = level.target_score, label = "Score"}
        Enums.LevelType.CLEAR_COUNT:
            return {current = gems_cleared, target = level.target_clears, label = "Cleared"}
        # ... etc
    return {}
```

---

## 5. Level Validation

Add validation to catch design mistakes:

```gdscript
# In LevelConfig
func validate() -> Array[String]:
    var errors: Array[String] = []

    if level_number < 1:
        errors.append("Level number must be positive")
    if max_moves < 5:
        errors.append("Minimum 5 moves required")
    if level_type == Enums.LevelType.SCORE_TARGET and target_score < 100:
        errors.append("Score target too low")
    if gem_types_count < 3 or gem_types_count > 6:
        errors.append("Gem types must be between 3 and 6")
    if star_1_threshold >= star_2_threshold:
        errors.append("Star 2 threshold must be higher than star 1")
    if star_2_threshold >= star_3_threshold:
        errors.append("Star 3 threshold must be higher than star 2")

    return errors
```

---

## 6. JSON Export/Import

For external level editors:

```gdscript
func to_json() -> Dictionary:
    return {
        "level_number": level_number,
        "level_name": level_name,
        "level_type": level_type,
        "max_moves": max_moves,
        "target_score": target_score,
        "target_clears": target_clears,
        "gem_types_count": gem_types_count,
        "grid_width": grid_width,
        "grid_height": grid_height,
        "star_1_threshold": star_1_threshold,
        "star_2_threshold": star_2_threshold,
        "star_3_threshold": star_3_threshold,
        "goal_description": goal_description
    }

static func from_json(data: Dictionary) -> LevelConfig:
    var config = LevelConfig.new()
    config.level_number = data.get("level_number", 1)
    config.level_name = data.get("level_name", "")
    config.level_type = data.get("level_type", 0)
    config.max_moves = data.get("max_moves", 25)
    config.target_score = data.get("target_score", 5000)
    # ... all fields
    return config
```

---

## 7. Level Manifest

For editor integration:

```gdscript
extends Resource
class_name LevelManifest

@export var total_levels: int = 0
@export var level_metadata: Array[Dictionary]  # [{number, type, difficulty, status}]
@export var last_modified: String = ""
```

---

## 8. Star Thresholds

### Guidelines

| Star | Score Target | Achievement Rate |
|------|--------------|------------------|
| 1 Star | Minimum viable | 100% of wins |
| 2 Stars | Good performance | 60-70% of wins |
| 3 Stars | Excellence | 20-30% of wins |

### Calculation

```
ONE STAR:
  baseline_score = (moves * average_score_per_move * 0.7)

TWO STARS:
  Two Stars = One Star * 2.0 to 2.5

THREE STARS:
  Three Stars = One Star * 3.5 to 4.5
```

### Example Thresholds

| Level Type | 1 Star | 2 Stars | 3 Stars |
|------------|--------|---------|---------|
| Easy (25 moves) | 15,000 | 35,000 | 60,000 |
| Medium (20 moves) | 20,000 | 50,000 | 90,000 |
| Hard (15 moves) | 25,000 | 70,000 | 120,000 |

---

*See [match-3.md](match-3.md) for core systems, [match-3-specials.md](match-3-specials.md) for special gems and boosters.*
