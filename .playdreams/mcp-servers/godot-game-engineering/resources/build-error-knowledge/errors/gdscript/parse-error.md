# GDScript Parse Error

## Error Pattern

- **Regex**: `Parse Error: (.+) at line (\d+)`
- **Keywords**: parse, syntax, token, expected, parser, compile, unexpected
- **Godot Versions**: 4.x

## Description

GDScript parse errors occur when the Godot compiler encounters invalid syntax in a `.gd` file that prevents it from being parsed. These are compile-time errors that must be fixed before the project can run or export.

## Common Causes

1. Missing colon (`:`) after function, class, or control flow declarations
2. Incorrect or inconsistent indentation (mixing tabs and spaces)
3. Unclosed brackets, parentheses, or quotes
4. Using Python syntax instead of GDScript syntax
5. Missing or extra commas in arrays/dictionaries

## Solutions

### Solution 1: Check the Reported Line

**Applicable when**: Error message includes a specific line number

**Fix steps**:
1. Open the file mentioned in the error
2. Navigate to the specified line number
3. Look for missing colons after `func`, `if`, `for`, `while`, `class`, `elif`, `else`
4. Check for unclosed brackets `()`, `[]`, `{}`
5. Verify string quotes are properly closed

**Claude prompt hint**:
"Read the file {file} at line {line}. Look for syntax errors: missing colons after declarations, unclosed brackets or quotes, or incorrect indentation. Fix the parse error."

### Solution 2: Fix Indentation Issues

**Applicable when**: Error mentions "expected indented block" or multiple parse errors

**Fix steps**:
1. Open the file in an editor that shows whitespace
2. Ensure consistent use of tabs (Godot 4 default) throughout
3. Remove any mixed tabs/spaces
4. Verify each code block is properly indented under its parent

**Claude prompt hint**:
"Check {file} for indentation issues. Godot 4 uses tabs by default. Ensure all indentation is consistent and code blocks are properly nested."

### Solution 3: Check for Python Syntax

**Applicable when**: Developer is coming from Python background

**Fix steps**:
1. Replace `self` with appropriate variable names (not required in GDScript)
2. Replace `def` with `func`
3. Replace `True/False` with `true/false`
4. Replace `None` with `null`
5. Remove type hints syntax if using Python-style (use GDScript style instead)

**Claude prompt hint**:
"Review {file} for Python-style syntax that isn't valid in GDScript. Replace Python keywords with GDScript equivalents: def->func, True->true, False->false, None->null."

## Prevention Tips

- Use Godot's built-in script editor for automatic syntax highlighting
- Enable "Show Whitespace" in editor settings to catch indentation issues
- Use the editor's auto-complete to avoid typos in keywords
- Run the project locally before building to catch syntax errors early

## Related Errors

- gdscript/type-error
- gdscript/undefined-variable

## Examples

### Example Error Output

```
SCRIPT ERROR: Parse Error: Expected ":" after function declaration.
          at: GDScript::_parse (core/script_language.cpp:123)
   in script: res://scripts/player.gd:15
```

### Example Fix

```gdscript
# Before (causes error - missing colon)
func _ready()
    print("Hello")

# After (fixed)
func _ready():
    print("Hello")
```

```gdscript
# Before (causes error - Python syntax)
def move(self, direction):
    if direction == None:
        return False

# After (fixed - GDScript syntax)
func move(direction):
    if direction == null:
        return false
```
