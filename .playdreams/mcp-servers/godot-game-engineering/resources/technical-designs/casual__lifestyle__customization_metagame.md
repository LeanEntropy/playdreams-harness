# Customization / Dress-Up Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__lifestyle__customization.md](casual__lifestyle__customization.md) for core gameplay systems (clothing items, wardrobe manager, avatar display, layered sprites).

## Overview

Metagame systems for customization/dress-up games: contest system, gacha/pull system, wardrobe UI, and contest data formats.

---

## Systems

### 1. Contest System

```gdscript
extends Node
class_name ContestManager

signal contest_started(contest: Dictionary)
signal contest_ended(results: Array)
signal voting_started(entries: Array)
signal vote_submitted(entry_id: String)

var active_contest: Dictionary = {}
var player_entry: Dictionary = {}
var voting_entries: Array = []

func start_contest(contest_data: Dictionary) -> void:
    active_contest = contest_data
    active_contest["start_time"] = Time.get_unix_time_from_system()
    active_contest["entries"] = []
    contest_started.emit(active_contest)

func submit_entry(outfit_score: Dictionary) -> void:
    player_entry = {
        "id": str(Time.get_unix_time_from_system()),
        "player_id": GameManager.player_id,
        "outfit": WardrobeManager.equipped_items.duplicate(),
        "score": outfit_score,
        "votes": 0,
        "submitted_at": Time.get_unix_time_from_system()
    }
    active_contest.entries.append(player_entry)

func get_voting_pair() -> Array:
    # Return two random entries for voting
    if voting_entries.size() < 2:
        return []

    var shuffled = voting_entries.duplicate()
    shuffled.shuffle()
    return [shuffled[0], shuffled[1]]

func submit_vote(entry_id: String) -> void:
    for entry in voting_entries:
        if entry.id == entry_id:
            entry.votes += 1
            break
    vote_submitted.emit(entry_id)

func calculate_final_results() -> Array:
    var results = []

    for entry in active_contest.entries:
        var final_score = _calculate_final_score(entry)
        results.append({
            "entry": entry,
            "final_score": final_score
        })

    results.sort_custom(func(a, b): return a.final_score > b.final_score)

    # Assign ranks
    for i in range(results.size()):
        results[i]["rank"] = i + 1
        results[i]["tier"] = _get_tier_for_rank(i + 1, results.size())

    contest_ended.emit(results)
    return results

func _calculate_final_score(entry: Dictionary) -> int:
    var score = entry.score
    var base = score.total
    var vote_bonus = entry.votes * 10
    var theme_match = _calculate_theme_match(entry.outfit)

    return base + vote_bonus + theme_match

func _calculate_theme_match(outfit: Dictionary) -> int:
    var theme_tags = active_contest.get("theme_tags", [])
    var match_score = 0

    for slot in outfit:
        var item = outfit[slot]
        match_score += int(item.matches_theme(theme_tags) * 50)

    return match_score

func _get_tier_for_rank(rank: int, total: int) -> String:
    var percentile = float(rank) / total
    if percentile <= 0.05:
        return "diamond"
    elif percentile <= 0.10:
        return "gold"
    elif percentile <= 0.30:
        return "silver"
    elif percentile <= 0.50:
        return "bronze"
    else:
        return "participation"

func get_tier_rewards(tier: String) -> Dictionary:
    match tier:
        "diamond":
            return {"currency": 500, "premium": 50, "items": ["epic_item"]}
        "gold":
            return {"currency": 300, "premium": 25, "items": ["rare_item"]}
        "silver":
            return {"currency": 150, "premium": 10, "items": []}
        "bronze":
            return {"currency": 75, "premium": 0, "items": []}
        _:
            return {"currency": 25, "premium": 0, "items": []}
```

### 2. Gacha System

```gdscript
extends Node
class_name GachaSystem

signal pull_result(items: Array[ClothingItem])
signal pity_updated(current: int, threshold: int)

var pity_counter: int = 0
var banner_data: Dictionary = {}

const RARITY_WEIGHTS = {
    0: 50,   # Common
    1: 30,   # Uncommon
    2: 15,   # Rare
    3: 4,    # Epic
    4: 1     # Legendary
}

const PITY_THRESHOLDS = {
    "rare": 10,
    "epic": 50,
    "legendary": 100
}

func single_pull(banner_id: String) -> ClothingItem:
    pity_counter += 1

    var item = _determine_item(banner_id)

    if item.rarity >= 2:  # Rare or better resets pity
        pity_counter = 0

    pity_updated.emit(pity_counter, PITY_THRESHOLDS.rare)
    pull_result.emit([item])

    return item

func multi_pull(banner_id: String, count: int = 10) -> Array[ClothingItem]:
    var items: Array[ClothingItem] = []
    var guaranteed_rare = false

    for i in range(count):
        pity_counter += 1
        var item: ClothingItem

        # Guarantee rare on last pull if none obtained
        if i == count - 1 and not guaranteed_rare:
            item = _get_guaranteed_rare(banner_id)
        else:
            item = _determine_item(banner_id)

        if item.rarity >= 2:
            guaranteed_rare = true
            if item.rarity >= 3:
                pity_counter = 0

        items.append(item)

    pity_updated.emit(pity_counter, PITY_THRESHOLDS.epic)
    pull_result.emit(items)

    return items

func _determine_item(banner_id: String) -> ClothingItem:
    # Check pity guarantees first
    if pity_counter >= PITY_THRESHOLDS.legendary:
        return _get_item_of_rarity(banner_id, 4)
    elif pity_counter >= PITY_THRESHOLDS.epic:
        return _get_item_of_rarity(banner_id, 3)

    # Normal weighted random
    var rarity = _roll_rarity()
    return _get_item_of_rarity(banner_id, rarity)

func _roll_rarity() -> int:
    var total_weight = 0
    for weight in RARITY_WEIGHTS.values():
        total_weight += weight

    var roll = randi() % total_weight
    var cumulative = 0

    for rarity in RARITY_WEIGHTS:
        cumulative += RARITY_WEIGHTS[rarity]
        if roll < cumulative:
            return rarity

    return 0

func _get_item_of_rarity(banner_id: String, rarity: int) -> ClothingItem:
    var pool = _get_banner_pool(banner_id, rarity)
    if pool.is_empty():
        pool = ItemDatabase.get_items_by_rarity(rarity)
    return pool[randi() % pool.size()]

func _get_guaranteed_rare(banner_id: String) -> ClothingItem:
    return _get_item_of_rarity(banner_id, 2)

func _get_banner_pool(banner_id: String, rarity: int) -> Array:
    if banner_data.has(banner_id):
        return banner_data[banner_id].get("pool_" + str(rarity), [])
    return []
```

### 3. Wardrobe UI

```gdscript
extends Control
class_name WardrobeUI

signal item_selected(item: ClothingItem)
signal category_changed(category: String)

@export var item_grid: GridContainer
@export var avatar_display: AvatarDisplay
@export var category_buttons: HBoxContainer
@export var item_slot_scene: PackedScene
@export var filter_menu: PopupMenu
@export var sort_option: OptionButton

var current_category: String = "all"
var current_filter: Dictionary = {}
var current_sort: String = "newest"

func _ready() -> void:
    _setup_category_buttons()
    _setup_sort_options()
    WardrobeManager.wardrobe_updated.connect(_refresh_grid)
    _refresh_grid()

func _setup_category_buttons() -> void:
    var categories = ["all", "top", "bottom", "dress", "shoes", "accessories", "hair"]
    for cat in categories:
        var button = Button.new()
        button.text = cat.capitalize()
        button.toggle_mode = true
        button.pressed.connect(_on_category_pressed.bind(cat))
        category_buttons.add_child(button)

func _setup_sort_options() -> void:
    sort_option.add_item("Newest", 0)
    sort_option.add_item("Rarity", 1)
    sort_option.add_item("Stats", 2)
    sort_option.add_item("Name", 3)
    sort_option.item_selected.connect(_on_sort_changed)

func _on_category_pressed(category: String) -> void:
    current_category = category
    category_changed.emit(category)
    _refresh_grid()

func _on_sort_changed(index: int) -> void:
    match index:
        0: current_sort = "newest"
        1: current_sort = "rarity"
        2: current_sort = "stats"
        3: current_sort = "name"
    _refresh_grid()

func _refresh_grid() -> void:
    _clear_grid()

    var items = _get_filtered_items()
    items = _sort_items(items)

    for item in items:
        var slot = item_slot_scene.instantiate()
        slot.setup(item)
        slot.pressed.connect(_on_item_slot_pressed.bind(item))
        item_grid.add_child(slot)

func _get_filtered_items() -> Array[ClothingItem]:
    var items: Array[ClothingItem]

    if current_category == "all":
        items = WardrobeManager.owned_items.values()
    else:
        items = WardrobeManager.get_items_by_category(current_category)

    # Apply additional filters
    if current_filter.has("rarity"):
        items = items.filter(func(i): return i.rarity == current_filter.rarity)

    if current_filter.has("tags"):
        items = items.filter(func(i): return i.matches_theme(current_filter.tags) > 0)

    return items

func _sort_items(items: Array[ClothingItem]) -> Array[ClothingItem]:
    match current_sort:
        "newest":
            # Assuming items have acquisition timestamp
            items.sort_custom(func(a, b): return a.id > b.id)
        "rarity":
            items.sort_custom(func(a, b): return a.rarity > b.rarity)
        "stats":
            items.sort_custom(func(a, b): return a.get_total_stats() > b.get_total_stats())
        "name":
            items.sort_custom(func(a, b): return a.display_name < b.display_name)
    return items

func _on_item_slot_pressed(item: ClothingItem) -> void:
    WardrobeManager.equip_item(item)
    item_selected.emit(item)
    _update_equipped_indicators()

func _update_equipped_indicators() -> void:
    for slot in item_grid.get_children():
        slot.set_equipped(WardrobeManager.equipped_items.values().has(slot.item))

func _clear_grid() -> void:
    for child in item_grid.get_children():
        child.queue_free()

func set_filter(filter: Dictionary) -> void:
    current_filter = filter
    _refresh_grid()

func clear_filter() -> void:
    current_filter = {}
    _refresh_grid()
```

---

## Scene Structure (Metagame UI)

```
CanvasLayer (UI)
├── MainMenu
│   ├── AvatarPreview
│   └── MenuButtons
├── WardrobeScreen
│   ├── CategoryTabs
│   ├── ItemGrid
│   └── AvatarDisplay
├── ContestScreen
│   ├── ThemeDisplay
│   ├── EntryPreview
│   └── SubmitButton
└── VotingScreen
    ├── Entry1Display
    ├── Entry2Display
    └── VoteButtons
```

---

## Data Formats

### Contest Data JSON

```json
{
    "contest_id": "weekly_001",
    "name": "Summer Wedding",
    "theme_tags": ["formal", "elegant", "white", "summer"],
    "description": "Style an outfit for a beautiful summer wedding!",
    "duration_hours": 48,
    "entry_cost": 0,
    "rewards": {
        "diamond": {"currency": 500, "items": ["dress_rare_001"]},
        "gold": {"currency": 300, "items": []},
        "silver": {"currency": 150, "items": []},
        "bronze": {"currency": 75, "items": []},
        "participation": {"currency": 25, "items": []}
    }
}
```

---

## Testing Checklist

- [ ] Contest scoring calculates properly
- [ ] Gacha rates match configuration
- [ ] Pity system works
- [ ] Voting system functions
- [ ] Category filtering works in wardrobe UI
- [ ] Sorting works correctly in wardrobe UI
- [ ] Tier rewards distribute correctly

---

*This document provides metagame implementation patterns for customization games in Godot 4.6 / 4.7.*
