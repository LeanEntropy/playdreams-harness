# MMORPG - Technical Design (Metagame Systems)

> **Related:** See [mid-core__rpg__mmorpg.md](mid-core__rpg__mmorpg.md) for core gameplay systems, architecture, and scene tree.

## Party Manager

```gdscript
extends Node

signal party_created(leader: Node3D)
signal member_joined(member: Node3D)
signal member_left(member: Node3D)
signal leader_changed(new_leader: Node3D)
signal party_disbanded()
signal ready_check_started()
signal ready_check_result(all_ready: bool)
signal role_check_started()

const MAX_PARTY_SIZE = 5
const MAX_RAID_SIZE = 40

var party_members: Array[Node3D] = []
var party_leader: Node3D = null
var is_raid: bool = false

var member_roles: Dictionary = {}  # player -> role
var ready_status: Dictionary = {}  # player -> is_ready
var role_assignments: Dictionary = {}  # player -> assigned_role

var loot_method: int = 0  # 0=personal, 1=round_robin, 2=master_loot
var loot_master: Node3D = null
var loot_threshold: int = 3  # Rarity threshold for master loot

func create_party(leader: Node3D) -> bool:
	if party_leader != null:
		return false

	party_leader = leader
	party_members.append(leader)
	member_roles[leader] = _get_player_role(leader)

	party_created.emit(leader)
	return true

func invite_player(inviter: Node3D, invitee: Node3D) -> bool:
	if inviter != party_leader:
		return false

	var max_size = MAX_RAID_SIZE if is_raid else MAX_PARTY_SIZE
	if party_members.size() >= max_size:
		return false

	# Send invite to invitee (network call in real implementation)
	_send_invite(invitee)
	return true

func _send_invite(player: Node3D) -> void:
	# In real implementation, this would be a network message
	# For now, auto-accept
	accept_invite(player)

func accept_invite(player: Node3D) -> void:
	var max_size = MAX_RAID_SIZE if is_raid else MAX_PARTY_SIZE
	if party_members.size() >= max_size:
		return

	party_members.append(player)
	member_roles[player] = _get_player_role(player)

	member_joined.emit(player)
	_sync_party_data()

func leave_party(player: Node3D) -> void:
	if not party_members.has(player):
		return

	party_members.erase(player)
	member_roles.erase(player)

	member_left.emit(player)

	if player == party_leader:
		_assign_new_leader()

	if party_members.size() == 0:
		_disband_party()
	else:
		_sync_party_data()

func kick_member(kicker: Node3D, target: Node3D) -> bool:
	if kicker != party_leader:
		return false

	if target == party_leader:
		return false

	leave_party(target)
	return true

func _assign_new_leader() -> void:
	if party_members.is_empty():
		return

	party_leader = party_members[0]
	leader_changed.emit(party_leader)

func promote_to_leader(promoter: Node3D, target: Node3D) -> bool:
	if promoter != party_leader:
		return false

	if not party_members.has(target):
		return false

	party_leader = target
	leader_changed.emit(party_leader)
	return true

func _disband_party() -> void:
	party_members.clear()
	member_roles.clear()
	party_leader = null
	is_raid = false

	party_disbanded.emit()

func convert_to_raid() -> bool:
	if party_members.size() > MAX_RAID_SIZE:
		return false

	is_raid = true
	return true

func convert_to_party() -> bool:
	if party_members.size() > MAX_PARTY_SIZE:
		return false

	is_raid = false
	return true

func _get_player_role(player: Node3D) -> String:
	if player.class_system:
		return player.class_system.get_role()
	return "dps"

func set_player_role(player: Node3D, role: String) -> void:
	if party_members.has(player):
		role_assignments[player] = role

func start_ready_check() -> void:
	ready_status.clear()
	for member in party_members:
		ready_status[member] = false

	ready_check_started.emit()

	# Timeout after 30 seconds
	await get_tree().create_timer(30.0).timeout
	_finalize_ready_check()

func respond_ready(player: Node3D, is_ready: bool) -> void:
	if ready_status.has(player):
		ready_status[player] = is_ready

		# Check if all responded
		var all_responded = true
		for member in party_members:
			if not ready_status.get(member, false):
				all_responded = false
				break

		if all_responded:
			_finalize_ready_check()

func _finalize_ready_check() -> void:
	var all_ready = true
	for member in party_members:
		if not ready_status.get(member, false):
			all_ready = false
			break

	ready_check_result.emit(all_ready)
	ready_status.clear()

func start_role_check() -> void:
	role_check_started.emit()

func get_tanks() -> Array[Node3D]:
	var tanks: Array[Node3D] = []
	for member in party_members:
		var role = role_assignments.get(member, member_roles.get(member, "dps"))
		if role == "tank":
			tanks.append(member)
	return tanks

func get_healers() -> Array[Node3D]:
	var healers: Array[Node3D] = []
	for member in party_members:
		var role = role_assignments.get(member, member_roles.get(member, "dps"))
		if role == "healer":
			healers.append(member)
	return healers

func get_dps() -> Array[Node3D]:
	var dps: Array[Node3D] = []
	for member in party_members:
		var role = role_assignments.get(member, member_roles.get(member, "dps"))
		if role == "dps":
			dps.append(member)
	return dps

func set_loot_method(method: int, master: Node3D = null) -> void:
	loot_method = method
	if method == 2:  # Master loot
		loot_master = master if master else party_leader

func distribute_loot(item: ItemData, source_position: Vector3) -> void:
	match loot_method:
		0: _personal_loot(item, source_position)
		1: _round_robin_loot(item, source_position)
		2: _master_loot(item, source_position)

var round_robin_index: int = 0

func _personal_loot(item: ItemData, pos: Vector3) -> void:
	# Each player has their own roll
	for member in party_members:
		if randf() < 0.25:  # 25% base chance
			_give_item_to_player(member, item)

func _round_robin_loot(item: ItemData, pos: Vector3) -> void:
	if party_members.is_empty():
		return

	round_robin_index = (round_robin_index + 1) % party_members.size()
	var recipient = party_members[round_robin_index]
	_give_item_to_player(recipient, item)

func _master_loot(item: ItemData, pos: Vector3) -> void:
	if item.rarity >= loot_threshold:
		# Show master looter UI
		pass
	else:
		_round_robin_loot(item, pos)

func _give_item_to_player(player: Node3D, item: ItemData) -> void:
	if player.has_method("receive_loot"):
		player.receive_loot(item)

func _sync_party_data() -> void:
	# Sync party state to all members (network call)
	pass

func get_party_info() -> Dictionary:
	var info = {
		"leader": party_leader,
		"members": [],
		"is_raid": is_raid,
		"loot_method": loot_method
	}

	for member in party_members:
		info.members.append({
			"player": member,
			"role": role_assignments.get(member, member_roles.get(member, "dps")),
			"health_percent": member.stats.current_health / member.stats.max_health,
			"is_online": true
		})

	return info
```

---

## Guild System

```gdscript
extends Node

signal guild_created(guild_data: Dictionary)
signal member_joined(member_id: String, rank: int)
signal member_left(member_id: String)
signal member_promoted(member_id: String, new_rank: int)
signal member_demoted(member_id: String, new_rank: int)
signal guild_message(sender: String, message: String)
signal motd_changed(new_motd: String)
signal guild_disbanded()

var guild_id: String = ""
var guild_name: String = ""
var guild_level: int = 1
var guild_xp: int = 0

var members: Dictionary = {}  # player_id -> { rank, note, joined_date, last_online }
var ranks: Array[Dictionary] = []  # { name, permissions }
var guild_bank: Array[Array] = []  # tabs of items
var bank_log: Array[Dictionary] = []
var motd: String = ""

const DEFAULT_RANKS = [
	{ "name": "Guild Master", "permissions": 0xFFFFFFFF },  # All permissions
	{ "name": "Officer", "permissions": 0b11111110 },
	{ "name": "Veteran", "permissions": 0b00011100 },
	{ "name": "Member", "permissions": 0b00001100 },
	{ "name": "Initiate", "permissions": 0b00000100 }
]

enum Permission {
	CHAT = 1,
	INVITE = 2,
	KICK = 4,
	PROMOTE = 8,
	DEMOTE = 16,
	BANK_VIEW = 32,
	BANK_WITHDRAW = 64,
	EDIT_MOTD = 128,
	EDIT_RANKS = 256,
	DISBAND = 512
}

func create_guild(founder_id: String, name: String) -> bool:
	if guild_id != "":
		return false

	guild_id = _generate_guild_id()
	guild_name = name
	ranks = DEFAULT_RANKS.duplicate(true)

	members[founder_id] = {
		"rank": 0,  # Guild Master
		"note": "Founder",
		"joined_date": Time.get_unix_time_from_system(),
		"last_online": Time.get_unix_time_from_system()
	}

	# Initialize bank tabs
	guild_bank.resize(1)
	guild_bank[0] = []

	guild_created.emit(get_guild_info())
	return true

func _generate_guild_id() -> String:
	return "guild_%d_%d" % [Time.get_unix_time_from_system(), randi()]

func invite_member(inviter_id: String, invitee_id: String) -> bool:
	if not _has_permission(inviter_id, Permission.INVITE):
		return false

	if members.has(invitee_id):
		return false

	# Send invite (network call)
	return true

func accept_invite(player_id: String) -> void:
	members[player_id] = {
		"rank": ranks.size() - 1,  # Lowest rank (Initiate)
		"note": "",
		"joined_date": Time.get_unix_time_from_system(),
		"last_online": Time.get_unix_time_from_system()
	}

	member_joined.emit(player_id, ranks.size() - 1)

func leave_guild(player_id: String) -> void:
	if not members.has(player_id):
		return

	var was_leader = members[player_id].rank == 0
	members.erase(player_id)

	member_left.emit(player_id)

	if was_leader and not members.is_empty():
		_assign_new_leader()
	elif members.is_empty():
		_disband_guild()

func kick_member(kicker_id: String, target_id: String) -> bool:
	if not _has_permission(kicker_id, Permission.KICK):
		return false

	if not members.has(target_id):
		return false

	# Can't kick higher or equal rank
	if members[target_id].rank <= members[kicker_id].rank:
		return false

	members.erase(target_id)
	member_left.emit(target_id)
	return true

func promote_member(promoter_id: String, target_id: String) -> bool:
	if not _has_permission(promoter_id, Permission.PROMOTE):
		return false

	if not members.has(target_id):
		return false

	var current_rank = members[target_id].rank
	var promoter_rank = members[promoter_id].rank

	# Can only promote to one rank below yourself
	if current_rank - 1 <= promoter_rank:
		return false

	if current_rank > 0:
		members[target_id].rank = current_rank - 1
		member_promoted.emit(target_id, members[target_id].rank)
		return true

	return false

func demote_member(demoter_id: String, target_id: String) -> bool:
	if not _has_permission(demoter_id, Permission.DEMOTE):
		return false

	if not members.has(target_id):
		return false

	var current_rank = members[target_id].rank

	# Can't demote someone of equal or higher rank
	if current_rank <= members[demoter_id].rank:
		return false

	if current_rank < ranks.size() - 1:
		members[target_id].rank = current_rank + 1
		member_demoted.emit(target_id, members[target_id].rank)
		return true

	return false

func _has_permission(player_id: String, permission: Permission) -> bool:
	if not members.has(player_id):
		return false

	var rank = members[player_id].rank
	return (ranks[rank].permissions & permission) != 0

func send_guild_message(sender_id: String, message: String) -> void:
	if not _has_permission(sender_id, Permission.CHAT):
		return

	guild_message.emit(sender_id, message)

func set_motd(setter_id: String, new_motd: String) -> bool:
	if not _has_permission(setter_id, Permission.EDIT_MOTD):
		return false

	motd = new_motd
	motd_changed.emit(motd)
	return true

func _assign_new_leader() -> void:
	# Find highest ranked online member
	var highest_rank = ranks.size()
	var new_leader_id = ""

	for member_id in members:
		if members[member_id].rank < highest_rank:
			highest_rank = members[member_id].rank
			new_leader_id = member_id

	if new_leader_id != "":
		members[new_leader_id].rank = 0

func _disband_guild() -> void:
	guild_id = ""
	guild_name = ""
	members.clear()
	ranks.clear()
	guild_bank.clear()

	guild_disbanded.emit()

func add_guild_xp(amount: int) -> void:
	guild_xp += amount

	var xp_for_next = _get_xp_for_level(guild_level + 1)
	while guild_xp >= xp_for_next:
		guild_xp -= xp_for_next
		guild_level += 1
		_unlock_guild_perks(guild_level)
		xp_for_next = _get_xp_for_level(guild_level + 1)

func _get_xp_for_level(level: int) -> int:
	return int(10000 * pow(level, 1.5))

func _unlock_guild_perks(level: int) -> void:
	# Unlock perks based on guild level
	pass

func deposit_to_bank(player_id: String, item: ItemData, tab: int) -> bool:
	if not _has_permission(player_id, Permission.BANK_VIEW):
		return false

	if tab >= guild_bank.size():
		return false

	guild_bank[tab].append(item)
	_log_bank_action(player_id, "deposit", item)
	return true

func withdraw_from_bank(player_id: String, item_index: int, tab: int) -> ItemData:
	if not _has_permission(player_id, Permission.BANK_WITHDRAW):
		return null

	if tab >= guild_bank.size() or item_index >= guild_bank[tab].size():
		return null

	var item = guild_bank[tab][item_index]
	guild_bank[tab].remove_at(item_index)
	_log_bank_action(player_id, "withdraw", item)
	return item

func _log_bank_action(player_id: String, action: String, item: ItemData) -> void:
	bank_log.append({
		"player": player_id,
		"action": action,
		"item": item.id,
		"timestamp": Time.get_unix_time_from_system()
	})

	# Keep only last 100 entries
	if bank_log.size() > 100:
		bank_log = bank_log.slice(-100)

func unlock_bank_tab() -> bool:
	if guild_bank.size() >= 8:
		return false

	guild_bank.append([])
	return true

func get_guild_info() -> Dictionary:
	return {
		"id": guild_id,
		"name": guild_name,
		"level": guild_level,
		"xp": guild_xp,
		"member_count": members.size(),
		"motd": motd,
		"ranks": ranks
	}

func get_member_list() -> Array:
	var list = []
	for member_id in members:
		list.append({
			"id": member_id,
			"rank": members[member_id].rank,
			"rank_name": ranks[members[member_id].rank].name,
			"note": members[member_id].note,
			"last_online": members[member_id].last_online
		})
	return list

func set_member_note(setter_id: String, target_id: String, note: String) -> void:
	if members.has(target_id):
		# Officers can edit any note, members can edit their own
		if _has_permission(setter_id, Permission.KICK) or setter_id == target_id:
			members[target_id].note = note

func update_last_online(player_id: String) -> void:
	if members.has(player_id):
		members[player_id].last_online = Time.get_unix_time_from_system()
```

---

## Chat System

```gdscript
extends Node

signal message_received(channel: String, sender: String, message: String, timestamp: int)
signal whisper_received(sender: String, message: String)
signal channel_joined(channel: String)
signal channel_left(channel: String)

enum Channel {
	SAY,
	YELL,
	PARTY,
	RAID,
	GUILD,
	WHISPER,
	TRADE,
	GENERAL,
	LFG
}

const CHANNEL_NAMES = {
	Channel.SAY: "Say",
	Channel.YELL: "Yell",
	Channel.PARTY: "Party",
	Channel.RAID: "Raid",
	Channel.GUILD: "Guild",
	Channel.WHISPER: "Whisper",
	Channel.TRADE: "Trade",
	Channel.GENERAL: "General",
	Channel.LFG: "LookingForGroup"
}

const CHANNEL_COLORS = {
	Channel.SAY: Color.WHITE,
	Channel.YELL: Color.RED,
	Channel.PARTY: Color.CYAN,
	Channel.RAID: Color.ORANGE,
	Channel.GUILD: Color.GREEN,
	Channel.WHISPER: Color.MAGENTA,
	Channel.TRADE: Color.YELLOW,
	Channel.GENERAL: Color.ORANGE_RED,
	Channel.LFG: Color.YELLOW_GREEN
}

var joined_channels: Array[int] = [Channel.SAY, Channel.GENERAL]
var chat_history: Dictionary = {}  # channel -> array of messages
var whisper_history: Dictionary = {}  # player_name -> array of messages
var ignore_list: Array[String] = []

const MAX_HISTORY_PER_CHANNEL = 100
const SAY_RANGE = 20.0
const YELL_RANGE = 100.0

func _ready() -> void:
	for channel in Channel.values():
		chat_history[channel] = []

func send_message(channel: int, message: String) -> void:
	if message.is_empty():
		return

	var player = get_tree().get_first_node_in_group("player")
	if not player:
		return

	var sender_name = player.character_name

	match channel:
		Channel.SAY:
			_send_local_message(channel, sender_name, message, SAY_RANGE)
		Channel.YELL:
			_send_local_message(channel, sender_name, message, YELL_RANGE)
		Channel.PARTY:
			_send_party_message(sender_name, message)
		Channel.RAID:
			_send_raid_message(sender_name, message)
		Channel.GUILD:
			_send_guild_message(sender_name, message)
		Channel.TRADE, Channel.GENERAL, Channel.LFG:
			_send_zone_message(channel, sender_name, message)

func _send_local_message(channel: int, sender: String, message: String, range: float) -> void:
	var player = get_tree().get_first_node_in_group("player")
	if not player:
		return

	# In real implementation, server broadcasts to nearby players
	_add_message(channel, sender, message)

	# Local simulation: show to all players in range
	var all_players = get_tree().get_nodes_in_group("players")
	for other in all_players:
		if player.global_position.distance_to(other.global_position) <= range:
			# Send to other player (network)
			pass

func _send_party_message(sender: String, message: String) -> void:
	var party_mgr = get_node_or_null("/root/PartyManager")
	if party_mgr and party_mgr.party_members.size() > 0:
		_add_message(Channel.PARTY, sender, message)
		# Network: send to party members

func _send_raid_message(sender: String, message: String) -> void:
	var party_mgr = get_node_or_null("/root/PartyManager")
	if party_mgr and party_mgr.is_raid:
		_add_message(Channel.RAID, sender, message)
		# Network: send to raid members

func _send_guild_message(sender: String, message: String) -> void:
	var guild_mgr = get_node_or_null("/root/GuildManager")
	if guild_mgr and guild_mgr.guild_id != "":
		_add_message(Channel.GUILD, sender, message)
		# Network: send to guild members

func _send_zone_message(channel: int, sender: String, message: String) -> void:
	_add_message(channel, sender, message)
	# Network: send to zone/server

func send_whisper(target_name: String, message: String) -> void:
	if message.is_empty():
		return

	if ignore_list.has(target_name.to_lower()):
		return

	var player = get_tree().get_first_node_in_group("player")
	if not player:
		return

	var sender_name = player.character_name

	_add_whisper(target_name, sender_name, message, true)
	# Network: send to target player

func receive_whisper(sender_name: String, message: String) -> void:
	if ignore_list.has(sender_name.to_lower()):
		return

	_add_whisper(sender_name, sender_name, message, false)
	whisper_received.emit(sender_name, message)

func _add_message(channel: int, sender: String, message: String) -> void:
	var timestamp = Time.get_unix_time_from_system()
	var entry = {
		"sender": sender,
		"message": message,
		"timestamp": timestamp
	}

	chat_history[channel].append(entry)

	# Trim history
	if chat_history[channel].size() > MAX_HISTORY_PER_CHANNEL:
		chat_history[channel] = chat_history[channel].slice(-MAX_HISTORY_PER_CHANNEL)

	message_received.emit(CHANNEL_NAMES[channel], sender, message, timestamp)

func _add_whisper(player_name: String, sender: String, message: String, is_outgoing: bool) -> void:
	var key = player_name.to_lower()
	if not whisper_history.has(key):
		whisper_history[key] = []

	var timestamp = Time.get_unix_time_from_system()
	whisper_history[key].append({
		"sender": sender,
		"message": message,
		"timestamp": timestamp,
		"outgoing": is_outgoing
	})

	if whisper_history[key].size() > MAX_HISTORY_PER_CHANNEL:
		whisper_history[key] = whisper_history[key].slice(-MAX_HISTORY_PER_CHANNEL)

func join_channel(channel: int) -> void:
	if not joined_channels.has(channel):
		joined_channels.append(channel)
		channel_joined.emit(CHANNEL_NAMES[channel])

func leave_channel(channel: int) -> void:
	if channel in [Channel.SAY, Channel.PARTY, Channel.GUILD]:
		return  # Can't leave these

	joined_channels.erase(channel)
	channel_left.emit(CHANNEL_NAMES[channel])

func ignore_player(player_name: String) -> void:
	var key = player_name.to_lower()
	if not ignore_list.has(key):
		ignore_list.append(key)

func unignore_player(player_name: String) -> void:
	ignore_list.erase(player_name.to_lower())

func is_ignored(player_name: String) -> bool:
	return ignore_list.has(player_name.to_lower())

func get_channel_history(channel: int) -> Array:
	return chat_history.get(channel, [])

func get_whisper_history(player_name: String) -> Array:
	return whisper_history.get(player_name.to_lower(), [])

func get_channel_color(channel: int) -> Color:
	return CHANNEL_COLORS.get(channel, Color.WHITE)

func format_message(channel: int, sender: String, message: String) -> String:
	var prefix = "[%s] " % CHANNEL_NAMES[channel]
	return "%s%s: %s" % [prefix, sender, message]

func parse_chat_command(input: String) -> Dictionary:
	# Parse slash commands like /say, /yell, /whisper name
	if not input.begins_with("/"):
		return { "channel": Channel.SAY, "message": input }

	var parts = input.split(" ", false, 2)
	var command = parts[0].to_lower()

	match command:
		"/s", "/say":
			return { "channel": Channel.SAY, "message": parts[1] if parts.size() > 1 else "" }
		"/y", "/yell":
			return { "channel": Channel.YELL, "message": parts[1] if parts.size() > 1 else "" }
		"/p", "/party":
			return { "channel": Channel.PARTY, "message": parts[1] if parts.size() > 1 else "" }
		"/ra", "/raid":
			return { "channel": Channel.RAID, "message": parts[1] if parts.size() > 1 else "" }
		"/g", "/guild":
			return { "channel": Channel.GUILD, "message": parts[1] if parts.size() > 1 else "" }
		"/w", "/whisper", "/tell":
			if parts.size() >= 2:
				var rest = parts[1].split(" ", false, 2)
				if rest.size() >= 2:
					return { "channel": Channel.WHISPER, "target": rest[0], "message": rest[1] }
			return { "error": "Usage: /w <name> <message>" }
		"/trade":
			return { "channel": Channel.TRADE, "message": parts[1] if parts.size() > 1 else "" }
		"/lfg":
			return { "channel": Channel.LFG, "message": parts[1] if parts.size() > 1 else "" }

	return { "error": "Unknown command: " + command }
```

---

## Inventory and Trading

```gdscript
extends Node
class_name InventoryTrading

signal item_added(item: ItemData, slot: int)
signal item_removed(item: ItemData, slot: int)
signal item_moved(from_slot: int, to_slot: int)
signal gold_changed(new_amount: int)
signal trade_requested(from_player: Node3D)
signal trade_started(partner: Node3D)
signal trade_updated(partner_offer: Dictionary)
signal trade_completed(received: Dictionary)
signal trade_cancelled()

const BAG_SLOTS = 16
const NUM_BAGS = 4
const TOTAL_SLOTS = BAG_SLOTS * NUM_BAGS  # 64 slots

var items: Array = []  # Array of ItemData or null
var equipped: Dictionary = {}  # slot_name -> ItemData
var gold: int = 0

# Trading
var trade_partner: Node3D = null
var my_offer: Dictionary = { "items": [], "gold": 0 }
var partner_offer: Dictionary = { "items": [], "gold": 0 }
var my_accepted: bool = false
var partner_accepted: bool = false

func _ready() -> void:
	items.resize(TOTAL_SLOTS)

func add_item(item: ItemData) -> int:
	# Try to stack first
	if item.max_stack > 1:
		for i in range(TOTAL_SLOTS):
			if items[i] and items[i].id == item.id:
				var can_add = items[i].max_stack - items[i].stack_count
				if can_add > 0:
					var to_add = min(can_add, item.stack_count)
					items[i].stack_count += to_add
					item.stack_count -= to_add

					if item.stack_count == 0:
						item_added.emit(items[i], i)
						return i

	# Find empty slot
	for i in range(TOTAL_SLOTS):
		if items[i] == null:
			items[i] = item
			item_added.emit(item, i)
			return i

	return -1  # Inventory full

func remove_item(slot: int) -> ItemData:
	if slot < 0 or slot >= TOTAL_SLOTS:
		return null

	var item = items[slot]
	items[slot] = null

	if item:
		item_removed.emit(item, slot)

	return item

func remove_item_by_id(item_id: String, count: int = 1) -> int:
	var removed = 0

	for i in range(TOTAL_SLOTS):
		if items[i] and items[i].id == item_id:
			var to_remove = min(items[i].stack_count, count - removed)
			items[i].stack_count -= to_remove
			removed += to_remove

			if items[i].stack_count == 0:
				items[i] = null
				item_removed.emit(null, i)

			if removed >= count:
				break

	return removed

func move_item(from_slot: int, to_slot: int) -> bool:
	if from_slot < 0 or from_slot >= TOTAL_SLOTS:
		return false
	if to_slot < 0 or to_slot >= TOTAL_SLOTS:
		return false

	var from_item = items[from_slot]
	var to_item = items[to_slot]

	# Check if can stack
	if from_item and to_item and from_item.id == to_item.id and to_item.max_stack > 1:
		var can_add = to_item.max_stack - to_item.stack_count
		var to_add = min(can_add, from_item.stack_count)

		to_item.stack_count += to_add
		from_item.stack_count -= to_add

		if from_item.stack_count == 0:
			items[from_slot] = null
	else:
		# Swap
		items[from_slot] = to_item
		items[to_slot] = from_item

	item_moved.emit(from_slot, to_slot)
	return true

func get_item(slot: int) -> ItemData:
	if slot < 0 or slot >= TOTAL_SLOTS:
		return null
	return items[slot]

func get_item_count(item_id: String) -> int:
	var count = 0
	for item in items:
		if item and item.id == item_id:
			count += item.stack_count
	return count

func has_item(item_id: String, count: int = 1) -> bool:
	return get_item_count(item_id) >= count

func equip_item(slot: int) -> bool:
	var item = items[slot]
	if not item or not item.is_equippable:
		return false

	var equip_slot = item.equipment_slot
	var old_item = equipped.get(equip_slot)

	# Unequip old item
	if old_item:
		items[slot] = old_item
	else:
		items[slot] = null

	equipped[equip_slot] = item

	# Update stats
	_recalculate_equipment_stats()

	return true

func unequip_item(equip_slot: String) -> bool:
	var item = equipped.get(equip_slot)
	if not item:
		return false

	var inv_slot = add_item(item)
	if inv_slot == -1:
		return false  # Inventory full

	equipped.erase(equip_slot)
	_recalculate_equipment_stats()

	return true

func _recalculate_equipment_stats() -> void:
	var player = get_tree().get_first_node_in_group("player")
	if player and player.stats:
		player.stats.recalculate_from_equipment(equipped)

func add_gold(amount: int) -> void:
	gold += amount
	gold_changed.emit(gold)

func remove_gold(amount: int) -> bool:
	if gold < amount:
		return false
	gold -= amount
	gold_changed.emit(gold)
	return true

func get_free_slots() -> int:
	var count = 0
	for item in items:
		if item == null:
			count += 1
	return count

# Trading System
func request_trade(target: Node3D) -> void:
	if trade_partner != null:
		return

	# Network: send trade request to target
	# For local testing, auto-accept
	target.inventory.receive_trade_request(get_tree().get_first_node_in_group("player"))

func receive_trade_request(from_player: Node3D) -> void:
	trade_requested.emit(from_player)

func accept_trade_request(from_player: Node3D) -> void:
	trade_partner = from_player
	my_offer = { "items": [], "gold": 0 }
	partner_offer = { "items": [], "gold": 0 }
	my_accepted = false
	partner_accepted = false

	trade_started.emit(trade_partner)

	# Network: notify partner

func decline_trade_request() -> void:
	# Network: notify requester
	pass

func add_item_to_trade(slot: int) -> bool:
	if trade_partner == null:
		return false

	var item = items[slot]
	if not item:
		return false

	if item.is_soulbound:
		return false

	my_offer.items.append({ "slot": slot, "item": item })
	my_accepted = false
	partner_accepted = false

	# Network: sync offer
	_sync_trade_offer()
	return true

func remove_item_from_trade(offer_index: int) -> void:
	if offer_index < my_offer.items.size():
		my_offer.items.remove_at(offer_index)
		my_accepted = false
		partner_accepted = false
		_sync_trade_offer()

func set_trade_gold(amount: int) -> void:
	if amount > gold:
		amount = gold

	my_offer.gold = amount
	my_accepted = false
	partner_accepted = false
	_sync_trade_offer()

func accept_trade() -> void:
	my_accepted = true

	# Check if both accepted
	if my_accepted and partner_accepted:
		_complete_trade()

func _sync_trade_offer() -> void:
	# Network: send offer to partner
	# Partner receives and calls receive_trade_update
	if trade_partner and trade_partner.inventory:
		trade_partner.inventory.receive_trade_update(my_offer.duplicate(true))

func receive_trade_update(offer: Dictionary) -> void:
	partner_offer = offer
	partner_accepted = false
	trade_updated.emit(partner_offer)

func receive_trade_accept() -> void:
	partner_accepted = true

	if my_accepted and partner_accepted:
		_complete_trade()

func _complete_trade() -> void:
	# Verify both parties still have items/gold
	if not _verify_trade():
		cancel_trade()
		return

	# Remove my items
	for offer_item in my_offer.items:
		remove_item(offer_item.slot)

	# Remove my gold
	remove_gold(my_offer.gold)

	# Add partner's items
	for offer_item in partner_offer.items:
		add_item(offer_item.item)

	# Add partner's gold
	add_gold(partner_offer.gold)

	var received = partner_offer.duplicate(true)

	# Clean up
	trade_partner = null
	my_offer = { "items": [], "gold": 0 }
	partner_offer = { "items": [], "gold": 0 }
	my_accepted = false
	partner_accepted = false

	trade_completed.emit(received)

func _verify_trade() -> bool:
	# Check we still have offered items
	for offer_item in my_offer.items:
		if items[offer_item.slot] != offer_item.item:
			return false

	# Check we have enough gold
	if gold < my_offer.gold:
		return false

	# Check we have room for partner's items
	var needed_slots = partner_offer.items.size()
	var freed_slots = my_offer.items.size()
	if get_free_slots() + freed_slots < needed_slots:
		return false

	return true

func cancel_trade() -> void:
	if trade_partner and trade_partner.inventory:
		trade_partner.inventory.receive_trade_cancel()

	trade_partner = null
	my_offer = { "items": [], "gold": 0 }
	partner_offer = { "items": [], "gold": 0 }
	my_accepted = false
	partner_accepted = false

	trade_cancelled.emit()

func receive_trade_cancel() -> void:
	trade_partner = null
	my_offer = { "items": [], "gold": 0 }
	partner_offer = { "items": [], "gold": 0 }
	my_accepted = false
	partner_accepted = false

	trade_cancelled.emit()
```

---

## Testing Checklist

- [ ] Party formation and role assignments work
- [ ] Loot distribution follows selected method
- [ ] Guild permissions enforce correctly
- [ ] Chat messages route to correct channels
- [ ] Trade window validates items and gold
- [ ] Inventory stacking and moving works

---

*This document covers metagame systems for MMORPGs in Godot 4.6 / 4.7. See the gameplay document for core combat, movement, and world systems.*
