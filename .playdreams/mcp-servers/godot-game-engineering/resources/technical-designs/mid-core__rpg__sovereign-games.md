# Sovereign Games Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__rpg__sovereign-games_metagame.md](mid-core__rpg__sovereign-games_metagame.md) for ending tracker, new game plus, endings gallery, and chronicle UI systems.

## Overview

Technical specification for implementing sovereign/ruler games in Godot 4.6 / 4.7. Based on card-based decision mechanics like Reigns combined with deeper narrative systems like King of Dragon Pass.

---

## Architecture

### Directory Structure

```
sovereign_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── ResourceManager.gd
│   │   ├── NarrativeEngine.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── KingdomState.gd
│   │   ├── DecisionCard.gd
│   │   ├── Consequence.gd
│   │   └── Character.gd
│   ├── systems/
│   │   ├── AdvisorSystem.gd
│   │   ├── ConsequenceResolver.gd
│   │   ├── EndingTracker.gd
│   │   └── ChronicleSystem.gd
│   └── ui/
│       ├── CardDisplay.gd
│       ├── ResourceMeters.gd
│       ├── AdvisorPanel.gd
│       └── EndingScreen.gd
├── scenes/
│   ├── main/
│   │   ├── throne_room.tscn
│   │   └── game_over.tscn
│   ├── cards/
│   │   └── decision_card.tscn
│   └── ui/
│       ├── hud.tscn
│       └── menus/
└── resources/
    ├── cards/
    ├── characters/
    ├── advisors/
    └── endings/
```

---

## Core Systems

### 1. Kingdom State

```gdscript
extends Resource
class_name KingdomState

signal resource_changed(resource_name: String, old_value: int, new_value: int)
signal resource_critical(resource_name: String, is_low: bool)
signal ruler_died(death_type: String, death_data: Dictionary)

# Core resources (0-100 scale)
@export var treasury: int = 50:
	set(value):
		var old = treasury
		treasury = clampi(value, 0, 100)
		resource_changed.emit("treasury", old, treasury)
		_check_resource_death("treasury", treasury)

@export var military: int = 50:
	set(value):
		var old = military
		military = clampi(value, 0, 100)
		resource_changed.emit("military", old, military)
		_check_resource_death("military", military)

@export var church: int = 50:
	set(value):
		var old = church
		church = clampi(value, 0, 100)
		resource_changed.emit("church", old, church)
		_check_resource_death("church", church)

@export var populace: int = 50:
	set(value):
		var old = populace
		populace = clampi(value, 0, 100)
		resource_changed.emit("populace", old, populace)
		_check_resource_death("populace", populace)

# Time tracking
@export var year: int = 1
@export var season: int = 0  # 0=Spring, 1=Summer, 2=Fall, 3=Winter
@export var decisions_made: int = 0

# Ruler stats
@export var ruler_name: String = "Monarch"
@export var ruler_age: int = 25
@export var ruler_health: int = 100
@export var ruler_sanity: int = 100

# Flags and state
var flags: Dictionary = {}  # Story flags
var character_states: Dictionary = {}  # NPC alive/dead/exiled
var active_quests: Array[String] = []
var completed_endings: Array[String] = []

const DEATH_THRESHOLD_LOW: int = 0
const DEATH_THRESHOLD_HIGH: int = 100
const CRITICAL_THRESHOLD: int = 15

func get_resource(resource_name: String) -> int:
	match resource_name:
		"treasury": return treasury
		"military": return military
		"church": return church
		"populace": return populace
		"health": return ruler_health
		"sanity": return ruler_sanity
	return 0

func modify_resource(resource_name: String, amount: int) -> void:
	match resource_name:
		"treasury": treasury += amount
		"military": military += amount
		"church": church += amount
		"populace": populace += amount
		"health": ruler_health = clampi(ruler_health + amount, 0, 100)
		"sanity": ruler_sanity = clampi(ruler_sanity + amount, 0, 100)

func _check_resource_death(resource_name: String, value: int) -> void:
	if value <= DEATH_THRESHOLD_LOW:
		var death_data = _get_low_death(resource_name)
		ruler_died.emit(death_data.type, death_data)
	elif value >= DEATH_THRESHOLD_HIGH:
		var death_data = _get_high_death(resource_name)
		ruler_died.emit(death_data.type, death_data)
	elif value <= CRITICAL_THRESHOLD or value >= 100 - CRITICAL_THRESHOLD:
		resource_critical.emit(resource_name, value <= CRITICAL_THRESHOLD)

func _get_low_death(resource_name: String) -> Dictionary:
	match resource_name:
		"treasury":
			return {
				"type": "bankruptcy",
				"title": "Debt and Ruin",
				"description": "Unable to pay your debts, your creditors have you executed."
			}
		"military":
			return {
				"type": "invasion",
				"title": "The Fall of the Kingdom",
				"description": "With no army to defend you, invaders storm the castle."
			}
		"church":
			return {
				"type": "excommunication",
				"title": "Wrath of the Divine",
				"description": "Excommunicated and abandoned, the faithful drag you from your throne."
			}
		"populace":
			return {
				"type": "revolution",
				"title": "The People's Vengeance",
				"description": "The mob storms the palace. Your reign ends at the guillotine."
			}
	return {"type": "unknown", "title": "Death", "description": "Your reign has ended."}

func _get_high_death(resource_name: String) -> Dictionary:
	match resource_name:
		"treasury":
			return {
				"type": "greed_assassination",
				"title": "The Price of Greed",
				"description": "Your hoarded wealth attracted assassins. Gold cannot stop a blade."
			}
		"military":
			return {
				"type": "military_coup",
				"title": "The General's Ambition",
				"description": "Your generals grew too powerful. They now wear your crown."
			}
		"church":
			return {
				"type": "theocracy",
				"title": "Divine Mandate",
				"description": "The church has taken control. You are merely their puppet now."
			}
		"populace":
			return {
				"type": "mob_rule",
				"title": "Tyranny of the Masses",
				"description": "The people's love became demands. Your authority means nothing."
			}
	return {"type": "unknown", "title": "Death", "description": "Your reign has ended."}

func advance_time() -> void:
	season += 1
	if season > 3:
		season = 0
		year += 1
		ruler_age += 1
		_check_age_death()

func _check_age_death() -> void:
	# Increasing chance of death after age 60
	if ruler_age >= 60:
		var death_chance = (ruler_age - 60) * 0.05
		if randf() < death_chance:
			ruler_died.emit("natural", {
				"type": "natural",
				"title": "A Life Well Lived",
				"description": "After %d years on the throne, you pass peacefully." % (year - 1)
			})

func set_flag(flag_name: String, value: Variant = true) -> void:
	flags[flag_name] = value

func get_flag(flag_name: String, default: Variant = null) -> Variant:
	return flags.get(flag_name, default)

func has_flag(flag_name: String) -> bool:
	return flags.has(flag_name) and flags[flag_name]

func set_character_state(character_id: String, state: String) -> void:
	character_states[character_id] = state

func get_character_state(character_id: String) -> String:
	return character_states.get(character_id, "alive")

func is_character_alive(character_id: String) -> bool:
	var state = get_character_state(character_id)
	return state == "alive" or state == ""

func save_to_dict() -> Dictionary:
	return {
		"treasury": treasury,
		"military": military,
		"church": church,
		"populace": populace,
		"year": year,
		"season": season,
		"decisions_made": decisions_made,
		"ruler_name": ruler_name,
		"ruler_age": ruler_age,
		"ruler_health": ruler_health,
		"ruler_sanity": ruler_sanity,
		"flags": flags.duplicate(),
		"character_states": character_states.duplicate(),
		"active_quests": active_quests.duplicate(),
		"completed_endings": completed_endings.duplicate()
	}

func load_from_dict(data: Dictionary) -> void:
	treasury = data.get("treasury", 50)
	military = data.get("military", 50)
	church = data.get("church", 50)
	populace = data.get("populace", 50)
	year = data.get("year", 1)
	season = data.get("season", 0)
	decisions_made = data.get("decisions_made", 0)
	ruler_name = data.get("ruler_name", "Monarch")
	ruler_age = data.get("ruler_age", 25)
	ruler_health = data.get("ruler_health", 100)
	ruler_sanity = data.get("ruler_sanity", 100)
	flags = data.get("flags", {})
	character_states = data.get("character_states", {})
	active_quests = data.get("active_quests", [])
	completed_endings = data.get("completed_endings", [])
```

### 2. Decision Card

```gdscript
extends Resource
class_name DecisionCard

@export var id: String
@export var character_id: String  # Who presents this card
@export var character_name: String
@export var character_portrait: Texture2D

@export_multiline var text: String  # The petition/question

@export var left_choice_text: String = "No"
@export var right_choice_text: String = "Yes"

@export var left_consequences: Array[ConsequenceData] = []
@export var right_consequences: Array[ConsequenceData] = []

@export var left_followup_card: String = ""  # ID of next card
@export var right_followup_card: String = ""

# Conditions for this card to appear
@export var required_flags: Array[String] = []
@export var forbidden_flags: Array[String] = []
@export var min_resources: Dictionary = {}  # resource_name -> min_value
@export var max_resources: Dictionary = {}  # resource_name -> max_value
@export var required_characters: Array[String] = []  # Must be alive
@export var min_year: int = 0
@export var max_year: int = 999

# Card pool management
@export var pool: String = "generic"  # generic, story, character, crisis
@export var weight: float = 1.0  # Selection probability weight
@export var unique: bool = false  # Can only appear once
@export var cooldown: int = 0  # Decisions before can appear again

var last_shown: int = -999  # Track when last shown

func can_appear(kingdom: KingdomState) -> bool:
	# Check year range
	if kingdom.year < min_year or kingdom.year > max_year:
		return false

	# Check required flags
	for flag in required_flags:
		if not kingdom.has_flag(flag):
			return false

	# Check forbidden flags
	for flag in forbidden_flags:
		if kingdom.has_flag(flag):
			return false

	# Check resource requirements
	for resource_name in min_resources:
		if kingdom.get_resource(resource_name) < min_resources[resource_name]:
			return false

	for resource_name in max_resources:
		if kingdom.get_resource(resource_name) > max_resources[resource_name]:
			return false

	# Check required characters
	for char_id in required_characters:
		if not kingdom.is_character_alive(char_id):
			return false

	# Check unique constraint
	if unique and kingdom.has_flag("card_seen_" + id):
		return false

	# Check cooldown
	if cooldown > 0:
		if kingdom.decisions_made - last_shown < cooldown:
			return false

	return true

func get_consequence_preview(choice: String, show_hidden: bool = false) -> Array[Dictionary]:
	var consequences = left_consequences if choice == "left" else right_consequences
	var preview: Array[Dictionary] = []

	for consequence in consequences:
		if show_hidden or not consequence.hidden:
			preview.append({
				"resource": consequence.resource_name,
				"direction": "up" if consequence.amount > 0 else "down",
				"magnitude": absi(consequence.amount)
			})

	return preview

func apply_choice(choice: String, kingdom: KingdomState) -> Dictionary:
	var consequences = left_consequences if choice == "left" else right_consequences
	var applied: Array[Dictionary] = []

	for consequence in consequences:
		if consequence.can_apply(kingdom):
			consequence.apply(kingdom)
			applied.append({
				"resource": consequence.resource_name,
				"amount": consequence.amount
			})

	# Mark as seen if unique
	if unique:
		kingdom.set_flag("card_seen_" + id)

	# Update last shown
	last_shown = kingdom.decisions_made
	kingdom.decisions_made += 1

	# Get followup
	var followup = left_followup_card if choice == "left" else right_followup_card

	return {
		"applied_consequences": applied,
		"followup_card": followup
	}
```

### 3. Consequence Data

```gdscript
extends Resource
class_name ConsequenceData

enum ConsequenceType { RESOURCE, FLAG, CHARACTER, QUEST, CUSTOM }

@export var type: ConsequenceType = ConsequenceType.RESOURCE
@export var resource_name: String = ""
@export var amount: int = 0
@export var amount_variance: int = 0  # Random +/- variance

@export var flag_name: String = ""
@export var flag_value: Variant = true

@export var character_id: String = ""
@export var character_new_state: String = ""  # alive, dead, exiled, imprisoned

@export var quest_id: String = ""
@export var quest_action: String = ""  # start, complete, fail

@export var hidden: bool = false  # Don't show in preview
@export var chance: float = 1.0  # Probability of applying (0-1)

# Conditions
@export var condition_flags: Array[String] = []
@export var condition_resources: Dictionary = {}

func can_apply(kingdom: KingdomState) -> bool:
	# Check random chance
	if randf() > chance:
		return false

	# Check condition flags
	for flag in condition_flags:
		if not kingdom.has_flag(flag):
			return false

	# Check resource conditions
	for resource_name in condition_resources:
		if kingdom.get_resource(resource_name) < condition_resources[resource_name]:
			return false

	return true

func apply(kingdom: KingdomState) -> void:
	match type:
		ConsequenceType.RESOURCE:
			var final_amount = amount
			if amount_variance > 0:
				final_amount += randi_range(-amount_variance, amount_variance)
			kingdom.modify_resource(resource_name, final_amount)

		ConsequenceType.FLAG:
			kingdom.set_flag(flag_name, flag_value)

		ConsequenceType.CHARACTER:
			kingdom.set_character_state(character_id, character_new_state)

		ConsequenceType.QUEST:
			match quest_action:
				"start":
					if quest_id not in kingdom.active_quests:
						kingdom.active_quests.append(quest_id)
				"complete":
					kingdom.active_quests.erase(quest_id)
					kingdom.set_flag("quest_complete_" + quest_id)
				"fail":
					kingdom.active_quests.erase(quest_id)
					kingdom.set_flag("quest_failed_" + quest_id)

func get_preview_text() -> String:
	match type:
		ConsequenceType.RESOURCE:
			var sign = "+" if amount > 0 else ""
			return "%s%d %s" % [sign, amount, resource_name.capitalize()]
		ConsequenceType.FLAG:
			return "Story event"
		ConsequenceType.CHARACTER:
			return "%s: %s" % [character_id, character_new_state]
		ConsequenceType.QUEST:
			return "Quest: %s" % quest_action
	return ""
```

### 4. Resource Manager

```gdscript
extends Node

signal card_drawn(card: DecisionCard)
signal choice_made(card: DecisionCard, choice: String, result: Dictionary)
signal reign_ended(death_type: String, death_data: Dictionary)

var kingdom: KingdomState
var card_database: Dictionary = {}  # id -> DecisionCard
var card_pools: Dictionary = {}  # pool_name -> Array[DecisionCard]
var pending_cards: Array[DecisionCard] = []  # Forced next cards (followups)
var current_card: DecisionCard

func _ready() -> void:
	kingdom = KingdomState.new()
	kingdom.ruler_died.connect(_on_ruler_died)
	_load_card_database()

func _load_card_database() -> void:
	# Load all card resources from cards/ directory
	var dir = DirAccess.open("res://resources/cards/")
	if dir:
		dir.list_dir_begin()
		var file_name = dir.get_next()
		while file_name != "":
			if file_name.ends_with(".tres"):
				var card = load("res://resources/cards/" + file_name) as DecisionCard
				if card:
					card_database[card.id] = card
					if not card_pools.has(card.pool):
						card_pools[card.pool] = []
					card_pools[card.pool].append(card)
			file_name = dir.get_next()

func start_new_reign(ruler_name: String = "Monarch") -> void:
	kingdom = KingdomState.new()
	kingdom.ruler_name = ruler_name
	kingdom.ruler_died.connect(_on_ruler_died)
	pending_cards.clear()
	draw_next_card()

func draw_next_card() -> void:
	# Check for pending followup cards first
	if not pending_cards.is_empty():
		current_card = pending_cards.pop_front()
		card_drawn.emit(current_card)
		return

	# Select from available cards
	var available = _get_available_cards()
	if available.is_empty():
		push_warning("No available cards!")
		return

	current_card = _weighted_random_select(available)
	card_drawn.emit(current_card)

func _get_available_cards() -> Array[DecisionCard]:
	var available: Array[DecisionCard] = []

	# Prioritize crisis cards if resources are critical
	if _has_critical_resources():
		for card in card_pools.get("crisis", []):
			if card.can_appear(kingdom):
				available.append(card)
		if not available.is_empty():
			return available

	# Check story cards
	for card in card_pools.get("story", []):
		if card.can_appear(kingdom):
			available.append(card)

	# Add generic cards
	for card in card_pools.get("generic", []):
		if card.can_appear(kingdom):
			available.append(card)

	# Add character cards
	for card in card_pools.get("character", []):
		if card.can_appear(kingdom):
			available.append(card)

	return available

func _has_critical_resources() -> bool:
	for resource in ["treasury", "military", "church", "populace"]:
		var value = kingdom.get_resource(resource)
		if value <= 15 or value >= 85:
			return true
	return false

func _weighted_random_select(cards: Array[DecisionCard]) -> DecisionCard:
	var total_weight = 0.0
	for card in cards:
		total_weight += card.weight

	var roll = randf() * total_weight
	var cumulative = 0.0

	for card in cards:
		cumulative += card.weight
		if roll <= cumulative:
			return card

	return cards[0]

func make_choice(choice: String) -> void:
	if not current_card:
		return

	var result = current_card.apply_choice(choice, kingdom)
	choice_made.emit(current_card, choice, result)

	# Queue followup card if exists
	if result.followup_card != "":
		var followup = card_database.get(result.followup_card)
		if followup:
			pending_cards.push_front(followup)

	# Advance time periodically
	if kingdom.decisions_made % 4 == 0:
		kingdom.advance_time()

	# Draw next card after delay
	await get_tree().create_timer(0.5).timeout
	draw_next_card()

func _on_ruler_died(death_type: String, death_data: Dictionary) -> void:
	reign_ended.emit(death_type, death_data)

func get_kingdom() -> KingdomState:
	return kingdom

func get_current_card() -> DecisionCard:
	return current_card
```

### 5. Advisor System

```gdscript
extends Node
class_name AdvisorSystem

signal advice_given(advisor: AdvisorData, advice: String)
signal advisor_event(advisor: AdvisorData, event_type: String)

var advisors: Dictionary = {}  # advisor_id -> AdvisorData
var active_advisors: Array[String] = []

func _ready() -> void:
	_load_advisors()

func _load_advisors() -> void:
	var dir = DirAccess.open("res://resources/advisors/")
	if dir:
		dir.list_dir_begin()
		var file_name = dir.get_next()
		while file_name != "":
			if file_name.ends_with(".tres"):
				var advisor = load("res://resources/advisors/" + file_name) as AdvisorData
				if advisor:
					advisors[advisor.id] = advisor
			file_name = dir.get_next()

func assign_advisor(advisor_id: String) -> bool:
	if advisor_id in active_advisors:
		return false
	if not advisors.has(advisor_id):
		return false

	active_advisors.append(advisor_id)
	return true

func dismiss_advisor(advisor_id: String) -> void:
	active_advisors.erase(advisor_id)

func get_advice(card: DecisionCard, kingdom: KingdomState) -> Array[Dictionary]:
	var advice_list: Array[Dictionary] = []

	for advisor_id in active_advisors:
		var advisor = advisors.get(advisor_id) as AdvisorData
		if not advisor:
			continue

		var advice = advisor.generate_advice(card, kingdom)
		if advice != "":
			advice_list.append({
				"advisor": advisor,
				"advice": advice,
				"recommendation": advisor.get_recommendation(card, kingdom)
			})

	return advice_list

func get_advisor(advisor_id: String) -> AdvisorData:
	return advisors.get(advisor_id)

func get_active_advisors() -> Array[AdvisorData]:
	var result: Array[AdvisorData] = []
	for advisor_id in active_advisors:
		var advisor = advisors.get(advisor_id)
		if advisor:
			result.append(advisor)
	return result

func update_advisor_trust(advisor_id: String, outcome_matched: bool) -> void:
	var advisor = advisors.get(advisor_id) as AdvisorData
	if advisor:
		if outcome_matched:
			advisor.trust = mini(advisor.trust + 5, 100)
		else:
			advisor.trust = maxi(advisor.trust - 10, 0)
```

### 6. Advisor Data

```gdscript
extends Resource
class_name AdvisorData

enum Personality { LOYALIST, SCHEMER, EXPERT, IDEALIST, PRAGMATIST }
enum Domain { TREASURY, MILITARY, CHURCH, POPULACE, GENERAL }

@export var id: String
@export var display_name: String
@export var title: String  # e.g., "Royal Treasurer"
@export var portrait: Texture2D

@export var personality: Personality = Personality.EXPERT
@export var domain: Domain = Domain.GENERAL
@export var bias_resource: String = ""  # Resource they favor

@export var trust: int = 50  # 0-100, affects advice quality
@export var loyalty: int = 50  # 0-100, affects betrayal chance
@export var years_served: int = 0

@export var advice_patterns: Dictionary = {}  # situation -> advice template

func generate_advice(card: DecisionCard, kingdom: KingdomState) -> String:
	# Get consequences that affect this advisor's domain
	var left_impact = _assess_impact(card.left_consequences)
	var right_impact = _assess_impact(card.right_consequences)

	# Generate advice based on personality and domain
	match personality:
		Personality.LOYALIST:
			return _loyalist_advice(card)
		Personality.SCHEMER:
			return _schemer_advice(card, kingdom)
		Personality.EXPERT:
			return _expert_advice(left_impact, right_impact)
		Personality.IDEALIST:
			return _idealist_advice(card)
		Personality.PRAGMATIST:
			return _pragmatist_advice(left_impact, right_impact)

	return ""

func get_recommendation(card: DecisionCard, kingdom: KingdomState) -> String:
	var left_impact = _assess_impact(card.left_consequences)
	var right_impact = _assess_impact(card.right_consequences)

	var domain_resource = _get_domain_resource()
	var left_domain_impact = left_impact.get(domain_resource, 0)
	var right_domain_impact = right_impact.get(domain_resource, 0)

	if right_domain_impact > left_domain_impact:
		return "right"
	elif left_domain_impact > right_domain_impact:
		return "left"
	else:
		return "neutral"

func _assess_impact(consequences: Array[ConsequenceData]) -> Dictionary:
	var impact: Dictionary = {}
	for consequence in consequences:
		if consequence.type == ConsequenceData.ConsequenceType.RESOURCE:
			impact[consequence.resource_name] = consequence.amount
	return impact

func _get_domain_resource() -> String:
	match domain:
		Domain.TREASURY: return "treasury"
		Domain.MILITARY: return "military"
		Domain.CHURCH: return "church"
		Domain.POPULACE: return "populace"
	return ""

func _loyalist_advice(card: DecisionCard) -> String:
	return "Whatever you decide, Your Majesty, I shall support."

func _schemer_advice(card: DecisionCard, kingdom: KingdomState) -> String:
	# Check if there's an opportunity for the schemer
	if kingdom.get_resource(bias_resource) > 70:
		return "Perhaps this is an opportunity to... secure certain interests."
	return "I see possibilities in either path, my liege."

func _expert_advice(left_impact: Dictionary, right_impact: Dictionary) -> String:
	var domain_resource = _get_domain_resource()
	var left_val = left_impact.get(domain_resource, 0)
	var right_val = right_impact.get(domain_resource, 0)

	if right_val > left_val:
		return "From my expertise in %s matters, I recommend accepting." % domain_resource
	elif left_val > right_val:
		return "My experience in %s suggests declining." % domain_resource
	else:
		return "This matter falls outside my expertise, Your Majesty."

func _idealist_advice(card: DecisionCard) -> String:
	# Check for moral implications in the card text
	var text_lower = card.text.to_lower()
	if "execute" in text_lower or "kill" in text_lower:
		return "I urge mercy, Your Majesty. Violence begets violence."
	if "poor" in text_lower or "starving" in text_lower:
		return "We must help our people. It is our sacred duty."
	return "Let your conscience guide you, my liege."

func _pragmatist_advice(left_impact: Dictionary, right_impact: Dictionary) -> String:
	var left_total = 0
	var right_total = 0

	for value in left_impact.values():
		left_total += value
	for value in right_impact.values():
		right_total += value

	if right_total > left_total:
		return "The numbers favor acceptance, Your Majesty."
	elif left_total > right_total:
		return "Declining appears to be the rational choice."
	else:
		return "Both options seem equally viable."
```

### 7. Narrative Engine

```gdscript
extends Node
class_name NarrativeEngine

signal story_event_triggered(event_id: String, event_data: Dictionary)
signal quest_updated(quest_id: String, status: String)
signal ending_available(ending: EndingData)

var story_events: Dictionary = {}  # event_id -> StoryEventData
var quest_definitions: Dictionary = {}  # quest_id -> QuestData
var ending_definitions: Array[EndingData] = []

var chronicle: Array[Dictionary] = []  # Log of all events

func _ready() -> void:
	_load_story_content()

func _load_story_content() -> void:
	# Load story events, quests, and endings from resources
	pass

func check_story_triggers(kingdom: KingdomState) -> void:
	# Check if any story events should trigger
	for event_id in story_events:
		var event = story_events[event_id] as StoryEventData
		if event.can_trigger(kingdom) and not kingdom.has_flag("event_" + event_id):
			_trigger_story_event(event, kingdom)

func _trigger_story_event(event: StoryEventData, kingdom: KingdomState) -> void:
	kingdom.set_flag("event_" + event.id)

	story_event_triggered.emit(event.id, {
		"title": event.title,
		"description": event.description,
		"consequences": event.consequences
	})

	# Apply consequences
	for consequence in event.consequences:
		consequence.apply(kingdom)

	# Log to chronicle
	add_to_chronicle("story_event", event.title, kingdom.year, kingdom.season)

func check_endings(kingdom: KingdomState) -> EndingData:
	for ending in ending_definitions:
		if ending.is_achieved(kingdom):
			return ending
	return null

func add_to_chronicle(event_type: String, description: String, year: int, season: int) -> void:
	chronicle.append({
		"type": event_type,
		"description": description,
		"year": year,
		"season": season,
		"timestamp": Time.get_unix_time_from_system()
	})

func get_chronicle() -> Array[Dictionary]:
	return chronicle

func get_chronicle_for_year(year: int) -> Array[Dictionary]:
	return chronicle.filter(func(entry): return entry.year == year)

func clear_chronicle() -> void:
	chronicle.clear()
```

### 8. Consequence Resolver

```gdscript
extends Node
class_name ConsequenceResolver

signal consequence_applied(consequence_type: String, details: Dictionary)
signal delayed_consequence_triggered(consequence: ConsequenceData)

var delayed_consequences: Array[Dictionary] = []  # {consequence, trigger_decision}

func apply_immediate(consequences: Array[ConsequenceData], kingdom: KingdomState) -> Array[Dictionary]:
	var results: Array[Dictionary] = []

	for consequence in consequences:
		if not consequence.can_apply(kingdom):
			continue

		var before_values = _snapshot_resources(kingdom)
		consequence.apply(kingdom)
		var after_values = _snapshot_resources(kingdom)

		var changes = _calculate_changes(before_values, after_values)
		if not changes.is_empty():
			results.append({
				"type": consequence.type,
				"changes": changes,
				"hidden": consequence.hidden
			})

			consequence_applied.emit(str(consequence.type), changes)

	return results

func schedule_delayed(consequence: ConsequenceData, delay_decisions: int, kingdom: KingdomState) -> void:
	delayed_consequences.append({
		"consequence": consequence,
		"trigger_at": kingdom.decisions_made + delay_decisions
	})

func check_delayed(kingdom: KingdomState) -> void:
	var to_trigger: Array[Dictionary] = []
	var to_keep: Array[Dictionary] = []

	for delayed in delayed_consequences:
		if kingdom.decisions_made >= delayed.trigger_at:
			to_trigger.append(delayed)
		else:
			to_keep.append(delayed)

	delayed_consequences = to_keep

	for delayed in to_trigger:
		var consequence = delayed.consequence as ConsequenceData
		if consequence.can_apply(kingdom):
			consequence.apply(kingdom)
			delayed_consequence_triggered.emit(consequence)

func _snapshot_resources(kingdom: KingdomState) -> Dictionary:
	return {
		"treasury": kingdom.treasury,
		"military": kingdom.military,
		"church": kingdom.church,
		"populace": kingdom.populace,
		"health": kingdom.ruler_health,
		"sanity": kingdom.ruler_sanity
	}

func _calculate_changes(before: Dictionary, after: Dictionary) -> Dictionary:
	var changes: Dictionary = {}

	for resource in before:
		var diff = after[resource] - before[resource]
		if diff != 0:
			changes[resource] = diff

	return changes

func calculate_net_impact(consequences: Array[ConsequenceData]) -> Dictionary:
	var impact: Dictionary = {
		"treasury": 0,
		"military": 0,
		"church": 0,
		"populace": 0
	}

	for consequence in consequences:
		if consequence.type == ConsequenceData.ConsequenceType.RESOURCE:
			if impact.has(consequence.resource_name):
				impact[consequence.resource_name] += consequence.amount

	return impact
```

---

## Scene Structure

```
ThroneRoom (Main Scene)
├── Background
│   ├── ThroneRoomArt (TextureRect)
│   └── AnimatedElements
├── UI (CanvasLayer)
│   ├── HUD
│   │   ├── ResourceMeters
│   │   │   ├── TreasuryMeter
│   │   │   ├── MilitaryMeter
│   │   │   ├── ChurchMeter
│   │   │   └── PopulaceMeter
│   │   ├── TimeDisplay
│   │   │   ├── YearLabel
│   │   │   └── SeasonIcon
│   │   └── RulerInfo
│   │       ├── NameLabel
│   │       └── HealthBar
│   ├── CardDisplay
│   │   ├── CharacterPortrait
│   │   ├── DialogueText
│   │   ├── LeftChoiceHint
│   │   └── RightChoiceHint
│   └── AdvisorPanel
│       └── AdvisorList
├── Effects
│   ├── ResourceChangePopups
│   └── TransitionEffects
└── Audio
    ├── AmbientPlayer
    └── SFXPlayer
```

---

## Data Formats

### Card Definition

```json
{
    "id": "peasant_tax_complaint",
    "character_id": "peasant_leader",
    "character_name": "Village Elder",
    "text": "Your Majesty, the taxes are crushing our village. We can barely feed our children. Will you grant us relief?",
    "left_choice_text": "Taxes remain",
    "right_choice_text": "Lower taxes",
    "left_consequences": [
        {
            "type": "RESOURCE",
            "resource_name": "treasury",
            "amount": 5
        },
        {
            "type": "RESOURCE",
            "resource_name": "populace",
            "amount": -10
        }
    ],
    "right_consequences": [
        {
            "type": "RESOURCE",
            "resource_name": "treasury",
            "amount": -10
        },
        {
            "type": "RESOURCE",
            "resource_name": "populace",
            "amount": 10
        }
    ],
    "pool": "generic",
    "weight": 1.0
}
```

### Advisor Definition

```json
{
    "id": "treasurer_marcus",
    "display_name": "Marcus",
    "title": "Royal Treasurer",
    "personality": "EXPERT",
    "domain": "TREASURY",
    "bias_resource": "treasury",
    "trust": 50,
    "loyalty": 60
}
```

### Ending Definition

```json
{
    "id": "the_beloved",
    "title": "The Beloved",
    "description": "Your people mourned for generations. Songs were sung of your kindness.",
    "epilogue": "The kingdom prospered under your legacy, and your name became synonymous with compassion.",
    "death_type": "natural",
    "required_resources": {
        "populace": 80
    },
    "category": "standard",
    "rarity": "rare"
}
```

### Chronicle Entry

```json
{
    "type": "decision",
    "description": "Lowered taxes for the peasants",
    "year": 3,
    "season": 1,
    "resource_changes": {
        "treasury": -10,
        "populace": 10
    }
}
```

---

## Input Handling

```gdscript
extends Control

signal choice_made(direction: String)

var swipe_start: Vector2
var swipe_threshold: float = 100.0
var is_swiping: bool = false
var preview_direction: String = ""

func _input(event: InputEvent) -> void:
	if event is InputEventMouseButton:
		if event.button_index == MOUSE_BUTTON_LEFT:
			if event.pressed:
				swipe_start = event.position
				is_swiping = true
			else:
				if is_swiping:
					_complete_swipe(event.position)
				is_swiping = false
				preview_direction = ""

	elif event is InputEventMouseMotion and is_swiping:
		_update_swipe_preview(event.position)

func _update_swipe_preview(current_pos: Vector2) -> void:
	var delta = current_pos.x - swipe_start.x

	if delta < -swipe_threshold * 0.5:
		preview_direction = "left"
	elif delta > swipe_threshold * 0.5:
		preview_direction = "right"
	else:
		preview_direction = ""

	# Update visual feedback
	_show_preview(preview_direction, abs(delta) / swipe_threshold)

func _complete_swipe(end_pos: Vector2) -> void:
	var delta = end_pos.x - swipe_start.x

	if abs(delta) >= swipe_threshold:
		if delta < 0:
			choice_made.emit("left")
		else:
			choice_made.emit("right")

func _show_preview(direction: String, intensity: float) -> void:
	# Show consequence preview icons
	# Tilt card visual
	# Highlight choice text
	pass
```

---

## Testing Checklist

- [ ] Resource changes apply correctly
- [ ] Death triggers at correct thresholds (0 and 100)
- [ ] Card conditions filter properly
- [ ] Followup cards chain correctly
- [ ] Flags persist across decisions
- [ ] Character states (alive/dead) affect card availability
- [ ] Advisor recommendations align with their personality
- [ ] Chronicle logs all significant events
- [ ] Swipe gestures feel responsive
- [ ] Save/load preserves all state

---

*This document provides gameplay implementation patterns for sovereign/ruler games in Godot 4.6 / 4.7.*
