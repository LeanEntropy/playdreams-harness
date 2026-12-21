# MMORPG - Technical Design (Gameplay Systems)

> **Related:** See [mid-core__rpg__mmorpg_metagame.md](mid-core__rpg__mmorpg_metagame.md) for UI, progression, economy, and meta-progression systems.

## Overview

Technical specification for implementing MMORPG client-side systems in Godot 4.6 / 4.7. Note that full MMO functionality requires server infrastructure (not covered here). This document focuses on client architecture patterns that can be adapted when server systems are available.

---

## Architecture

### Directory Structure

```
mmorpg_client/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── NetworkManager.gd
│   │   ├── PartyManager.gd
│   │   ├── GuildManager.gd
│   │   └── ChatManager.gd
│   ├── core/
│   │   ├── Character.gd
│   │   ├── CharacterStats.gd
│   │   ├── ClassSystem.gd
│   │   └── ThreatTable.gd
│   ├── entities/
│   │   ├── PlayerController.gd
│   │   ├── RemotePlayer.gd
│   │   ├── NPC.gd
│   │   └── Enemy.gd
│   ├── systems/
│   │   ├── QuestManager.gd
│   │   ├── InventoryTrading.gd
│   │   ├── DungeonInstance.gd
│   │   └── CombatSystem.gd
│   └── ui/
│       ├── HUD.gd
│       ├── ChatUI.gd
│       ├── PartyFrames.gd
│       └── TradeWindow.gd
├── scenes/
│   ├── characters/
│   ├── world/
│   ├── dungeons/
│   └── ui/
└── resources/
    ├── classes/
    ├── quests/
    ├── items/
    └── abilities/
```

---

## Core Systems

### 1. Character Controller

```gdscript
extends CharacterBody3D
class_name PlayerController

signal target_changed(new_target: Node3D)
signal combat_state_changed(in_combat: bool)
signal ability_cast(ability: AbilityData)

@export var move_speed: float = 5.0
@export var run_speed: float = 8.0
@export var rotation_speed: float = 10.0
@export var jump_velocity: float = 4.5

var character_data: CharacterData
var class_system: ClassSystem
var stats: CharacterStats

var current_target: Node3D = null
var is_in_combat: bool = false
var is_casting: bool = false
var is_mounted: bool = false

var gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity")
var input_direction: Vector3 = Vector3.ZERO
var mouse_sensitivity: float = 0.003

var action_bar: Array[AbilityData] = []
var global_cooldown: float = 0.0
const GCD_DURATION: float = 1.5

@onready var camera_pivot: Node3D = $CameraPivot
@onready var camera: Camera3D = $CameraPivot/Camera3D
@onready var model: Node3D = $Model
@onready var animation_player: AnimationPlayer = $Model/AnimationPlayer
@onready var target_ray: RayCast3D = $TargetRay
@onready var ability_cast_bar: ProgressBar = $UI/CastBar

func _ready() -> void:
	Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
	stats = CharacterStats.new()
	class_system = ClassSystem.new()
	_initialize_character()

func _initialize_character() -> void:
	if character_data:
		stats.initialize_from_data(character_data)
		class_system.set_class(character_data.class_id)
		_load_action_bar()

func _input(event: InputEvent) -> void:
	if event is InputEventMouseMotion and Input.mouse_mode == Input.MOUSE_MODE_CAPTURED:
		_handle_camera_rotation(event)

	if event is InputEventMouseButton:
		if event.button_index == MOUSE_BUTTON_LEFT and event.pressed:
			_handle_target_selection()
		elif event.button_index == MOUSE_BUTTON_RIGHT and event.pressed:
			_handle_interact()

func _physics_process(delta: float) -> void:
	if is_casting:
		return

	_update_cooldowns(delta)
	_handle_movement(delta)
	_handle_abilities()
	_update_combat_state()

func _handle_camera_rotation(event: InputEventMouseMotion) -> void:
	camera_pivot.rotate_y(-event.relative.x * mouse_sensitivity)
	camera.rotate_x(-event.relative.y * mouse_sensitivity)
	camera.rotation.x = clamp(camera.rotation.x, -PI/3, PI/3)

func _handle_movement(delta: float) -> void:
	# Get input
	var input_dir = Input.get_vector("move_left", "move_right", "move_forward", "move_backward")

	# Calculate direction relative to camera
	var cam_basis = camera_pivot.global_transform.basis
	var direction = (cam_basis * Vector3(input_dir.x, 0, input_dir.y)).normalized()
	direction.y = 0

	# Apply gravity
	if not is_on_floor():
		velocity.y -= gravity * delta

	# Jump
	if Input.is_action_just_pressed("jump") and is_on_floor():
		velocity.y = jump_velocity

	# Movement speed
	var speed = run_speed if Input.is_action_pressed("run") else move_speed
	if is_mounted:
		speed *= 1.6  # Mount speed bonus

	if direction:
		velocity.x = direction.x * speed
		velocity.z = direction.z * speed

		# Rotate model to face movement direction
		var target_rotation = atan2(direction.x, direction.z)
		model.rotation.y = lerp_angle(model.rotation.y, target_rotation, rotation_speed * delta)

		_play_movement_animation("run" if Input.is_action_pressed("run") else "walk")
	else:
		velocity.x = move_toward(velocity.x, 0, speed)
		velocity.z = move_toward(velocity.z, 0, speed)
		_play_movement_animation("idle")

	move_and_slide()

func _handle_target_selection() -> void:
	var mouse_pos = get_viewport().get_mouse_position()
	var from = camera.project_ray_origin(mouse_pos)
	var to = from + camera.project_ray_normal(mouse_pos) * 100

	var space_state = get_world_3d().direct_space_state
	var query = PhysicsRayQueryParameters3D.create(from, to)
	query.collision_mask = 0b110  # Enemies and NPCs layers

	var result = space_state.intersect_ray(query)

	if result:
		set_target(result.collider)
	else:
		clear_target()

func set_target(new_target: Node3D) -> void:
	if current_target == new_target:
		return

	if current_target and current_target.has_method("set_targeted"):
		current_target.set_targeted(false)

	current_target = new_target

	if current_target and current_target.has_method("set_targeted"):
		current_target.set_targeted(true)

	target_changed.emit(current_target)

func clear_target() -> void:
	set_target(null)

func _handle_interact() -> void:
	if current_target and current_target.has_method("interact"):
		current_target.interact(self)

func _handle_abilities() -> void:
	if global_cooldown > 0:
		return

	for i in range(12):
		var action_key = "action_%d" % (i + 1)
		if Input.is_action_just_pressed(action_key):
			use_ability(i)
			break

func use_ability(slot: int) -> void:
	if slot >= action_bar.size() or action_bar[slot] == null:
		return

	var ability = action_bar[slot]

	# Check cooldown
	if ability.is_on_cooldown():
		return

	# Check resource cost
	if not stats.can_afford_resource(ability.resource_cost, ability.resource_type):
		return

	# Check target requirements
	if not _validate_ability_target(ability):
		return

	# Check range
	if current_target and not _is_in_range(ability.range):
		return

	# Start cast or instant
	if ability.cast_time > 0:
		_start_casting(ability)
	else:
		_execute_ability(ability)

func _validate_ability_target(ability: AbilityData) -> bool:
	match ability.target_type:
		AbilityData.TargetType.SELF:
			return true
		AbilityData.TargetType.FRIENDLY:
			return current_target != null and current_target.is_in_group("friendly")
		AbilityData.TargetType.HOSTILE:
			return current_target != null and current_target.is_in_group("enemies")
		AbilityData.TargetType.GROUND:
			return true  # Ground targeting handled separately
	return false

func _is_in_range(ability_range: float) -> bool:
	if current_target == null:
		return false
	return global_position.distance_to(current_target.global_position) <= ability_range

func _start_casting(ability: AbilityData) -> void:
	is_casting = true
	ability_cast_bar.visible = true
	ability_cast_bar.max_value = ability.cast_time
	ability_cast_bar.value = 0

	var tween = create_tween()
	tween.tween_property(ability_cast_bar, "value", ability.cast_time, ability.cast_time)
	tween.tween_callback(_on_cast_complete.bind(ability))

	_play_cast_animation(ability.animation_name)

func _on_cast_complete(ability: AbilityData) -> void:
	is_casting = false
	ability_cast_bar.visible = false
	_execute_ability(ability)

func _execute_ability(ability: AbilityData) -> void:
	# Consume resource
	stats.spend_resource(ability.resource_cost, ability.resource_type)

	# Start cooldown
	ability.start_cooldown()

	# Trigger GCD
	global_cooldown = GCD_DURATION

	# Execute effect
	ability.execute(self, current_target)

	ability_cast.emit(ability)

func _update_cooldowns(delta: float) -> void:
	if global_cooldown > 0:
		global_cooldown -= delta

	for ability in action_bar:
		if ability:
			ability.update_cooldown(delta)

func _update_combat_state() -> void:
	var new_combat_state = _check_in_combat()
	if new_combat_state != is_in_combat:
		is_in_combat = new_combat_state
		combat_state_changed.emit(is_in_combat)

func _check_in_combat() -> bool:
	# Check if any enemy has us on their threat table
	var enemies = get_tree().get_nodes_in_group("enemies")
	for enemy in enemies:
		if enemy.has_method("has_threat") and enemy.has_threat(self):
			return true
	return false

func _play_movement_animation(anim_name: String) -> void:
	if animation_player.current_animation != anim_name:
		animation_player.play(anim_name)

func _play_cast_animation(anim_name: String) -> void:
	animation_player.play(anim_name)

func _load_action_bar() -> void:
	action_bar.resize(12)
	# Load from save data or class defaults

func take_damage(amount: int, source: Node3D) -> void:
	var actual = stats.apply_damage(amount)

	# Enter combat
	is_in_combat = true

	# Interrupt casting if hit
	if is_casting:
		_interrupt_cast()

	if stats.current_health <= 0:
		_handle_death()

func _interrupt_cast() -> void:
	is_casting = false
	ability_cast_bar.visible = false

func _handle_death() -> void:
	# Show death screen, respawn options
	pass
```

### 2. Class System

```gdscript
extends RefCounted
class_name ClassSystem

signal class_changed(class_data: ClassData)
signal specialization_changed(spec_data: SpecializationData)
signal ability_learned(ability: AbilityData)

var current_class: ClassData
var current_spec: SpecializationData
var learned_abilities: Array[AbilityData] = []
var talent_points: int = 0
var selected_talents: Dictionary = {}  # talent_id -> rank

# Class definitions
const CLASSES = {
	"warrior": preload("res://resources/classes/warrior.tres"),
	"mage": preload("res://resources/classes/mage.tres"),
	"priest": preload("res://resources/classes/priest.tres"),
	"rogue": preload("res://resources/classes/rogue.tres"),
	"paladin": preload("res://resources/classes/paladin.tres")
}

func set_class(class_id: String) -> void:
	if not CLASSES.has(class_id):
		push_error("Invalid class: " + class_id)
		return

	current_class = CLASSES[class_id]
	_initialize_class_abilities()
	class_changed.emit(current_class)

func set_specialization(spec_id: String) -> void:
	for spec in current_class.specializations:
		if spec.id == spec_id:
			current_spec = spec
			_update_spec_abilities()
			specialization_changed.emit(current_spec)
			return

func _initialize_class_abilities() -> void:
	learned_abilities.clear()
	for ability in current_class.base_abilities:
		learned_abilities.append(ability)
		ability_learned.emit(ability)

func _update_spec_abilities() -> void:
	# Add spec-specific abilities
	for ability in current_spec.abilities:
		if not learned_abilities.has(ability):
			learned_abilities.append(ability)
			ability_learned.emit(ability)

func learn_ability_at_level(level: int) -> void:
	for ability in current_class.level_abilities:
		if ability.required_level == level and not learned_abilities.has(ability):
			learned_abilities.append(ability)
			ability_learned.emit(ability)

func get_role() -> String:
	if current_spec:
		return current_spec.role
	return current_class.default_role

func can_tank() -> bool:
	return get_role() == "tank" or current_class.can_tank

func can_heal() -> bool:
	return get_role() == "healer" or current_class.can_heal

func can_dps() -> bool:
	return true  # All classes can DPS

func get_primary_stat() -> String:
	if current_spec:
		return current_spec.primary_stat
	return current_class.primary_stat

func get_resource_type() -> String:
	return current_class.resource_type

func select_talent(talent_id: String, rank: int) -> bool:
	var talent = _find_talent(talent_id)
	if talent == null:
		return false

	var current_rank = selected_talents.get(talent_id, 0)
	var points_needed = rank - current_rank

	if points_needed > talent_points:
		return false

	if rank > talent.max_rank:
		return false

	# Check prerequisites
	if not _check_talent_prerequisites(talent):
		return false

	selected_talents[talent_id] = rank
	talent_points -= points_needed

	_apply_talent_effects(talent, rank)
	return true

func _find_talent(talent_id: String) -> TalentData:
	for tier in current_spec.talent_tiers:
		for talent in tier.talents:
			if talent.id == talent_id:
				return talent
	return null

func _check_talent_prerequisites(talent: TalentData) -> bool:
	for prereq_id in talent.prerequisites:
		var prereq_rank = selected_talents.get(prereq_id, 0)
		if prereq_rank == 0:
			return false
	return true

func _apply_talent_effects(talent: TalentData, rank: int) -> void:
	# Apply stat bonuses, unlock abilities, modify existing abilities
	for effect in talent.effects:
		effect.apply(rank)

func reset_talents() -> void:
	# Refund all talent points
	for talent_id in selected_talents:
		talent_points += selected_talents[talent_id]
	selected_talents.clear()

func get_stat_bonus(stat_name: String) -> float:
	var bonus = 0.0
	for talent_id in selected_talents:
		var talent = _find_talent(talent_id)
		var rank = selected_talents[talent_id]
		if talent:
			bonus += talent.get_stat_bonus(stat_name, rank)
	return bonus
```

### 3. Quest Manager

```gdscript
extends Node

signal quest_accepted(quest: QuestData)
signal quest_updated(quest: QuestData, objective_index: int)
signal quest_completed(quest: QuestData)
signal quest_turned_in(quest: QuestData, rewards: Dictionary)

const MAX_ACTIVE_QUESTS = 25

var active_quests: Array[QuestData] = []
var completed_quests: Array[String] = []  # Quest IDs
var quest_progress: Dictionary = {}  # quest_id -> { objective_index -> progress }

func accept_quest(quest: QuestData) -> bool:
	if active_quests.size() >= MAX_ACTIVE_QUESTS:
		return false

	if _has_quest(quest.id) or completed_quests.has(quest.id):
		return false

	if not _check_prerequisites(quest):
		return false

	active_quests.append(quest)
	_initialize_quest_progress(quest)

	quest_accepted.emit(quest)
	return true

func _has_quest(quest_id: String) -> bool:
	for quest in active_quests:
		if quest.id == quest_id:
			return true
	return false

func _check_prerequisites(quest: QuestData) -> bool:
	# Check level requirement
	var player = get_tree().get_first_node_in_group("player")
	if player and player.level < quest.required_level:
		return false

	# Check prerequisite quests
	for prereq_id in quest.prerequisite_quests:
		if not completed_quests.has(prereq_id):
			return false

	# Check faction requirements
	if quest.required_faction != "":
		var faction_rep = _get_faction_reputation(quest.required_faction)
		if faction_rep < quest.required_faction_level:
			return false

	return true

func _initialize_quest_progress(quest: QuestData) -> void:
	quest_progress[quest.id] = {}
	for i in range(quest.objectives.size()):
		quest_progress[quest.id][i] = 0

func update_kill_objective(enemy_id: String) -> void:
	for quest in active_quests:
		for i in range(quest.objectives.size()):
			var obj = quest.objectives[i]
			if obj.type == QuestObjective.Type.KILL and obj.target_id == enemy_id:
				_increment_objective(quest, i)

func update_collect_objective(item_id: String, count: int = 1) -> void:
	for quest in active_quests:
		for i in range(quest.objectives.size()):
			var obj = quest.objectives[i]
			if obj.type == QuestObjective.Type.COLLECT and obj.target_id == item_id:
				_add_to_objective(quest, i, count)

func update_interact_objective(object_id: String) -> void:
	for quest in active_quests:
		for i in range(quest.objectives.size()):
			var obj = quest.objectives[i]
			if obj.type == QuestObjective.Type.INTERACT and obj.target_id == object_id:
				_increment_objective(quest, i)

func update_escort_objective(npc_id: String, completed: bool) -> void:
	for quest in active_quests:
		for i in range(quest.objectives.size()):
			var obj = quest.objectives[i]
			if obj.type == QuestObjective.Type.ESCORT and obj.target_id == npc_id:
				if completed:
					quest_progress[quest.id][i] = obj.required_count
					quest_updated.emit(quest, i)
					_check_quest_completion(quest)

func update_location_objective(location_id: String) -> void:
	for quest in active_quests:
		for i in range(quest.objectives.size()):
			var obj = quest.objectives[i]
			if obj.type == QuestObjective.Type.EXPLORE and obj.target_id == location_id:
				quest_progress[quest.id][i] = 1
				quest_updated.emit(quest, i)
				_check_quest_completion(quest)

func _increment_objective(quest: QuestData, obj_index: int) -> void:
	var obj = quest.objectives[obj_index]
	var current = quest_progress[quest.id][obj_index]

	if current < obj.required_count:
		quest_progress[quest.id][obj_index] = current + 1
		quest_updated.emit(quest, obj_index)
		_check_quest_completion(quest)

func _add_to_objective(quest: QuestData, obj_index: int, amount: int) -> void:
	var obj = quest.objectives[obj_index]
	var current = quest_progress[quest.id][obj_index]

	quest_progress[quest.id][obj_index] = min(current + amount, obj.required_count)
	quest_updated.emit(quest, obj_index)
	_check_quest_completion(quest)

func _check_quest_completion(quest: QuestData) -> void:
	for i in range(quest.objectives.size()):
		var obj = quest.objectives[i]
		var progress = quest_progress[quest.id][i]
		if progress < obj.required_count:
			return

	quest.is_complete = true
	quest_completed.emit(quest)

func turn_in_quest(quest: QuestData) -> Dictionary:
	if not quest.is_complete:
		return {}

	if not _is_near_turn_in_npc(quest):
		return {}

	var rewards = _grant_rewards(quest)

	active_quests.erase(quest)
	completed_quests.append(quest.id)
	quest_progress.erase(quest.id)

	quest_turned_in.emit(quest, rewards)

	# Check for follow-up quests
	_offer_followup_quests(quest)

	return rewards

func _is_near_turn_in_npc(quest: QuestData) -> bool:
	var player = get_tree().get_first_node_in_group("player")
	var npc = _find_npc(quest.turn_in_npc_id)

	if player and npc:
		return player.global_position.distance_to(npc.global_position) < 10.0
	return false

func _find_npc(npc_id: String) -> Node3D:
	var npcs = get_tree().get_nodes_in_group("npcs")
	for npc in npcs:
		if npc.npc_id == npc_id:
			return npc
	return null

func _grant_rewards(quest: QuestData) -> Dictionary:
	var player = get_tree().get_first_node_in_group("player")
	var rewards = {
		"xp": quest.xp_reward,
		"gold": quest.gold_reward,
		"items": quest.item_rewards.duplicate(),
		"reputation": quest.reputation_rewards.duplicate()
	}

	if player:
		player.add_experience(quest.xp_reward)
		player.add_gold(quest.gold_reward)

		for item in quest.item_rewards:
			player.inventory.add_item(item)

		for rep in quest.reputation_rewards:
			_add_faction_reputation(rep.faction_id, rep.amount)

	return rewards

func _offer_followup_quests(completed_quest: QuestData) -> void:
	for quest_id in completed_quest.followup_quests:
		# Auto-offer or show quest marker
		pass

func _get_faction_reputation(faction_id: String) -> int:
	# Get from reputation manager
	return 0

func _add_faction_reputation(faction_id: String, amount: int) -> void:
	# Add to reputation manager
	pass

func get_objective_progress(quest: QuestData, obj_index: int) -> int:
	if quest_progress.has(quest.id):
		return quest_progress[quest.id].get(obj_index, 0)
	return 0

func get_objective_text(quest: QuestData, obj_index: int) -> String:
	var obj = quest.objectives[obj_index]
	var progress = get_objective_progress(quest, obj_index)
	return "%s: %d/%d" % [obj.description, progress, obj.required_count]

func abandon_quest(quest: QuestData) -> void:
	active_quests.erase(quest)
	quest_progress.erase(quest.id)

	# Remove quest items from inventory
	var player = get_tree().get_first_node_in_group("player")
	if player:
		for obj in quest.objectives:
			if obj.type == QuestObjective.Type.COLLECT:
				player.inventory.remove_quest_item(obj.target_id)
```

### 4. Dungeon Instance

```gdscript
extends Node3D
class_name DungeonInstance

signal dungeon_started()
signal boss_engaged(boss: Node3D)
signal boss_defeated(boss: Node3D)
signal dungeon_completed(rewards: Dictionary)
signal party_wiped()

@export var dungeon_data: DungeonData
@export var difficulty: int = 0  # 0=normal, 1=hard, 2=mythic

var instance_id: String
var party_members: Array[Node3D] = []
var bosses_defeated: Array[String] = []
var trash_packs: Array[Node3D] = []
var active_bosses: Array[Node3D] = []

var dungeon_timer: float = 0.0
var is_timed: bool = false
var time_limit: float = 0.0

var loot_lockout: Dictionary = {}  # boss_id -> has_looted

func _ready() -> void:
	instance_id = _generate_instance_id()
	_spawn_dungeon_content()

func _process(delta: float) -> void:
	if is_timed:
		dungeon_timer += delta
		if dungeon_timer >= time_limit:
			_on_timer_expired()

func _generate_instance_id() -> String:
	return "%s_%d_%d" % [dungeon_data.id, Time.get_unix_time_from_system(), randi()]

func initialize_party(members: Array[Node3D]) -> void:
	party_members = members
	for member in party_members:
		member.dungeon_instance = self
		_teleport_to_entrance(member)

	dungeon_started.emit()

func _teleport_to_entrance(player: Node3D) -> void:
	var entrance = get_node_or_null("Entrance")
	if entrance:
		player.global_position = entrance.global_position

func _spawn_dungeon_content() -> void:
	_spawn_trash_packs()
	_spawn_bosses()
	_spawn_environmental_hazards()

func _spawn_trash_packs() -> void:
	for pack_data in dungeon_data.trash_packs:
		var pack_node = Node3D.new()
		pack_node.name = "TrashPack_%d" % trash_packs.size()

		for enemy_data in pack_data.enemies:
			var enemy = _spawn_enemy(enemy_data, pack_data.position)
			enemy.difficulty_modifier = _get_difficulty_modifier()
			pack_node.add_child(enemy)

		add_child(pack_node)
		trash_packs.append(pack_node)

func _spawn_bosses() -> void:
	for boss_data in dungeon_data.bosses:
		var boss = _spawn_enemy(boss_data.enemy_data, boss_data.position)
		boss.is_boss = true
		boss.boss_id = boss_data.id
		boss.difficulty_modifier = _get_difficulty_modifier()
		boss.engaged.connect(_on_boss_engaged.bind(boss))
		boss.defeated.connect(_on_boss_defeated.bind(boss))

		active_bosses.append(boss)
		add_child(boss)

func _spawn_enemy(enemy_data: EnemyData, pos: Vector3) -> Node3D:
	var enemy_scene = load(enemy_data.scene_path)
	var enemy = enemy_scene.instantiate()
	enemy.global_position = pos
	enemy.enemy_data = enemy_data
	return enemy

func _spawn_environmental_hazards() -> void:
	for hazard_data in dungeon_data.hazards:
		var hazard = load(hazard_data.scene_path).instantiate()
		hazard.global_position = hazard_data.position
		add_child(hazard)

func _get_difficulty_modifier() -> float:
	match difficulty:
		0: return 1.0
		1: return 1.5
		2: return 2.0
	return 1.0

func _on_boss_engaged(boss: Node3D) -> void:
	boss_engaged.emit(boss)

	# Lock dungeon entrance during boss fight
	_set_entrance_locked(true)

	# Start boss-specific mechanics
	if boss.has_method("start_encounter"):
		boss.start_encounter(party_members)

func _on_boss_defeated(boss: Node3D) -> void:
	bosses_defeated.append(boss.boss_id)
	active_bosses.erase(boss)

	boss_defeated.emit(boss)

	# Unlock entrance
	_set_entrance_locked(false)

	# Drop loot
	_distribute_boss_loot(boss)

	# Check dungeon completion
	if active_bosses.is_empty():
		_complete_dungeon()

func _distribute_boss_loot(boss: Node3D) -> void:
	if loot_lockout.get(boss.boss_id, false):
		return  # Already looted this week

	var loot_table = boss.enemy_data.loot_table
	var drops = _roll_loot(loot_table)

	# Personal loot or group loot depending on setting
	for player in party_members:
		if player.current_health > 0:
			var player_loot = _generate_personal_loot(drops, player)
			_send_loot_to_player(player, player_loot)

	loot_lockout[boss.boss_id] = true

func _roll_loot(loot_table: LootTable) -> Array:
	var drops = []
	var guaranteed = loot_table.guaranteed_drops
	var random_pool = loot_table.random_drops

	# Add guaranteed drops
	for item in guaranteed:
		drops.append(item)

	# Roll random drops
	var drop_count = loot_table.random_drop_count
	for i in range(drop_count):
		var roll = randf()
		var cumulative = 0.0
		for entry in random_pool:
			cumulative += entry.drop_chance
			if roll <= cumulative:
				drops.append(entry.item)
				break

	return drops

func _generate_personal_loot(drops: Array, player: Node3D) -> Array:
	var personal = []
	for item in drops:
		# Check if item is usable by player's class
		if _is_item_usable(item, player):
			if randf() < 0.25:  # 25% chance per player
				personal.append(item)
	return personal

func _is_item_usable(item: ItemData, player: Node3D) -> bool:
	return item.usable_classes.has(player.class_system.current_class.id)

func _send_loot_to_player(player: Node3D, loot: Array) -> void:
	for item in loot:
		player.inventory.add_item(item)

func _complete_dungeon() -> void:
	var rewards = _calculate_completion_rewards()
	dungeon_completed.emit(rewards)

func _calculate_completion_rewards() -> Dictionary:
	var base_rewards = dungeon_data.completion_rewards
	var time_bonus = 1.0

	if is_timed and dungeon_timer < time_limit:
		time_bonus = 1.0 + (time_limit - dungeon_timer) / time_limit * 0.5

	return {
		"xp": int(base_rewards.xp * _get_difficulty_modifier() * time_bonus),
		"gold": int(base_rewards.gold * _get_difficulty_modifier()),
		"currency": int(base_rewards.dungeon_currency * _get_difficulty_modifier()),
		"time": dungeon_timer,
		"rating": _calculate_rating()
	}

func _calculate_rating() -> int:
	# Based on time, deaths, etc.
	var base_rating = 100
	base_rating -= _count_deaths() * 10
	if is_timed:
		base_rating += int((time_limit - dungeon_timer) / 60) * 5
	return max(0, base_rating)

func _count_deaths() -> int:
	# Track during dungeon
	return 0

func check_party_wipe() -> void:
	for member in party_members:
		if member.stats.current_health > 0:
			return

	# All dead
	party_wiped.emit()
	_handle_wipe()

func _handle_wipe() -> void:
	# Reset boss to full health
	for boss in active_bosses:
		boss.reset_encounter()

	# Teleport players to last checkpoint
	var checkpoint = _get_last_checkpoint()
	for member in party_members:
		_teleport_to_entrance(member)
		member.resurrect()

func _get_last_checkpoint() -> Node3D:
	# Find last activated checkpoint
	return get_node_or_null("Entrance")

func _set_entrance_locked(locked: bool) -> void:
	var entrance = get_node_or_null("EntranceBlocker")
	if entrance:
		entrance.visible = locked
		entrance.get_node("CollisionShape3D").disabled = not locked

func _on_timer_expired() -> void:
	# Mythic+ style - no more loot on bosses
	is_timed = false

func leave_dungeon(player: Node3D) -> void:
	party_members.erase(player)
	player.dungeon_instance = null
	# Teleport player out

func reset_instance() -> void:
	# Clear and respawn all content
	for pack in trash_packs:
		pack.queue_free()
	trash_packs.clear()

	for boss in active_bosses:
		boss.queue_free()
	active_bosses.clear()

	bosses_defeated.clear()
	dungeon_timer = 0.0

	_spawn_dungeon_content()
```

### 5. Threat Table (Aggro System)

```gdscript
extends RefCounted
class_name ThreatTable

signal threat_changed(target: Node3D, amount: float)
signal primary_target_changed(new_target: Node3D)

var owner: Node3D
var threat_list: Dictionary = {}  # Node3D -> threat value
var primary_target: Node3D = null

const THREAT_DECAY_RATE = 0.0  # Per second, 0 = no decay
const THREAT_PULL_THRESHOLD = 1.1  # 110% threat to pull aggro
const TAUNT_THREAT_BONUS = 1.2  # 120% of current top threat

func _init(enemy: Node3D) -> void:
	owner = enemy

func add_threat(source: Node3D, amount: float) -> void:
	if not threat_list.has(source):
		threat_list[source] = 0.0

	# Apply threat modifiers from source
	var modifier = _get_threat_modifier(source)
	amount *= modifier

	threat_list[source] += amount
	threat_changed.emit(source, threat_list[source])

	_update_primary_target()

func reduce_threat(source: Node3D, amount: float) -> void:
	if threat_list.has(source):
		threat_list[source] = max(0, threat_list[source] - amount)
		threat_changed.emit(source, threat_list[source])
		_update_primary_target()

func reduce_threat_percent(source: Node3D, percent: float) -> void:
	if threat_list.has(source):
		threat_list[source] *= (1.0 - percent)
		threat_changed.emit(source, threat_list[source])
		_update_primary_target()

func set_threat(source: Node3D, amount: float) -> void:
	threat_list[source] = amount
	threat_changed.emit(source, amount)
	_update_primary_target()

func remove_target(source: Node3D) -> void:
	threat_list.erase(source)
	if primary_target == source:
		_update_primary_target()

func get_threat(source: Node3D) -> float:
	return threat_list.get(source, 0.0)

func get_highest_threat() -> float:
	var highest = 0.0
	for target in threat_list:
		highest = max(highest, threat_list[target])
	return highest

func has_threat(source: Node3D) -> bool:
	return threat_list.has(source) and threat_list[source] > 0

func taunt(source: Node3D) -> void:
	var highest = get_highest_threat()
	var taunt_threat = highest * TAUNT_THREAT_BONUS

	set_threat(source, taunt_threat)

	# Force target switch
	primary_target = source
	primary_target_changed.emit(primary_target)

func fixate(source: Node3D, duration: float) -> void:
	# Ignore threat for duration, focus on source
	primary_target = source
	primary_target_changed.emit(primary_target)

	# Timer to end fixate would be handled externally

func _update_primary_target() -> void:
	if threat_list.is_empty():
		if primary_target != null:
			primary_target = null
			primary_target_changed.emit(null)
		return

	var highest_threat = 0.0
	var new_target: Node3D = null

	for target in threat_list:
		# Skip dead targets
		if target.stats and target.stats.current_health <= 0:
			continue

		if threat_list[target] > highest_threat:
			highest_threat = threat_list[target]
			new_target = target

	if new_target == null:
		if primary_target != null:
			primary_target = null
			primary_target_changed.emit(null)
		return

	# Check if new target should pull aggro
	if primary_target == null:
		primary_target = new_target
		primary_target_changed.emit(primary_target)
	elif new_target != primary_target:
		var current_threat = threat_list.get(primary_target, 0.0)
		var new_threat = threat_list[new_target]

		# Melee vs ranged threshold
		var threshold = THREAT_PULL_THRESHOLD
		if _is_ranged(new_target):
			threshold = 1.3  # 130% for ranged to pull

		if new_threat >= current_threat * threshold:
			primary_target = new_target
			primary_target_changed.emit(primary_target)

func _get_threat_modifier(source: Node3D) -> float:
	var modifier = 1.0

	# Tank stance increases threat
	if source.has_method("get_threat_modifier"):
		modifier *= source.get_threat_modifier()

	# Certain abilities reduce threat generation
	# Would be applied from ability data

	return modifier

func _is_ranged(source: Node3D) -> bool:
	if owner and source:
		return owner.global_position.distance_to(source.global_position) > 8.0
	return false

func update(delta: float) -> void:
	if THREAT_DECAY_RATE > 0:
		for target in threat_list:
			threat_list[target] = max(0, threat_list[target] - THREAT_DECAY_RATE * delta)

func clear() -> void:
	threat_list.clear()
	primary_target = null
	primary_target_changed.emit(null)

func get_threat_list() -> Array:
	var list = []
	for target in threat_list:
		list.append({
			"target": target,
			"threat": threat_list[target]
		})

	# Sort by threat descending
	list.sort_custom(func(a, b): return a.threat > b.threat)
	return list

func get_target_count() -> int:
	return threat_list.size()

func is_in_combat() -> bool:
	return not threat_list.is_empty()

# Healing threat (typically 0.5x healing done)
func add_healing_threat(healer: Node3D, healing_amount: float) -> void:
	add_threat(healer, healing_amount * 0.5)

# Damage threat (typically 1x damage done for DPS, 2-3x for tanks)
func add_damage_threat(attacker: Node3D, damage_amount: float) -> void:
	add_threat(attacker, damage_amount)
```

---

## Scene Structure

```
GameWorld
├── Environment
│   ├── Terrain
│   ├── Structures
│   └── Props
├── Entities
│   ├── LocalPlayer (PlayerController)
│   ├── RemotePlayers (Node3D)
│   │   └── [Synced player instances]
│   ├── NPCs (Node3D)
│   │   └── [Quest givers, vendors, etc.]
│   └── Enemies (Node3D)
│       └── [Hostile entities]
├── Interactables
│   ├── QuestObjects
│   ├── Chests
│   └── Portals
└── UI (CanvasLayer)
    ├── HUD
    │   ├── PlayerFrame
    │   ├── TargetFrame
    │   ├── PartyFrames
    │   ├── ActionBars
    │   ├── Minimap
    │   └── QuestTracker
    ├── ChatWindow
    ├── InventoryUI
    ├── CharacterSheet
    ├── QuestLog
    ├── GuildUI
    └── TradeWindow
```

---

## Data Formats

### Class Definition

```json
{
    "id": "warrior",
    "display_name": "Warrior",
    "description": "A mighty fighter skilled in combat",
    "resource_type": "rage",
    "primary_stat": "strength",
    "can_tank": true,
    "can_heal": false,
    "default_role": "dps",
    "base_abilities": ["heroic_strike", "charge", "taunt"],
    "specializations": [
        {
            "id": "arms",
            "name": "Arms",
            "role": "dps",
            "primary_stat": "strength"
        },
        {
            "id": "protection",
            "name": "Protection",
            "role": "tank",
            "primary_stat": "stamina"
        }
    ]
}
```

### Quest Definition

```json
{
    "id": "slay_wolves",
    "title": "Wolf Menace",
    "description": "The wolves have become aggressive. Thin their numbers.",
    "required_level": 5,
    "giver_npc_id": "guard_marcus",
    "turn_in_npc_id": "guard_marcus",
    "objectives": [
        {
            "type": "KILL",
            "target_id": "forest_wolf",
            "required_count": 10,
            "description": "Slay Forest Wolves"
        }
    ],
    "xp_reward": 500,
    "gold_reward": 50,
    "item_rewards": ["wolf_pelt_boots"],
    "followup_quests": ["alpha_hunt"]
}
```

### Dungeon Definition

```json
{
    "id": "shadow_caverns",
    "name": "Shadow Caverns",
    "min_level": 20,
    "player_count": 5,
    "estimated_time": 30,
    "bosses": [
        {
            "id": "cave_troll",
            "position": [100, 0, 50],
            "loot_table": "cave_troll_loot"
        },
        {
            "id": "shadow_lord",
            "position": [200, 0, 100],
            "loot_table": "shadow_lord_loot"
        }
    ],
    "completion_rewards": {
        "xp": 5000,
        "gold": 500,
        "dungeon_currency": 100
    }
}
```

---

## Testing Checklist

- [ ] Player movement and camera controls work smoothly
- [ ] Target selection and ability usage function correctly
- [ ] Class abilities apply damage/healing as expected
- [ ] Quest objectives track and complete properly
- [ ] Threat table correctly determines aggro target
- [ ] Dungeon boss mechanics trigger at correct times

---

*This document provides client-side implementation patterns for MMORPGs in Godot 4.6 / 4.7. Full MMORPG functionality requires server infrastructure for persistent world state, player synchronization, anti-cheat, and database management. These patterns can be adapted when integrating with multiplayer backends like Nakama, PlayFab, or custom servers.*
