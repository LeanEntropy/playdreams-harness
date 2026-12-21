# Invalid Operand Error

## Error Pattern

- **Regex**: `Invalid operands? ['"](.+)['"] and ['"](.+)['"] for operator ['"](.+)['"]`
- **Keywords**: operand, operator, arithmetic, comparison, invalid, types
- **Godot Versions**: 4.x

## Description

This error occurs when an operator (like `+`, `-`, `*`, `==`, etc.) is used with incompatible types. Each operator requires specific types for its operands.

## Common Causes

1. Adding string to number without conversion
2. Comparing incompatible types
3. Mathematical operations on null values
4. Vector operations with wrong types
5. Boolean operations on non-boolean values

## Solutions

### Solution 1: Convert Types Before Operation

**Applicable when**: Types need to be made compatible

**Fix steps**:
1. Identify the types from the error message
2. Convert one operand to match the other
3. Use `str()` for string concatenation with numbers
4. Use `int()` or `float()` for numeric operations

**Claude prompt hint**:
"Fix the invalid operand error at {file}:{line}. Convert the operands to compatible types before the operation. Use str() for strings, int()/float() for numbers."

### Solution 2: Handle Null Values

**Applicable when**: One operand might be null

**Fix steps**:
1. Add null check before the operation
2. Provide a default value if null
3. Ensure variables are properly initialized
4. Use `@onready` for node references

**Claude prompt hint**:
"The operation at {file}:{line} may involve a null value. Add a null check or ensure the variable is initialized before performing the operation."

### Solution 3: Use Correct Vector Operations

**Applicable when**: Mixing vectors with incompatible types

**Fix steps**:
1. Ensure both operands are vectors of the same dimension
2. Use `.x`, `.y`, `.z` to extract components if needed
3. Convert scalars appropriately for vector operations
4. Check if you need `Vector2` vs `Vector3`

**Claude prompt hint**:
"Check the vector operation at {file}:{line}. Ensure both operands are the same vector type (Vector2 or Vector3) and use appropriate scalar operations."

## Prevention Tips

- Use type hints to catch type mismatches early
- Initialize variables with default values
- Be explicit about type conversions
- Check Godot docs for operator compatibility

## Related Errors

- gdscript/type-error
- gdscript/undefined-variable

## Examples

### Example Error Output

```
SCRIPT ERROR: Invalid operands 'String' and 'int' for operator '+'.
          at: _process (res://scripts/hud.gd:18)
```

### Example Fix

```gdscript
# Before (causes error - string + int)
var score: int = 100
label.text = "Score: " + score  # Error!

# After (fixed - convert to string)
var score: int = 100
label.text = "Score: " + str(score)
```

```gdscript
# Before (causes error - null operation)
var target = get_node_or_null("Target")
var distance = position.distance_to(target.position)  # Error if target is null

# After (fixed - null check)
var target = get_node_or_null("Target")
if target:
    var distance = position.distance_to(target.position)
```

```gdscript
# Before (causes error - Vector2 + float)
var velocity: Vector2 = Vector2.ZERO
velocity = velocity + speed  # Error: can't add float to Vector2

# After (fixed - proper vector operation)
var velocity: Vector2 = Vector2.ZERO
velocity = velocity + Vector2(speed, 0)
# Or multiply direction by speed:
velocity = direction * speed
```
