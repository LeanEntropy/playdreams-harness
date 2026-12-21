# Missing Node Error

## Error Pattern

- **Regex**: `Node not found: ['"](.+)['"]|get_node: Node not found|Invalid node path`
- **Keywords**: node, path, missing, scene, get_node, NodePath, child
- **Godot Versions**: 4.x

## Description

This error occurs when code tries to access a node that doesn't exist in the scene tree. This can happen at runtime when the node hasn't been added yet, or when the node path is incorrect.

## Common Causes

1. Node was renamed but code still uses old name
2. Node was deleted from the scene
3. Typo in node path
4. Trying to access node before it's ready (in `_init` or before `_ready`)
5. Node path changed due to scene restructuring

## Solutions

### Solution 1: Fix Node Path

**Applicable when**: Node exists but path is wrong

**Fix steps**:
1. Open the scene in Godot editor
2. Find the actual node in the scene tree
3. Right-click the node → "Copy Node Path"
4. Update the code to use the correct path
5. Remember: paths are relative to the script's node

**Claude prompt hint**:
"Fix the node path in {file}:{line}. The node '{node_path}' doesn't exist at that path. Check the scene tree and update to the correct relative path from the script's node."

### Solution 2: Use @onready Annotation

**Applicable when**: Accessing node too early in initialization

**Fix steps**:
1. Move node reference to class level with `@onready`
2. This ensures the reference is set after the node tree is ready
3. Don't access nodes in `_init()` or variable declarations without `@onready`

**Claude prompt hint**:
"The node may not exist when accessed. Use @onready for the node reference: '@onready var node = $NodePath'. This ensures the node exists before the reference is set."

### Solution 3: Use get_node_or_null

**Applicable when**: Node might not exist (optional feature)

**Fix steps**:
1. Replace `get_node()` with `get_node_or_null()`
2. Add null check before using the node
3. Handle the case where node doesn't exist gracefully

**Claude prompt hint**:
"If the node is optional, use get_node_or_null() instead of get_node() or $, then add a null check before using it."

## Prevention Tips

- Use `@onready` for all node references
- Use autocompletion in Godot editor for node paths
- Structure scenes consistently
- Use unique names for important nodes (right-click → Access as Unique Name)

## Related Errors

- gdscript/missing-function
- scene/invalid-reference

## Examples

### Example Error Output

```
E 0:00:01:0345   get_node: Node not found: "Player/Sprite2D" (relative to "/root/Main/Game").
  <C++ Error>    Method/function failed. Returning: nullptr
  <Source>       scene/main/node.cpp:1465 @ get_node()
```

### Example Fix

```gdscript
# Before (causes error - accessing node in variable declaration)
var player = $Player  # Error: node tree not ready yet

# After (fixed - using @onready)
@onready var player = $Player
```

```gdscript
# Before (causes error - wrong path)
var sprite = $Player/Sprite  # Node is actually named "Sprite2D"

# After (fixed - correct path)
var sprite = $Player/Sprite2D
```

```gdscript
# Before (causes error - node might not exist)
var optional_ui = get_node("UI/OptionalPanel")
optional_ui.show()  # Crashes if node doesn't exist

# After (fixed - null-safe access)
var optional_ui = get_node_or_null("UI/OptionalPanel")
if optional_ui:
    optional_ui.show()
```

```gdscript
# Using unique names (% prefix)
# After setting "Access as Unique Name" on the node:
@onready var player = %Player  # Works from anywhere in the scene
```
