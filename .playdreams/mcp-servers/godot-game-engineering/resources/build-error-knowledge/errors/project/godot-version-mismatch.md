# Godot Version Mismatch

## Error Pattern

- **Regex**: `version mismatch|Project was created with|incompatible version|config_version`
- **Keywords**: version, mismatch, godot, config, upgrade, compatibility
- **Godot Versions**: 4.x

## Description

This error occurs when opening or exporting a project that was created with a different version of Godot. Major version differences (3.x vs 4.x) require manual migration, while minor version differences may show warnings but usually work.

## Common Causes

1. Opening Godot 3.x project in Godot 4.x
2. Opening newer project in older Godot version
3. config_version mismatch in project.godot
4. Export templates from different version
5. Mixing assets from different Godot versions

## Solutions

### Solution 1: Update config_version

**Applicable when**: Project is for current Godot but config_version is wrong

**Fix steps**:
1. Open project.godot in a text editor
2. Check the `config_version` line at the top
3. For Godot 4.x, it should be `config_version=5`
4. For Godot 3.x, it was `config_version=4`
5. Update and save

**Claude prompt hint**:
"Update config_version in project.godot. For Godot 4.x projects, set config_version=5 at the top of the file."

### Solution 2: Update features Array

**Applicable when**: Project features list shows wrong version

**Fix steps**:
1. Open project.godot
2. Find `config/features` under `[application]`
3. Update to match your Godot version
4. Format: `config/features=PackedStringArray("4.5")`

**Claude prompt hint**:
"Update the config/features in project.godot to match the current Godot version: config/features=PackedStringArray(\"4.5\")."

### Solution 3: Migrate from Godot 3 to Godot 4

**Applicable when**: Project was created in Godot 3.x

**Fix steps**:
1. Use Godot's built-in project converter
2. Open project in Godot 4 - it will offer to convert
3. Review and fix converted scripts (API changes)
4. Update deprecated nodes and methods
5. Test thoroughly after conversion

**Claude prompt hint**:
"This project may need migration from Godot 3 to Godot 4. Major API changes include: GDScript 2.0 syntax, new signal/callable system, renamed nodes (Spatial->Node3D, KinematicBody->CharacterBody), and more. Consider using Godot's built-in converter."

## Prevention Tips

- Document the Godot version in README
- Keep Godot version consistent across team
- Test exports after Godot updates
- Use version control to track changes during upgrades

## Related Errors

- export/missing-template
- project/invalid-settings

## Examples

### Example Error Output

```
WARNING: The following project settings are from an older version of Godot:
  config_version: 4 (expected 5)
  This project may need to be upgraded.
```

### Example Fix

```ini
; Before (Godot 3 project)
config_version=4

[application]
config/name="My Game"
config/features=PackedStringArray("3.5")

; After (upgraded to Godot 4)
config_version=5

[application]
config/name="My Game"
config/features=PackedStringArray("4.5")
```

Common Godot 3 to Godot 4 code migrations:

```gdscript
# Godot 3 syntax
var scene = load("res://scene.tscn").instance()
button.connect("pressed", self, "_on_pressed")
yield(get_tree().create_timer(1.0), "timeout")

# Godot 4 syntax
var scene = load("res://scene.tscn").instantiate()
button.pressed.connect(_on_pressed)
await get_tree().create_timer(1.0).timeout
```

Node renames in Godot 4:
- Spatial → Node3D
- KinematicBody → CharacterBody3D
- KinematicBody2D → CharacterBody2D
- Position2D → Marker2D
- Position3D → Marker3D
