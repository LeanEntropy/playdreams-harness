<!-- on-demand: Load when writing or reviewing per-frame code (`_process`, `_physics_process`, `_input`), or when investigating frame-time regressions. -->
# Godot Performance Patterns

Remediation cookbook for hot-path Godot code. Covers the three classes of hot-path mistakes that show up most often in `_process` and `_physics_process`: allocation in loop, uncached `get_node`, and other expensive per-frame work.

## Common hot-path mistakes

Three classes of mistake show up most often in `_process` and `_physics_process`. The sections below give a remediation cookbook for each:

| Mistake | What it looks like | Default fix |
|---|---|---|
| Allocation in loop | Constructors (`Vector2()`, `Array()`) and `Type.new()` inside per-frame functions | Cache as class var or use object pooling |
| Uncached `get_node` | `get_node(...)` or `$NodePath` inside per-frame functions | Use `@onready var x: T = $Path` or `%UniqueName` |
| Expensive op in hot path | Other costly ops (string formatting, JSON parse, sort, regex) | Move out of the hot path; profile to confirm |

## Remediation — `allocation_in_loop`

**Symptom:**
```gdscript
func _process(delta: float) -> void:
    var offset := Vector2(sin(time), cos(time))   # flagged
    sprite.position = base + offset
```

**Fix A — cache as class var:**
```gdscript
var _offset: Vector2 = Vector2.ZERO

func _process(delta: float) -> void:
    _offset.x = sin(time)
    _offset.y = cos(time)
    sprite.position = base + _offset
```

**Fix B — pool for spawned objects:**
```gdscript
var _bullet_pool: Array[Bullet] = []

func fire() -> void:
    var b: Bullet = _bullet_pool.pop_back() if _bullet_pool.size() > 0 else bullet_scene.instantiate()
    b.reset(muzzle.global_position, aim_direction)
    add_child(b)

# bullet.gd
func despawn() -> void:
    get_parent().remove_child(self)
    Game._bullet_pool.push_back(self)   # return to pool instead of queue_free
```

**Fix C — Packed arrays for numeric buffers:**
```gdscript
var _points: PackedVector2Array = PackedVector2Array()

func _process(delta: float) -> void:
    _points.resize(count)   # in-place, no alloc if already sized
    for i in count:
        _points[i] = compute_point(i, delta)
    line.points = _points
```

## Remediation — `get_node_in_loop`

**Symptom:**
```gdscript
func _process(delta: float) -> void:
    $HealthBar.value = health             # flagged
    get_node("StatusLabel").text = "OK"   # flagged
```

**Fix A — `@onready` with typed reference:**
```gdscript
@onready var health_bar: ProgressBar = %HealthBar
@onready var status_label: Label = %StatusLabel

func _process(delta: float) -> void:
    health_bar.value = health
    status_label.text = "OK"
```

Use `%UniqueName` when the node is marked Unique-Name-in-Owner in the editor (scene-unique-nodes pattern). Otherwise `$NodePath` is fine at `@onready` time; the penalty is only when the lookup repeats per-frame.

**Fix B — event-driven instead of polled:**
If the value changes rarely, connect to a signal and update on change — then remove the per-frame update entirely.

## Remediation — `expensive_operation`

Default to **profile first, optimise from measurement.** Common culprits:

- `String.format()` or `"%s" % value` in a hot path → build the string less often (every 0.1 s in a timer) or use `StringName` compares
- `Array.find()` / `Array.has()` where `Array` is large → convert to a `Dictionary` if lookup-by-value is the dominant access
- `Physics*.intersect_*` calls per frame → space them out or cache the last result
- Per-frame scene instantiation → pool (see Fix B above)
- `_process` running while the node is invisible / off-screen → gate with `set_process(false)` or `VisibleOnScreenEnabler2D/3D`

## Built-in Monitoring

Godot's `Performance` singleton exposes runtime counters:

```gdscript
func _process(delta: float) -> void:
    var ms_process: float = Performance.get_monitor(Performance.TIME_PROCESS) * 1000.0
    var ms_physics: float = Performance.get_monitor(Performance.TIME_PHYSICS_PROCESS) * 1000.0
    var draw_calls: int = Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME)
    # surface via DebugOverlay when diagnosing
```

Key monitors (Godot 4.6):
- `TIME_FPS`, `TIME_PROCESS`, `TIME_PHYSICS_PROCESS`
- `RENDER_TOTAL_DRAW_CALLS_IN_FRAME`, `RENDER_TOTAL_PRIMITIVES_IN_FRAME`
- `MEMORY_STATIC` (bytes)
- `OBJECT_NODE_COUNT`, `OBJECT_ORPHAN_NODE_COUNT` — orphan count > 0 means leaks

Register custom monitors with `Performance.add_custom_monitor(id, callable)` for game-specific metrics (entity counts, AI decisions/sec, etc.).

## Godot Profiler Workflow

1. Run the project from the editor.
2. Open **Debugger** dock → **Profiler** tab.
3. Click **Start** → play for 10-20 seconds with representative load.
4. Click **Stop** → review the flame chart.
5. Sort by "Inclusive time" to find the most expensive calls; "Self time" for leaf-cost offenders.

## Global Performance Rules

The canonical rule list lives in `coding-standards.md` → **§Performance Idioms** (single source — read
it with this file). Web-specific addition: frame budget at 60 FPS is 16.67 ms, but web builds should
target **8–10 ms** to leave headroom for browser composite + audio + other tabs.

## Anti-Patterns (Specific to Performance)

1. **Premature GDExtension.** "Just rewrite it in C++" without a profiler trace is cargo-culting. Measure first.
2. **Chained `StringName` conversions.** If you write `var n := StringName("anim")` inside `_process`, you're allocating per frame. Use `&"anim"` literals.
3. **`print()` in `_process`.** Console I/O blocks the main thread. Gate behind a debug flag.
4. **Per-frame `queue_free` churn.** If you're freeing and re-instantiating the same node repeatedly, pool instead.
5. **Over-subscribing signals.** Connecting the same callable multiple times because `_ready` re-runs. Guard with `is_connected()` or `CONNECT_ONE_SHOT`.
6. **Ignoring `OBJECT_ORPHAN_NODE_COUNT`.** If this grows, you have a memory leak — nodes removed from the tree but never freed.

## Related Resources

- **Coding standards:** `.playdreams/engines/godot/agent-extensions/coding-standards.md` → "## Performance Idioms"
- **Live validation:** the write-time hook on every `.gd` write; `pd-godot-engineering` → `validate_project`
- **Godot Profiler docs:** `context7` MCP → `/websites/godotengine_en_4_6`, query for "Performance" or "profiler"
