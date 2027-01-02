# Sandbox Game Metagame Design (Godot 4.6 / 4.7)

> **Related:** See [casual__simulation__sandbox.md](casual__simulation__sandbox.md) for core gameplay systems, architecture, and scene tree.

## Overview

Metagame systems for sandbox games: inventory management, crafting, and survival mechanics.

---

## Inventory System

```gdscript
extends Node

signal inventory_changed(slot: int, item: ItemStack)
signal hotbar_changed(slot: int)

const INVENTORY_SIZE = 36
const HOTBAR_SIZE = 9

var inventory: Array[ItemStack] = []
var selected_slot: int = 0

func _ready() -> void:
    inventory.resize(INVENTORY_SIZE)
    for i in range(INVENTORY_SIZE):
        inventory[i] = ItemStack.new()

func add_item(item_id: String, count: int = 1) -> int:
    var remaining = count

    # First, try to stack with existing items
    for i in range(INVENTORY_SIZE):
        if inventory[i].item_id == item_id:
            var can_add = min(remaining, inventory[i].max_stack - inventory[i].count)
            inventory[i].count += can_add
            remaining -= can_add
            inventory_changed.emit(i, inventory[i])

            if remaining <= 0:
                return 0

    # Then, find empty slots
    for i in range(INVENTORY_SIZE):
        if inventory[i].is_empty():
            var item_data = ItemRegistry.get_item(item_id)
            var can_add = min(remaining, item_data.max_stack)
            inventory[i] = ItemStack.new(item_id, can_add)
            remaining -= can_add
            inventory_changed.emit(i, inventory[i])

            if remaining <= 0:
                return 0

    return remaining  # Items that couldn't fit

func remove_item(slot: int, count: int = 1) -> ItemStack:
    if slot < 0 or slot >= INVENTORY_SIZE:
        return ItemStack.new()

    var removed = inventory[slot].split(count)
    inventory_changed.emit(slot, inventory[slot])
    return removed

func get_selected_item() -> ItemStack:
    return inventory[selected_slot]

func set_selected_slot(slot: int) -> void:
    selected_slot = clampi(slot, 0, HOTBAR_SIZE - 1)
    hotbar_changed.emit(selected_slot)

func swap_slots(slot_a: int, slot_b: int) -> void:
    var temp = inventory[slot_a]
    inventory[slot_a] = inventory[slot_b]
    inventory[slot_b] = temp
    inventory_changed.emit(slot_a, inventory[slot_a])
    inventory_changed.emit(slot_b, inventory[slot_b])

func drop_all(position: Vector3) -> void:
    for i in range(INVENTORY_SIZE):
        if not inventory[i].is_empty():
            _spawn_item_drop(position, inventory[i])
            inventory[i] = ItemStack.new()
            inventory_changed.emit(i, inventory[i])

func _spawn_item_drop(position: Vector3, item: ItemStack) -> void:
    var drop = preload("res://scenes/entities/item_drop.tscn").instantiate()
    drop.global_position = position + Vector3(randf_range(-1, 1), 0.5, randf_range(-1, 1))
    drop.item_stack = item
    get_tree().current_scene.add_child(drop)
```

---

## Crafting System

```gdscript
extends Node

signal recipe_crafted(recipe: CraftingRecipe)

var recipes: Array[CraftingRecipe] = []

func _ready() -> void:
    _load_recipes()

func _load_recipes() -> void:
    var dir = DirAccess.open("res://resources/recipes/")
    if dir:
        dir.list_dir_begin()
        var file_name = dir.get_next()
        while file_name != "":
            if file_name.ends_with(".tres"):
                var recipe = load("res://resources/recipes/" + file_name)
                recipes.append(recipe)
            file_name = dir.get_next()

func get_craftable_recipes() -> Array[CraftingRecipe]:
    var craftable: Array[CraftingRecipe] = []
    for recipe in recipes:
        if can_craft(recipe):
            craftable.append(recipe)
    return craftable

func can_craft(recipe: CraftingRecipe) -> bool:
    for ingredient in recipe.ingredients:
        if not InventorySystem.has_item(ingredient.item_id, ingredient.count):
            return false
    return true

func craft(recipe: CraftingRecipe) -> bool:
    if not can_craft(recipe):
        return false

    # Remove ingredients
    for ingredient in recipe.ingredients:
        InventorySystem.remove_item_by_id(ingredient.item_id, ingredient.count)

    # Add result
    var remaining = InventorySystem.add_item(recipe.result_id, recipe.result_count)

    if remaining > 0:
        # Drop excess items
        pass

    recipe_crafted.emit(recipe)
    return true

func check_grid_recipe(grid: Array[ItemStack]) -> CraftingRecipe:
    for recipe in recipes:
        if recipe.is_shaped and _matches_shaped(recipe, grid):
            return recipe
        elif not recipe.is_shaped and _matches_shapeless(recipe, grid):
            return recipe
    return null

func _matches_shaped(recipe: CraftingRecipe, grid: Array[ItemStack]) -> bool:
    # Check if grid matches recipe pattern
    for offset_x in range(4 - recipe.width):
        for offset_y in range(4 - recipe.height):
            if _check_pattern_at(recipe, grid, offset_x, offset_y):
                return true
    return false

func _check_pattern_at(recipe: CraftingRecipe, grid: Array[ItemStack], ox: int, oy: int) -> bool:
    for y in range(recipe.height):
        for x in range(recipe.width):
            var grid_idx = (oy + y) * 3 + (ox + x)
            var recipe_idx = y * recipe.width + x
            var expected = recipe.pattern[recipe_idx]
            var actual = grid[grid_idx].item_id if grid_idx < grid.size() else ""

            if expected != actual:
                return false
    return true

func _matches_shapeless(recipe: CraftingRecipe, grid: Array[ItemStack]) -> bool:
    var required = recipe.ingredients.duplicate()

    for item in grid:
        if item.is_empty():
            continue

        var found = false
        for i in range(required.size()):
            if required[i].item_id == item.item_id:
                required.remove_at(i)
                found = true
                break

        if not found:
            return false

    return required.is_empty()
```

---

## Survival Manager

```gdscript
extends Node

signal health_changed(new_health: float, max_health: float)
signal hunger_changed(new_hunger: float, max_hunger: float)
signal player_died()

var player: Player

const HUNGER_DECAY_RATE = 0.1  # Per second when moving
const HEALTH_REGEN_THRESHOLD = 18.0  # Hunger level needed for healing
const HEALTH_REGEN_RATE = 0.5  # Per second
const STARVATION_DAMAGE = 0.5  # Per second at 0 hunger

func _ready() -> void:
    player = get_tree().get_first_node_in_group("player")

func _process(delta: float) -> void:
    if not player:
        return

    _update_hunger(delta)
    _update_health(delta)

func _update_hunger(delta: float) -> void:
    if player.velocity.length() > 0.1:
        player.hunger -= HUNGER_DECAY_RATE * delta

    player.hunger = clamp(player.hunger, 0, player.max_hunger)
    hunger_changed.emit(player.hunger, player.max_hunger)

func _update_health(delta: float) -> void:
    if player.hunger >= HEALTH_REGEN_THRESHOLD and player.health < player.max_health:
        player.health += HEALTH_REGEN_RATE * delta
        player.hunger -= HUNGER_DECAY_RATE * 2 * delta
    elif player.hunger <= 0:
        player.health -= STARVATION_DAMAGE * delta

    player.health = clamp(player.health, 0, player.max_health)
    health_changed.emit(player.health, player.max_health)

    if player.health <= 0:
        player_died.emit()

func eat_food(food_value: float, saturation: float = 0) -> void:
    player.hunger = min(player.hunger + food_value, player.max_hunger)
    hunger_changed.emit(player.hunger, player.max_hunger)

func heal(amount: float) -> void:
    player.health = min(player.health + amount, player.max_health)
    health_changed.emit(player.health, player.max_health)

func damage(amount: float, source: String = "") -> void:
    player.health -= amount
    health_changed.emit(player.health, player.max_health)

    if player.health <= 0:
        player_died.emit()
```

---

## Data Formats

### Recipe Definition

```json
{
    "id": "wooden_pickaxe",
    "type": "shaped",
    "pattern": [
        "PPP",
        " S ",
        " S "
    ],
    "key": {
        "P": "planks",
        "S": "stick"
    },
    "result": {
        "item": "wooden_pickaxe",
        "count": 1
    }
}
```

---

## Testing Checklist

- [ ] Inventory management works
- [ ] Crafting produces correct items
- [ ] Survival stats decay correctly
- [ ] Save/load preserves world state

---

*This metagame document covers inventory, crafting, and survival systems for sandbox games in Godot 4.6 / 4.7.*
