# Missing Main Scene Error

## Error Pattern

- **Regex**: `No main scene|Main scene not set|run/main_scene.*empty|Application.*main_scene`
- **Keywords**: main, scene, application, run, entry, startup
- **Godot Versions**: 4.x

## Description

This error occurs when Godot cannot find a main scene to run. Every Godot project needs a main scene configured as the entry point. This setting is stored in project.godot under `run/main_scene`.

## Common Causes

1. Main scene was never set in project settings
2. Main scene file was deleted or moved
3. project.godot was reset or corrupted
4. New project without initial configuration
5. Git merge overwrote the main scene setting

## Solutions

### Solution 1: Set Main Scene in project.godot

**Applicable when**: Main scene exists but not configured

**Fix steps**:
1. Identify which scene should be the main scene
2. Open project.godot in a text editor
3. Add or update the `run/main_scene` setting
4. Use the full res:// path to the scene file

**Claude prompt hint**:
"Set the main scene in project.godot. Add 'run/main_scene=\"res://scenes/main.tscn\"' under the [application] section. Replace with the actual path to the entry scene."

### Solution 2: Create a Main Scene

**Applicable when**: No appropriate main scene exists

**Fix steps**:
1. Create a new scene (e.g., `main.tscn`)
2. Add a root node (Node2D, Node3D, or Control)
3. Save it to an appropriate location
4. Configure it as the main scene in project settings

**Claude prompt hint**:
"Create a main scene file (main.tscn) with an appropriate root node. Then update project.godot to set run/main_scene to point to this scene."

### Solution 3: Fix project.godot Syntax

**Applicable when**: project.godot is corrupted

**Fix steps**:
1. Open project.godot in a text editor
2. Ensure proper INI format with sections in brackets
3. Verify `[application]` section exists
4. Add the main_scene line with proper quoting

**Claude prompt hint**:
"Check project.godot for syntax errors. Ensure there's an [application] section with run/main_scene properly formatted: run/main_scene=\"res://path/to/main.tscn\""

## Prevention Tips

- Always set main scene when creating a new project
- Include project.godot in version control
- Document which scene is the main entry point
- Use consistent naming (main.tscn, game.tscn)

## Related Errors

- project/invalid-settings
- scene/invalid-reference

## Examples

### Example Error Output

```
ERROR: No main scene specified. Nothing to run.
  Set the "Application/Run/Main Scene" project setting to a valid scene file.
```

### Example Fix

In project.godot:

```ini
; Before (missing main scene)
[application]
config/name="My Game"

; After (main scene configured)
[application]
config/name="My Game"
run/main_scene="res://scenes/main.tscn"
```

Or if creating a minimal main scene:

```gdscript
# main.gd - attached to main scene root
extends Node2D

func _ready():
    print("Game started!")
    # Load actual game scene
    get_tree().change_scene_to_file("res://scenes/game.tscn")
```
