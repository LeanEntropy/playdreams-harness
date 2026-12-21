# Customization / Dress-Up Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__lifestyle__customization_metagame.md](casual__lifestyle__customization_metagame.md) for contest system, gacha system, wardrobe UI, and metagame systems.

## Overview

Technical specification for implementing avatar customization and dress-up games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
customization_game/
├── scripts/
│   ├── autoload/
│   │   ├── WardrobeManager.gd
│   │   ├── ContestManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── AvatarController.gd
│   │   ├── ItemDatabase.gd
│   │   └── ScoringSystem.gd
│   └── ui/
│       ├── WardrobeUI.gd
│       ├── ContestUI.gd
│       └── ItemSlot.gd
├── scenes/
│   ├── main/
│   │   ├── MainMenu.tscn
│   │   └── GameWorld.tscn
│   ├── avatar/
│   │   └── Avatar.tscn
│   └── ui/
│       ├── Wardrobe.tscn
│       └── Contest.tscn
├── resources/
│   ├── items/
│   │   ├── tops/
│   │   ├── bottoms/
│   │   └── accessories/
│   └── data/
│       └── items.json
└── assets/
    ├── sprites/
    │   ├── avatar/
    │   └── items/
    └── ui/
```

---

## Core Systems

### 1. Item Resource

```gdscript
extends Resource
class_name ClothingItem

@export var id: String
@export var display_name: String
@export var category: String  # "top", "bottom", "dress", etc.
@export var rarity: int = 0  # 0-4 (common to legendary)
@export var texture: Texture2D
@export var layer_order: int = 0

@export var style_tags: Array[String] = []
@export var color_tags: Array[String] = []
@export var season_tags: Array[String] = []

@export var stats: Dictionary = {
    "elegance": 0,
    "gorgeous": 0,
    "mature": 0,
    "cute": 0,
    "sexy": 0
}

@export var set_id: String = ""
@export var unlock_method: String = "shop"
@export var price: int = 0
@export var premium_price: int = 0

func get_total_stats() -> int:
    var total = 0
    for stat in stats.values():
        total += stat
    return total

func matches_theme(theme_tags: Array[String]) -> float:
    var matches = 0
    var all_tags = style_tags + color_tags + season_tags
    for tag in theme_tags:
        if tag in all_tags:
            matches += 1
    return float(matches) / max(theme_tags.size(), 1)
```

### 2. Wardrobe Manager

```gdscript
extends Node

signal item_equipped(item: ClothingItem, slot: String)
signal item_unequipped(slot: String)
signal wardrobe_updated
signal outfit_saved(outfit_id: String)

var owned_items: Dictionary = {}  # id -> ClothingItem
var equipped_items: Dictionary = {}  # slot -> ClothingItem
var saved_outfits: Array[Dictionary] = []

const SLOTS = ["hair", "face", "top", "bottom", "dress", "shoes",
               "accessory_head", "accessory_neck", "accessory_hand"]

func _ready() -> void:
    _load_wardrobe()

func add_item(item: ClothingItem) -> void:
    if not owned_items.has(item.id):
        owned_items[item.id] = item
        wardrobe_updated.emit()
        SaveManager.save_wardrobe(owned_items)

func equip_item(item: ClothingItem) -> void:
    var slot = _get_slot_for_category(item.category)

    # Handle dress vs top+bottom conflict
    if item.category == "dress":
        unequip_slot("top")
        unequip_slot("bottom")
    elif item.category in ["top", "bottom"]:
        unequip_slot("dress")

    equipped_items[slot] = item
    item_equipped.emit(item, slot)

func unequip_slot(slot: String) -> void:
    if equipped_items.has(slot):
        equipped_items.erase(slot)
        item_unequipped.emit(slot)

func get_items_by_category(category: String) -> Array[ClothingItem]:
    var result: Array[ClothingItem] = []
    for item in owned_items.values():
        if item.category == category:
            result.append(item)
    return result

func get_items_by_tags(tags: Array[String]) -> Array[ClothingItem]:
    var result: Array[ClothingItem] = []
    for item in owned_items.values():
        if item.matches_theme(tags) > 0:
            result.append(item)
    result.sort_custom(func(a, b): return a.matches_theme(tags) > b.matches_theme(tags))
    return result

func save_outfit(name: String) -> String:
    var outfit_id = str(Time.get_unix_time_from_system())
    var outfit = {
        "id": outfit_id,
        "name": name,
        "items": equipped_items.duplicate(),
        "timestamp": Time.get_unix_time_from_system()
    }
    saved_outfits.append(outfit)
    outfit_saved.emit(outfit_id)
    return outfit_id

func load_outfit(outfit_id: String) -> void:
    for outfit in saved_outfits:
        if outfit.id == outfit_id:
            _clear_equipped()
            for slot in outfit.items:
                equipped_items[slot] = outfit.items[slot]
                item_equipped.emit(outfit.items[slot], slot)
            break

func calculate_outfit_score(theme_tags: Array[String]) -> Dictionary:
    var base_score = 0
    var theme_bonus = 0.0
    var set_items: Dictionary = {}

    for slot in equipped_items:
        var item = equipped_items[slot]
        base_score += item.get_total_stats()
        theme_bonus += item.matches_theme(theme_tags)

        if item.set_id != "":
            if not set_items.has(item.set_id):
                set_items[item.set_id] = 0
            set_items[item.set_id] += 1

    var set_bonus = _calculate_set_bonus(set_items)

    return {
        "base_score": base_score,
        "theme_bonus": theme_bonus * 100,
        "set_bonus": set_bonus,
        "total": base_score + int(theme_bonus * 100) + set_bonus
    }

func _calculate_set_bonus(set_items: Dictionary) -> int:
    var bonus = 0
    for set_id in set_items:
        var count = set_items[set_id]
        if count >= 5:
            bonus += 300  # Full set
        elif count >= 3:
            bonus += 150  # Partial set
    return bonus

func _get_slot_for_category(category: String) -> String:
    match category:
        "hair": return "hair"
        "makeup", "face": return "face"
        "top", "shirt", "jacket": return "top"
        "bottom", "pants", "skirt": return "bottom"
        "dress": return "dress"
        "shoes": return "shoes"
        "hat", "headwear": return "accessory_head"
        "necklace", "scarf": return "accessory_neck"
        "bracelet", "gloves", "bag": return "accessory_hand"
        _: return "accessory_hand"

func _clear_equipped() -> void:
    for slot in equipped_items.keys():
        item_unequipped.emit(slot)
    equipped_items.clear()

func _load_wardrobe() -> void:
    owned_items = SaveManager.load_wardrobe()
```

### 3. Avatar Display System

```gdscript
extends Node2D
class_name AvatarDisplay

signal avatar_updated

@export var base_body: Sprite2D
@export var layer_container: Node2D

var item_sprites: Dictionary = {}  # slot -> Sprite2D
var current_pose: String = "idle"

const LAYER_ORDER = {
    "hair_back": -10,
    "body": 0,
    "bottom": 10,
    "top": 20,
    "dress": 15,
    "shoes": 5,
    "accessory_neck": 25,
    "accessory_hand": 30,
    "face": 35,
    "hair": 40,
    "accessory_head": 45
}

func _ready() -> void:
    WardrobeManager.item_equipped.connect(_on_item_equipped)
    WardrobeManager.item_unequipped.connect(_on_item_unequipped)
    _initialize_layers()

func _initialize_layers() -> void:
    for slot in LAYER_ORDER:
        var sprite = Sprite2D.new()
        sprite.name = slot
        sprite.z_index = LAYER_ORDER[slot]
        sprite.centered = true
        layer_container.add_child(sprite)
        item_sprites[slot] = sprite

func _on_item_equipped(item: ClothingItem, slot: String) -> void:
    if item_sprites.has(slot):
        item_sprites[slot].texture = item.texture
        _apply_item_offset(slot, item)
    avatar_updated.emit()

func _on_item_unequipped(slot: String) -> void:
    if item_sprites.has(slot):
        item_sprites[slot].texture = null
    avatar_updated.emit()

func _apply_item_offset(slot: String, item: ClothingItem) -> void:
    # Apply position offset based on item configuration
    var sprite = item_sprites[slot]
    if item.has_meta("offset"):
        sprite.position = item.get_meta("offset")
    else:
        sprite.position = Vector2.ZERO

func set_pose(pose_name: String) -> void:
    current_pose = pose_name
    # Update body and all items to match pose
    _update_pose_sprites()

func _update_pose_sprites() -> void:
    # Load pose-specific sprites for body and items
    var pose_suffix = "_" + current_pose if current_pose != "idle" else ""
    # Update each sprite with pose variant if available

func capture_screenshot() -> Image:
    await RenderingServer.frame_post_draw
    var viewport = get_viewport()
    return viewport.get_texture().get_image()

func apply_color_tint(slot: String, color: Color) -> void:
    if item_sprites.has(slot):
        item_sprites[slot].modulate = color
```

---

## Scene Structure

```
Main
├── GameWorld
│   └── AvatarDisplay
└── Managers (Autoload)
    ├── WardrobeManager
    └── SaveManager
```

---

## Data Formats

### Item Database JSON

```json
{
    "items": [
        {
            "id": "top_001",
            "name": "Basic Tee",
            "category": "top",
            "rarity": 0,
            "texture_path": "res://assets/items/tops/basic_tee.png",
            "style_tags": ["casual", "modern"],
            "color_tags": ["white"],
            "stats": {
                "cute": 50,
                "simple": 80
            },
            "set_id": "",
            "price": 100
        }
    ],
    "sets": [
        {
            "id": "royal_ball",
            "name": "Royal Ball",
            "items": ["dress_015", "acc_030", "shoes_022"],
            "bonus_3": 150,
            "bonus_full": 300
        }
    ]
}
```

---

## Testing Checklist

- [ ] Items display correctly on avatar
- [ ] Layer ordering is correct
- [ ] Category filtering works
- [ ] Sorting works correctly
- [ ] Set bonuses apply correctly
- [ ] Save/Load preserves wardrobe

---

*This document provides core gameplay implementation patterns for customization games in Godot 4.6 / 4.7.*
