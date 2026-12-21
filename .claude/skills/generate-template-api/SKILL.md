---
name: generate-template-api
description: Generate template-api.json documenting singletons, autoloads, and global classes in the current project. Use after cloning a template or adding/renaming an autoload or global class, so implementers call real APIs instead of guessing.
---
<!-- GENERATED from .playdreams/engines/godot/skills/generate-template-api/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Generate Template API Documentation

Generate a `template-api.json` file documenting:
- Autoloads (singletons registered in project.godot)
- Global classes (scripts with class_name)
- Component classes
- Important warnings about API usage

## Process

### Step 1: Parse project.godot

Read the `[autoload]` section to find registered singletons:
```
[autoload]
GameConfig="*res://code/game_config.gd"
AudioManager="*res://code/audio_manager.gd"
```

### Step 2: Find Global Classes

Search for `class_name` declarations:
```bash
grep -r "class_name" . --include="*.gd"
```

### Step 3: Parse Each Script

For each autoload and global class extract:
- Methods: `func` and `static func` declarations with signatures
- Signals: `signal name(params)` declarations
- Exports: `@export var name: Type`

### Step 4: Generate template-api.json

```json
{
  "version": "1.0.0",
  "description": "API documentation for global utilities",
  "autoloads": {
    "SingletonName": {
      "path": "res://path/to/script.gd",
      "description": "What this singleton does",
      "usage": "SingletonName.method()",
      "methods": [
        {
          "name": "method_name",
          "signature": "method_name(param: Type) -> ReturnType",
          "description": "What this method does"
        }
      ],
      "signals": []
    }
  },
  "globalClasses": {},
  "componentClasses": {},
  "warnings": [
    "Do NOT create a new class_name X - it already exists as an autoload"
  ]
}
```

Save as `template-api.json` in the project root.
