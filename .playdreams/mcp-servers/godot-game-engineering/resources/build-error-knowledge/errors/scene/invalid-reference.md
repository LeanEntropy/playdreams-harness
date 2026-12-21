# Invalid External Reference

## Error Pattern

- **Regex**: `Invalid external reference|Failed to load external resource|ext_resource.*not found`
- **Keywords**: reference, external, broken, resource, scene, dependency
- **Godot Versions**: 4.x

## Description

This error occurs when a scene file (.tscn) or resource file (.tres) references an external file that cannot be found or loaded. This breaks the dependency chain and prevents the scene from loading properly.

## Common Causes

1. Referenced file was moved or renamed
2. Referenced file was deleted
3. Scene was copied without its dependencies
4. Git conflict corrupted the scene file
5. External resource path uses absolute path that doesn't exist

## Solutions

### Solution 1: Fix External Resource Path

**Applicable when**: File exists but at different location

**Fix steps**:
1. Open the .tscn file in a text editor
2. Find the `[ext_resource]` section
3. Locate the broken path reference
4. Update the `path` to the correct location
5. Save and reload the scene in Godot

**Claude prompt hint**:
"Open the scene file {file} and look for [ext_resource] entries with broken paths. Update the path= value to point to the correct resource location."

### Solution 2: Remove Broken Reference

**Applicable when**: Referenced file no longer needed

**Fix steps**:
1. Open the .tscn file in a text editor
2. Find and remove the broken `[ext_resource]` entry
3. Remove any `[node]` or `[sub_resource]` that uses this reference
4. Save and test the scene

**Claude prompt hint**:
"If the external resource is no longer needed, remove the [ext_resource] entry and any nodes that reference it (by id) from the .tscn file."

### Solution 3: Restore the Missing Resource

**Applicable when**: File was accidentally deleted

**Fix steps**:
1. Check version control for the deleted file
2. Restore the file to its expected location
3. Ensure the file has the correct UID if using Godot 4
4. Reimport if necessary

**Claude prompt hint**:
"Check if the missing resource can be restored from version control. If creating a new file, ensure it's at the exact path referenced in the scene file."

## Prevention Tips

- Use Godot's FileSystem dock to move/rename files
- Keep all project files within the res:// directory
- Commit scene files and their dependencies together
- Regularly check for broken references before commits

## Related Errors

- export/resource-not-found
- scene/missing-node

## Examples

### Example Error Output

```
ERROR: Failed to load external resource "res://scenes/player.tscn".
  Resource file not found: res://scenes/player.tscn
  <Source>       scene/resources/resource_format_text.cpp:1234
```

### Example Fix

In the .tscn file:

```ini
; Before (broken reference)
[ext_resource type="PackedScene" uid="uid://abc123" path="res://scenes/player.tscn" id="1_xyz"]

; After (fixed path)
[ext_resource type="PackedScene" uid="uid://abc123" path="res://entities/player/player.tscn" id="1_xyz"]
```

If removing the reference entirely:

```ini
; Remove this line:
[ext_resource type="Texture2D" path="res://deleted_texture.png" id="2_abc"]

; And any nodes using it:
[node name="Sprite2D" type="Sprite2D"]
texture = ExtResource("2_abc")  ; Remove this line or the whole node
```
