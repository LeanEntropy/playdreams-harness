# GDScript Type Error

## Error Pattern

- **Regex**: `Cannot convert from (.+) to (.+)`
- **Keywords**: type, convert, mismatch, cast, assignment, incompatible
- **Godot Versions**: 4.x

## Description

Type errors occur when GDScript cannot automatically convert a value from one type to another, or when an operation is performed on incompatible types. Godot 4's stricter typing catches many of these at compile time.

## Common Causes

1. Assigning a value of the wrong type to a typed variable
2. Passing wrong argument types to a function
3. Returning wrong type from a typed function
4. Using incompatible types in operations
5. Null value where object expected

## Solutions

### Solution 1: Explicit Type Casting

**Applicable when**: Types are compatible but need explicit conversion

**Fix steps**:
1. Identify the source and target types from the error
2. Add explicit type casting using `as` keyword or conversion functions
3. For numbers: use `int()`, `float()`, `str()`
4. For objects: use `as ClassName`

**Claude prompt hint**:
"Fix the type error in {file} at line {line}. The error shows incompatible types. Add explicit type casting or conversion to match the expected type."

### Solution 2: Fix Variable Type Declaration

**Applicable when**: Variable is declared with wrong type

**Fix steps**:
1. Check the variable's type annotation
2. Either change the annotation to match the assigned value
3. Or change the assigned value to match the annotation
4. Consider using `Variant` if multiple types are needed

**Claude prompt hint**:
"In {file}, check the type declaration at line {line}. Either update the type annotation to match the value being assigned, or convert the value to the correct type."

### Solution 3: Handle Null Values

**Applicable when**: Error involves null/Nil conversion

**Fix steps**:
1. Add null checks before using the value
2. Use `if value != null:` or `if value:`
3. Provide default values with null coalescing patterns
4. Initialize variables properly

**Claude prompt hint**:
"The type error in {file} may involve a null value. Add null checks or ensure the variable is properly initialized before use."

## Prevention Tips

- Use type annotations consistently: `var speed: float = 10.0`
- Check function signatures before calling
- Use `@onready` for node references to ensure they're valid
- Enable static typing warnings in project settings

## Related Errors

- gdscript/invalid-operand
- gdscript/undefined-variable

## Examples

### Example Error Output

```
SCRIPT ERROR: Cannot convert from 'String' to 'int'.
          at: GDScript::_parse_expression (core/script_language.cpp:456)
   in script: res://scripts/player.gd:23
```

### Example Fix

```gdscript
# Before (causes error)
var health: int = "100"  # String assigned to int

# After (fixed)
var health: int = 100  # Correct type
# Or with conversion:
var health: int = int("100")
```

```gdscript
# Before (causes error)
func get_speed() -> float:
    return "5.0"  # Returns String, expects float

# After (fixed)
func get_speed() -> float:
    return 5.0  # Returns float
```
