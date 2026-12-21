# Resource Not Found During Export

## Error Pattern

- **Regex**: `Resource ['"](.+)['"] not found|Failed to load resource|Cannot open file ['"](.+)['"]`
- **Keywords**: resource, file, load, missing, path, res://, not found
- **Godot Versions**: 4.x

## Description

This error occurs during export when Godot cannot find a resource (script, scene, texture, audio, etc.) that is referenced in the project. The resource path exists in code or scene files but the actual file is missing or has been moved.

## Common Causes

1. File was deleted but references remain in code/scenes
2. File was moved/renamed without updating references
3. Case sensitivity issues (especially when developing on Windows, deploying to Linux)
4. Path typos in `load()`, `preload()`, or scene references
5. File not properly imported (missing `.import` file)

## Solutions

### Solution 1: Find and Fix Broken References

**Applicable when**: File was deleted or moved

**Fix steps**:
1. Search the project for the missing file path
2. Either restore the file to the expected location
3. Or update all references to the new path
4. Use "Search in Files" (Ctrl+Shift+F) in Godot editor

**Claude prompt hint**:
"Search for references to '{resource_path}' in the project. Either the file needs to be restored/created at that path, or all references need to be updated to point to the correct location."

### Solution 2: Fix Path Case Sensitivity

**Applicable when**: Works on Windows but fails on Linux export

**Fix steps**:
1. Check the exact case of the filename on disk
2. Update all references to match the exact case
3. `res://Assets/Player.png` is different from `res://assets/player.png`
4. Rename files to use consistent lowercase if preferred

**Claude prompt hint**:
"Check for case sensitivity issues with '{resource_path}'. The path in code must exactly match the file's case on disk. Linux is case-sensitive even if Windows isn't."

### Solution 3: Reimport the Resource

**Applicable when**: Resource exists but import is corrupted

**Fix steps**:
1. Delete the `.import` file for the resource
2. Delete the corresponding entry in `.godot/imported/`
3. Restart Godot or force reimport
4. Check the Import dock for any import errors

**Claude prompt hint**:
"The resource may have a corrupted import. Delete the .import file next to the resource and the cached version in .godot/imported/, then let Godot reimport it."

## Prevention Tips

- Use Godot's FileSystem dock to move/rename files (updates references automatically)
- Use consistent lowercase naming for all files
- Regularly run exports to catch issues early
- Keep assets organized in clear folder structure

## Related Errors

- scene/invalid-reference
- resource/missing-asset

## Examples

### Example Error Output

```
ERROR: Failed to load resource "res://sprites/player_sprite.png".
  Cannot open file: res://sprites/player_sprite.png.
```

### Example Fix

```gdscript
# Before (causes error - file doesn't exist at this path)
var player_texture = load("res://sprites/player_sprite.png")

# After (fixed - correct path)
var player_texture = load("res://assets/sprites/player.png")
```

```gdscript
# Case sensitivity fix
# Before (wrong case - fails on Linux)
var texture = preload("res://Assets/Player.PNG")

# After (correct case matching actual file)
var texture = preload("res://assets/player.png")
```
