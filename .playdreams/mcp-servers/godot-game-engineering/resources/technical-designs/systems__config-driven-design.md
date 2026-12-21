# Config-Driven Design - Technical Implementation Guide

This guide covers implementing a configuration-driven game system in Godot 4.6 / 4.7 where gameplay parameters can be modified without code changes.

---

## 1. Overview

Config-driven design separates **what the game does** (code) from **how it behaves** (parameters). Benefits:

- Designers can tune gameplay without programming
- Parameters can be changed at runtime
- Easy A/B testing of different configurations
- Cleaner code (no magic numbers scattered throughout)

---

## 2. Configuration File Format

Godot's `ConfigFile` class uses INI-style format:

### 2.1 game_config.cfg

```ini
[global]
controller_mode = "first_person"
debug_enabled = false

[first_person]
movement_speed = 5.0
mouse_sensitivity = 0.002
gravity = 9.8
fov = 75

[third_person]
movement_speed = 6.0
mouse_sensitivity = 0.002
camera_distance = 5.0
camera_height = 2.0

[tank]
forward_speed = 5.0
reverse_speed = 2.0
hull_turn_speed = 2.0
turret_turn_speed = 0.003
barrel_pitch_min = -10.0
barrel_pitch_max = 70.0
fire_cooldown_ms = 500

[shooting]
fire_rate_fps = 0.15
fire_rate_tank = 0.5
projectile_speed_fps = 50.0
projectile_speed_tank = 40.0
projectile_gravity_scale = 0.15
max_ammo = -1
ammo_per_clip = 30
reload_time = 2.0

[weapons]
show_weapon_first_person = true
show_weapon_third_person = true
show_weapon_tank = false
weapon_model_first_person = "res://assets/weapons/pistol.tscn"
weapon_model_third_person = "res://assets/weapons/rifle.tscn"
default_muzzle_offset_x = 0.0
default_muzzle_offset_y = 0.0
default_muzzle_offset_z = -1.0

[ui]
show_crosshair = true
show_ammo_ui = false
crosshair_color = "#FFFFFF"
```

---

## 3. GameConfig Autoload Singleton

### 3.1 Basic Implementation

```gdscript
# game_config.gd - Register as Autoload named "GameConfig"
extends Node

signal config_loaded
var is_loaded: bool = false
var config: ConfigFile = ConfigFile.new()

func _ready() -> void:
    var err = config.load("res://game_config.cfg")
    if err != OK:
        push_error("Failed to load game_config.cfg: " + str(err))
        return

    is_loaded = true
    config_loaded.emit()
    print("[GameConfig] Configuration loaded successfully")

## Get any value from config with section, key, and default fallback
func get_value(section: String, key: String, default = null):
    return config.get_value(section, key, default)

## Check if a section exists
func has_section(section: String) -> bool:
    return config.has_section(section)

## Get all keys in a section
func get_section_keys(section: String) -> PackedStringArray:
    if config.has_section(section):
        return config.get_section_keys(section)
    return PackedStringArray()
```

### 3.2 Register as Autoload

In `project.godot`:
```ini
[autoload]
GameConfig="*res://code/game_config.gd"
```

Or via Editor: Project > Project Settings > Autoload > Add

---

## 4. Using GameConfig in Controllers

### 4.1 Wait for Config to Load

```gdscript
extends CharacterBody3D

func _ready() -> void:
    # Config might not be loaded yet on first frame
    if GameConfig.is_loaded:
        initialize()
    else:
        GameConfig.config_loaded.connect(initialize)

func initialize() -> void:
    var mode = GameConfig.get_value("global", "controller_mode", "first_person")
    print("Controller mode: " + mode)
```

### 4.2 Loading Mode-Specific Parameters

```gdscript
# In a controller script
var mouse_sensitivity: float
var movement_speed: float
var gravity: float

func initialize(player_node: CharacterBody3D) -> void:
    player = player_node

    # Load parameters for this specific mode
    mouse_sensitivity = GameConfig.get_value("first_person", "mouse_sensitivity", 0.002)
    movement_speed = GameConfig.get_value("first_person", "movement_speed", 5.0)
    gravity = GameConfig.get_value("first_person", "gravity", 9.8)

    # Use the loaded values
    print("Speed: %s, Sensitivity: %s" % [movement_speed, mouse_sensitivity])
```

### 4.3 Mode-Aware Parameter Loading

```gdscript
# Generic pattern for any mode
var current_mode: String

func _load_config() -> void:
    current_mode = GameConfig.get_value("global", "controller_mode", "first_person")

    # Load mode-specific value with fallback
    var mode_speed = GameConfig.get_value(current_mode, "movement_speed", 5.0)

    # Load cross-mode value
    var global_gravity = GameConfig.get_value("global", "gravity", 9.8)
    # Or per-mode gravity
    var mode_gravity = GameConfig.get_value(current_mode, "gravity", global_gravity)
```

---

## 5. Dynamic Key Construction

For systems that vary by mode, construct keys dynamically:

### 5.1 Weapon System Example

```gdscript
# weapon_component.gd
var controller_mode: String
var show_weapon: bool
var weapon_model_path: String

func _load_config() -> void:
    controller_mode = GameConfig.get_value("global", "controller_mode", "first_person")

    # Construct mode-specific keys
    var show_key = "show_weapon_" + controller_mode
    var model_key = "weapon_model_" + controller_mode

    # Load values
    show_weapon = GameConfig.get_value("weapons", show_key, true)
    weapon_model_path = GameConfig.get_value("weapons", model_key, "")

    print("Mode: %s, Show weapon: %s, Model: %s" % [controller_mode, show_weapon, weapon_model_path])
```

### 5.2 Shooting System Example

```gdscript
# shooting_component.gd
var fire_rate: float
var projectile_speed: float

func _load_config() -> void:
    var mode = GameConfig.get_value("global", "controller_mode", "first_person")

    # Different fire rates for different modes
    if mode == "tank":
        fire_rate = GameConfig.get_value("shooting", "fire_rate_tank", 0.5)
        projectile_speed = GameConfig.get_value("shooting", "projectile_speed_tank", 40.0)
    else:
        fire_rate = GameConfig.get_value("shooting", "fire_rate_fps", 0.15)
        projectile_speed = GameConfig.get_value("shooting", "projectile_speed_fps", 50.0)
```

---

## 6. Type Conversion

ConfigFile returns variants. Cast to expected types:

```gdscript
# Explicit type casting
var speed: float = float(GameConfig.get_value("player", "speed", 5.0))
var health: int = int(GameConfig.get_value("player", "max_health", 100))
var name: String = str(GameConfig.get_value("player", "default_name", "Player"))
var enabled: bool = bool(GameConfig.get_value("debug", "enabled", false))

# Vector from components
var offset := Vector3(
    GameConfig.get_value("weapons", "offset_x", 0.0),
    GameConfig.get_value("weapons", "offset_y", 0.0),
    GameConfig.get_value("weapons", "offset_z", -1.0)
)

# Color from hex string
var color_hex: String = GameConfig.get_value("ui", "crosshair_color", "#FFFFFF")
var color := Color.html(color_hex)
```

---

## 7. Debug Utilities

### 7.1 Print All Config Values

```gdscript
func _debug_print_config() -> void:
    print("=== GameConfig Debug ===")

    var sections = ["global", "first_person", "tank", "shooting", "weapons"]

    for section in sections:
        if GameConfig.has_section(section):
            print("[%s]" % section)
            for key in GameConfig.get_section_keys(section):
                var value = GameConfig.get_value(section, key, "NOT_FOUND")
                print("  %s = %s" % [key, value])

    print("========================")
```

### 7.2 Validate Required Keys

```gdscript
func _validate_config() -> bool:
    var required_keys = {
        "global": ["controller_mode"],
        "first_person": ["movement_speed", "mouse_sensitivity"],
        "shooting": ["fire_rate_fps", "projectile_speed_fps"]
    }

    var valid = true

    for section in required_keys:
        for key in required_keys[section]:
            if GameConfig.get_value(section, key, null) == null:
                push_error("Missing required config: [%s] %s" % [section, key])
                valid = false

    return valid
```

---

## 8. Runtime Config Changes (Optional)

### 8.1 Saving Modified Config

```gdscript
# Extended GameConfig with save support
extends Node

signal config_changed(section: String, key: String, value)

func set_value(section: String, key: String, value) -> void:
    config.set_value(section, key, value)
    config_changed.emit(section, key, value)

func save_config() -> void:
    var err = config.save("user://game_config.cfg")
    if err != OK:
        push_error("Failed to save config: " + str(err))
    else:
        print("[GameConfig] Configuration saved")

func reload_config() -> void:
    # Try user config first (modified), fall back to default
    var err = config.load("user://game_config.cfg")
    if err != OK:
        err = config.load("res://game_config.cfg")

    if err == OK:
        config_loaded.emit()
```

### 8.2 Responding to Config Changes

```gdscript
# In a controller or component
func _ready() -> void:
    GameConfig.config_changed.connect(_on_config_changed)

func _on_config_changed(section: String, key: String, value) -> void:
    if section == "first_person" and key == "movement_speed":
        movement_speed = float(value)
        print("Movement speed updated to: " + str(movement_speed))
```

---

## 9. Best Practices

### 9.1 Section Organization

| Section | Purpose |
|---------|---------|
| `[global]` | Game-wide settings (mode, debug flags) |
| `[mode_name]` | Mode-specific parameters |
| `[shooting]` | Combat system parameters |
| `[weapons]` | Weapon models and visibility |
| `[ui]` | User interface settings |
| `[audio]` | Sound/music volumes |
| `[controls]` | Input sensitivity, bindings |

### 9.2 Default Value Strategy

Always provide sensible defaults:
```gdscript
# Bad - crash if key missing
var speed = GameConfig.get_value("player", "speed")

# Good - fallback to safe default
var speed = GameConfig.get_value("player", "speed", 5.0)
```

### 9.3 Document Your Config

Add comments to config file:
```ini
# Movement speed in units per second
# Recommended: 4.0 (slow) to 10.0 (fast)
movement_speed = 5.0

# Mouse sensitivity (radians per pixel)
# Lower = smoother, Higher = snappier
# Recommended: 0.001 to 0.004
mouse_sensitivity = 0.002
```

---

## 10. File Structure

```
project/
├── game_config.cfg              # Default configuration (res://)
├── code/
│   ├── game_config.gd           # Autoload singleton
│   ├── player_controller.gd     # Uses GameConfig
│   └── components/
│       ├── weapon_component.gd  # Uses mode-specific keys
│       └── shooting_component.gd
└── project.godot                # Registers GameConfig autoload
```

---

## 11. Complete Example

### game_config.gd (Full)

```gdscript
extends Node

signal config_loaded
signal config_changed(section: String, key: String, value)

var is_loaded: bool = false
var config: ConfigFile = ConfigFile.new()

func _ready() -> void:
    # Try user config first (for saved changes)
    var err = config.load("user://game_config.cfg")
    if err != OK:
        # Fall back to default config
        err = config.load("res://game_config.cfg")

    if err != OK:
        push_error("[GameConfig] Failed to load configuration")
        return

    is_loaded = true
    config_loaded.emit()

    if OS.is_debug_build():
        _debug_print_loaded_sections()

func get_value(section: String, key: String, default = null):
    return config.get_value(section, key, default)

func set_value(section: String, key: String, value) -> void:
    config.set_value(section, key, value)
    config_changed.emit(section, key, value)

func has_section(section: String) -> bool:
    return config.has_section(section)

func get_section_keys(section: String) -> PackedStringArray:
    if config.has_section(section):
        return config.get_section_keys(section)
    return PackedStringArray()

func save() -> void:
    var err = config.save("user://game_config.cfg")
    if err == OK:
        print("[GameConfig] Saved to user://game_config.cfg")
    else:
        push_error("[GameConfig] Save failed: " + str(err))

func _debug_print_loaded_sections() -> void:
    var sections: Array[String] = []
    for s in ["global", "first_person", "third_person", "tank", "shooting", "weapons", "ui"]:
        if has_section(s):
            sections.append(s)
    print("[GameConfig] Loaded sections: " + str(sections))
```
