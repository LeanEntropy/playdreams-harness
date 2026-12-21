# Missing Function Error

## Error Pattern

- **Regex**: `Cannot find function ['"](.+)['"] in base ['"](.+)['"]`
- **Keywords**: function, method, call, undefined, missing, nonexistent
- **Godot Versions**: 4.x

## Description

This error occurs when code tries to call a function that doesn't exist on the object. This can happen due to typos, calling methods on the wrong object type, or using deprecated API methods.

## Common Causes

1. Typo in function name
2. Calling function on wrong object type
3. Using Godot 3.x API in Godot 4.x project
4. Function defined in parent class but not accessible
5. Missing `@onready` causing null reference

## Solutions

### Solution 1: Fix Function Name Typo

**Applicable when**: Function name is misspelled

**Fix steps**:
1. Check the exact function name in the error
2. Look up the correct spelling in Godot documentation
3. Use IDE autocomplete to find the correct name
4. Common typos: `get_node` vs `getnode`, `queue_free` vs `queuefree`

**Claude prompt hint**:
"Check the function call at {file}:{line}. The function '{function}' doesn't exist. Look for typos and verify the correct function name for Godot 4."

### Solution 2: Use Godot 4 API

**Applicable when**: Using deprecated Godot 3.x methods

**Fix steps**:
1. Check if the function was renamed in Godot 4
2. Common renames:
   - `instance()` → `instantiate()`
   - `connect()` now uses Callable: `signal.connect(callable)`
   - `yield()` → `await`
3. Update to new API syntax

**Claude prompt hint**:
"The function in {file}:{line} may be using Godot 3.x syntax. Update to Godot 4 API: instance->instantiate, yield->await, and update signal connections to use Callable."

### Solution 3: Check Object Type

**Applicable when**: Calling function on wrong object

**Fix steps**:
1. Verify the object's actual type using `print(object.get_class())`
2. Check if the node path returns the expected node
3. Ensure the variable holds the correct reference
4. Add type hints to catch this at compile time

**Claude prompt hint**:
"In {file}:{line}, verify the object type. The function may exist on a different class. Check the node reference and ensure you're calling the method on the correct object type."

## Prevention Tips

- Use `@onready` for node references
- Add type hints: `var player: CharacterBody2D`
- Use autocomplete to avoid typos
- Check Godot 4 migration guide for API changes

## Related Errors

- scene/missing-node
- gdscript/undefined-variable

## Examples

### Example Error Output

```
SCRIPT ERROR: Invalid call. Nonexistent function 'instance' in base 'PackedScene'.
          at: _ready (res://scripts/spawner.gd:12)
```

### Example Fix

```gdscript
# Before (Godot 3.x syntax - causes error in Godot 4)
var enemy = enemy_scene.instance()

# After (Godot 4 syntax)
var enemy = enemy_scene.instantiate()
```

```gdscript
# Before (causes error - typo)
$Player.moove(direction)

# After (fixed)
$Player.move(direction)
```

```gdscript
# Before (Godot 3.x signal syntax)
button.connect("pressed", self, "_on_button_pressed")

# After (Godot 4 signal syntax)
button.pressed.connect(_on_button_pressed)
```
