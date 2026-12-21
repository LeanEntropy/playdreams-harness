# Invalid Project Settings

## Error Pattern

- **Regex**: `Invalid project|Failed to parse project|project\.godot.*error|Configuration error`
- **Keywords**: project, settings, configuration, godot, parse, invalid
- **Godot Versions**: 4.x

## Description

This error occurs when the project.godot file contains invalid syntax, missing required settings, or values that Godot cannot process. The project.godot file uses INI format and must be properly formatted.

## Common Causes

1. Syntax error in project.godot (missing quotes, brackets)
2. Git merge conflict markers left in file
3. Invalid value for a setting
4. Corrupted file from improper editing
5. Missing required sections or keys

## Solutions

### Solution 1: Fix INI Syntax Errors

**Applicable when**: File has formatting issues

**Fix steps**:
1. Open project.godot in a text editor
2. Ensure each section header is in brackets: `[section]`
3. Ensure string values are quoted: `key="value"`
4. Remove any stray characters or merge conflict markers
5. Ensure no duplicate keys in the same section

**Claude prompt hint**:
"Check project.godot for INI syntax errors. Sections need [brackets], strings need \"quotes\", and there should be no duplicate keys or merge conflict markers (<<<<<<<)."

### Solution 2: Remove Merge Conflict Markers

**Applicable when**: Git merge left conflict markers

**Fix steps**:
1. Search for `<<<<<<<`, `=======`, `>>>>>>>` in the file
2. Resolve each conflict by keeping the correct version
3. Remove all conflict markers
4. Save and verify the file loads

**Claude prompt hint**:
"Remove git merge conflict markers from project.godot. Look for <<<<<<, =======, and >>>>>>> lines, resolve conflicts, and remove the markers."

### Solution 3: Regenerate project.godot

**Applicable when**: File is severely corrupted

**Fix steps**:
1. Backup the current project.godot
2. Create a new minimal project.godot with required settings
3. Copy over important settings from the backup
4. Test by opening project in Godot

**Claude prompt hint**:
"Create a fresh project.godot with minimal required settings: config_version, config/name, and run/main_scene. Then add back other settings from the corrupted backup."

## Prevention Tips

- Never manually edit project.godot unless necessary
- Use Godot's Project Settings UI for changes
- Resolve git conflicts carefully
- Keep project.godot in version control

## Related Errors

- project/missing-main-scene
- project/godot-version-mismatch

## Examples

### Example Error Output

```
ERROR: Failed to parse project.godot file.
  Error at line 23: Expected value after "=".
  Aborting...
```

### Example Fix

```ini
; Before (causes error - various issues)
[application]
config/name=My Game    ; Missing quotes
run/main_scene "res://main.tscn"  ; Missing equals sign
<<<<<<< HEAD
config/icon="res://icon.png"
=======
config/icon="res://new_icon.png"
>>>>>>> feature-branch

; After (fixed)
[application]
config/name="My Game"
run/main_scene="res://main.tscn"
config/icon="res://icon.png"
```

Minimal valid project.godot:

```ini
; Essential settings for Godot 4.x project
config_version=5

[application]
config/name="My Game"
run/main_scene="res://main.tscn"
config/features=PackedStringArray("4.5")

[rendering]
renderer/rendering_method="gl_compatibility"
```
