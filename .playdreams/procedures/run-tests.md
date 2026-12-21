# Run Tests

## Execute Tests

```bash
godot --headless -s addons/gut/gut_cmdln.gd -gdir=res://tests/ -gexit
```

## Verify Setup First

If tests fail to run:
1. Check `addons/gut/` exists
2. Check `gut_config.json` exists
3. Check GUT enabled in `project.godot` under `[editor_plugins]`

## Report Results

Summarize: total tests, passed, failed. For failures show test name and assertion that failed.

## Writing Tests

```gdscript
extends GutTest

func before_each():
    pass  # Setup

func test_descriptive_name():
    # Arrange
    var input = value
    # Act
    var result = subject.method(input)
    # Assert
    assert_eq(result, expected, "Description")
```

## Common Assertions

- `assert_eq(a, b)` - Equality
- `assert_almost_eq(a, b, 0.01)` - Floats
- `assert_true(x)` / `assert_false(x)` - Booleans
- `assert_null(x)` / `assert_not_null(x)` - Null checks
- `assert_signal_emitted(obj, "sig")` - Signals
