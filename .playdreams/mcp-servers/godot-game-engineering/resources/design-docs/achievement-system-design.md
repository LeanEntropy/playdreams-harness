# Achievement System Design

## Overview

Achievement systems reward players for reaching milestones, discovering secrets, and mastering game mechanics. A well-designed achievement system provides secondary goals that extend engagement beyond the core gameplay loop. This document analyzes Mothinpurgatory's production-quality implementation featuring progressive tracking, resource-based definitions, display queues, and ConfigFile persistence.

## When to Use

- Games with measurable milestones (kills, time survived, score thresholds)
- Games wanting to guide players toward content they might miss
- Games with replayability goals (encouraging multiple playthroughs)

---

## Architecture

```
AchievementManager (Autoload)
  +-- _achievements_by_id: Dictionary
  +-- _unlocked_ids: Dictionary
  +-- _progress_by_id: Dictionary
  +-- signals: achievement_unlocked, achievement_progress
  |
  +-- EventBus (Autoload) -- listens to game events
  |
  +-- AchievementDisplayQueue (Autoload)
       +-- queue: Array[Dictionary]
       +-- show_achievement() -> slide-in notification
```

### Data Flow

```
Game Event (enemy killed, wave survived, etc.)
  -> EventBus signal
  -> AchievementManager listener
  -> Check threshold / predicate
  -> If unlocked: emit achievement_unlocked
  -> AchievementDisplayQueue.queue_unlock()
  -> Show toast notification
  -> Save to ConfigFile
```

---

## Achievement Data Resource

Achievements are defined as `.tres` Resource files, loaded from a directory at startup.

```gdscript
class_name AchievementData extends Resource

@export var id: String
@export var title: String
@export var description: String
@export var unlocked: bool = false
@export var icon: Texture2D

# Progressive achievement support
@export var progressive: bool = false
@export var required_amount: int = 0
var current_amount: int = 0

func progress_ratio() -> float:
    if not progressive or required_amount <= 0:
        return 0.0
    return clamp(float(current_amount) / float(required_amount), 0.0, 1.0)
```

### Achievement Types

| Type | `progressive` | `required_amount` | Example |
|------|-------------|-------------------|---------|
| Boolean | false | 0 | "First Death", "First Boss" |
| Progressive | true | N | "Kill 100 Bugs", "Survive 10 Minutes" |
| Tiered | true (per tier) | Varies | "Survivor I (1min)", "Survivor II (3min)", "Survivor III (5min)" |
| Secret | false | 0 | Hidden until unlocked, description obscured |

---

## Achievement Manager

### Loading Definitions

Achievements are loaded from a directory, supporting both editor `.tres` and exported `.remap` files:

```gdscript
const ACHIEVEMENTS_DIR := "res://resources/achievements/"

func _load_definitions() -> void:
    var dir = DirAccess.open(ACHIEVEMENTS_DIR)
    dir.list_dir_begin()
    while true:
        var file = dir.get_next()
        if file == "": break
        if dir.current_is_dir(): continue

        # Handle both .tres and .tres.remap
        var load_name = file
        if file.ends_with(".remap"):
            load_name = file.substr(0, file.length() - 6)

        var res = ResourceLoader.load(ACHIEVEMENTS_DIR + load_name)
        if res is AchievementData:
            _achievements_by_id[res.id] = res
```

### Unlock Methods

**Predicate-based** (one-time events):
```gdscript
func try_unlock_on_predicate(id: String, predicate: Callable) -> void:
    if is_unlocked(id): return
    if predicate.call():
        unlock(id)

# Usage:
try_unlock_on_predicate("death_I", func() -> bool: return true)
try_unlock_on_predicate("first_boss", func() -> bool: return true)
```

**Threshold-based** (progressive):
```gdscript
func try_unlock_on_threshold(id: String, current_value: int, required: int) -> void:
    if is_unlocked(id): return
    if current_value >= required:
        unlock(id)
```

### Progressive Tracking

```gdscript
func add_progress(id: String, delta: int) -> void:
    var data: AchievementData = _achievements_by_id[id]
    if not data.progressive: return

    var cur = int(_progress_by_id.get(id, data.current_amount))
    cur += delta
    cur = clamp(cur, 0, data.required_amount)

    _progress_by_id[id] = cur
    data.current_amount = cur

    emit_signal("achievement_progress", data, cur, data.required_amount)
    try_unlock_on_threshold(id, cur, data.required_amount)
    _save_progress()
```

### Tiered Achievements

Multiple achievement IDs share a common tracker. Each tier has a different `required_amount`:

```gdscript
const SURVIVAL_IDS := ["survivor_I", "survivor_II", "survivor_III"]

func _minute_passed(minutes: int = 1) -> void:
    _run_survival_minutes += minutes
    for id in SURVIVAL_IDS:
        var req = _achievements_by_id[id].required_amount
        try_unlock_on_threshold(id, _run_survival_minutes, req)
        # Track best attempt for progress display
        var best = get_progress(id)
        if _run_survival_minutes > best:
            set_progress(id, _run_survival_minutes)
```

### Run-Scoped vs. Persistent Progress

Some achievements track per-run maximums (survival time, hitless minutes), while others track cumulative totals (total kills). The manager distinguishes these with run-scoped variables that reset on game start:

```gdscript
func _reset_run_scoped() -> void:
    _run_survival_minutes = 0
    _run_hitless_minutes = 0
    _run_score = 0
    _no_hit_streak = true
    _run_waves = 0
```

---

## Display Queue

A queue system prevents achievement notifications from overlapping or interrupting gameplay.

```gdscript
class_name AchievementQueuer extends Node

@export var suppress_time := 6.0
var queue: Array[Dictionary] = []
var is_active := false
var last_shown := {}

func queue_unlock(id: StringName, title: String, desc: String, icon: Texture2D) -> void:
    # Debounce: suppress duplicate notifications within suppress_time
    var time = Time.get_unix_time_from_system()
    if last_shown.has(id) and (time - float(last_shown[id])) < suppress_time:
        return
    last_shown[id] = time

    queue.append({"id": id, "title": title, "desc": desc, "icon": icon})
    _push()

func _push() -> void:
    if is_active or queue.is_empty():
        return
    is_active = true

    var request = queue.pop_front()
    var displayer = DISPLAY_SCENE.instantiate()
    get_tree().root.add_child(displayer)
    var total = displayer.show_achievement(request.title, request.desc, request.icon)
    await get_tree().create_timer(total).timeout
    displayer.queue_free()
    is_active = false
    _push()  # Process next in queue
```

### Queue Features

- **Suppression timer**: Prevents the same achievement from being shown twice within 6 seconds
- **Sequential display**: Only one notification shows at a time
- **Self-draining**: After each notification, automatically processes the next
- **Root-level display**: Added to `get_tree().root` so it persists across scene changes

---

## Persistence

Uses Godot's ConfigFile for lightweight key-value storage:

```gdscript
const SAVE_PATH := "user://achievements.cfg"
const SAVE_SECTION := "achievements"
const SAVE_SECTION_PROGRESS := "achievement_progress"

func _save_progress() -> void:
    var cfg := ConfigFile.new()
    cfg.load(SAVE_PATH)  # Load existing data

    # Clear and rewrite (avoids orphaned entries)
    cfg.erase_section(SAVE_SECTION)
    cfg.erase_section(SAVE_SECTION_PROGRESS)

    for id in _achievements_by_id.keys():
        cfg.set_value(SAVE_SECTION, id, _unlocked_ids.has(id))
        if _achievements_by_id[id].progressive:
            cfg.set_value(SAVE_SECTION_PROGRESS, id, _progress_by_id.get(id, 0))

    cfg.save(SAVE_PATH)
```

---

## Configuration

### Designing Achievement Tiers

| Category | Tier I | Tier II | Tier III |
|----------|--------|---------|----------|
| Survival | 1 minute | 3 minutes | 5 minutes |
| Kills | 10 bugs | 50 bugs | 100 bugs |
| Hitless | 1 min no-hit | 2 min no-hit | 3 min no-hit |
| Score | 500 points | 2000 points | 5000 points |

### Difficulty Distribution

Aim for: 30% easy (first session), 40% medium (5-10 sessions), 20% hard (20+ sessions), 10% extreme.

---

## Integration Notes

- **EventBus coupling**: The manager connects to game signals dynamically, checking `has_signal()` before connecting. This prevents errors if the game doesn't emit certain events.
- **Reset function**: `reset_all()` clears all progress and unlocks, useful for debug and "New Game".
- **Achievement page UI**: A separate `achievement_page.gd` displays all achievements with their progress bars, unlock status, and icons.
- **Signal-based decoupling**: Game systems never reference the achievement manager directly; they emit events on the EventBus, and the manager listens.

## Common Pitfalls

1. **Not saving after each unlock**: If the game crashes, unsaved achievements are lost. Save immediately in `unlock()`.
2. **Duplicate unlock notifications**: Without the suppression timer, rapid event firing can show the same achievement toast multiple times.
3. **Progressive achievements not updating best**: Track `max(current_best, run_value)` rather than replacing with `run_value`, or cumulative achievements could show lower progress after a bad run.
4. **Run-scoped data not resetting**: If `_reset_run_scoped()` is not called on game start, values from the previous run persist and cause incorrect unlocks.
5. **Missing .remap handling**: In exported builds, Godot remaps `.tres` files. The loader must handle both `.tres` and `.tres.remap` extensions.
