# Circular Dependency Error

## Error Pattern

- **Regex**: `Circular reference|Cyclic dependency|Scene inheritance cycle|preload.*cycle`
- **Keywords**: circular, cycle, dependency, inheritance, loop, preload
- **Godot Versions**: 4.x

## Description

This error occurs when two or more resources depend on each other in a way that creates an infinite loop. Common cases include: Scene A inherits from Scene B which inherits from Scene A, or Script A preloads Script B which preloads Script A.

## Common Causes

1. Scene inheritance creating a cycle (A extends B extends A)
2. Script preload cycles (A preloads B, B preloads A)
3. Autoload dependencies on scripts that depend on the autoload
4. Resource files referencing each other

## Solutions

### Solution 1: Break Preload Cycle with load()

**Applicable when**: Scripts preload each other

**Fix steps**:
1. Identify which script causes the cycle
2. Replace `preload()` with `load()` in one script
3. `load()` happens at runtime, breaking the compile-time cycle
4. Cache the loaded resource if performance matters

**Claude prompt hint**:
"Break the preload cycle by replacing preload() with load() in one of the scripts. Change 'const OtherScript = preload(...)' to 'var OtherScript = load(...)' inside a function."

### Solution 2: Use Dependency Injection

**Applicable when**: Two classes need to reference each other

**Fix steps**:
1. Remove the preload from one class
2. Pass the reference as a parameter to functions that need it
3. Or set the reference via a setter method after instantiation
4. This decouples the classes

**Claude prompt hint**:
"Instead of preloading, pass the dependency as a parameter. Remove the preload and accept the other class as a function argument or set it via a property."

### Solution 3: Create an Interface/Base Class

**Applicable when**: Scene inheritance cycle

**Fix steps**:
1. Create a new base scene that both scenes can inherit from
2. Move shared functionality to the base scene
3. Have both scenes inherit from the base instead of each other
4. Use composition over inheritance if appropriate

**Claude prompt hint**:
"Create a common base scene or script that both resources can inherit from, rather than having them inherit from each other. This breaks the inheritance cycle."

### Solution 4: Refactor to Event-Based Communication

**Applicable when**: Classes need to communicate but shouldn't depend on each other

**Fix steps**:
1. Use signals for communication instead of direct references
2. Create a singleton event bus if needed
3. Connect signals at runtime rather than using preload
4. This removes the compile-time dependency

**Claude prompt hint**:
"Refactor to use signals for communication between the classes. Instead of preloading and calling methods directly, emit signals and connect them at runtime."

## Prevention Tips

- Prefer composition over inheritance
- Use signals for loose coupling
- Be cautious with preload() - use load() when circular deps possible
- Design clear dependency hierarchies

## Related Errors

- gdscript/parse-error
- scene/invalid-reference

## Examples

### Example Error Output

```
ERROR: Circular reference detected while loading "res://scripts/player.gd".
  The following resources depend on each other:
    res://scripts/player.gd
    res://scripts/enemy.gd
    res://scripts/player.gd
```

### Example Fix

```gdscript
# Before (causes cycle)
# player.gd
const EnemyClass = preload("res://scripts/enemy.gd")

# enemy.gd
const PlayerClass = preload("res://scripts/player.gd")

# After (fixed - use load() in one script)
# player.gd
const EnemyClass = preload("res://scripts/enemy.gd")  # Keep this

# enemy.gd - break the cycle here
var PlayerClass  # No preload

func get_player_class():
    if PlayerClass == null:
        PlayerClass = load("res://scripts/player.gd")
    return PlayerClass
```

```gdscript
# Alternative: Use signals instead of direct references
# player.gd
signal player_hit(damage)

# enemy.gd
func _ready():
    var player = get_tree().get_first_node_in_group("player")
    if player:
        player.player_hit.connect(_on_player_hit)

func _on_player_hit(damage):
    # React to player being hit
    pass
```
