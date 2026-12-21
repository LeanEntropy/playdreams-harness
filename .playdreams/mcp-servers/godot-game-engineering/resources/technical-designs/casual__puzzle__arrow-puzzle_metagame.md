# Arrow Puzzle - Metagame: Progression, Persistence & UI Flow

Progression systems, save/load, screen navigation, settings, and level editor for arrow puzzle games in Godot 4.6 / 4.7.

**Related Documents:**
- [arrow-puzzle.md](casual__puzzle__arrow-puzzle.md) - Core systems (grid, tap logic, animations, generation)

---

## 1. Progression Model

### 1.1 Linear Level Unlock

```gdscript
# GameManager (autoload)
var current_level: int = 0    # Index of level player is on
var max_unlocked: int = 0     # Highest level index unlocked

func complete_current_level() -> void:
    if current_level + 1 > max_unlocked:
        max_unlocked = mini(current_level + 1, get_level_count() - 1)
    _save_progress()
    if current_level + 1 < get_level_count():
        set_level(current_level + 1)
    else:
        set_level(0)  # Loop back to first level
```

No star rating, no score tracking, no time records. Just: completed or not.

### 1.2 Difficulty Tiers

Levels are grouped by index into difficulty tiers (displayed in HUD and start screen):

```gdscript
static func get_tier_name(level_index: int) -> String:
    if level_index < 4:
        return "Easy"
    elif level_index < 7:
        return "Medium"
    elif level_index < 11:
        return "Hard"
    return "Expert"
```

Each tier has a color: green (Easy), orange (Medium), cyan (Hard), red (Expert).

---

## 2. Persistence

### 2.1 Save Format

```json
{
  "version": 2,
  "current_level": 7,
  "max_unlocked": 7
}
```

Saved to `user://progress.json`. Written on every level complete and every level change.

### 2.2 Version Migration

```gdscript
func _load_progress() -> void:
    # ...parse JSON...
    if data.get("version", 0) != Config.SAVE_VERSION:
        push_warning("Save version mismatch, starting fresh")
        return
    max_unlocked = clampi(data.get("max_unlocked", 0), 0, get_level_count() - 1)
    current_level = clampi(data.get("current_level", 0), 0, max_unlocked)
```

Values are always clamped to valid ranges in case levels are added or removed between versions.

### 2.3 Settings Persistence

Separate file: `user://settings.json`

```json
{
  "sounds_enabled": true,
  "vibrations_enabled": true
}
```

Read by `SettingsScreen` on ready, written on every toggle change.

---

## 3. UI Flow

### 3.1 Screen State Machine

```
┌──────────────┐
│  StartScreen │ ──(Continue btn)──> Load current level
│              │ ──(Settings nav)──> SettingsScreen
└──────────────┘
        ▲
        │ (Back btn from HUD)
        │ (Exit from game over dialog)
        │ (Advance after victory)
        │
┌──────────────┐                    ┌──────────────┐
│  GameBoard   │ ──(all cleared)──> │VictoryScreen │
│  + HUD       │                    │ (auto-advance│
│              │                    │  after 2s)   │
│              │ ──(hearts=0)──>    └──────┬───────┘
│              │   Game Over Dialog         │
└──────────────┘                           │
                                           ▼
                              ┌──────────────────────┐
                              │ Fade to white         │
                              │ complete_current_level│
                              │ Show StartScreen with │
                              │ animated level change │
                              │ Fade from white       │
                              └──────────────────────┘
```

### 3.2 Screen Management

Main.gd manages all screens through visibility toggling:

```gdscript
func _show_start_screen() -> void:
    _start_screen.show_screen()     # visible = true, update labels
    _settings_screen.hide_screen()  # visible = false
    _game_board.visible = false
    _hud.visible = false
    _victory_screen.hide_screen()
```

No scene loading, no `get_tree().change_scene()`. All screens are children of the root Node2D.

### 3.3 Victory Transition

The victory-to-start transition uses a fade overlay:

1. Fade overlay alpha 0 -> 1 (white/dark depending on theme)
2. Behind overlay: hide victory, call `complete_current_level()`, show start screen with animated number
3. Fade overlay alpha 1 -> 0

The start screen `show_screen_animated()` creates a temporary Label that slides the old level number down while the new number slides in from above, inside a clipped container.

---

## 4. Settings Screen

### 4.1 Toggles

| Setting | Default | Storage Key |
|---------|---------|-------------|
| Sound | On | `sounds_enabled` |
| Vibration | On | `vibrations_enabled` |

Dark mode is **not** a runtime setting -- it's the `Config.THEME` compile-time constant ("minimal" = light, "pastel" = dark).

### 4.2 Toggle UI Pattern

```gdscript
# Each toggle is a PanelContainer with label + circle indicator
# On state: accent color, circle right-aligned
# Off state: muted color, circle left-aligned
# Tap toggles and saves immediately
```

---

## 5. Level Data Management

### 5.1 Level Loading

```gdscript
# GameManager._load_levels()
func _load_levels() -> void:
    var file := FileAccess.open("res://data/levels.json", FileAccess.READ)
    var json := JSON.new()
    json.parse(file.get_as_text())
    # Supports both {levels: [...]} and bare array [...]
    _levels = json.data["levels"] if json.data is Dictionary else json.data
```

### 5.2 Level JSON Schema

```json
{
  "levels": [
    {
      "name": "First Steps",
      "columns": 3,
      "rows": 3,
      "arrows": [
        {"col": 1, "row": 0, "dir": "D"},
        {"col": 0, "row": 1, "dir": "R"},
        {"path": [[2,1], [2,2], [1,2]], "dir": "L"}
      ],
      "tutorial": true
    }
  ]
}
```

Optional fields: `shape` (non-rectangular), `tutorial` (show hint text), `palette` (per-level colors for pastel theme).

---

## 6. Level Editor Tool

### 6.1 Overview

`generator_screen.gd` provides a built-in level editor accessible as a separate scene (run with F6).

### 6.2 Editor Features

| Feature | Description |
|---------|-------------|
| Grid size sliders | Columns and rows (3-10 range) |
| Arrow count slider | Target arrows for generation |
| Shape masking | Toggle cells active/inactive for non-rectangular grids |
| Generate button | Run `LevelGenerator` with current parameters |
| Solution overlay | Show solve order numbers on arrows |
| Play test | Switch to gameplay mode to test the generated level |
| Export | Print level JSON to console for copy-paste into levels.json |

### 6.3 Generation Parameters

Defined in `data/generator_rules.json`:

```json
{
  "tiers": {
    "easy": {
      "grid_columns": [3, 4],
      "grid_rows": [3, 4],
      "arrow_count": [3, 5]
    },
    "medium": {
      "grid_columns": [4, 5],
      "grid_rows": [4, 5],
      "arrow_count": [5, 7]
    },
    "hard": {
      "grid_columns": [5, 6],
      "grid_rows": [5, 6],
      "arrow_count": [7, 10]
    },
    "expert": {
      "grid_columns": [6, 8],
      "grid_rows": [6, 8],
      "arrow_count": [10, 15]
    }
  }
}
```

### 6.4 Metrics After Generation

The generator computes difficulty metrics:

```gdscript
metrics = {
    "avg_choice_width": 2.5,     # Average clearable arrows per step
    "max_choice_width": 4,       # Maximum clearable at any step
    "blocking_depth": 8,         # Total arrows (= solve steps)
    "direction_count": 4,        # How many of U/D/L/R are used
    "arrow_count": 8,
    "active_cells": 30,
    "cell_coverage": 1.0,        # Always 1.0 (Hamiltonian = full coverage)
    "seed": 42
}
```

Lower `avg_choice_width` = harder puzzle (fewer options at each step).

---

## 7. Theme System

### 7.1 Compile-Time Selection

```gdscript
# config.gd
const THEME: String = "minimal"  # Change to "pastel" for dark/rounded
```

### 7.2 Theme Dictionary Keys

| Key | Minimal | Pastel |
|-----|---------|--------|
| `bg` | White | #2B2D3A |
| `arrow_style` | "sharp" | "rounded" |
| `arrow_normal` | Black | #7B8FBD |
| `arrow_exit` | Blue (#4D6AFF) | White |
| `arrow_failed` | Red (#E53935) | Red (#D44A3A) |
| `arrow_palette` | [] (unused) | 8 pastel colors |
| `shadow_enabled` | false | true |
| `chevron_enabled` | false | true |
| `cell_gap` | 0 | 8.0 |

### 7.3 Adding a Custom Theme

1. Add a new key to `Config.THEMES` dictionary
2. Populate all required keys (copy from an existing theme)
3. Set `Config.THEME` to the new key name
4. No code changes needed -- all lookups go through `Config.get_theme()`

---

## 8. Audio System

### 8.1 Sound Effects

| Name | Trigger |
|------|---------|
| `tap_arrow` | Arrow cleared successfully |
| `arrow_blocked` | Arrow tapped but blocked |
| `level_clear` | All arrows cleared |
| `ui_click` | Any UI button pressed |
| `arrow_exit` | (Reserved, not used in base template) |

### 8.2 Haptic Feedback

```gdscript
# Light buzz on blocked tap
AudioManager.haptic(30)

# Stronger buzz on level clear
AudioManager.haptic(50)
```

Works on mobile via `Input.vibrate_handheld()`. No-op on desktop.

---

## 9. Customization Guide

### High Priority

| Area | Files | What to Change |
|------|-------|----------------|
| Visual theme | `config.gd` | Switch THEME, add custom themes, modify palette |
| Level design | `data/levels.json` | Add/edit levels, adjust difficulty curve |
| Difficulty curve | `config.gd`, `generator_rules.json` | Tier boundaries, grid sizes, arrow counts |

### Medium Priority

| Area | Files | What to Change |
|------|-------|----------------|
| Arrow geometry | `config.gd` | ARROW_BODY_WIDTH, HEAD_WIDTH, HEAD_LENGTH ratios |
| Animation speeds | `config.gd` | EXIT_SPEED, NUDGE_DURATION, ENTRANCE_STAGGER |
| Hearts count | `config.gd` | HEARTS_START, HEARTS_MAX |
| Zoom limits | `config.gd` | ZOOM_MIN, ZOOM_MAX, ZOOM_STEP |

### Low Priority

| Area | Files | What to Change |
|------|-------|----------------|
| Sound effects | `assets/audio/`, `audio_manager.gd` | Replace OGG files, add new sound names |
| Victory messages | `victory_screen.gd` | Edit MESSAGES array |
| UI layout | `start_screen.gd`, `hud.gd` | Modify anchors, margins, font sizes |

---

*See [arrow-puzzle.md](casual__puzzle__arrow-puzzle.md) for core game systems.*
