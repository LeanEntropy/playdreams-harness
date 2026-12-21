# Undefined Variable Error

## Error Pattern

- **Regex**: `Identifier ['"](.+)['"] not declared in the current scope`
- **Keywords**: identifier, variable, undefined, declared, scope, unknown
- **Godot Versions**: 4.x

## Description

This error occurs when code references a variable that hasn't been declared in the current scope. GDScript requires variables to be declared before use, either at class level or within the function.

## Common Causes

1. Variable not declared before use
2. Typo in variable name
3. Variable declared in different scope (e.g., inside if block)
4. Using variable before it's defined in the file
5. Missing `var` keyword in declaration

## Solutions

### Solution 1: Declare the Variable

**Applicable when**: Variable was never declared

**Fix steps**:
1. Identify where the variable should be declared
2. Add `var variable_name` at class level or function level
3. Consider if it should be a class member or local variable
4. Add initial value if appropriate

**Claude prompt hint**:
"The variable '{variable}' is used but not declared in {file}:{line}. Add a variable declaration with 'var {variable}' either at class level or at the start of the function."

### Solution 2: Fix Variable Name Typo

**Applicable when**: Variable exists but name is misspelled

**Fix steps**:
1. Search for similar variable names in the file
2. Check for case sensitivity issues (`player` vs `Player`)
3. Check for underscore differences (`my_var` vs `myVar`)
4. Correct the typo to match the declaration

**Claude prompt hint**:
"Check for typos in variable name '{variable}' at {file}:{line}. Search the file for similarly named variables and correct the spelling."

### Solution 3: Fix Scope Issues

**Applicable when**: Variable declared in narrower scope

**Fix steps**:
1. Check if variable is declared inside a block (if/for/while)
2. Move declaration to the appropriate outer scope
3. Or restructure code to use the variable within its scope
4. Consider making it a class member if needed everywhere

**Claude prompt hint**:
"The variable '{variable}' may be declared in a narrower scope. In {file}, check if it's declared inside a block and move it to the function level or class level if needed outside that block."

## Prevention Tips

- Declare all class variables at the top of the script
- Use consistent naming conventions (snake_case for variables)
- Initialize variables when declaring them
- Use type hints: `var speed: float = 10.0`

## Related Errors

- gdscript/parse-error
- gdscript/type-error

## Examples

### Example Error Output

```
SCRIPT ERROR: Identifier "player_speed" is not declared in the current scope.
          at: _physics_process (res://scripts/player.gd:25)
```

### Example Fix

```gdscript
# Before (causes error - variable not declared)
func _ready():
    health = 100  # Error: health not declared

# After (fixed - variable declared)
var health: int

func _ready():
    health = 100
```

```gdscript
# Before (causes error - typo)
var player_health: int = 100

func take_damage():
    playerHealth -= 10  # Error: wrong name (camelCase vs snake_case)

# After (fixed)
var player_health: int = 100

func take_damage():
    player_health -= 10  # Correct name
```

```gdscript
# Before (causes error - scope issue)
func process_input():
    if Input.is_action_pressed("jump"):
        var jump_strength = 500

    apply_force(jump_strength)  # Error: jump_strength not in scope

# After (fixed - variable in correct scope)
func process_input():
    var jump_strength = 0
    if Input.is_action_pressed("jump"):
        jump_strength = 500

    apply_force(jump_strength)
```
