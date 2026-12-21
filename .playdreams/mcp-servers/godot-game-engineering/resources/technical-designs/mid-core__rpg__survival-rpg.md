# Survival RPG Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__rpg__survival-rpg_metagame.md](mid-core__rpg__survival-rpg_metagame.md) for inventory, UI, equipment, and metagame systems.

## Overview

Technical specification for implementing survival RPGs in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
survival_rpg/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── TimeManager.gd
│   │   ├── WeatherManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── Player.gd
│   │   ├── SurvivalStats.gd
│   │   └── CharacterController.gd
│   ├── systems/
│   │   ├── ResourceGathering.gd
│   │   ├── CraftingSystem.gd
│   │   ├── InventorySystem.gd
│   │   ├── BaseBuilding.gd
│   │   ├── DayNightCycle.gd
│   │   ├── ThreatManager.gd
│   │   └── WeatherSystem.gd
│   ├── entities/
│   │   ├── ResourceNode.gd
│   │   ├── Enemy.gd
│   │   ├── Wildlife.gd
│   │   └── DroppedItem.gd
│   └── ui/
│       ├── SurvivalHUD.gd
│       ├── InventoryUI.gd
│       ├── CraftingUI.gd
│       └── BuildingUI.gd
├── scenes/
│   ├── world/
│   ├── entities/
│   ├── buildings/
│   └── ui/
└── resources/
    ├── items/
    ├── recipes/
    ├── buildings/
    └── enemies/
```

---

## Core Systems

### 1. Survival Stats

```gdscript
extends Resource
class_name SurvivalStats

signal health_changed(current: float, maximum: float)
signal hunger_changed(current: float, maximum: float)
signal thirst_changed(current: float, maximum: float)
signal stamina_changed(current: float, maximum: float)
signal temperature_changed(current: float, comfort_zone: Vector2)
signal stat_depleted(stat_name: String)
signal player_died()

# Health
@export var max_health: float = 100.0
var current_health: float = 100.0

# Hunger
@export var max_hunger: float = 100.0
@export var hunger_decay_rate: float = 0.05  # Per second
var current_hunger: float = 100.0

# Thirst
@export var max_thirst: float = 100.0
@export var thirst_decay_rate: float = 0.08  # Per second (faster than hunger)
var current_thirst: float = 100.0

# Stamina
@export var max_stamina: float = 100.0
@export var stamina_regen_rate: float = 15.0  # Per second when resting
var current_stamina: float = 100.0

# Temperature
@export var comfort_min: float = 10.0  # Celsius
@export var comfort_max: float = 25.0
var current_temperature: float = 20.0
var body_temperature: float = 37.0

# Status effects
var status_effects: Array[StatusEffect] = []
var is_sprinting: bool = false
var is_resting: bool = false

func _init() -> void:
    current_health = max_health
    current_hunger = max_hunger
    current_thirst = max_thirst
    current_stamina = max_stamina

func update(delta: float) -> void:
    _update_hunger(delta)
    _update_thirst(delta)
    _update_stamina(delta)
    _update_temperature(delta)
    _update_status_effects(delta)
    _apply_survival_effects(delta)

func _update_hunger(delta: float) -> void:
    var decay = hunger_decay_rate * delta
    if is_sprinting:
        decay *= 2.0

    current_hunger = max(0.0, current_hunger - decay)
    hunger_changed.emit(current_hunger, max_hunger)

    if current_hunger <= 0 and not _has_effect("starving"):
        stat_depleted.emit("hunger")

func _update_thirst(delta: float) -> void:
    var decay = thirst_decay_rate * delta

    # Temperature affects thirst
    if current_temperature > comfort_max:
        decay *= 1.0 + (current_temperature - comfort_max) * 0.1

    current_thirst = max(0.0, current_thirst - decay)
    thirst_changed.emit(current_thirst, max_thirst)

    if current_thirst <= 0 and not _has_effect("dehydrated"):
        stat_depleted.emit("thirst")

func _update_stamina(delta: float) -> void:
    if is_sprinting:
        current_stamina -= 20.0 * delta
    elif is_resting or not is_sprinting:
        var regen_mult = 1.0
        if current_hunger < 25.0:
            regen_mult *= 0.5
        if current_thirst < 25.0:
            regen_mult *= 0.5
        current_stamina += stamina_regen_rate * regen_mult * delta

    current_stamina = clamp(current_stamina, 0.0, max_stamina)
    stamina_changed.emit(current_stamina, max_stamina)

func _update_temperature(delta: float) -> void:
    # Body temperature moves toward environment temperature
    var temp_diff = current_temperature - body_temperature
    body_temperature += temp_diff * 0.01 * delta

    temperature_changed.emit(current_temperature, Vector2(comfort_min, comfort_max))

func _apply_survival_effects(delta: float) -> void:
    # Starvation damage
    if current_hunger <= 0:
        take_damage(0.5 * delta, "starvation")

    # Dehydration damage
    if current_thirst <= 0:
        take_damage(1.0 * delta, "dehydration")

    # Temperature damage
    if current_temperature < 0:
        take_damage(2.0 * delta, "freezing")
    elif current_temperature < comfort_min:
        take_damage(0.5 * delta, "cold")
    elif current_temperature > 35:
        take_damage(1.0 * delta, "heat")

    # Health regeneration when well-fed
    if current_hunger > 75 and current_thirst > 50 and current_health < max_health:
        heal(0.5 * delta)

func _update_status_effects(delta: float) -> void:
    var expired: Array[StatusEffect] = []

    for effect in status_effects:
        effect.update(delta, self)
        if effect.is_expired():
            expired.append(effect)

    for effect in expired:
        effect.remove(self)
        status_effects.erase(effect)

func take_damage(amount: float, source: String = "") -> float:
    current_health -= amount
    current_health = max(0.0, current_health)
    health_changed.emit(current_health, max_health)

    if current_health <= 0:
        player_died.emit()

    return amount

func heal(amount: float) -> void:
    current_health = min(current_health + amount, max_health)
    health_changed.emit(current_health, max_health)

func eat(hunger_value: float, effects: Array[StatusEffect] = []) -> void:
    current_hunger = min(current_hunger + hunger_value, max_hunger)
    hunger_changed.emit(current_hunger, max_hunger)

    for effect in effects:
        add_status_effect(effect)

func drink(thirst_value: float, effects: Array[StatusEffect] = []) -> void:
    current_thirst = min(current_thirst + thirst_value, max_thirst)
    thirst_changed.emit(current_thirst, max_thirst)

    for effect in effects:
        add_status_effect(effect)

func use_stamina(amount: float) -> bool:
    if current_stamina < amount:
        return false
    current_stamina -= amount
    stamina_changed.emit(current_stamina, max_stamina)
    return true

func add_status_effect(effect: StatusEffect) -> void:
    # Check for existing effect of same type
    for existing in status_effects:
        if existing.id == effect.id:
            existing.refresh(effect)
            return

    effect.apply(self)
    status_effects.append(effect)

func _has_effect(effect_id: String) -> bool:
    for effect in status_effects:
        if effect.id == effect_id:
            return true
    return false

func get_hunger_percentage() -> float:
    return current_hunger / max_hunger * 100.0

func get_thirst_percentage() -> float:
    return current_thirst / max_thirst * 100.0

func is_comfortable() -> bool:
    return current_temperature >= comfort_min and current_temperature <= comfort_max
```

### 2. Resource Gathering

```gdscript
extends Node
class_name ResourceGatheringSystem

signal resource_gathered(resource: ResourceData, amount: int, position: Vector3)
signal gathering_started(node: ResourceNode, duration: float)
signal gathering_progress(progress: float)
signal gathering_completed(node: ResourceNode)
signal gathering_cancelled()

var current_target: ResourceNode = null
var gathering_timer: float = 0.0
var is_gathering: bool = false

@onready var player: Player = get_tree().get_first_node_in_group("player")

func _process(delta: float) -> void:
    if is_gathering and current_target:
        gathering_timer += delta
        var progress = gathering_timer / current_target.gather_time
        gathering_progress.emit(progress)

        if gathering_timer >= current_target.gather_time:
            _complete_gathering()

func start_gathering(node: ResourceNode) -> bool:
    if is_gathering:
        return false

    if not _can_gather(node):
        return false

    current_target = node
    gathering_timer = 0.0
    is_gathering = true

    gathering_started.emit(node, node.gather_time)
    return true

func cancel_gathering() -> void:
    if is_gathering:
        is_gathering = false
        current_target = null
        gathering_timer = 0.0
        gathering_cancelled.emit()

func _complete_gathering() -> void:
    if not current_target:
        return

    var drops = current_target.get_drops(_get_tool_bonus())

    for drop in drops:
        resource_gathered.emit(drop.resource, drop.amount, current_target.global_position)
        InventorySystem.add_item(drop.resource, drop.amount)

    # Grant experience
    player.add_experience(current_target.xp_reward, "gathering")

    # Handle resource node depletion
    current_target.deplete()

    gathering_completed.emit(current_target)

    is_gathering = false
    current_target = null
    gathering_timer = 0.0

func _can_gather(node: ResourceNode) -> bool:
    # Check distance
    var distance = player.global_position.distance_to(node.global_position)
    if distance > player.interaction_range:
        return false

    # Check tool requirement
    if node.required_tool != "" and not _has_tool(node.required_tool, node.required_tool_level):
        return false

    # Check stamina
    if not player.stats.use_stamina(5.0):
        return false

    return true

func _has_tool(tool_type: String, min_level: int) -> bool:
    var equipped = InventorySystem.get_equipped_tool()
    if not equipped:
        return tool_type == "hand"
    return equipped.tool_type == tool_type and equipped.tool_level >= min_level

func _get_tool_bonus() -> float:
    var equipped = InventorySystem.get_equipped_tool()
    if not equipped:
        return 1.0
    return equipped.efficiency_bonus
```

### 3. Resource Node

```gdscript
extends Node3D
class_name ResourceNode

signal depleted()
signal respawned()

@export var resource_data: ResourceData
@export var gather_time: float = 2.0
@export var required_tool: String = ""  # "axe", "pickaxe", "shovel", ""
@export var required_tool_level: int = 0
@export var xp_reward: int = 10

@export var min_drops: int = 1
@export var max_drops: int = 3
@export var bonus_drop_chance: float = 0.1
@export var bonus_drop: ResourceData

@export var respawn_time: float = 300.0  # 5 minutes
@export var is_infinite: bool = false

var is_depleted: bool = false
var respawn_timer: float = 0.0

@onready var mesh: MeshInstance3D = $MeshInstance3D
@onready var collision: CollisionShape3D = $CollisionShape3D
@onready var interaction_area: Area3D = $InteractionArea

func _process(delta: float) -> void:
    if is_depleted and not is_infinite:
        respawn_timer += delta
        if respawn_timer >= respawn_time:
            respawn()

func get_drops(tool_bonus: float = 1.0) -> Array[Dictionary]:
    var drops: Array[Dictionary] = []

    var amount = randi_range(min_drops, max_drops)
    amount = int(amount * tool_bonus)
    amount = max(1, amount)

    drops.append({
        "resource": resource_data,
        "amount": amount
    })

    # Bonus drop chance
    if bonus_drop and randf() < bonus_drop_chance * tool_bonus:
        drops.append({
            "resource": bonus_drop,
            "amount": 1
        })

    return drops

func deplete() -> void:
    if is_infinite:
        return

    is_depleted = true
    respawn_timer = 0.0

    # Visual feedback
    if mesh:
        mesh.visible = false
    if collision:
        collision.disabled = true

    depleted.emit()

func respawn() -> void:
    is_depleted = false

    if mesh:
        mesh.visible = true
    if collision:
        collision.disabled = false

    respawned.emit()

func can_interact() -> bool:
    return not is_depleted
```

### 4. Crafting System

```gdscript
extends Node

signal recipe_unlocked(recipe: CraftingRecipe)
signal crafting_started(recipe: CraftingRecipe, duration: float)
signal crafting_progress(progress: float)
signal crafting_completed(recipe: CraftingRecipe, item: ItemData)
signal crafting_failed(reason: String)

var recipes: Dictionary = {}  # id -> CraftingRecipe
var unlocked_recipes: Array[String] = []
var crafting_queue: Array[CraftingRecipe] = []

var current_recipe: CraftingRecipe = null
var crafting_timer: float = 0.0
var is_crafting: bool = false

func _ready() -> void:
    _load_recipes()

func _process(delta: float) -> void:
    if is_crafting and current_recipe:
        crafting_timer += delta
        var progress = crafting_timer / current_recipe.craft_time
        crafting_progress.emit(progress)

        if crafting_timer >= current_recipe.craft_time:
            _complete_crafting()

func _load_recipes() -> void:
    var dir = DirAccess.open("res://resources/recipes/")
    if dir:
        dir.list_dir_begin()
        var file_name = dir.get_next()
        while file_name != "":
            if file_name.ends_with(".tres"):
                var recipe = load("res://resources/recipes/" + file_name) as CraftingRecipe
                if recipe:
                    recipes[recipe.id] = recipe
                    if recipe.starts_unlocked:
                        unlocked_recipes.append(recipe.id)
            file_name = dir.get_next()

func get_available_recipes(station: String = "hand") -> Array[CraftingRecipe]:
    var available: Array[CraftingRecipe] = []

    for recipe_id in unlocked_recipes:
        var recipe = recipes.get(recipe_id)
        if recipe and recipe.required_station == station:
            available.append(recipe)

    return available

func get_craftable_recipes(station: String = "hand") -> Array[CraftingRecipe]:
    var craftable: Array[CraftingRecipe] = []

    for recipe in get_available_recipes(station):
        if can_craft(recipe):
            craftable.append(recipe)

    return craftable

func can_craft(recipe: CraftingRecipe) -> bool:
    # Check if recipe is unlocked
    if recipe.id not in unlocked_recipes:
        return false

    # Check ingredients
    for ingredient in recipe.ingredients:
        if not InventorySystem.has_item(ingredient.item_id, ingredient.amount):
            return false

    # Check level requirement
    var player = get_tree().get_first_node_in_group("player")
    if player and player.level < recipe.required_level:
        return false

    return true

func start_crafting(recipe: CraftingRecipe) -> bool:
    if is_crafting:
        crafting_queue.append(recipe)
        return true

    if not can_craft(recipe):
        crafting_failed.emit("Missing ingredients or requirements")
        return false

    # Consume ingredients
    for ingredient in recipe.ingredients:
        InventorySystem.remove_item(ingredient.item_id, ingredient.amount)

    current_recipe = recipe
    crafting_timer = 0.0
    is_crafting = true

    crafting_started.emit(recipe, recipe.craft_time)
    return true

func cancel_crafting() -> void:
    if not is_crafting or not current_recipe:
        return

    # Refund ingredients
    for ingredient in current_recipe.ingredients:
        InventorySystem.add_item(ingredient.item_id, ingredient.amount)

    is_crafting = false
    current_recipe = null
    crafting_timer = 0.0

func _complete_crafting() -> void:
    if not current_recipe:
        return

    # Create item
    var item = current_recipe.result_item.duplicate()
    item.quality = _calculate_quality()

    var added = InventorySystem.add_item(item, current_recipe.result_amount)

    if added < current_recipe.result_amount:
        # Drop excess on ground
        var excess = current_recipe.result_amount - added
        _spawn_dropped_item(item, excess)

    # Grant experience
    var player = get_tree().get_first_node_in_group("player")
    if player:
        player.add_experience(current_recipe.xp_reward, "crafting")

    crafting_completed.emit(current_recipe, item)

    is_crafting = false
    current_recipe = null
    crafting_timer = 0.0

    # Process queue
    if not crafting_queue.is_empty():
        var next = crafting_queue.pop_front()
        start_crafting(next)

func _calculate_quality() -> float:
    var player = get_tree().get_first_node_in_group("player")
    if not player:
        return 1.0

    var skill_bonus = player.get_skill_level("crafting") * 0.02
    var random_factor = randf_range(-0.1, 0.2)

    return clamp(1.0 + skill_bonus + random_factor, 0.5, 2.0)

func _spawn_dropped_item(item: ItemData, amount: int) -> void:
    var player = get_tree().get_first_node_in_group("player")
    if not player:
        return

    var drop = preload("res://scenes/entities/dropped_item.tscn").instantiate()
    drop.global_position = player.global_position + Vector3(randf_range(-1, 1), 0.5, randf_range(-1, 1))
    drop.item_data = item
    drop.amount = amount
    get_tree().current_scene.add_child(drop)

func unlock_recipe(recipe_id: String) -> void:
    if recipe_id not in unlocked_recipes and recipe_id in recipes:
        unlocked_recipes.append(recipe_id)
        recipe_unlocked.emit(recipes[recipe_id])
```

### 5. Crafting Recipe Resource

```gdscript
extends Resource
class_name CraftingRecipe

@export var id: String
@export var display_name: String
@export var description: String
@export var icon: Texture2D

@export var ingredients: Array[RecipeIngredient] = []
@export var result_item: ItemData
@export var result_amount: int = 1

@export var craft_time: float = 1.0
@export var required_station: String = "hand"  # hand, workbench, forge, etc.
@export var required_level: int = 1
@export var xp_reward: int = 10

@export var starts_unlocked: bool = false
@export var category: String = "tools"

func get_missing_ingredients() -> Array[Dictionary]:
    var missing: Array[Dictionary] = []

    for ingredient in ingredients:
        var has_amount = InventorySystem.get_item_count(ingredient.item_id)
        if has_amount < ingredient.amount:
            missing.append({
                "item_id": ingredient.item_id,
                "needed": ingredient.amount,
                "has": has_amount
            })

    return missing
```

### 6. Base Building System

```gdscript
extends Node
class_name BaseBuildingSystem

signal build_mode_entered()
signal build_mode_exited()
signal structure_placed(structure: BuildingStructure)
signal structure_removed(structure: BuildingStructure)
signal placement_valid(is_valid: bool)

var is_build_mode: bool = false
var current_blueprint: BuildingBlueprint = null
var preview_instance: Node3D = null
var placed_structures: Array[BuildingStructure] = []

@export var grid_size: float = 1.0
@export var max_build_distance: float = 10.0
@export var snap_to_grid: bool = true

@onready var player: Player = get_tree().get_first_node_in_group("player")

func _process(delta: float) -> void:
    if is_build_mode and current_blueprint:
        _update_preview()

func _input(event: InputEvent) -> void:
    if not is_build_mode:
        return

    if event.is_action_pressed("build_place"):
        _try_place_structure()
    elif event.is_action_pressed("build_rotate"):
        _rotate_preview()
    elif event.is_action_pressed("build_cancel"):
        exit_build_mode()

func enter_build_mode(blueprint: BuildingBlueprint) -> void:
    if is_build_mode:
        exit_build_mode()

    current_blueprint = blueprint
    is_build_mode = true

    # Create preview
    preview_instance = blueprint.preview_scene.instantiate()
    preview_instance.set_meta("is_preview", true)
    get_tree().current_scene.add_child(preview_instance)

    build_mode_entered.emit()

func exit_build_mode() -> void:
    is_build_mode = false

    if preview_instance:
        preview_instance.queue_free()
        preview_instance = null

    current_blueprint = null
    build_mode_exited.emit()

func _update_preview() -> void:
    if not preview_instance:
        return

    var target_pos = _get_build_position()

    if snap_to_grid:
        target_pos = _snap_to_grid(target_pos)

    preview_instance.global_position = target_pos

    var is_valid = _is_placement_valid(target_pos)
    _update_preview_material(is_valid)
    placement_valid.emit(is_valid)

func _get_build_position() -> Vector3:
    var camera = get_viewport().get_camera_3d()
    var mouse_pos = get_viewport().get_mouse_position()

    var ray_origin = camera.project_ray_origin(mouse_pos)
    var ray_dir = camera.project_ray_normal(mouse_pos)
    var ray_end = ray_origin + ray_dir * 100.0

    var space_state = get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(ray_origin, ray_end)
    query.collision_mask = 1  # Terrain layer

    var result = space_state.intersect_ray(query)

    if result:
        return result.position

    # Fallback to distance-based position
    return player.global_position + player.transform.basis.z * -5.0

func _snap_to_grid(pos: Vector3) -> Vector3:
    return Vector3(
        round(pos.x / grid_size) * grid_size,
        pos.y,
        round(pos.z / grid_size) * grid_size
    )

func _is_placement_valid(pos: Vector3) -> bool:
    # Check distance from player
    if pos.distance_to(player.global_position) > max_build_distance:
        return false

    # Check resources
    if not _has_resources(current_blueprint):
        return false

    # Check collision
    if _has_collision_at(pos):
        return false

    # Check foundation requirement
    if current_blueprint.requires_foundation:
        if not _has_foundation_at(pos):
            return false

    # Check support/stability
    if not _check_structural_integrity(pos):
        return false

    return true

func _has_resources(blueprint: BuildingBlueprint) -> bool:
    for material in blueprint.required_materials:
        if not InventorySystem.has_item(material.item_id, material.amount):
            return false
    return true

func _has_collision_at(pos: Vector3) -> bool:
    var space_state = get_world_3d().direct_space_state
    var shape = current_blueprint.collision_shape

    var query = PhysicsShapeQueryParameters3D.new()
    query.shape = shape
    query.transform = Transform3D(Basis.IDENTITY, pos)
    query.collision_mask = 2 + 4  # Structures + Entities

    var results = space_state.intersect_shape(query)
    return not results.is_empty()

func _has_foundation_at(pos: Vector3) -> bool:
    for structure in placed_structures:
        if structure.is_foundation and structure.supports_position(pos):
            return true
    return false

func _check_structural_integrity(pos: Vector3) -> bool:
    if current_blueprint.is_foundation:
        return true  # Foundations are always stable

    # Check connection to existing structures
    for structure in placed_structures:
        if structure.can_connect_to(pos, current_blueprint):
            return true

    return placed_structures.is_empty()  # First structure allowed

func _try_place_structure() -> void:
    var pos = preview_instance.global_position

    if not _is_placement_valid(pos):
        return

    # Consume resources
    for material in current_blueprint.required_materials:
        InventorySystem.remove_item(material.item_id, material.amount)

    # Create structure
    var structure = current_blueprint.structure_scene.instantiate() as BuildingStructure
    structure.global_position = pos
    structure.global_rotation = preview_instance.global_rotation
    structure.blueprint = current_blueprint

    get_tree().current_scene.add_child(structure)
    placed_structures.append(structure)

    structure_placed.emit(structure)

    # Grant experience
    player.add_experience(current_blueprint.xp_reward, "building")

func _rotate_preview() -> void:
    if preview_instance:
        preview_instance.rotate_y(PI / 4)  # 45 degree rotation

func _update_preview_material(is_valid: bool) -> void:
    var material = preload("res://materials/build_valid.tres") if is_valid else preload("res://materials/build_invalid.tres")

    for child in preview_instance.get_children():
        if child is MeshInstance3D:
            child.material_override = material

func remove_structure(structure: BuildingStructure) -> void:
    if structure in placed_structures:
        # Check if other structures depend on this one
        var dependents = _get_dependent_structures(structure)

        for dependent in dependents:
            remove_structure(dependent)

        # Refund partial materials
        for material in structure.blueprint.required_materials:
            var refund = int(material.amount * 0.5)
            if refund > 0:
                InventorySystem.add_item(material.item_id, refund)

        placed_structures.erase(structure)
        structure_removed.emit(structure)
        structure.queue_free()

func _get_dependent_structures(structure: BuildingStructure) -> Array[BuildingStructure]:
    var dependents: Array[BuildingStructure] = []

    for other in placed_structures:
        if other == structure:
            continue
        if other.depends_on(structure):
            dependents.append(other)

    return dependents
```

### 7. Day/Night Cycle

```gdscript
extends Node
class_name DayNightCycle

signal time_changed(hour: int, minute: int)
signal day_changed(day: int)
signal phase_changed(phase: DayPhase)

enum DayPhase { DAWN, DAY, DUSK, NIGHT }

@export var day_duration_minutes: float = 20.0  # Real-time minutes per game day
@export var start_hour: int = 8
@export var start_day: int = 1

# Phase timing (hour of day)
@export var dawn_start: int = 5
@export var day_start: int = 7
@export var dusk_start: int = 18
@export var night_start: int = 20

var current_time: float = 0.0  # 0-24 hours
var current_day: int = 1
var current_phase: DayPhase = DayPhase.DAY

var time_scale: float = 1.0
var is_paused: bool = false

@onready var sun_light: DirectionalLight3D = $DirectionalLight3D
@onready var environment: WorldEnvironment = $WorldEnvironment

func _ready() -> void:
    current_time = start_hour
    current_day = start_day
    _update_phase()

func _process(delta: float) -> void:
    if is_paused:
        return

    var hours_per_second = 24.0 / (day_duration_minutes * 60.0)
    current_time += hours_per_second * delta * time_scale

    if current_time >= 24.0:
        current_time -= 24.0
        current_day += 1
        day_changed.emit(current_day)

    var hour = int(current_time)
    var minute = int((current_time - hour) * 60)
    time_changed.emit(hour, minute)

    _update_phase()
    _update_lighting()

func _update_phase() -> void:
    var hour = int(current_time)
    var new_phase: DayPhase

    if hour >= dawn_start and hour < day_start:
        new_phase = DayPhase.DAWN
    elif hour >= day_start and hour < dusk_start:
        new_phase = DayPhase.DAY
    elif hour >= dusk_start and hour < night_start:
        new_phase = DayPhase.DUSK
    else:
        new_phase = DayPhase.NIGHT

    if new_phase != current_phase:
        current_phase = new_phase
        phase_changed.emit(current_phase)

func _update_lighting() -> void:
    var hour = current_time

    # Sun rotation (rises in east, sets in west)
    var sun_progress = (hour - 6.0) / 12.0  # 0 at 6AM, 1 at 6PM
    sun_progress = clamp(sun_progress, 0.0, 1.0)

    var sun_angle = lerp(-90.0, 90.0, sun_progress)
    sun_light.rotation_degrees.x = sun_angle

    # Light intensity
    var intensity = 1.0
    match current_phase:
        DayPhase.DAWN:
            var dawn_progress = (hour - dawn_start) / (day_start - dawn_start)
            intensity = lerp(0.1, 1.0, dawn_progress)
        DayPhase.DAY:
            intensity = 1.0
        DayPhase.DUSK:
            var dusk_progress = (hour - dusk_start) / (night_start - dusk_start)
            intensity = lerp(1.0, 0.1, dusk_progress)
        DayPhase.NIGHT:
            intensity = 0.1

    sun_light.light_energy = intensity

    # Light color
    var light_color = Color.WHITE
    match current_phase:
        DayPhase.DAWN:
            light_color = Color(1.0, 0.8, 0.6)  # Warm orange
        DayPhase.DAY:
            light_color = Color(1.0, 1.0, 0.95)  # Slightly warm white
        DayPhase.DUSK:
            light_color = Color(1.0, 0.6, 0.4)  # Deep orange
        DayPhase.NIGHT:
            light_color = Color(0.4, 0.5, 0.8)  # Cool blue

    sun_light.light_color = light_color

    # Ambient light
    if environment and environment.environment:
        var ambient_energy = lerp(0.1, 0.3, intensity)
        environment.environment.ambient_light_energy = ambient_energy

func get_time_string() -> String:
    var hour = int(current_time)
    var minute = int((current_time - hour) * 60)
    var period = "AM" if hour < 12 else "PM"
    var display_hour = hour % 12
    if display_hour == 0:
        display_hour = 12
    return "%d:%02d %s" % [display_hour, minute, period]

func get_day_string() -> String:
    return "Day %d" % current_day

func is_night() -> bool:
    return current_phase == DayPhase.NIGHT

func is_daytime() -> bool:
    return current_phase == DayPhase.DAY

func set_time(hour: float) -> void:
    current_time = fmod(hour, 24.0)
    _update_phase()
    _update_lighting()

func skip_to_dawn() -> void:
    if current_time >= dawn_start:
        current_day += 1
        day_changed.emit(current_day)
    set_time(dawn_start)

func skip_to_night() -> void:
    set_time(night_start)
```

### 8. Threat Manager

```gdscript
extends Node
class_name ThreatManager

signal threat_spawned(enemy: Enemy)
signal raid_started(wave: int, enemy_count: int)
signal raid_wave_complete(wave: int)
signal raid_complete()
signal threat_level_changed(level: float)

@export var spawn_check_interval: float = 5.0
@export var base_spawn_rate: float = 0.1  # Per check
@export var night_spawn_multiplier: float = 3.0
@export var max_enemies_per_area: int = 10

var spawn_timer: float = 0.0
var active_enemies: Array[Enemy] = []
var threat_level: float = 0.0  # 0-1, affects difficulty

var is_raid_active: bool = false
var current_raid_wave: int = 0
var raid_enemies_remaining: int = 0

@onready var day_night: DayNightCycle = get_node("/root/DayNightCycle")
@onready var player: Player = get_tree().get_first_node_in_group("player")

func _ready() -> void:
    day_night.phase_changed.connect(_on_phase_changed)
    day_night.day_changed.connect(_on_day_changed)

func _process(delta: float) -> void:
    spawn_timer += delta

    if spawn_timer >= spawn_check_interval:
        spawn_timer = 0.0
        _check_spawns()

    _update_threat_level()

func _check_spawns() -> void:
    if active_enemies.size() >= max_enemies_per_area:
        return

    var spawn_rate = base_spawn_rate

    if day_night.is_night():
        spawn_rate *= night_spawn_multiplier

    spawn_rate *= (1.0 + threat_level)

    if randf() < spawn_rate:
        _spawn_random_enemy()

func _spawn_random_enemy() -> void:
    var spawn_pos = _get_spawn_position()
    if spawn_pos == Vector3.ZERO:
        return

    var enemy_type = _get_enemy_type_for_position(spawn_pos)
    if not enemy_type:
        return

    var enemy = enemy_type.instantiate() as Enemy
    enemy.global_position = spawn_pos
    enemy.died.connect(_on_enemy_died.bind(enemy))

    get_tree().current_scene.add_child(enemy)
    active_enemies.append(enemy)

    threat_spawned.emit(enemy)

func _get_spawn_position() -> Vector3:
    var spawn_distance = randf_range(30.0, 50.0)
    var angle = randf() * TAU

    var offset = Vector3(
        cos(angle) * spawn_distance,
        0,
        sin(angle) * spawn_distance
    )

    var spawn_pos = player.global_position + offset

    # Raycast down to find ground
    var space_state = get_world_3d().direct_space_state
    var query = PhysicsRayQueryParameters3D.create(
        spawn_pos + Vector3.UP * 10,
        spawn_pos + Vector3.DOWN * 10
    )
    query.collision_mask = 1

    var result = space_state.intersect_ray(query)
    if result:
        return result.position + Vector3.UP * 0.5

    return Vector3.ZERO

func _get_enemy_type_for_position(pos: Vector3) -> PackedScene:
    var biome = WorldManager.get_biome_at(pos)
    var is_night = day_night.is_night()

    var enemy_pool = EnemyDatabase.get_enemies_for_biome(biome, is_night)

    if enemy_pool.is_empty():
        return null

    # Weight by threat level
    var weighted_pool: Array[PackedScene] = []
    for entry in enemy_pool:
        if entry.min_threat_level <= threat_level:
            for i in range(entry.spawn_weight):
                weighted_pool.append(entry.scene)

    if weighted_pool.is_empty():
        return enemy_pool[0].scene

    return weighted_pool[randi() % weighted_pool.size()]

func _update_threat_level() -> void:
    var new_threat = 0.0

    # Base on day number
    new_threat += min(day_night.current_day * 0.02, 0.5)

    # Base on player level
    if player:
        new_threat += player.level * 0.01

    # Nearby enemies increase threat
    new_threat += active_enemies.size() * 0.02

    new_threat = clamp(new_threat, 0.0, 1.0)

    if abs(new_threat - threat_level) > 0.01:
        threat_level = new_threat
        threat_level_changed.emit(threat_level)

func start_raid(total_enemies: int, waves: int) -> void:
    if is_raid_active:
        return

    is_raid_active = true
    current_raid_wave = 0
    raid_enemies_remaining = total_enemies

    _spawn_raid_wave(total_enemies / waves)

func _spawn_raid_wave(count: int) -> void:
    current_raid_wave += 1
    raid_started.emit(current_raid_wave, count)

    for i in range(count):
        await get_tree().create_timer(randf_range(0.5, 2.0)).timeout

        var spawn_pos = _get_raid_spawn_position()
        var enemy = _get_raid_enemy_type().instantiate() as Enemy
        enemy.global_position = spawn_pos
        enemy.died.connect(_on_raid_enemy_died.bind(enemy))
        enemy.is_raid_enemy = true

        get_tree().current_scene.add_child(enemy)
        active_enemies.append(enemy)

func _get_raid_spawn_position() -> Vector3:
    # Spawn near player's base
    var base_pos = BaseBuildingSystem.get_base_center()
    if base_pos == Vector3.ZERO:
        base_pos = player.global_position

    var spawn_distance = randf_range(40.0, 60.0)
    var angle = randf() * TAU

    return base_pos + Vector3(cos(angle), 0, sin(angle)) * spawn_distance

func _get_raid_enemy_type() -> PackedScene:
    return preload("res://scenes/enemies/raid_enemy.tscn")

func _on_enemy_died(enemy: Enemy) -> void:
    active_enemies.erase(enemy)

func _on_raid_enemy_died(enemy: Enemy) -> void:
    active_enemies.erase(enemy)
    raid_enemies_remaining -= 1

    if raid_enemies_remaining <= 0:
        is_raid_active = false
        raid_complete.emit()
    elif active_enemies.filter(func(e): return e.is_raid_enemy).size() == 0:
        raid_wave_complete.emit(current_raid_wave)

        # Start next wave after delay
        await get_tree().create_timer(10.0).timeout
        if is_raid_active:
            _spawn_raid_wave(raid_enemies_remaining)

func _on_phase_changed(phase: DayNightCycle.DayPhase) -> void:
    if phase == DayNightCycle.DayPhase.NIGHT:
        # Increase spawns at night
        base_spawn_rate *= 1.5

func _on_day_changed(day: int) -> void:
    # Check for scheduled raids
    if day % 7 == 0:  # Raid every 7 days
        var enemy_count = 10 + day * 2
        var waves = 3
        start_raid(enemy_count, waves)
```

### 9. Weather System

```gdscript
extends Node
class_name WeatherSystem

signal weather_changed(weather: WeatherType)
signal temperature_changed(temperature: float)

enum WeatherType { CLEAR, CLOUDY, RAIN, STORM, SNOW, HEAT_WAVE, FOG }

@export var weather_check_interval: float = 60.0  # Seconds
@export var min_weather_duration: float = 120.0
@export var max_weather_duration: float = 600.0

var current_weather: WeatherType = WeatherType.CLEAR
var weather_timer: float = 0.0
var weather_duration: float = 0.0

var base_temperature: float = 20.0
var current_temperature: float = 20.0

@onready var day_night: DayNightCycle = get_node("/root/DayNightCycle")
@onready var rain_particles: GPUParticles3D = $RainParticles
@onready var snow_particles: GPUParticles3D = $SnowParticles
@onready var fog_volume: FogVolume = $FogVolume
@onready var audio_player: AudioStreamPlayer = $WeatherAudio

func _ready() -> void:
    day_night.time_changed.connect(_on_time_changed)
    _set_weather(WeatherType.CLEAR)

func _process(delta: float) -> void:
    weather_timer += delta

    if weather_timer >= weather_duration:
        _change_weather()

    _update_temperature(delta)
    _update_effects()

func _change_weather() -> void:
    weather_timer = 0.0
    weather_duration = randf_range(min_weather_duration, max_weather_duration)

    var new_weather = _get_random_weather()
    _set_weather(new_weather)

func _get_random_weather() -> WeatherType:
    var biome = WorldManager.get_current_biome()
    var weights = _get_weather_weights(biome)

    var total = 0.0
    for weight in weights.values():
        total += weight

    var roll = randf() * total
    var cumulative = 0.0

    for weather in weights:
        cumulative += weights[weather]
        if roll <= cumulative:
            return weather

    return WeatherType.CLEAR

func _get_weather_weights(biome: String) -> Dictionary:
    match biome:
        "forest":
            return {
                WeatherType.CLEAR: 40,
                WeatherType.CLOUDY: 25,
                WeatherType.RAIN: 25,
                WeatherType.STORM: 5,
                WeatherType.FOG: 5
            }
        "desert":
            return {
                WeatherType.CLEAR: 70,
                WeatherType.HEAT_WAVE: 20,
                WeatherType.CLOUDY: 10
            }
        "tundra":
            return {
                WeatherType.CLEAR: 30,
                WeatherType.CLOUDY: 20,
                WeatherType.SNOW: 40,
                WeatherType.STORM: 10
            }
        _:
            return {
                WeatherType.CLEAR: 50,
                WeatherType.CLOUDY: 30,
                WeatherType.RAIN: 15,
                WeatherType.FOG: 5
            }

func _set_weather(weather: WeatherType) -> void:
    current_weather = weather

    # Disable all effects first
    rain_particles.emitting = false
    snow_particles.emitting = false
    fog_volume.visible = false
    audio_player.stop()

    # Enable appropriate effects
    match weather:
        WeatherType.RAIN:
            rain_particles.emitting = true
            audio_player.stream = preload("res://audio/weather/rain.ogg")
            audio_player.play()
        WeatherType.STORM:
            rain_particles.emitting = true
            rain_particles.amount_ratio = 2.0
            audio_player.stream = preload("res://audio/weather/storm.ogg")
            audio_player.play()
        WeatherType.SNOW:
            snow_particles.emitting = true
            audio_player.stream = preload("res://audio/weather/wind.ogg")
            audio_player.play()
        WeatherType.FOG:
            fog_volume.visible = true

    weather_changed.emit(weather)

func _update_temperature(delta: float) -> void:
    var target_temp = base_temperature

    # Time of day effect
    var hour = day_night.current_time
    if hour >= 12 and hour <= 15:
        target_temp += 5.0  # Hottest at noon-3pm
    elif hour >= 0 and hour <= 6:
        target_temp -= 10.0  # Coldest at night

    # Weather effects
    match current_weather:
        WeatherType.RAIN:
            target_temp -= 5.0
        WeatherType.STORM:
            target_temp -= 8.0
        WeatherType.SNOW:
            target_temp -= 15.0
        WeatherType.HEAT_WAVE:
            target_temp += 15.0
        WeatherType.FOG:
            target_temp -= 3.0

    # Smooth transition
    current_temperature = lerp(current_temperature, target_temp, delta * 0.1)
    temperature_changed.emit(current_temperature)

func _update_effects() -> void:
    # Update particle positions to follow camera
    var camera = get_viewport().get_camera_3d()
    if camera:
        rain_particles.global_position = camera.global_position + Vector3(0, 20, 0)
        snow_particles.global_position = camera.global_position + Vector3(0, 20, 0)

func _on_time_changed(hour: int, minute: int) -> void:
    # Adjust base temperature based on time
    pass

func get_wetness() -> float:
    match current_weather:
        WeatherType.RAIN:
            return 0.5
        WeatherType.STORM:
            return 1.0
        _:
            return 0.0

func is_outdoor_dangerous() -> bool:
    return current_weather in [WeatherType.STORM, WeatherType.HEAT_WAVE]

func get_visibility_multiplier() -> float:
    match current_weather:
        WeatherType.FOG:
            return 0.3
        WeatherType.STORM:
            return 0.5
        WeatherType.SNOW:
            return 0.6
        WeatherType.RAIN:
            return 0.8
        _:
            return 1.0
```

---

## Scene Structure

```
SurvivalWorld
├── Environment
│   ├── Terrain (Node3D)
│   ├── DayNightCycle
│   │   ├── DirectionalLight3D (Sun)
│   │   └── WorldEnvironment
│   └── WeatherSystem
│       ├── RainParticles
│       ├── SnowParticles
│       ├── FogVolume
│       └── WeatherAudio
├── Entities
│   ├── Player
│   │   ├── Camera3D
│   │   ├── CollisionShape3D
│   │   ├── AnimatedSprite3D
│   │   ├── InteractionArea
│   │   └── WeaponPivot
│   ├── Enemies (Node3D)
│   ├── Wildlife (Node3D)
│   └── DroppedItems (Node3D)
├── Resources
│   ├── Trees (Node3D)
│   ├── Rocks (Node3D)
│   └── Forage (Node3D)
└── Structures
    └── PlayerBuildings (Node3D)
```

---

## Data Formats

### Item Definition

```json
{
    "id": "stone_axe",
    "display_name": "Stone Axe",
    "description": "A basic axe for chopping trees",
    "icon": "res://textures/items/stone_axe.png",
    "category": "tool",
    "tool_type": "axe",
    "tool_level": 1,
    "efficiency_bonus": 1.0,
    "durability": 50,
    "weight": 2.0,
    "is_stackable": false,
    "equipment_slot": "main_hand",
    "stat_bonuses": {
        "gathering_speed": 0.25
    }
}
```

### Recipe Definition

```json
{
    "id": "stone_axe",
    "display_name": "Stone Axe",
    "category": "tools",
    "ingredients": [
        {"item_id": "stone", "amount": 3},
        {"item_id": "stick", "amount": 2},
        {"item_id": "plant_fiber", "amount": 2}
    ],
    "result_item": "stone_axe",
    "result_amount": 1,
    "craft_time": 3.0,
    "required_station": "hand",
    "required_level": 1,
    "xp_reward": 15,
    "starts_unlocked": true
}
```

### Building Blueprint Definition

```json
{
    "id": "wooden_wall",
    "display_name": "Wooden Wall",
    "description": "A basic wooden wall segment",
    "category": "structures",
    "required_materials": [
        {"item_id": "wood_plank", "amount": 4}
    ],
    "preview_scene": "res://scenes/buildings/previews/wooden_wall_preview.tscn",
    "structure_scene": "res://scenes/buildings/wooden_wall.tscn",
    "health": 100,
    "is_foundation": false,
    "requires_foundation": true,
    "snap_points": ["top", "bottom", "left", "right"],
    "xp_reward": 20
}
```

### Enemy Definition

```json
{
    "id": "wolf",
    "display_name": "Wolf",
    "scene": "res://scenes/enemies/wolf.tscn",
    "biomes": ["forest", "tundra"],
    "spawn_weight": 10,
    "night_only": false,
    "min_threat_level": 0.1,
    "health": 50,
    "damage": 15,
    "xp_reward": 25,
    "loot_table": [
        {"item_id": "raw_meat", "amount": [1, 2], "chance": 1.0},
        {"item_id": "wolf_pelt", "amount": [1, 1], "chance": 0.5},
        {"item_id": "bone", "amount": [0, 2], "chance": 0.3}
    ]
}
```

---

## Testing Checklist

- [ ] Survival stats decay at correct rates
- [ ] Hunger/thirst effects apply correctly
- [ ] Temperature system responds to environment
- [ ] Resource nodes deplete and respawn
- [ ] Crafting consumes ingredients correctly
- [ ] Building placement validation works
- [ ] Day/night cycle transitions smoothly
- [ ] Enemy spawning scales with threat level
- [ ] Weather affects temperature and player
- [ ] Save/load preserves all state
- [ ] Performance maintains 60fps

---

*This document provides gameplay implementation patterns for survival RPGs in Godot 4.6 / 4.7.*
