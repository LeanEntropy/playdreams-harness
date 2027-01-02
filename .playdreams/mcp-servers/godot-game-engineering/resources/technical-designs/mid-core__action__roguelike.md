# Roguelike / Roguelite Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__action__roguelike_metagame.md](mid-core__action__roguelike_metagame.md) for UI, progression, economy, and save/load systems.

## Overview

This document provides a complete technical specification for implementing a 2D action roguelite game in Godot 4.6 / 4.7. It covers:

- Top-down or side-scrolling player controller with dodge mechanic
- Procedural floor generation using room templates and graph-based layout
- Item and upgrade system with passive effects and synergies
- Run state management with permadeath
- Wave-based enemy spawning per room
- Boss encounter framework
- Seed-based deterministic random generation

---

## Architecture

### Design Principles

1. **Run Isolation**: All in-run state is completely separate from persistent state
2. **Procedural but Deterministic**: Seeded random for reproducible runs
3. **Data-Driven Items**: All items defined as resources, no hardcoded behaviour
4. **Signal-Based Events**: Loose coupling between items, player, and enemies
5. **Component Pattern**: Player effects composed from modular components

### Recommended Directory Structure

```
roguelite_project/
+-- config/
|   +-- game_config.tres           # Global game settings
|   +-- player_config.tres         # Player base parameters
|   +-- difficulty_config.tres     # Difficulty scaling per zone
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd         # Core game state singleton
|   |   +-- RunManager.gd          # Current run state
|   |   +-- MetaManager.gd         # Persistent meta-progression
|   |   +-- ItemDatabase.gd        # Item registry and lookup
|   |   +-- AudioManager.gd        # Sound management
|   +-- player/
|   |   +-- Player.gd              # Main player controller
|   |   +-- PlayerStats.gd         # Stat tracking with modifiers
|   |   +-- PlayerInventory.gd     # Item collection and effects
|   |   +-- Weapon.gd              # Weapon base class
|   |   +-- weapons/
|   |       +-- MeleeWeapon.gd
|   |       +-- RangedWeapon.gd
|   +-- enemies/
|   |   +-- BaseEnemy.gd           # Base enemy class
|   |   +-- MeleeEnemy.gd
|   |   +-- RangedEnemy.gd
|   |   +-- EliteEnemy.gd
|   |   +-- BossBase.gd            # Base boss class
|   +-- generation/
|   |   +-- FloorGenerator.gd      # Floor layout generation
|   |   +-- RoomPlacer.gd          # Room template selection
|   |   +-- EnemySpawner.gd        # Enemy wave management
|   |   +-- LootGenerator.gd       # Item drop selection
|   +-- items/
|   |   +-- ItemBase.gd            # Base item resource
|   |   +-- ItemEffect.gd          # Effect component base
|   |   +-- effects/
|   |       +-- StatModifier.gd    # Flat/percent stat changes
|   |       +-- OnHitEffect.gd     # Trigger on dealing damage
|   |       +-- OnKillEffect.gd    # Trigger on enemy kill
|   |       +-- OnDamageEffect.gd  # Trigger on taking damage
|   |       +-- AuraEffect.gd      # Constant area effect
|   +-- rooms/
|   |   +-- RoomController.gd      # Room state management
|   |   +-- RoomDoor.gd            # Door between rooms
|   |   +-- RewardPedestal.gd      # Item choice pedestal
|   |   +-- ShopKeeper.gd          # Shop NPC
|   +-- ui/
|   |   +-- HUD.gd                 # In-run HUD
|   |   +-- Minimap.gd             # Floor minimap
|   |   +-- ItemChoiceUI.gd        # Pick-one-of-three popup
|   |   +-- DeathScreen.gd         # Run end summary
|   |   +-- HubUI.gd               # Between-run hub interface
|   |   +-- MetaUpgradeUI.gd       # Persistent upgrade shop
|   +-- resources/
|       +-- PlayerConfig.gd        # Player config resource
|       +-- DifficultyConfig.gd    # Difficulty scaling resource
|       +-- ItemData.gd            # Item definition resource
|       +-- WeaponData.gd          # Weapon definition resource
|       +-- EnemyData.gd           # Enemy definition resource
+-- scenes/
|   +-- Main.tscn                  # Root scene
|   +-- Hub.tscn                   # Between-run hub
|   +-- Player.tscn                # Player scene
|   +-- rooms/
|   |   +-- templates/
|   |   |   +-- zone_01/
|   |   |   |   +-- combat_small_01.tscn
|   |   |   |   +-- combat_small_02.tscn
|   |   |   |   +-- combat_medium_01.tscn
|   |   |   |   +-- shop_01.tscn
|   |   |   |   +-- treasure_01.tscn
|   |   |   |   +-- boss_arena_01.tscn
|   |   |   +-- zone_02/
|   |   +-- doors/
|   |       +-- RoomDoor.tscn
|   +-- enemies/
|   |   +-- MeleeEnemy.tscn
|   |   +-- RangedEnemy.tscn
|   |   +-- bosses/
|   |       +-- Zone1Boss.tscn
|   +-- ui/
|       +-- HUD.tscn
|       +-- ItemChoiceUI.tscn
|       +-- DeathScreen.tscn
+-- data/
|   +-- items/
|   |   +-- passive_common.tres
|   |   +-- passive_rare.tres
|   |   +-- active_items.tres
|   +-- weapons/
|   |   +-- starter_sword.tres
|   |   +-- flame_blade.tres
|   +-- enemies/
|       +-- zone_01_enemies.tres
+-- assets/
    +-- sprites/
    +-- audio/
    +-- shaders/
```

### Autoload Order (project.godot)

```gdscript
GameManager = "res://scripts/autoload/GameManager.gd"        # First
RunManager = "res://scripts/autoload/RunManager.gd"
MetaManager = "res://scripts/autoload/MetaManager.gd"
ItemDatabase = "res://scripts/autoload/ItemDatabase.gd"
AudioManager = "res://scripts/autoload/AudioManager.gd"
```

---

## Data Structures

### Enums (scripts/Enums.gd)

```gdscript
class_name Enums

enum ItemRarity {
	COMMON,
	UNCOMMON,
	RARE,
	LEGENDARY,
}

enum ItemType {
	PASSIVE,
	ACTIVE,
	WEAPON,
	CONSUMABLE,
	CURRENCY,
}

enum EffectTrigger {
	ON_HIT,
	ON_KILL,
	ON_DAMAGE_TAKEN,
	ON_ROOM_CLEAR,
	ON_DODGE,
	PASSIVE,
	ACTIVE_USE,
}

enum RoomType {
	COMBAT_SMALL,
	COMBAT_MEDIUM,
	COMBAT_LARGE,
	ELITE,
	TREASURE,
	SHOP,
	EVENT,
	REST,
	BOSS,
	START,
}

enum EnemyType {
	MELEE,
	RANGED,
	BOMBER,
	CHARGER,
	SHIELD,
	SUMMONER,
	ELITE,
	BOSS,
}

enum Stat {
	MAX_HEALTH,
	DAMAGE,
	ATTACK_SPEED,
	MOVE_SPEED,
	DODGE_COOLDOWN,
	CRIT_CHANCE,
	CRIT_DAMAGE,
	ARMOR,
	LUCK,
}
```

### Run State

```gdscript
# In-run state (reset on death)
var run_state: Dictionary = {
	"seed": 0,
	"current_zone": 0,
	"current_floor": 0,
	"current_room_index": 0,
	"rooms_cleared": 0,
	"enemies_killed": 0,
	"damage_dealt": 0,
	"damage_taken": 0,
	"items_collected": [],
	"gold": 0,
	"keys": 0,
	"run_time": 0.0,
	"floor_layout": {},
}
```

---

## Core Systems

### 1. Run Manager (RunManager.gd)

```gdscript
extends Node

signal run_started(seed_value: int)
signal run_ended(victory: bool, stats: Dictionary)
signal zone_changed(zone: int)
signal floor_changed(floor_num: int)
signal room_entered(room_type: Enums.RoomType)
signal room_cleared
signal gold_changed(amount: int)
signal keys_changed(amount: int)

var is_run_active: bool = false
var current_seed: int = 0
var rng: RandomNumberGenerator = RandomNumberGenerator.new()

# Run state
var current_zone: int = 0
var current_floor: int = 0
var rooms_cleared: int = 0
var enemies_killed: int = 0
var damage_dealt: int = 0
var damage_taken: int = 0
var gold: int = 0
var keys: int = 0
var run_time: float = 0.0

func _process(delta: float) -> void:
	if is_run_active:
		run_time += delta

func start_run(seed_value: int = -1) -> void:
	if seed_value < 0:
		seed_value = randi()
	current_seed = seed_value
	rng.seed = current_seed

	# Reset run state
	current_zone = 0
	current_floor = 0
	rooms_cleared = 0
	enemies_killed = 0
	damage_dealt = 0
	damage_taken = 0
	gold = 0
	keys = 0
	run_time = 0.0
	is_run_active = true

	run_started.emit(current_seed)

func end_run(victory: bool) -> void:
	is_run_active = false
	var stats: Dictionary = _compile_run_stats()

	# Award meta-currency
	var meta_earned: int = _calculate_meta_currency(stats, victory)
	MetaManager.add_currency(meta_earned)

	run_ended.emit(victory, stats)

func advance_zone() -> void:
	current_zone += 1
	current_floor = 0
	zone_changed.emit(current_zone)

func advance_floor() -> void:
	current_floor += 1
	floor_changed.emit(current_floor)

func add_gold(amount: int) -> void:
	gold += amount
	gold_changed.emit(gold)

func spend_gold(amount: int) -> bool:
	if gold >= amount:
		gold -= amount
		gold_changed.emit(gold)
		return true
	return false

func add_key() -> void:
	keys += 1
	keys_changed.emit(keys)

func use_key() -> bool:
	if keys > 0:
		keys -= 1
		keys_changed.emit(keys)
		return true
	return false

func on_enemy_killed() -> void:
	enemies_killed += 1

func on_damage_dealt(amount: int) -> void:
	damage_dealt += amount

func on_damage_taken(amount: int) -> void:
	damage_taken += amount

func on_room_cleared() -> void:
	rooms_cleared += 1
	room_cleared.emit()

func _compile_run_stats() -> Dictionary:
	return {
		"seed": current_seed,
		"zone_reached": current_zone,
		"floor_reached": current_floor,
		"rooms_cleared": rooms_cleared,
		"enemies_killed": enemies_killed,
		"damage_dealt": damage_dealt,
		"damage_taken": damage_taken,
		"gold_collected": gold,
		"run_time": run_time,
	}

func _calculate_meta_currency(stats: Dictionary, victory: bool) -> int:
	var base: int = stats["rooms_cleared"] * 5 + stats["enemies_killed"]
	if victory:
		base *= 3
	return base
```

### 2. Player Controller (Player.gd)

```gdscript
extends CharacterBody2D
class_name Player

signal health_changed(current: int, maximum: int)
signal died
signal dodged
signal attack_hit(enemy: Node2D, damage: int)
signal enemy_killed(enemy: Node2D)

@export var config: PlayerConfig

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var hitbox: Area2D = $Hitbox
@onready var hurtbox: Area2D = $Hurtbox
@onready var dodge_timer: Timer = $DodgeTimer
@onready var dodge_cooldown_timer: Timer = $DodgeCooldownTimer
@onready var invincibility_timer: Timer = $InvincibilityTimer

var stats: PlayerStats
var inventory: PlayerInventory
var facing: Vector2 = Vector2.RIGHT
var is_dodging: bool = false
var is_invincible: bool = false
var can_dodge: bool = true
var current_weapon: Weapon

func _ready() -> void:
	stats = PlayerStats.new(config)
	inventory = PlayerInventory.new(self)
	add_to_group("player")
	hurtbox.area_entered.connect(_on_hurtbox_entered)
	dodge_timer.timeout.connect(_on_dodge_finished)
	dodge_cooldown_timer.timeout.connect(_on_dodge_cooldown_finished)
	invincibility_timer.timeout.connect(_on_invincibility_finished)

func _physics_process(delta: float) -> void:
	if is_dodging:
		move_and_slide()
		return

	var input_dir: Vector2 = Vector2(
		Input.get_axis("move_left", "move_right"),
		Input.get_axis("move_up", "move_down")
	).normalized()

	if input_dir != Vector2.ZERO:
		velocity = input_dir * stats.get_stat(Enums.Stat.MOVE_SPEED)
		facing = input_dir.normalized()
		_update_facing()
	else:
		velocity = velocity.move_toward(Vector2.ZERO, config.friction * delta)

	move_and_slide()

func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("dodge") and can_dodge and not is_dodging:
		_perform_dodge()
	elif event.is_action_pressed("attack") and current_weapon and not is_dodging:
		current_weapon.attack(facing)
	elif event.is_action_pressed("use_active") and inventory.active_item:
		inventory.use_active_item()

func _perform_dodge() -> void:
	is_dodging = true
	is_invincible = true
	can_dodge = false
	velocity = facing * config.dodge_speed
	dodge_timer.start(config.dodge_duration)
	dodge_cooldown_timer.start(stats.get_stat(Enums.Stat.DODGE_COOLDOWN))
	animation_player.play("dodge")
	dodged.emit()
	inventory.trigger_effects(Enums.EffectTrigger.ON_DODGE)

func take_damage(amount: int) -> void:
	if is_invincible:
		return
	var actual_damage: int = maxi(1, amount - int(stats.get_stat(Enums.Stat.ARMOR)))
	stats.current_health -= actual_damage
	RunManager.on_damage_taken(actual_damage)
	health_changed.emit(stats.current_health, int(stats.get_stat(Enums.Stat.MAX_HEALTH)))
	inventory.trigger_effects(Enums.EffectTrigger.ON_DAMAGE_TAKEN)

	is_invincible = true
	invincibility_timer.start(config.invincibility_duration)
	_flash_hurt()

	if stats.current_health <= 0:
		_die()

func heal(amount: int) -> void:
	var max_hp: int = int(stats.get_stat(Enums.Stat.MAX_HEALTH))
	stats.current_health = mini(stats.current_health + amount, max_hp)
	health_changed.emit(stats.current_health, max_hp)

func deal_damage(enemy: Node2D, base_damage: int) -> void:
	var final_damage: int = int(base_damage * stats.get_stat(Enums.Stat.DAMAGE) / 100.0)

	# Check crit
	var crit_roll: float = RunManager.rng.randf()
	if crit_roll < stats.get_stat(Enums.Stat.CRIT_CHANCE) / 100.0:
		final_damage = int(final_damage * stats.get_stat(Enums.Stat.CRIT_DAMAGE) / 100.0)

	if enemy.has_method("take_damage"):
		enemy.take_damage(final_damage)
	RunManager.on_damage_dealt(final_damage)
	attack_hit.emit(enemy, final_damage)
	inventory.trigger_effects(Enums.EffectTrigger.ON_HIT)

func on_enemy_killed(enemy: Node2D) -> void:
	RunManager.on_enemy_killed()
	enemy_killed.emit(enemy)
	inventory.trigger_effects(Enums.EffectTrigger.ON_KILL)

func _die() -> void:
	died.emit()
	RunManager.end_run(false)

func _flash_hurt() -> void:
	var tween: Tween = create_tween()
	tween.tween_property(sprite, "modulate", Color.RED, 0.08)
	tween.tween_property(sprite, "modulate", Color.WHITE, 0.08)

func _update_facing() -> void:
	sprite.flip_h = facing.x < 0.0

func _on_hurtbox_entered(area: Area2D) -> void:
	if area.is_in_group("enemy_hitbox"):
		var damage: int = area.get_meta("damage", 1)
		take_damage(damage)

func _on_dodge_finished() -> void:
	is_dodging = false
	is_invincible = false

func _on_dodge_cooldown_finished() -> void:
	can_dodge = true

func _on_invincibility_finished() -> void:
	is_invincible = false
```

### 3. Player Stats (PlayerStats.gd)

```gdscript
extends RefCounted
class_name PlayerStats

var base_stats: Dictionary = {}
var modifiers: Dictionary = {}  # Stat -> Array[{source: String, flat: float, percent: float}]
var current_health: int

func _init(config: PlayerConfig) -> void:
	base_stats = {
		Enums.Stat.MAX_HEALTH: config.base_health,
		Enums.Stat.DAMAGE: 100.0,  # Percentage: 100 = normal damage
		Enums.Stat.ATTACK_SPEED: 100.0,
		Enums.Stat.MOVE_SPEED: config.move_speed,
		Enums.Stat.DODGE_COOLDOWN: config.dodge_cooldown,
		Enums.Stat.CRIT_CHANCE: 5.0,
		Enums.Stat.CRIT_DAMAGE: 150.0,
		Enums.Stat.ARMOR: 0.0,
		Enums.Stat.LUCK: 0.0,
	}
	for stat in Enums.Stat.values():
		modifiers[stat] = []
	current_health = int(base_stats[Enums.Stat.MAX_HEALTH])

func get_stat(stat: Enums.Stat) -> float:
	var base: float = base_stats.get(stat, 0.0)
	var flat_bonus: float = 0.0
	var percent_bonus: float = 0.0

	for modifier in modifiers.get(stat, []):
		flat_bonus += modifier.get("flat", 0.0)
		percent_bonus += modifier.get("percent", 0.0)

	return (base + flat_bonus) * (1.0 + percent_bonus / 100.0)

func add_modifier(stat: Enums.Stat, source: String, flat: float = 0.0, percent: float = 0.0) -> void:
	modifiers[stat].append({
		"source": source,
		"flat": flat,
		"percent": percent,
	})

func remove_modifier(stat: Enums.Stat, source: String) -> void:
	var stat_mods: Array = modifiers.get(stat, [])
	for i in range(stat_mods.size() - 1, -1, -1):
		if stat_mods[i]["source"] == source:
			stat_mods.remove_at(i)
			break

func reset_modifiers() -> void:
	for stat in modifiers:
		modifiers[stat].clear()
```

### 4. Item System (ItemData.gd)

```gdscript
extends Resource
class_name ItemData

@export var item_id: String = ""
@export var item_name: String = ""
@export var description: String = ""
@export var icon: Texture2D
@export var rarity: Enums.ItemRarity = Enums.ItemRarity.COMMON
@export var item_type: Enums.ItemType = Enums.ItemType.PASSIVE

# Stat modifiers (applied on pickup)
@export var stat_modifiers: Array[Dictionary] = []
# Each entry: { "stat": Enums.Stat, "flat": float, "percent": float }

# Effect triggers
@export var effects: Array[Dictionary] = []
# Each entry: { "trigger": Enums.EffectTrigger, "effect_scene": String, "params": Dictionary }

# Active item properties
@export var active_cooldown: float = 10.0
@export var active_charges: int = -1  # -1 = unlimited (cooldown-based)

# Tags for synergy detection
@export var tags: Array[String] = []

# Price in shop
@export var base_price: int = 50
```

### 5. Player Inventory (PlayerInventory.gd)

```gdscript
extends RefCounted
class_name PlayerInventory

signal item_added(item: ItemData)
signal item_removed(item: ItemData)
signal active_item_changed(item: ItemData)

var player: Player
var passive_items: Array[ItemData] = []
var active_item: ItemData = null
var active_cooldown_remaining: float = 0.0
var effect_instances: Array[Node] = []

func _init(player_ref: Player) -> void:
	player = player_ref

func add_item(item: ItemData) -> void:
	match item.item_type:
		Enums.ItemType.PASSIVE:
			passive_items.append(item)
			_apply_stat_modifiers(item)
			_instantiate_effects(item)
		Enums.ItemType.ACTIVE:
			if active_item:
				remove_active_item()
			active_item = item
			active_item_changed.emit(item)
		Enums.ItemType.CONSUMABLE:
			_apply_consumable(item)
			return  # Don't add to inventory

	item_added.emit(item)

func remove_active_item() -> void:
	if active_item:
		var old: ItemData = active_item
		active_item = null
		active_item_changed.emit(null)
		item_removed.emit(old)

func use_active_item() -> void:
	if active_item == null or active_cooldown_remaining > 0.0:
		return
	active_cooldown_remaining = active_item.active_cooldown
	trigger_effects(Enums.EffectTrigger.ACTIVE_USE)

func update(delta: float) -> void:
	if active_cooldown_remaining > 0.0:
		active_cooldown_remaining -= delta
	trigger_effects(Enums.EffectTrigger.PASSIVE)

func trigger_effects(trigger: Enums.EffectTrigger) -> void:
	for effect_node in effect_instances:
		if effect_node.has_method("on_trigger") and effect_node.get_meta("trigger", -1) == trigger:
			effect_node.on_trigger(player)

func _apply_stat_modifiers(item: ItemData) -> void:
	for mod in item.stat_modifiers:
		player.stats.add_modifier(
			mod["stat"],
			item.item_id,
			mod.get("flat", 0.0),
			mod.get("percent", 0.0)
		)

func _instantiate_effects(item: ItemData) -> void:
	for effect_data in item.effects:
		var effect_scene: PackedScene = load(effect_data["effect_scene"])
		if effect_scene:
			var effect_node: Node = effect_scene.instantiate()
			effect_node.set_meta("trigger", effect_data["trigger"])
			effect_node.set_meta("params", effect_data.get("params", {}))
			effect_node.set_meta("item_id", item.item_id)
			player.add_child(effect_node)
			effect_instances.append(effect_node)

func _apply_consumable(item: ItemData) -> void:
	for mod in item.stat_modifiers:
		if mod["stat"] == Enums.Stat.MAX_HEALTH:
			player.heal(int(mod.get("flat", 0.0)))

func get_item_count() -> int:
	return passive_items.size() + (1 if active_item else 0)

func has_tag(tag: String) -> bool:
	for item in passive_items:
		if tag in item.tags:
			return true
	return false

func count_tag(tag: String) -> int:
	var count: int = 0
	for item in passive_items:
		if tag in item.tags:
			count += 1
	return count
```

### 6. Floor Generator (FloorGenerator.gd)

```gdscript
extends Node
class_name FloorGenerator

signal floor_generated(layout: Dictionary)

@export var rooms_per_floor: int = 8
@export var branch_chance: float = 0.3

var rng: RandomNumberGenerator

func generate_floor(seed_value: int, zone: int, floor_num: int) -> Dictionary:
	rng = RandomNumberGenerator.new()
	rng.seed = seed_value + zone * 1000 + floor_num * 100

	var layout: Dictionary = {
		"rooms": [],
		"connections": [],
		"start_index": 0,
		"boss_index": -1,
	}

	# Generate room graph
	var room_count: int = rooms_per_floor + rng.randi_range(-1, 2)
	var rooms: Array[Dictionary] = []

	# Create critical path (start -> ... -> boss)
	var critical_path_length: int = int(room_count * 0.6)
	for i in range(critical_path_length):
		var room_type: Enums.RoomType = _select_room_type(i, critical_path_length, zone)
		rooms.append({
			"index": i,
			"type": room_type,
			"position": Vector2i(i, 0),
			"is_critical": true,
			"cleared": false,
		})
		if i > 0:
			layout["connections"].append({"from": i - 1, "to": i})

	# Add branch rooms
	var branch_count: int = room_count - critical_path_length
	for b in range(branch_count):
		var attach_point: int = rng.randi_range(1, critical_path_length - 2)
		var branch_index: int = rooms.size()
		var branch_type: Enums.RoomType = _select_branch_room_type(zone)
		var y_offset: int = 1 if rng.randf() > 0.5 else -1
		rooms.append({
			"index": branch_index,
			"type": branch_type,
			"position": Vector2i(attach_point, y_offset * (b + 1)),
			"is_critical": false,
			"cleared": false,
		})
		layout["connections"].append({"from": attach_point, "to": branch_index})

	layout["rooms"] = rooms
	layout["boss_index"] = critical_path_length - 1
	layout["start_index"] = 0

	floor_generated.emit(layout)
	return layout

func _select_room_type(index: int, total: int, _zone: int) -> Enums.RoomType:
	if index == 0:
		return Enums.RoomType.START
	if index == total - 1:
		return Enums.RoomType.BOSS

	# Mid-point has shop
	if index == int(total / 2):
		return Enums.RoomType.SHOP

	# Elite room chance
	if rng.randf() < 0.15 and index > 2:
		return Enums.RoomType.ELITE

	# Normal combat rooms
	var size_roll: float = rng.randf()
	if size_roll < 0.5:
		return Enums.RoomType.COMBAT_SMALL
	elif size_roll < 0.85:
		return Enums.RoomType.COMBAT_MEDIUM
	else:
		return Enums.RoomType.COMBAT_LARGE

func _select_branch_room_type(_zone: int) -> Enums.RoomType:
	var roll: float = rng.randf()
	if roll < 0.4:
		return Enums.RoomType.TREASURE
	elif roll < 0.6:
		return Enums.RoomType.EVENT
	elif roll < 0.75:
		return Enums.RoomType.REST
	else:
		return Enums.RoomType.COMBAT_MEDIUM
```

### 7. Room Controller (RoomController.gd)

```gdscript
extends Node2D
class_name RoomController

signal room_cleared
signal room_entered

@export var room_type: Enums.RoomType = Enums.RoomType.COMBAT_SMALL

var is_cleared: bool = false
var enemies_alive: int = 0
var current_wave: int = 0
var total_waves: int = 0
var wave_definitions: Array[Array] = []

@onready var enemy_container: Node2D = $Enemies
@onready var spawn_points: Node2D = $SpawnPoints
@onready var doors: Node2D = $Doors
@onready var reward_pedestal: Node2D = $RewardPedestal

func _ready() -> void:
	_lock_doors()

func activate() -> void:
	room_entered.emit()
	match room_type:
		Enums.RoomType.COMBAT_SMALL, Enums.RoomType.COMBAT_MEDIUM, Enums.RoomType.COMBAT_LARGE:
			_start_combat()
		Enums.RoomType.ELITE:
			_start_elite_combat()
		Enums.RoomType.TREASURE:
			_show_treasure()
		Enums.RoomType.SHOP:
			_open_shop()
		Enums.RoomType.EVENT:
			_trigger_event()
		Enums.RoomType.REST:
			_offer_rest()
		Enums.RoomType.BOSS:
			_start_boss()
		Enums.RoomType.START:
			_unlock_doors()
			_mark_cleared()

func _start_combat() -> void:
	_generate_waves()
	_spawn_wave()

func _generate_waves() -> void:
	match room_type:
		Enums.RoomType.COMBAT_SMALL:
			total_waves = 2
		Enums.RoomType.COMBAT_MEDIUM:
			total_waves = 3
		Enums.RoomType.COMBAT_LARGE:
			total_waves = 4
		_:
			total_waves = 1

func _spawn_wave() -> void:
	if current_wave >= total_waves:
		_mark_cleared()
		return

	var enemy_count: int = 3 + current_wave * 2
	var spawns: Array[Node] = spawn_points.get_children()

	for i in range(enemy_count):
		var spawn_pos: Vector2 = spawns[i % spawns.size()].global_position
		var enemy: BaseEnemy = _create_enemy()
		enemy.global_position = spawn_pos
		enemy.died.connect(_on_enemy_died)
		enemy_container.add_child(enemy)
		enemies_alive += 1

	current_wave += 1

func _create_enemy() -> BaseEnemy:
	# Load enemy scene based on zone and room type
	var enemy_scene: PackedScene = load("res://scenes/enemies/MeleeEnemy.tscn")
	return enemy_scene.instantiate() as BaseEnemy

func _on_enemy_died() -> void:
	enemies_alive -= 1
	if enemies_alive <= 0:
		if current_wave < total_waves:
			# Delay before next wave
			await get_tree().create_timer(1.0).timeout
			_spawn_wave()
		else:
			_mark_cleared()

func _mark_cleared() -> void:
	is_cleared = true
	_unlock_doors()
	_spawn_rewards()
	RunManager.on_room_cleared()
	room_cleared.emit()

func _lock_doors() -> void:
	for door in doors.get_children():
		if door.has_method("lock"):
			door.lock()

func _unlock_doors() -> void:
	for door in doors.get_children():
		if door.has_method("unlock"):
			door.unlock()

func _spawn_rewards() -> void:
	if reward_pedestal and reward_pedestal.has_method("activate"):
		reward_pedestal.activate()

func _show_treasure() -> void:
	_spawn_rewards()
	_mark_cleared()

func _open_shop() -> void:
	_unlock_doors()
	# Shop is handled by ShopKeeper node in scene

func _trigger_event() -> void:
	pass  # Override with event system

func _offer_rest() -> void:
	_unlock_doors()
	# Rest point heals player

func _start_elite_combat() -> void:
	total_waves = 1
	_spawn_wave()

func _start_boss() -> void:
	total_waves = 1
	# Boss spawning is handled by the boss scene
```

### 8. Enemy Base (BaseEnemy.gd)

```gdscript
extends CharacterBody2D
class_name BaseEnemy

signal died
signal health_changed(current: int, maximum: int)

@export var enemy_data: EnemyData
@export var max_health: int = 10
@export var damage: int = 1
@export var move_speed: float = 80.0
@export var detection_range: float = 200.0
@export var attack_range: float = 30.0
@export var attack_cooldown: float = 1.0
@export var gold_drop_min: int = 1
@export var gold_drop_max: int = 5

var current_health: int
var is_dead: bool = false
var target: Node2D = null
var can_attack: bool = true

@onready var sprite: Sprite2D = $Sprite2D
@onready var animation_player: AnimationPlayer = $AnimationPlayer
@onready var hitbox: Area2D = $Hitbox
@onready var attack_timer: Timer = $AttackTimer
@onready var detection_area: Area2D = $DetectionArea

func _ready() -> void:
	current_health = max_health
	add_to_group("enemy")
	hitbox.set_meta("damage", damage)
	hitbox.add_to_group("enemy_hitbox")
	attack_timer.timeout.connect(_on_attack_cooldown_finished)
	detection_area.body_entered.connect(_on_detection_body_entered)
	detection_area.body_exited.connect(_on_detection_body_exited)

func _physics_process(delta: float) -> void:
	if is_dead:
		return
	_update_behavior(delta)
	move_and_slide()

func _update_behavior(_delta: float) -> void:
	if target and is_instance_valid(target):
		var distance: float = global_position.distance_to(target.global_position)
		if distance > attack_range:
			var direction: Vector2 = (target.global_position - global_position).normalized()
			velocity = direction * move_speed
			sprite.flip_h = direction.x < 0.0
		elif can_attack:
			_perform_attack()
			velocity = Vector2.ZERO
		else:
			velocity = Vector2.ZERO
	else:
		velocity = Vector2.ZERO

func take_damage(amount: int) -> void:
	current_health -= amount
	health_changed.emit(current_health, max_health)
	_flash_hurt()
	if current_health <= 0:
		die()

func die() -> void:
	is_dead = true
	hitbox.set_deferred("monitoring", false)
	_drop_gold()
	animation_player.play("death")
	died.emit()
	# Notify player for on-kill effects
	var players: Array[Node] = get_tree().get_nodes_in_group("player")
	if players.size() > 0 and players[0].has_method("on_enemy_killed"):
		players[0].on_enemy_killed(self)
	await animation_player.animation_finished
	queue_free()

func _perform_attack() -> void:
	can_attack = false
	animation_player.play("attack")
	attack_timer.start(attack_cooldown)

func _drop_gold() -> void:
	var amount: int = RunManager.rng.randi_range(gold_drop_min, gold_drop_max)
	RunManager.add_gold(amount)

func _flash_hurt() -> void:
	var tween: Tween = create_tween()
	tween.tween_property(sprite, "modulate", Color.RED, 0.06)
	tween.tween_property(sprite, "modulate", Color.WHITE, 0.06)

func _on_attack_cooldown_finished() -> void:
	can_attack = true

func _on_detection_body_entered(body: Node2D) -> void:
	if body.is_in_group("player"):
		target = body

func _on_detection_body_exited(body: Node2D) -> void:
	if body == target:
		target = null
```

---

## Configuration System

### PlayerConfig Resource

```gdscript
extends Resource
class_name PlayerConfig

@export var base_health: float = 5.0
@export var move_speed: float = 300.0
@export var friction: float = 2000.0
@export var dodge_speed: float = 600.0
@export var dodge_duration: float = 0.15
@export var dodge_cooldown: float = 0.5
@export var invincibility_duration: float = 1.0
@export var base_melee_damage: int = 10
@export var base_ranged_damage: int = 8
```

### DifficultyConfig Resource

```gdscript
extends Resource
class_name DifficultyConfig

@export var zone_hp_multipliers: Array[float] = [1.0, 1.5, 2.0, 3.0, 4.0]
@export var zone_damage_multipliers: Array[float] = [1.0, 1.3, 1.5, 2.0, 2.5]
@export var zone_speed_multipliers: Array[float] = [1.0, 1.1, 1.2, 1.3, 1.4]
@export var elite_hp_multiplier: float = 3.0
@export var elite_damage_multiplier: float = 1.5
@export var ascension_hp_bonus_per_level: float = 0.1
@export var ascension_damage_bonus_per_level: float = 0.05
```

---

## Signal Flow

### RunManager Signals

```gdscript
signal run_started(seed_value: int)
signal run_ended(victory: bool, stats: Dictionary)
signal zone_changed(zone: int)
signal floor_changed(floor_num: int)
signal room_entered(room_type: Enums.RoomType)
signal room_cleared
signal gold_changed(amount: int)
signal keys_changed(amount: int)
```

### Player Signals

```gdscript
signal health_changed(current: int, maximum: int)
signal died
signal dodged
signal attack_hit(enemy: Node2D, damage: int)
signal enemy_killed(enemy: Node2D)
```

---

## Scene Structures

### Player Scene (Player.tscn)

```
Player (CharacterBody2D) [groups: "player"]
+-- Sprite2D
+-- AnimationPlayer
+-- CollisionShape2D
+-- Hitbox (Area2D) [groups: "player_hitbox"]
|   +-- CollisionShape2D
+-- Hurtbox (Area2D)
|   +-- CollisionShape2D
+-- DetectionArea (Area2D)  # For item pickup
|   +-- CollisionShape2D
+-- DodgeTimer (Timer) [one_shot: true]
+-- DodgeCooldownTimer (Timer) [one_shot: true]
+-- InvincibilityTimer (Timer) [one_shot: true]
+-- WeaponPivot (Node2D)
|   +-- Weapon (Node2D)
+-- AudioStreamPlayer2D
```

### Room Scene Structure

```
Room (Node2D)
+-- TileMapLayer
+-- SpawnPoints (Node2D)
|   +-- Spawn1 (Marker2D)
|   +-- Spawn2 (Marker2D)
|   +-- Spawn3 (Marker2D)
|   +-- Spawn4 (Marker2D)
+-- Doors (Node2D)
|   +-- DoorNorth (RoomDoor)
|   +-- DoorSouth (RoomDoor)
|   +-- DoorEast (RoomDoor)
|   +-- DoorWest (RoomDoor)
+-- Enemies (Node2D)
+-- Objects (Node2D)
+-- RewardPedestal (Node2D)
+-- RoomController
```

---

## Game Flow State Machine

```
+------------------------------------------------------------------+
|                        TITLE STATE                                |
|  - Title screen, settings                                         |
+---------------------------+--------------------------------------+
                            | Start
                            v
+------------------------------------------------------------------+
|                         HUB STATE                                 |
|  - Meta-upgrades, character select, codex                         |
+---------------------------+--------------------------------------+
                            | Enter Run Portal
                            v
+------------------------------------------------------------------+
|                    RUN: FLOOR GENERATION                          |
|  - Generate floor layout                                          |
|  - Load starting room                                             |
+---------------------------+--------------------------------------+
                            | Floor ready
                            v
+------------------------------------------------------------------+
|                    RUN: ROOM GAMEPLAY                              |
|  - Combat, events, shops                                          |
+----------+--------------------+-------------------+--------------+
           | Player died        | Room cleared      | Pause
           v                    v                   v
+------------------+   +------------------+   +------------------+
|   RUN END:       |   | NEXT ROOM:       |   |   PAUSE STATE    |
|   DEATH          |   | Move to next     |   | - Items, stats   |
| - Show summary   |   | room in layout   |   | - Map            |
| - Award meta $   |   | OR advance floor |   +--------+---------+
+--------+---------+   +------------------+            |
         |                      |                      v
         v               [Boss defeated?]         Resume: GAMEPLAY
+------------------+     Yes -> Advance zone
| Return to HUB    |     No  -> Next room
+------------------+
```

---

## Performance Considerations

1. **Object Pooling**: Pool enemies, projectiles, and damage numbers for zero-allocation combat
2. **Room Pre-Loading**: Load next 2-3 room scenes asynchronously during current room
3. **Enemy Culling**: Disable AI for enemies not visible on screen
4. **Item Effect Batching**: Batch trigger_effects calls to prevent per-frame iteration overhead
5. **Seed Determinism**: Ensure all random calls use the seeded RNG, never global `randf()`
6. **Minimap Optimization**: Update minimap only on room change, not every frame

---

## Testing Checklist

### Run Flow
- [ ] Run starts with correct seed and base stats
- [ ] Floor layout generates valid connected rooms
- [ ] All room types function correctly
- [ ] Boss appears on final room of floor
- [ ] Zone transition works after boss defeat
- [ ] Death correctly ends run and returns to hub
- [ ] Victory correctly ends run with bonus rewards

### Combat
- [ ] Player movement is responsive in all 8 directions
- [ ] Dodge has correct i-frames and cooldown
- [ ] Weapon attacks deal damage with hit feedback
- [ ] Enemy AI detects and pursues player
- [ ] Enemy attacks deal damage with knockback
- [ ] Invincibility frames prevent damage stacking

### Items
- [ ] Item choice UI shows 3 options after room clear
- [ ] Passive items apply stat modifiers correctly
- [ ] Active items function with cooldown
- [ ] Item effects trigger at correct times (on_hit, on_kill, etc.)
- [ ] Multiple items stack effects correctly
- [ ] Stat modifiers combine correctly (flat + percent)

### Procedural Generation
- [ ] Same seed produces same floor layout
- [ ] All generated floors are completable
- [ ] Room variety feels sufficient after 20 runs
- [ ] No softlocks in generated layouts

---

## Common Pitfalls

1. **Non-Deterministic Randomness**: Ensure ALL random calls use seeded RNG, not `randf()`
2. **Stat Overflow**: Cap stat modifiers to prevent infinite damage or speed
3. **Effect Stacking Bugs**: Test items with multiple copies, ensure effects don't double-apply incorrectly
4. **Memory Leaks**: Free enemy nodes properly after death animation
5. **Meta Save Corruption**: Validate meta save data on load, use backup saves
6. **Difficulty Cliff**: Test Zone 2+ with no items to ensure base difficulty is survivable
7. **Paused State Leak**: Ensure `get_tree().paused = false` is always called when closing UIs

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides patterns and algorithms for building roguelite games in Godot 4.6 / 4.7. Adapt class names, file organization, and specific implementations to your project's needs.*
