# Tower Defense RPG - Technical Design (Gameplay Systems)

> **Related:** See [mid-core__rpg__td-rpg_metagame.md](mid-core__rpg__td-rpg_metagame.md) for gacha and banner systems.

## Overview

Technical specification for implementing Tower Defense RPG gameplay systems in Godot 4.6 / 4.7. Covers tile-based deployment, hero units with skills, wave spawning, and synergy systems.

---

## Architecture

### Design Principles

1. **Tile-Based Deployment**: Units deploy on predefined tiles, not free placement
2. **Hero-Centric**: Named units with progression, not generic towers
3. **Data-Driven**: Resources define units, waves, stages
4. **Event-Driven**: Signals for game state changes
5. **Component Composition**: Modular unit abilities

### Recommended Directory Structure

```
td_rpg_project/
├── config/
│   ├── game_config.tres
│   ├── operators/
│   │   ├── guard_silverash.tres
│   │   ├── defender_hoshiguma.tres
│   │   └── ...
│   ├── skills/
│   │   ├── truesilver_slash.tres
│   │   └── ...
│   ├── enemies/
│   │   ├── grunt.tres
│   │   ├── tank.tres
│   │   └── ...
│   ├── stages/
│   │   ├── stage_1_1.tres
│   │   └── ...
│   └── gacha/
│       ├── standard_banner.tres
│       └── limited_banner.tres
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── DeploymentManager.gd
│   │   ├── WaveManager.gd
│   │   ├── SynergyManager.gd
│   │   └── GachaManager.gd
│   ├── operators/
│   │   ├── BaseOperator.gd
│   │   ├── OperatorStats.gd
│   │   ├── OperatorSkill.gd
│   │   └── classes/
│   │       ├── Vanguard.gd
│   │       ├── Guard.gd
│   │       └── ...
│   ├── enemies/
│   │   ├── BaseEnemy.gd
│   │   ├── PathfindingEnemy.gd
│   │   └── EnemyAbility.gd
│   ├── systems/
│   │   ├── TileManager.gd
│   │   ├── SkillSystem.gd
│   │   ├── DeploymentCost.gd
│   │   └── SynergyCalculator.gd
│   ├── stage/
│   │   ├── StageController.gd
│   │   ├── WaveSpawner.gd
│   │   └── StageObjective.gd
│   └── ui/
│       ├── DeploymentBar.gd
│       ├── SkillPanel.gd
│       ├── OperatorInfo.gd
│       └── GachaUI.gd
├── scenes/
│   ├── Main.tscn
│   ├── operators/
│   ├── enemies/
│   ├── stages/
│   └── ui/
└── assets/
    ├── sprites/
    ├── audio/
    └── vfx/
```

### Autoload Order

```gdscript
GameManager = "res://scripts/autoload/GameManager.gd"
DeploymentManager = "res://scripts/autoload/DeploymentManager.gd"
WaveManager = "res://scripts/autoload/WaveManager.gd"
SynergyManager = "res://scripts/autoload/SynergyManager.gd"
GachaManager = "res://scripts/autoload/GachaManager.gd"
```

---

## Data Structures

### Enums

```gdscript
class_name TDEnums

enum OperatorClass {
	VANGUARD,
	GUARD,
	DEFENDER,
	SNIPER,
	CASTER,
	MEDIC,
	SUPPORTER,
	SPECIALIST
}

enum TileType {
	MELEE,
	RANGED,
	HIGH_GROUND,
	SPECIAL,
	BLOCKED
}

enum Rarity {
	STAR_1 = 1,
	STAR_2 = 2,
	STAR_3 = 3,
	STAR_4 = 4,
	STAR_5 = 5,
	STAR_6 = 6
}

enum DamageType {
	PHYSICAL,
	ARTS,
	TRUE,
	HEALING
}

enum SkillActivation {
	AUTO,
	MANUAL,
	PASSIVE
}

enum SkillRecovery {
	ATTACK,
	TIME,
	DEFENSIVE
}

enum Faction {
	RHODES_ISLAND,
	LUNGMEN,
	KARLAN,
	BLACKSTEEL,
	PENGUIN_LOGISTICS,
	ABYSSAL_HUNTERS,
	NONE
}

enum Element {
	NONE,
	FIRE,
	ICE,
	ELECTRIC,
	NATURE,
	LIGHT,
	DARK
}
```

### Operator Configuration Resource

```gdscript
extends Resource
class_name OperatorConfig

@export var id: String = ""
@export var display_name: String = "Operator"
@export var description: String = ""
@export var rarity: TDEnums.Rarity = TDEnums.Rarity.STAR_3
@export var operator_class: TDEnums.OperatorClass = TDEnums.OperatorClass.GUARD
@export var faction: TDEnums.Faction = TDEnums.Faction.NONE
@export var element: TDEnums.Element = TDEnums.Element.NONE

# Deployment
@export var deploy_cost: int = 15
@export var retreat_refund: float = 0.5
@export var redeploy_time: float = 70.0
@export var valid_tiles: Array[TDEnums.TileType] = [TDEnums.TileType.MELEE]

# Base stats (E0 Lv1)
@export var base_hp: float = 1000.0
@export var base_atk: float = 300.0
@export var base_def: float = 100.0
@export var base_res: float = 0.0
@export var attack_speed: float = 1.0  # Attacks per second
@export var block_count: int = 1
@export var attack_range: int = 0  # 0 = melee, tiles for ranged

# Growth per level
@export var hp_per_level: float = 50.0
@export var atk_per_level: float = 15.0
@export var def_per_level: float = 5.0

# Promotion stat bonuses
@export var e1_hp_bonus: float = 200.0
@export var e1_atk_bonus: float = 50.0
@export var e1_def_bonus: float = 20.0
@export var e2_hp_bonus: float = 300.0
@export var e2_atk_bonus: float = 75.0
@export var e2_def_bonus: float = 30.0

# Skills
@export var skill_1: SkillConfig
@export var skill_2: SkillConfig  # Unlocked at E1
@export var skill_3: SkillConfig  # Unlocked at E2

# Talent (passive ability)
@export var talent_description: String = ""
@export var talent_e0_value: float = 0.0
@export var talent_e2_value: float = 0.0

# Visuals
@export var sprite_e0: Texture2D
@export var sprite_e1: Texture2D
@export var sprite_e2: Texture2D
@export var scene: PackedScene

# Potential bonuses
@export var potential_bonuses: Array[PotentialBonus] = []
```

### Skill Configuration Resource

```gdscript
extends Resource
class_name SkillConfig

@export var id: String = ""
@export var display_name: String = "Skill"
@export var description: String = ""
@export var icon: Texture2D

@export var activation_type: TDEnums.SkillActivation = TDEnums.SkillActivation.MANUAL
@export var recovery_type: TDEnums.SkillRecovery = TDEnums.SkillRecovery.TIME
@export var initial_sp: int = 0
@export var sp_cost: int = 30
@export var duration: float = 20.0  # 0 = instant

# Effects
@export var atk_multiplier: float = 1.0
@export var def_multiplier: float = 1.0
@export var attack_speed_multiplier: float = 1.0
@export var block_modifier: int = 0
@export var range_modifier: int = 0
@export var damage_type_override: TDEnums.DamageType = TDEnums.DamageType.PHYSICAL

# Special effects
@export var hits_multiple_targets: bool = false
@export var target_count: int = 1
@export var special_effect: String = ""  # For custom skill scripts
@export var effect_params: Dictionary = {}

# Mastery improvements (M1, M2, M3)
@export var m1_sp_reduction: int = 2
@export var m1_atk_bonus: float = 0.1
@export var m2_sp_reduction: int = 3
@export var m2_atk_bonus: float = 0.15
@export var m3_sp_reduction: int = 5
@export var m3_atk_bonus: float = 0.25
@export var m3_special: String = ""  # Additional M3 effect
```

### Enemy Configuration Resource

```gdscript
extends Resource
class_name EnemyConfig

@export var id: String = ""
@export var display_name: String = "Enemy"
@export var enemy_type: String = "GRUNT"

@export var max_hp: float = 1000.0
@export var atk: float = 100.0
@export var def: float = 50.0
@export var res: float = 0.0
@export var move_speed: float = 1.0  # Tiles per second
@export var attack_speed: float = 1.0
@export var attack_range: float = 0.0  # 0 = melee

# Special properties
@export var is_flying: bool = false
@export var is_invisible: bool = false
@export var weight: int = 1  # For push/pull effects
@export var damage_to_objective: int = 1
@export var lifepoint_cost: int = 1  # HP lost when passes

# Abilities
@export var abilities: Array[EnemyAbilityConfig] = []

# Rewards
@export var dp_reward: int = 1
@export var kill_count_value: int = 1

# Visuals
@export var sprite: Texture2D
@export var scene: PackedScene
```

### Stage Configuration Resource

```gdscript
extends Resource
class_name StageConfig

@export var id: String = ""
@export var display_name: String = "Stage 1-1"
@export var description: String = ""
@export var chapter: int = 1
@export var stage_number: int = 1

# Map
@export var map_scene: PackedScene
@export var tile_data: Array[TileData] = []
@export var paths: Array[PathData] = []
@export var spawn_points: Array[Vector2i] = []
@export var objective_point: Vector2i = Vector2i.ZERO

# Rules
@export var starting_dp: int = 10
@export var dp_regen_rate: float = 1.0
@export var max_operators: int = 12
@export var starting_life: int = 3

# Waves
@export var waves: Array[WaveConfig] = []

# Rewards
@export var first_clear_rewards: Array[RewardData] = []
@export var repeat_rewards: Array[RewardData] = []
@export var sanity_cost: int = 6

# Challenge mode
@export var challenge_conditions: Array[String] = []
@export var challenge_rewards: Array[RewardData] = []
```

### Wave Configuration

```gdscript
extends Resource
class_name WaveConfig

@export var wave_number: int = 1
@export var delay_before: float = 5.0
@export var groups: Array[EnemyGroup] = []
```

```gdscript
extends Resource
class_name EnemyGroup

@export var enemy_config: EnemyConfig
@export var count: int = 5
@export var spawn_interval: float = 1.0
@export var spawn_point_index: int = 0
@export var path_index: int = 0
@export var delay_start: float = 0.0  # Delay after wave starts
```

### Tile Data

```gdscript
extends Resource
class_name TileData

@export var position: Vector2i
@export var tile_type: TDEnums.TileType
@export var height: int = 0  # For elevation bonuses
@export var is_available: bool = true
```

---

## Core Systems

### 1. Tile Manager

```gdscript
extends Node2D
class_name TileManager

signal tile_selected(tile: DeploymentTile)
signal tile_deselected
signal operator_deployed(operator: BaseOperator, tile: DeploymentTile)
signal operator_retreated(operator: BaseOperator, tile: DeploymentTile)

@export var tile_scene: PackedScene
@export var tile_size: Vector2 = Vector2(64, 64)

var tiles: Dictionary = {}  # Vector2i -> DeploymentTile
var occupied_tiles: Dictionary = {}  # Vector2i -> BaseOperator
var selected_tile: DeploymentTile = null

func initialize(tile_data: Array[TileData]) -> void:
	for data in tile_data:
		_create_tile(data)

func _create_tile(data: TileData) -> void:
	var tile = tile_scene.instantiate() as DeploymentTile
	tile.position = Vector2(data.position) * tile_size
	tile.tile_data = data
	tile.tile_clicked.connect(_on_tile_clicked)
	add_child(tile)
	tiles[data.position] = tile

func _on_tile_clicked(tile: DeploymentTile) -> void:
	if selected_tile == tile:
		_deselect_tile()
		return

	if selected_tile:
		_deselect_tile()

	selected_tile = tile
	tile.set_selected(true)
	tile_selected.emit(tile)

func _deselect_tile() -> void:
	if selected_tile:
		selected_tile.set_selected(false)
		selected_tile = null
		tile_deselected.emit()

func can_deploy_on(position: Vector2i, operator: BaseOperator) -> bool:
	if not tiles.has(position):
		return false

	var tile = tiles[position]

	# Check if occupied
	if occupied_tiles.has(position):
		return false

	# Check tile type compatibility
	if not tile.tile_data.tile_type in operator.config.valid_tiles:
		return false

	# Check if tile is available
	if not tile.tile_data.is_available:
		return false

	return true

func deploy_operator(operator: BaseOperator, position: Vector2i) -> bool:
	if not can_deploy_on(position, operator):
		return false

	var tile = tiles[position]
	occupied_tiles[position] = operator

	operator.global_position = tile.global_position
	operator.deployed_tile = tile
	tile.set_occupied(true, operator)

	operator_deployed.emit(operator, tile)
	return true

func retreat_operator(operator: BaseOperator) -> void:
	var position = _find_operator_position(operator)
	if position == null:
		return

	var tile = tiles[position]
	occupied_tiles.erase(position)
	tile.set_occupied(false, null)

	operator_retreated.emit(operator, tile)

func _find_operator_position(operator: BaseOperator) -> Variant:
	for pos in occupied_tiles:
		if occupied_tiles[pos] == operator:
			return pos
	return null

func get_tiles_in_range(center: Vector2i, range_tiles: int, tile_type_filter: Array[TDEnums.TileType] = []) -> Array[DeploymentTile]:
	var result: Array[DeploymentTile] = []

	for dx in range(-range_tiles, range_tiles + 1):
		for dy in range(-range_tiles, range_tiles + 1):
			var check_pos = center + Vector2i(dx, dy)
			if tiles.has(check_pos):
				var tile = tiles[check_pos]
				if tile_type_filter.is_empty() or tile.tile_data.tile_type in tile_type_filter:
					result.append(tile)

	return result

func highlight_valid_tiles(operator: BaseOperator) -> void:
	for pos in tiles:
		var tile = tiles[pos]
		tile.set_highlighted(can_deploy_on(pos, operator))

func clear_highlights() -> void:
	for tile in tiles.values():
		tile.set_highlighted(false)
```

### 2. Deployment Tile Component

```gdscript
extends Area2D
class_name DeploymentTile

signal tile_clicked(tile: DeploymentTile)

@export var tile_data: TileData

var is_occupied: bool = false
var deployed_operator: BaseOperator = null
var is_selected: bool = false
var is_highlighted: bool = false

@onready var sprite: Sprite2D = $Sprite2D
@onready var highlight: Sprite2D = $Highlight
@onready var occupied_indicator: Sprite2D = $OccupiedIndicator

func _ready() -> void:
	_update_visual()
	input_event.connect(_on_input_event)

func _on_input_event(_viewport: Node, event: InputEvent, _shape_idx: int) -> void:
	if event is InputEventMouseButton:
		if event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
			tile_clicked.emit(self)

func _update_visual() -> void:
	# Set tile appearance based on type
	match tile_data.tile_type:
		TDEnums.TileType.MELEE:
			sprite.modulate = Color(0.8, 0.6, 0.4)
		TDEnums.TileType.RANGED:
			sprite.modulate = Color(0.4, 0.6, 0.8)
		TDEnums.TileType.HIGH_GROUND:
			sprite.modulate = Color(0.6, 0.8, 0.6)
		TDEnums.TileType.SPECIAL:
			sprite.modulate = Color(0.8, 0.8, 0.4)
		TDEnums.TileType.BLOCKED:
			sprite.modulate = Color(0.3, 0.3, 0.3)

func set_selected(value: bool) -> void:
	is_selected = value
	highlight.visible = value
	highlight.modulate = Color.WHITE

func set_highlighted(value: bool) -> void:
	is_highlighted = value
	if not is_selected:
		highlight.visible = value
		highlight.modulate = Color.GREEN if value else Color.WHITE

func set_occupied(value: bool, operator: BaseOperator) -> void:
	is_occupied = value
	deployed_operator = operator
	occupied_indicator.visible = value

func get_attack_range_bonus() -> float:
	if tile_data.tile_type == TDEnums.TileType.HIGH_GROUND:
		return 0.1 * tile_data.height  # 10% range per height level
	return 0.0
```

### 3. Base Operator (Hero Unit)

```gdscript
extends CharacterBody2D
class_name BaseOperator

signal deployed
signal retreated(refund_dp: int)
signal skill_activated(skill: OperatorSkill)
signal skill_ended(skill: OperatorSkill)
signal died
signal attack_performed(target: BaseEnemy, damage: float)
signal healed(amount: float)

@export var config: OperatorConfig

# Runtime state
var current_hp: float
var current_sp: float = 0
var is_deployed: bool = false
var is_skill_active: bool = false
var deployed_tile: DeploymentTile

# Progression state (loaded from save)
var level: int = 1
var elite: int = 0  # 0, 1, or 2
var trust: float = 0.0
var potential: int = 1
var skill_levels: Array[int] = [1, 1, 1]  # Levels for skill 1, 2, 3
var mastery_levels: Array[int] = [0, 0, 0]  # M0-M3 for each skill
var active_skill_index: int = 0

# Calculated stats
var max_hp: float
var atk: float
var def: float
var res: float
var attack_speed: float
var block_count: int
var attack_range: float
var deploy_cost: int

# Combat state
var current_targets: Array[BaseEnemy] = []
var blocked_enemies: Array[BaseEnemy] = []
var attack_timer: float = 0.0
var sp_timer: float = 0.0

@onready var sprite: AnimatedSprite2D = $AnimatedSprite2D
@onready var hp_bar: ProgressBar = $HPBar
@onready var sp_bar: ProgressBar = $SPBar
@onready var attack_area: Area2D = $AttackArea
@onready var block_area: Area2D = $BlockArea

func _ready() -> void:
	_calculate_stats()
	current_hp = max_hp
	current_sp = get_active_skill().initial_sp if get_active_skill() else 0

	attack_area.body_entered.connect(_on_enemy_entered_range)
	attack_area.body_exited.connect(_on_enemy_exited_range)
	block_area.body_entered.connect(_on_enemy_entered_block)
	block_area.body_exited.connect(_on_enemy_exited_block)

	_update_ui()

func _calculate_stats() -> void:
	# Base stats + level scaling
	var level_bonus = (level - 1)

	max_hp = config.base_hp + config.hp_per_level * level_bonus
	atk = config.base_atk + config.atk_per_level * level_bonus
	def = config.base_def + config.def_per_level * level_bonus
	res = config.base_res

	# Elite bonuses
	if elite >= 1:
		max_hp += config.e1_hp_bonus
		atk += config.e1_atk_bonus
		def += config.e1_def_bonus
	if elite >= 2:
		max_hp += config.e2_hp_bonus
		atk += config.e2_atk_bonus
		def += config.e2_def_bonus

	# Potential bonuses
	_apply_potential_bonuses()

	# Trust bonus (max 200% trust = 20% bonus)
	var trust_mult = 1.0 + min(trust / 1000.0, 0.2)
	max_hp *= trust_mult
	atk *= trust_mult

	# Base combat stats
	attack_speed = config.attack_speed
	block_count = config.block_count
	attack_range = config.attack_range
	deploy_cost = config.deploy_cost

	# Equipment/module bonuses would be applied here

func _apply_potential_bonuses() -> void:
	for i in range(potential):
		if i < config.potential_bonuses.size():
			var bonus = config.potential_bonuses[i]
			match bonus.stat:
				"deploy_cost":
					deploy_cost += bonus.value
				"atk":
					atk += bonus.value
				"hp":
					max_hp += bonus.value
				"def":
					def += bonus.value

func _physics_process(delta: float) -> void:
	if not is_deployed:
		return

	_process_blocking()
	_process_combat(delta)
	_process_sp_recovery(delta)

func _process_blocking() -> void:
	# Handle enemy blocking
	var to_block = min(blocked_enemies.size(), block_count)

	for i in range(blocked_enemies.size()):
		var enemy = blocked_enemies[i]
		if i < to_block:
			enemy.set_blocked(true)
		else:
			enemy.set_blocked(false)

func _process_combat(delta: float) -> void:
	attack_timer += delta

	var attack_interval = 1.0 / _get_effective_attack_speed()

	if attack_timer >= attack_interval:
		attack_timer = 0.0
		_perform_attack()

func _perform_attack() -> void:
	var targets = _get_attack_targets()

	if targets.is_empty():
		return

	var damage = _calculate_damage()
	var damage_type = _get_damage_type()

	for target in targets:
		var dealt = target.take_damage(damage, damage_type)
		attack_performed.emit(target, dealt)

		# SP recovery from attacks
		if get_active_skill() and get_active_skill().recovery_type == TDEnums.SkillRecovery.ATTACK:
			current_sp += 1

func _get_attack_targets() -> Array[BaseEnemy]:
	var targets: Array[BaseEnemy] = []

	# Prioritize blocked enemies
	if not blocked_enemies.is_empty():
		targets.append(blocked_enemies[0])
	elif not current_targets.is_empty():
		targets.append(current_targets[0])

	# Check for multi-target from skill
	if is_skill_active:
		var skill = get_active_skill()
		if skill and skill.hits_multiple_targets:
			var target_count = skill.target_count
			var all_targets = blocked_enemies + current_targets
			targets = all_targets.slice(0, target_count)

	return targets

func _calculate_damage() -> float:
	var base_damage = atk

	if is_skill_active:
		var skill = get_active_skill()
		if skill:
			base_damage *= _get_skill_atk_multiplier(skill)

	return base_damage

func _get_skill_atk_multiplier(skill: SkillConfig) -> float:
	var mult = skill.atk_multiplier

	# Add mastery bonuses
	var mastery = mastery_levels[active_skill_index]
	match mastery:
		1: mult += skill.m1_atk_bonus
		2: mult += skill.m1_atk_bonus + skill.m2_atk_bonus
		3: mult += skill.m1_atk_bonus + skill.m2_atk_bonus + skill.m3_atk_bonus

	return mult

func _get_damage_type() -> TDEnums.DamageType:
	if is_skill_active:
		var skill = get_active_skill()
		if skill and skill.damage_type_override != TDEnums.DamageType.PHYSICAL:
			return skill.damage_type_override

	return TDEnums.DamageType.PHYSICAL

func _get_effective_attack_speed() -> float:
	var speed = attack_speed

	if is_skill_active:
		var skill = get_active_skill()
		if skill:
			speed *= skill.attack_speed_multiplier

	# Synergy bonuses
	speed *= SynergyManager.get_attack_speed_bonus(self)

	return speed

func _process_sp_recovery(delta: float) -> void:
	var skill = get_active_skill()
	if not skill or is_skill_active:
		return

	if skill.recovery_type == TDEnums.SkillRecovery.TIME:
		current_sp += delta

	current_sp = min(current_sp, _get_skill_sp_cost())
	_update_ui()

func _get_skill_sp_cost() -> int:
	var skill = get_active_skill()
	if not skill:
		return 0

	var cost = skill.sp_cost
	var mastery = mastery_levels[active_skill_index]

	match mastery:
		1: cost -= skill.m1_sp_reduction
		2: cost -= skill.m1_sp_reduction + skill.m2_sp_reduction
		3: cost -= skill.m1_sp_reduction + skill.m2_sp_reduction + skill.m3_sp_reduction

	return max(cost, 1)

func get_active_skill() -> SkillConfig:
	match active_skill_index:
		0: return config.skill_1
		1: return config.skill_2 if elite >= 1 else null
		2: return config.skill_3 if elite >= 2 else null
	return null

func activate_skill() -> bool:
	var skill = get_active_skill()
	if not skill:
		return false

	if skill.activation_type != TDEnums.SkillActivation.MANUAL:
		return false

	if current_sp < _get_skill_sp_cost():
		return false

	if is_skill_active:
		return false

	current_sp = 0
	is_skill_active = true

	_apply_skill_effects(skill)
	skill_activated.emit(OperatorSkill.new(skill, active_skill_index))

	if skill.duration > 0:
		await get_tree().create_timer(skill.duration).timeout
		_end_skill(skill)
	else:
		_end_skill(skill)

	return true

func _apply_skill_effects(skill: SkillConfig) -> void:
	# Visual feedback
	sprite.modulate = Color(1.2, 1.2, 1.4)

	# Block modifier
	block_count = config.block_count + skill.block_modifier

	# Range modifier (if applicable)
	# attack_range modification would update attack_area collision shape

	# Special effects
	if not skill.special_effect.is_empty():
		_execute_special_effect(skill.special_effect, skill.effect_params)

func _end_skill(skill: SkillConfig) -> void:
	is_skill_active = false
	sprite.modulate = Color.WHITE

	# Reset stats
	block_count = config.block_count

	skill_ended.emit(OperatorSkill.new(skill, active_skill_index))

func _execute_special_effect(effect_name: String, params: Dictionary) -> void:
	match effect_name:
		"true_damage_aoe":
			_effect_true_damage_aoe(params)
		"heal_allies":
			_effect_heal_allies(params)
		"stun_enemies":
			_effect_stun_enemies(params)
		# Add more special effects

func _effect_true_damage_aoe(params: Dictionary) -> void:
	var radius = params.get("radius", 2)
	var damage = atk * params.get("multiplier", 1.0)

	var enemies = get_tree().get_nodes_in_group("enemies")
	for enemy in enemies:
		if global_position.distance_to(enemy.global_position) <= radius * 64:
			enemy.take_damage(damage, TDEnums.DamageType.TRUE)

func _effect_heal_allies(params: Dictionary) -> void:
	var radius = params.get("radius", 2)
	var heal_amount = atk * params.get("multiplier", 0.5)

	var operators = get_tree().get_nodes_in_group("operators")
	for op in operators:
		if global_position.distance_to(op.global_position) <= radius * 64:
			op.receive_heal(heal_amount)

func _effect_stun_enemies(params: Dictionary) -> void:
	var duration = params.get("duration", 2.0)

	for enemy in blocked_enemies + current_targets:
		enemy.apply_stun(duration)

func receive_heal(amount: float) -> void:
	current_hp = min(current_hp + amount, max_hp)
	healed.emit(amount)
	_update_ui()

func take_damage(amount: float, damage_type: TDEnums.DamageType = TDEnums.DamageType.PHYSICAL) -> float:
	var final_damage = amount

	match damage_type:
		TDEnums.DamageType.PHYSICAL:
			final_damage = max(amount - def, amount * 0.05)
		TDEnums.DamageType.ARTS:
			final_damage = amount * (1.0 - res / 100.0)
		TDEnums.DamageType.TRUE:
			pass  # No reduction

	# Defensive SP recovery
	if get_active_skill() and get_active_skill().recovery_type == TDEnums.SkillRecovery.DEFENSIVE:
		current_sp += final_damage / max_hp * 10  # SP based on damage received

	current_hp -= final_damage
	_update_ui()

	if current_hp <= 0:
		_die()

	return final_damage

func _die() -> void:
	died.emit()
	queue_free()

func deploy() -> void:
	is_deployed = true
	add_to_group("operators")
	deployed.emit()

func retreat() -> void:
	is_deployed = false
	remove_from_group("operators")

	var refund = int(deploy_cost * config.retreat_refund)
	retreated.emit(refund)

func _on_enemy_entered_range(body: Node2D) -> void:
	if body is BaseEnemy:
		current_targets.append(body)
		body.died.connect(_on_target_died.bind(body))

func _on_enemy_exited_range(body: Node2D) -> void:
	if body is BaseEnemy:
		current_targets.erase(body)

func _on_enemy_entered_block(body: Node2D) -> void:
	if body is BaseEnemy and config.block_count > 0:
		if blocked_enemies.size() < block_count:
			blocked_enemies.append(body)
			body.set_blocked(true)

func _on_enemy_exited_block(body: Node2D) -> void:
	if body is BaseEnemy:
		blocked_enemies.erase(body)
		body.set_blocked(false)

func _on_target_died(enemy: BaseEnemy) -> void:
	current_targets.erase(enemy)
	blocked_enemies.erase(enemy)

func _update_ui() -> void:
	hp_bar.value = current_hp / max_hp

	var skill = get_active_skill()
	if skill:
		sp_bar.value = current_sp / _get_skill_sp_cost()
		sp_bar.visible = true
	else:
		sp_bar.visible = false
```

### 4. Pathfinding Enemy

```gdscript
extends CharacterBody2D
class_name PathfindingEnemy

signal died(enemy: BaseEnemy)
signal reached_objective
signal hp_changed(current: float, maximum: float)

@export var config: EnemyConfig

var current_hp: float
var path_follow: PathFollow2D
var path_progress: float = 0.0
var is_blocked: bool = false
var blocking_operator: BaseOperator = null

var speed_modifier: float = 1.0
var defense_modifier: float = 1.0
var is_stunned: bool = false
var stun_timer: float = 0.0

var current_target: BaseOperator = null
var attack_timer: float = 0.0

@onready var sprite: AnimatedSprite2D = $AnimatedSprite2D
@onready var hp_bar: ProgressBar = $HPBar
@onready var attack_range: Area2D = $AttackRange

func _ready() -> void:
	current_hp = config.max_hp
	add_to_group("enemies")

	if config.sprite:
		sprite.sprite_frames = _create_sprite_frames(config.sprite)

	attack_range.body_entered.connect(_on_operator_in_range)
	attack_range.body_exited.connect(_on_operator_out_range)

	_update_hp_bar()

func initialize(path: PathFollow2D, spawn_progress: float = 0.0) -> void:
	path_follow = path
	path_follow.progress_ratio = spawn_progress

func _physics_process(delta: float) -> void:
	_process_stun(delta)

	if is_stunned:
		return

	if is_blocked:
		_process_blocked_combat(delta)
	else:
		_process_movement(delta)

	_process_abilities(delta)

func _process_stun(delta: float) -> void:
	if is_stunned:
		stun_timer -= delta
		if stun_timer <= 0:
			is_stunned = false
			sprite.modulate = Color.WHITE

func _process_movement(delta: float) -> void:
	var effective_speed = config.move_speed * speed_modifier

	path_follow.progress += effective_speed * 64 * delta  # 64 = tile size
	path_progress = path_follow.progress_ratio

	global_position = path_follow.global_position

	# Update facing direction
	if path_follow.progress_ratio < 1.0:
		var next_pos = path_follow.global_position
		sprite.flip_h = velocity.x < 0 if velocity.length() > 0 else false

	# Check if reached objective
	if path_follow.progress_ratio >= 1.0:
		_reach_objective()

func _process_blocked_combat(delta: float) -> void:
	if blocking_operator == null or not is_instance_valid(blocking_operator):
		is_blocked = false
		blocking_operator = null
		return

	attack_timer += delta

	var attack_interval = 1.0 / config.attack_speed
	if attack_timer >= attack_interval:
		attack_timer = 0.0
		_attack_operator(blocking_operator)

func _attack_operator(target: BaseOperator) -> void:
	var damage = config.atk
	target.take_damage(damage, TDEnums.DamageType.PHYSICAL)

func _process_abilities(delta: float) -> void:
	for ability in config.abilities:
		# Process enemy abilities (healing, buffing, etc.)
		pass

func take_damage(amount: float, damage_type: TDEnums.DamageType) -> float:
	var final_damage = amount

	match damage_type:
		TDEnums.DamageType.PHYSICAL:
			var effective_def = config.def * defense_modifier
			final_damage = max(amount - effective_def, amount * 0.05)
		TDEnums.DamageType.ARTS:
			final_damage = amount * (1.0 - config.res / 100.0)
		TDEnums.DamageType.TRUE:
			pass

	current_hp -= final_damage
	_update_hp_bar()
	_flash_damage()

	if current_hp <= 0:
		_die()

	return final_damage

func _flash_damage() -> void:
	sprite.modulate = Color.RED
	await get_tree().create_timer(0.1).timeout
	if is_stunned:
		sprite.modulate = Color(0.5, 0.5, 1.0)
	else:
		sprite.modulate = Color.WHITE

func set_blocked(blocked: bool) -> void:
	is_blocked = blocked
	if blocked:
		# Find who is blocking us
		var operators = get_tree().get_nodes_in_group("operators")
		for op in operators:
			if op.blocked_enemies.has(self):
				blocking_operator = op
				break
	else:
		blocking_operator = null

func apply_stun(duration: float) -> void:
	is_stunned = true
	stun_timer = duration
	sprite.modulate = Color(0.5, 0.5, 1.0)

func apply_slow(multiplier: float, duration: float) -> void:
	speed_modifier = multiplier
	await get_tree().create_timer(duration).timeout
	speed_modifier = 1.0

func apply_defense_reduction(multiplier: float, duration: float) -> void:
	defense_modifier = multiplier
	await get_tree().create_timer(duration).timeout
	defense_modifier = 1.0

func _die() -> void:
	DeploymentManager.add_dp(config.dp_reward)
	died.emit(self)
	queue_free()

func _reach_objective() -> void:
	reached_objective.emit()
	GameManager.lose_life(config.lifepoint_cost)
	queue_free()

func _update_hp_bar() -> void:
	hp_bar.value = current_hp / config.max_hp

func _on_operator_in_range(body: Node2D) -> void:
	if body is BaseOperator and config.attack_range > 0:
		current_target = body

func _on_operator_out_range(body: Node2D) -> void:
	if body == current_target:
		current_target = null

func _create_sprite_frames(texture: Texture2D) -> SpriteFrames:
	var frames = SpriteFrames.new()
	frames.add_animation("default")
	frames.add_frame("default", texture)
	return frames
```

### 5. Wave Spawner

```gdscript
extends Node
class_name WaveSpawner

signal wave_started(wave_number: int)
signal wave_completed(wave_number: int)
signal all_waves_completed
signal enemy_count_changed(alive: int, total: int)

var stage_config: StageConfig
var paths: Array[Path2D] = []
var spawn_points: Array[Marker2D] = []

var current_wave: int = 0
var total_enemies_spawned: int = 0
var enemies_killed: int = 0
var enemies_passed: int = 0
var active_enemies: Array[PathfindingEnemy] = []
var is_spawning: bool = false

@export var enemy_scene: PackedScene

func setup(config: StageConfig, path_nodes: Array[Path2D], spawns: Array[Marker2D]) -> void:
	stage_config = config
	paths = path_nodes
	spawn_points = spawns

func start_stage() -> void:
	current_wave = 0
	total_enemies_spawned = 0
	enemies_killed = 0
	enemies_passed = 0

	await _start_next_wave()

func _start_next_wave() -> void:
	if current_wave >= stage_config.waves.size():
		_check_stage_complete()
		return

	var wave = stage_config.waves[current_wave]

	if wave.delay_before > 0:
		await get_tree().create_timer(wave.delay_before).timeout

	wave_started.emit(current_wave + 1)
	is_spawning = true

	# Spawn all groups concurrently
	var spawn_coroutines: Array = []
	for group in wave.groups:
		spawn_coroutines.append(_spawn_group(group))

	# Wait for all groups to finish spawning
	for coroutine in spawn_coroutines:
		await coroutine

	is_spawning = false
	current_wave += 1

	# Check if wave is complete (all enemies dead)
	_check_wave_complete()

func _spawn_group(group: EnemyGroup) -> void:
	if group.delay_start > 0:
		await get_tree().create_timer(group.delay_start).timeout

	for i in range(group.count):
		_spawn_enemy(group.enemy_config, group.spawn_point_index, group.path_index)

		if i < group.count - 1 and group.spawn_interval > 0:
			await get_tree().create_timer(group.spawn_interval).timeout

func _spawn_enemy(config: EnemyConfig, spawn_index: int, path_index: int) -> PathfindingEnemy:
	var enemy = enemy_scene.instantiate() as PathfindingEnemy
	enemy.config = config

	# Set up path following
	var path = paths[min(path_index, paths.size() - 1)]
	var path_follow = PathFollow2D.new()
	path_follow.rotates = false
	path.add_child(path_follow)

	enemy.initialize(path_follow)

	# Connect signals
	enemy.died.connect(_on_enemy_died)
	enemy.reached_objective.connect(_on_enemy_reached_objective)

	path_follow.add_child(enemy)
	active_enemies.append(enemy)
	total_enemies_spawned += 1

	_emit_count_update()

	return enemy

func _on_enemy_died(enemy: PathfindingEnemy) -> void:
	active_enemies.erase(enemy)
	enemies_killed += 1
	_emit_count_update()
	_check_wave_complete()

func _on_enemy_reached_objective() -> void:
	enemies_passed += 1
	_emit_count_update()
	_check_wave_complete()

func _emit_count_update() -> void:
	var alive = active_enemies.size()
	var total = total_enemies_spawned
	enemy_count_changed.emit(alive, total)

func _check_wave_complete() -> void:
	if active_enemies.is_empty() and not is_spawning:
		wave_completed.emit(current_wave)

		if current_wave < stage_config.waves.size():
			await get_tree().create_timer(2.0).timeout  # Brief pause between waves
			_start_next_wave()
		else:
			_check_stage_complete()

func _check_stage_complete() -> void:
	if active_enemies.is_empty() and current_wave >= stage_config.waves.size():
		all_waves_completed.emit()

func get_wave_preview(wave_index: int) -> Array[Dictionary]:
	if wave_index >= stage_config.waves.size():
		return []

	var preview: Array[Dictionary] = []
	var wave = stage_config.waves[wave_index]

	for group in wave.groups:
		preview.append({
			"enemy": group.enemy_config,
			"count": group.count
		})

	return preview

func get_remaining_waves() -> int:
	return stage_config.waves.size() - current_wave
```

### 6. Deployment Cost System

```gdscript
extends Node

signal dp_changed(current: float, max_dp: float)
signal dp_insufficient

var current_dp: float = 0.0
var max_dp: float = 99.0
var dp_regen_rate: float = 1.0
var dp_regen_enabled: bool = true

var deployed_operators: Array[BaseOperator] = []
var redeploy_timers: Dictionary = {}  # operator_id -> remaining_time

func _ready() -> void:
	pass

func _process(delta: float) -> void:
	if dp_regen_enabled:
		_regen_dp(delta)

	_update_redeploy_timers(delta)

func _regen_dp(delta: float) -> void:
	if current_dp < max_dp:
		current_dp = min(current_dp + dp_regen_rate * delta, max_dp)
		dp_changed.emit(current_dp, max_dp)

func _update_redeploy_timers(delta: float) -> void:
	var completed: Array[String] = []

	for op_id in redeploy_timers:
		redeploy_timers[op_id] -= delta
		if redeploy_timers[op_id] <= 0:
			completed.append(op_id)

	for op_id in completed:
		redeploy_timers.erase(op_id)

func initialize(stage_config: StageConfig) -> void:
	current_dp = stage_config.starting_dp
	dp_regen_rate = stage_config.dp_regen_rate
	deployed_operators.clear()
	redeploy_timers.clear()
	dp_changed.emit(current_dp, max_dp)

func can_deploy(operator: BaseOperator) -> bool:
	var cost = _get_deploy_cost(operator)

	if current_dp < cost:
		return false

	if redeploy_timers.has(operator.config.id):
		return false

	return true

func deploy(operator: BaseOperator) -> bool:
	if not can_deploy(operator):
		dp_insufficient.emit()
		return false

	var cost = _get_deploy_cost(operator)
	current_dp -= cost
	deployed_operators.append(operator)

	operator.deploy()
	dp_changed.emit(current_dp, max_dp)

	return true

func retreat(operator: BaseOperator) -> void:
	if operator in deployed_operators:
		deployed_operators.erase(operator)

		var refund = int(operator.deploy_cost * operator.config.retreat_refund)
		add_dp(refund)

		# Start redeploy timer
		redeploy_timers[operator.config.id] = operator.config.redeploy_time

		operator.retreat()

func add_dp(amount: int) -> void:
	current_dp = min(current_dp + amount, max_dp)
	dp_changed.emit(current_dp, max_dp)

func _get_deploy_cost(operator: BaseOperator) -> int:
	var base_cost = operator.deploy_cost

	# Apply synergy reductions
	var synergy_reduction = SynergyManager.get_dp_reduction(operator)
	base_cost -= synergy_reduction

	return max(base_cost, 1)

func get_redeploy_time_remaining(operator_id: String) -> float:
	return redeploy_timers.get(operator_id, 0.0)

func is_operator_deployed(operator: BaseOperator) -> bool:
	return operator in deployed_operators

func get_deployed_count() -> int:
	return deployed_operators.size()
```

### 7. Synergy Calculator

```gdscript
extends Node

signal synergy_activated(synergy: SynergyData)
signal synergy_deactivated(synergy: SynergyData)

var active_synergies: Array[SynergyData] = []
var synergy_definitions: Array[SynergyDefinition] = []

func _ready() -> void:
	_load_synergy_definitions()

func _load_synergy_definitions() -> void:
	# Load synergy definitions from resources
	synergy_definitions = [
		_create_faction_synergy(TDEnums.Faction.RHODES_ISLAND, [
			{count = 2, effect = "hp_percent", value = 0.05},
			{count = 4, effect = "atk_percent", value = 0.10},
			{count = 6, effect = "heal_boost", value = 0.15}
		]),
		_create_faction_synergy(TDEnums.Faction.BLACKSTEEL, [
			{count = 2, effect = "dp_reduction", value = 1},
			{count = 4, effect = "def_percent", value = 0.10}
		]),
		_create_element_synergy(TDEnums.Element.FIRE, [
			{count = 2, effect = "atk_percent", value = 0.08},
			{count = 4, effect = "burn_damage", value = 0.05}
		])
	]

func _create_faction_synergy(faction: TDEnums.Faction, tiers: Array) -> SynergyDefinition:
	var synergy = SynergyDefinition.new()
	synergy.synergy_type = "faction"
	synergy.faction = faction
	synergy.tiers = tiers
	return synergy

func _create_element_synergy(element: TDEnums.Element, tiers: Array) -> SynergyDefinition:
	var synergy = SynergyDefinition.new()
	synergy.synergy_type = "element"
	synergy.element = element
	synergy.tiers = tiers
	return synergy

func recalculate_synergies(deployed_operators: Array[BaseOperator]) -> void:
	var old_synergies = active_synergies.duplicate()
	active_synergies.clear()

	# Count faction and element occurrences
	var faction_counts: Dictionary = {}
	var element_counts: Dictionary = {}
	var class_counts: Dictionary = {}

	for op in deployed_operators:
		# Faction
		var faction = op.config.faction
		faction_counts[faction] = faction_counts.get(faction, 0) + 1

		# Element
		var element = op.config.element
		element_counts[element] = element_counts.get(element, 0) + 1

		# Class
		var op_class = op.config.operator_class
		class_counts[op_class] = class_counts.get(op_class, 0) + 1

	# Check synergy thresholds
	for synergy_def in synergy_definitions:
		var count = 0

		match synergy_def.synergy_type:
			"faction":
				count = faction_counts.get(synergy_def.faction, 0)
			"element":
				count = element_counts.get(synergy_def.element, 0)
			"class":
				count = class_counts.get(synergy_def.operator_class, 0)

		# Find highest tier met
		var active_tier = null
		for tier in synergy_def.tiers:
			if count >= tier.count:
				active_tier = tier

		if active_tier:
			var synergy_data = SynergyData.new()
			synergy_data.definition = synergy_def
			synergy_data.active_tier = active_tier
			synergy_data.current_count = count
			active_synergies.append(synergy_data)

	# Emit signals for changes
	for synergy in active_synergies:
		if not _synergy_was_active(synergy, old_synergies):
			synergy_activated.emit(synergy)

	for old_synergy in old_synergies:
		if not _synergy_is_active(old_synergy):
			synergy_deactivated.emit(old_synergy)

func _synergy_was_active(synergy: SynergyData, old_list: Array[SynergyData]) -> bool:
	for old in old_list:
		if old.definition == synergy.definition and old.active_tier == synergy.active_tier:
			return true
	return false

func _synergy_is_active(synergy: SynergyData) -> bool:
	for active in active_synergies:
		if active.definition == synergy.definition:
			return true
	return false

func get_attack_speed_bonus(operator: BaseOperator) -> float:
	var bonus = 1.0

	for synergy in active_synergies:
		if _synergy_applies_to(synergy, operator):
			if synergy.active_tier.effect == "aspd_percent":
				bonus *= 1.0 + synergy.active_tier.value

	return bonus

func get_atk_bonus(operator: BaseOperator) -> float:
	var bonus = 1.0

	for synergy in active_synergies:
		if _synergy_applies_to(synergy, operator):
			if synergy.active_tier.effect == "atk_percent":
				bonus *= 1.0 + synergy.active_tier.value

	return bonus

func get_hp_bonus(operator: BaseOperator) -> float:
	var bonus = 1.0

	for synergy in active_synergies:
		if _synergy_applies_to(synergy, operator):
			if synergy.active_tier.effect == "hp_percent":
				bonus *= 1.0 + synergy.active_tier.value

	return bonus

func get_def_bonus(operator: BaseOperator) -> float:
	var bonus = 1.0

	for synergy in active_synergies:
		if _synergy_applies_to(synergy, operator):
			if synergy.active_tier.effect == "def_percent":
				bonus *= 1.0 + synergy.active_tier.value

	return bonus

func get_dp_reduction(operator: BaseOperator) -> int:
	var reduction = 0

	for synergy in active_synergies:
		if _synergy_applies_to(synergy, operator):
			if synergy.active_tier.effect == "dp_reduction":
				reduction += synergy.active_tier.value

	return reduction

func _synergy_applies_to(synergy: SynergyData, operator: BaseOperator) -> bool:
	match synergy.definition.synergy_type:
		"faction":
			return operator.config.faction == synergy.definition.faction
		"element":
			return operator.config.element == synergy.definition.element
		"class":
			return operator.config.operator_class == synergy.definition.operator_class
	return false

func get_active_synergies() -> Array[SynergyData]:
	return active_synergies
```

---

## Supporting Data Classes

### Synergy Definition

```gdscript
extends RefCounted
class_name SynergyDefinition

var synergy_type: String = ""  # "faction", "element", "class"
var faction: TDEnums.Faction
var element: TDEnums.Element
var operator_class: TDEnums.OperatorClass
var tiers: Array = []  # [{count, effect, value}, ...]
```

### Synergy Data

```gdscript
extends RefCounted
class_name SynergyData

var definition: SynergyDefinition
var active_tier: Dictionary
var current_count: int = 0
```

### Potential Bonus

```gdscript
extends Resource
class_name PotentialBonus

@export var stat: String = "atk"
@export var value: float = 10.0
```

### Operator Skill Wrapper

```gdscript
extends RefCounted
class_name OperatorSkill

var config: SkillConfig
var skill_index: int

func _init(skill_config: SkillConfig, index: int) -> void:
	config = skill_config
	skill_index = index
```

---

## Scene Structure

### Main Stage Scene

```
StageRoot (Node2D)
├── Background (Sprite2D)
├── TileManager (Node2D)
│   └── [DeploymentTiles...]
├── PathContainer (Node2D)
│   ├── Path1 (Path2D)
│   │   └── [PathFollow2D + Enemies...]
│   └── Path2 (Path2D)
├── SpawnPoints (Node2D)
│   ├── Spawn1 (Marker2D)
│   └── Spawn2 (Marker2D)
├── Operators (Node2D)
│   └── [Deployed operators...]
├── Effects (Node2D)
├── UI (CanvasLayer)
│   ├── HUD
│   │   ├── WaveInfo
│   │   ├── DPCounter
│   │   ├── LifeCounter
│   │   └── SpeedControls
│   ├── DeploymentBar
│   │   └── [OperatorSlots...]
│   ├── SkillPanel
│   └── PauseMenu
└── Managers (Node)
    ├── WaveSpawner
    └── StageController
```

### Operator Scene Structure

```
BaseOperator (CharacterBody2D)
├── AnimatedSprite2D
├── CollisionShape2D
├── AttackArea (Area2D)
│   └── CollisionShape2D
├── BlockArea (Area2D)
│   └── CollisionShape2D
├── HPBar (ProgressBar)
├── SPBar (ProgressBar)
└── SkillEffect (Node2D)
```

---

## Data Formats

### Operator JSON Export

```json
{
    "id": "guard_silverash",
    "display_name": "SilverAsh",
    "rarity": 6,
    "operator_class": "GUARD",
    "faction": "KARLAN",
    "element": "ICE",
    "deploy_cost": 18,
    "valid_tiles": ["MELEE"],
    "base_hp": 2560,
    "base_atk": 750,
    "base_def": 420,
    "base_res": 0,
    "attack_speed": 1.05,
    "block_count": 2,
    "attack_range": 0,
    "skills": [
        {
            "id": "power_strike",
            "activation": "AUTO",
            "recovery": "ATTACK",
            "sp_cost": 4,
            "atk_multiplier": 1.7
        },
        {
            "id": "truesilver_slash",
            "activation": "MANUAL",
            "recovery": "TIME",
            "sp_cost": 90,
            "duration": 30,
            "atk_multiplier": 2.0,
            "range_modifier": 2,
            "hits_multiple_targets": true,
            "target_count": 6
        }
    ],
    "potential_bonuses": [
        {"stat": "deploy_cost", "value": -1},
        {"stat": "atk", "value": 30},
        {"stat": "deploy_cost", "value": -1},
        {"stat": "atk", "value": 45}
    ]
}
```

### Stage JSON Export

```json
{
    "id": "stage_1_7",
    "display_name": "1-7",
    "chapter": 1,
    "starting_dp": 15,
    "dp_regen_rate": 1.0,
    "max_operators": 10,
    "starting_life": 3,
    "tile_data": [
        {"position": [3, 2], "tile_type": "MELEE", "height": 0},
        {"position": [3, 3], "tile_type": "MELEE", "height": 0},
        {"position": [5, 1], "tile_type": "RANGED", "height": 1},
        {"position": [5, 4], "tile_type": "RANGED", "height": 1}
    ],
    "waves": [
        {
            "wave_number": 1,
            "delay_before": 10,
            "groups": [
                {
                    "enemy_id": "grunt",
                    "count": 8,
                    "spawn_interval": 1.5,
                    "spawn_point": 0,
                    "path": 0
                }
            ]
        },
        {
            "wave_number": 2,
            "delay_before": 5,
            "groups": [
                {
                    "enemy_id": "grunt",
                    "count": 5,
                    "spawn_interval": 1.0,
                    "spawn_point": 0,
                    "path": 0,
                    "delay_start": 0
                },
                {
                    "enemy_id": "runner",
                    "count": 3,
                    "spawn_interval": 0.5,
                    "spawn_point": 1,
                    "path": 1,
                    "delay_start": 3
                }
            ]
        }
    ],
    "rewards": {
        "first_clear": [
            {"type": "currency", "id": "originite", "amount": 1},
            {"type": "material", "id": "skill_summary_1", "amount": 3}
        ]
    }
}
```

---

## Signal Flow Diagram

```
StageController
├── stage_started
├── stage_completed
├── stage_failed
└── paused / resumed

DeploymentManager
├── dp_changed
├── dp_insufficient
└── operator_deployed / retreated

WaveSpawner
├── wave_started
├── wave_completed
├── all_waves_completed
└── enemy_count_changed

TileManager
├── tile_selected / deselected
├── operator_deployed
└── operator_retreated

BaseOperator
├── deployed / retreated
├── skill_activated / ended
├── attack_performed
├── healed
└── died

PathfindingEnemy
├── died
├── reached_objective
└── hp_changed

SynergyManager
├── synergy_activated
└── synergy_deactivated
```

---

## Testing Checklist

### Deployment System
- [ ] Operators deploy on valid tiles only
- [ ] DP deducted correctly on deploy
- [ ] DP refunded on retreat
- [ ] Redeploy timer prevents immediate redeploy
- [ ] Tile highlights show valid placement

### Combat System
- [ ] Operators attack enemies in range
- [ ] Blocking stops enemy movement
- [ ] Block count limits properly
- [ ] Damage types calculated correctly
- [ ] SP charges by correct method

### Skill System
- [ ] Manual skills activate on button press
- [ ] Auto skills trigger when ready
- [ ] Skill effects apply correctly
- [ ] Mastery bonuses increase power
- [ ] Skill duration timers work

### Wave System
- [ ] Waves spawn at correct timing
- [ ] Multiple paths work correctly
- [ ] Enemy count updates properly
- [ ] Wave completion detected
- [ ] Stage completion triggers

### Synergy System
- [ ] Faction synergies calculate
- [ ] Element synergies calculate
- [ ] Bonuses apply to operators
- [ ] UI updates on synergy changes

---

## Common Pitfalls

1. **Path Progress**: Track progress_ratio for enemy position, not absolute position
2. **Skill Stacking**: Clear old effects before applying new skill effects
3. **Block Priority**: Ensure blocked enemies array updates when enemies die
4. **DP Overflow**: Cap DP at maximum, don't let it exceed
5. **Synergy Timing**: Recalculate synergies after each deploy/retreat
6. **Tile Validation**: Always check tile availability before deployment

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | Initial | Document created |

---

*This document provides implementation patterns for Tower Defense RPG gameplay systems in Godot 4.6 / 4.7. Adapt the systems to your specific game requirements and art style.*
