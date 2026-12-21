# Save System Architecture

## Overview

Save systems persist player progress between sessions. Godot offers three primary approaches: JSON files, ConfigFile, and Resource serialization. Each has distinct strengths for different data shapes. This document analyzes implementations from MentalRecord (JSON with to_dict/from_dict), DragonDragonFireFire (ConfigFile with sections), and NomCatClone (Resource-based persistence).

## When to Use Each

| Approach | Best For | Avoid When |
|----------|---------|------------|
| JSON | Complex nested data, inventory systems, arrays of objects | Simple key-value settings |
| ConfigFile | Settings, preferences, boolean flags, flat key-value data | Deep nesting, arrays of objects |
| Resource | Godot-native data, custom classes, typed save data | Data shared outside Godot, human-editable saves |

---

## Architecture: JSON Save/Load (MentalRecord)

Data objects implement `to_dict()` and `from_dict()` methods for serialization. A centralized save manager handles file I/O.

### Pattern

```gdscript
# Data object
class_name InventoryItem

var item_id: String
var quantity: int
var metadata: Dictionary

func to_dict() -> Dictionary:
    return {
        "item_id": item_id,
        "quantity": quantity,
        "metadata": metadata
    }

static func from_dict(data: Dictionary) -> InventoryItem:
    var item = InventoryItem.new()
    item.item_id = data.get("item_id", "")
    item.quantity = data.get("quantity", 0)
    item.metadata = data.get("metadata", {})
    return item
```

### Save Manager

```gdscript
func save_game(path: String, data: Dictionary) -> void:
    var file = FileAccess.open(path, FileAccess.WRITE)
    if file == null:
        push_warning("Failed to open save file: " + path)
        return
    file.store_string(JSON.stringify(data, "\t"))
    file.close()

func load_game(path: String) -> Dictionary:
    if not FileAccess.file_exists(path):
        return {}
    var file = FileAccess.open(path, FileAccess.READ)
    var json = JSON.new()
    var error = json.parse(file.get_as_text())
    file.close()
    if error != OK:
        push_warning("Failed to parse save file")
        return {}
    return json.data
```

### Inventory Example

```gdscript
# inventory_manager.gd
func save_inventory() -> void:
    var data = {
        "items": [],
        "version": 1
    }
    for item in _items:
        data.items.append(item.to_dict())
    save_manager.save_game("user://inventory.json", data)

func load_inventory() -> void:
    var data = save_manager.load_game("user://inventory.json")
    _items.clear()
    for item_data in data.get("items", []):
        _items.append(InventoryItem.from_dict(item_data))
```

### Strengths and Weaknesses

- [V] Human-readable save files (debuggable)
- [V] Handles complex nested structures
- [V] Version field enables migration
- [V] Works across any platform
- [X] No type safety in loaded data
- [X] Must handle missing keys with `.get()` defaults
- [X] Manual serialization for each data class

---

## Architecture: ConfigFile (DragonDragonFireFire)

Godot's ConfigFile provides section-based key-value storage, similar to INI files. Best for flat settings data.

### Implementation

```gdscript
const _SETTINGS_PATH: String = "user://settings.cfg"

var cur_window_mode: WindowMode = WindowMode.WINDOWED
var cur_vsync_mode: VsyncMode = VsyncMode.ON
var render_mode: RenderMode = RenderMode.CRT_SHADER_TYPE1
var master_volume: float = 0.8
var music_volume: float = 0.8
var sound_volume: float = 0.8

func write_settings_file():
    var settings_file = ConfigFile.new()
    settings_file.load(_SETTINGS_PATH)  # Load existing to preserve unknown sections

    settings_file.set_value("window_config", "window_mode", cur_window_mode)
    settings_file.set_value("window_config", "vsync_mode", cur_vsync_mode)
    settings_file.set_value("window_config", "render_mode", render_mode)

    settings_file.set_value("audio_settings", "master_volume", master_volume)
    settings_file.set_value("audio_settings", "music_volume", music_volume)
    settings_file.set_value("audio_settings", "sound_volume", sound_volume)

    settings_file.save(_SETTINGS_PATH)

func read_settings_file():
    var settings_file = ConfigFile.new()
    var error = settings_file.load(_SETTINGS_PATH)
    if error != OK:
        # First run: create default file
        settings_file.save(_SETTINGS_PATH)
        return

    # Validate each key before applying
    if settings_file.has_section_key("window_config", "window_mode"):
        var mode: int = settings_file.get_value("window_config", "window_mode")
        if mode < WindowMode.size():
            cur_window_mode = mode
```

### Section Organization

```ini
[window_config]
window_mode=0
vsync_mode=1
render_mode=1

[audio_settings]
master_volume=0.8
music_volume=0.8
sound_volume=0.8
```

### Validation Pattern

Always check `has_section_key()` before reading, and validate enum ranges:

```gdscript
if settings_file.has_section_key("window_config", "window_mode"):
    var mode: int = settings_file.get_value("window_config", "window_mode")
    if mode < WindowMode.size():
        cur_window_mode = mode
else:
    push_warning("Config value missing: window_mode")
```

### Strengths and Weaknesses

- [V] Built into Godot (no JSON parsing needed)
- [V] Section-based organization
- [V] Handles types natively (int, float, String, bool)
- [V] Partial reads (can read one section without loading all)
- [X] Flat structure only (no nested objects or arrays)
- [X] No built-in versioning
- [X] Enum values stored as ints (fragile if enum order changes)

---

## Architecture: Resource Serialization (NomCatClone)

Custom Resource classes with `@export` fields can be saved/loaded using `ResourceSaver` and `ResourceLoader`. Best when data maps directly to Godot types.

### Pattern

```gdscript
class_name SkinData extends Resource

@export var skin_id: String
@export var skin_name: String
@export var texture: Texture2D
@export var unlocked: bool = false
@export var price: int = 0
```

### Save/Load

```gdscript
func save_data(data: Resource, path: String) -> void:
    ResourceSaver.save(data, path)

func load_data(path: String) -> Resource:
    if ResourceLoader.exists(path):
        return ResourceLoader.load(path)
    return null
```

### Strengths and Weaknesses

- [V] Type-safe (Godot validates types on load)
- [V] Minimal boilerplate (no to_dict/from_dict)
- [V] Can include Godot-specific types (Texture2D, PackedScene)
- [V] Editor-inspectable
- [X] Binary format is not human-readable
- [X] Versioning is difficult (class changes break old saves)
- [X] Security risk: `.tres` files can contain arbitrary code via scripts

---

## Hybrid Approach: WobbleWings

WobbleWings uses JSON for complex data (upgrade levels dictionary) and built-in GameManager save/load helpers:

```gdscript
func SaveUpgradeLevels() -> void:
    GM.saveLoad.SaveJSON(SaveKeys.UPGRADE_LEVELS, upgradeLevels)

func LoadUpgradeLevels() -> void:
    upgradeLevels = GM.saveLoad.LoadJSON(SaveKeys.UPGRADE_LEVELS, {})
```

This pattern wraps JSON behind a simple API with string-based keys.

---

## Configuration

### Save File Location

| Platform | User Data Path |
|----------|---------------|
| Windows | `%APPDATA%/Godot/app_userdata/<project>/` |
| Linux | `~/.local/share/godot/app_userdata/<project>/` |
| macOS | `~/Library/Application Support/Godot/app_userdata/<project>/` |
| Web | IndexedDB (via `user://`) |

### Versioning

Always include a version field in save data:

```gdscript
var save_data = {
    "version": 2,
    "player": { ... },
    "inventory": [ ... ]
}
```

On load, migrate old versions:

```gdscript
var data = load_game(path)
match data.get("version", 1):
    1: data = migrate_v1_to_v2(data)
    2: pass  # current version
```

---

## Integration Notes

- **Auto-save timing**: Save after every significant state change (purchase, level complete, settings change). Do not rely on exit callbacks.
- **Error handling**: Always check `FileAccess.open()` return value and `JSON.parse()` error code. Corrupted saves should fall back to defaults rather than crashing.
- **Web export**: On web, `user://` maps to browser IndexedDB. File operations are asynchronous but Godot handles this transparently.
- **ConfigFile for achievements + JSON for game state**: This hybrid approach (as seen in Mothinpurgatory + WobbleWings) leverages each format's strengths.

## Common Pitfalls

1. **Enum reordering breaks ConfigFile saves**: ConfigFile stores enums as integers. If you reorder enum values, old saves map to wrong values. Use explicit integer assignments: `enum Mode { WINDOWED = 0, FULLSCREEN = 1 }`.
2. **Missing key crashes**: Always use `dict.get(key, default)` instead of `dict[key]` when loading JSON. Old saves may lack new fields.
3. **Saving on every frame**: Debounce saves. Frequent disk writes are expensive, especially on web. Save on state change, not in `_process()`.
4. **Not creating default on first run**: Check for file existence and create a default save file if none exists. `ConfigFile.load()` fails silently on missing files.
5. **Resource save security**: Never use `ResourceLoader.load()` on untrusted files. `.tres` files can contain GDScript that executes on load. For user-generated content, use JSON.
