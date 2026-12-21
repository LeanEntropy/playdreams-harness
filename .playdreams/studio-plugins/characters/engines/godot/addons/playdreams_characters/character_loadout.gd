class_name PlayDreamsCharacterLoadout
extends Node3D

## Sockets and loadouts of one published character (manifest v2).
## setup() adds one BoneAttachment3D per socket under the skeleton, named "Socket_<socket>", with an
## "Offset" Node3D at the socket's bone-local pos/quat; apply_loadout() puts each item scene under it.
## items_root is the export folder that holds manifest.json; item GLBs resolve through its "items".

signal loadout_changed(loadout_name: StringName)

const ITEM_PATH := "^items/[a-z][a-z0-9-]{0,47}[.][a-f0-9]{64}[.]glb$"
const SOCKET_NAME := "^([a-z][a-z0-9_]{0,31}|hand_R|hand_L)$"
const MODES: Array[String] = ["free", "carry", "reserved"]

var _offsets: Dictionary = {}
var _attachments: Array[BoneAttachment3D] = []
var _loadouts: Dictionary = {}
var _items: Dictionary = {}
var _items_root := ""
var _current: StringName = &""


func setup(skeleton: Skeleton3D, manifest_entry: Dictionary, items_root: String) -> bool:
	_clear()
	if not is_instance_valid(skeleton):
		return false
	var sockets: Variant = manifest_entry.get("sockets", {})
	var loadouts: Variant = manifest_entry.get("loadouts", {})
	if not sockets is Dictionary or not loadouts is Dictionary:
		return false
	var socket_name := RegEx.create_from_string(SOCKET_NAME)
	for socket: Variant in sockets:
		var spec: Variant = sockets[socket]
		if not socket is String or socket_name.search(socket) == null or not _valid_socket(spec, skeleton):
			_clear()
			return false
		_add_socket(skeleton, socket, spec)
	for loadout_name: Variant in loadouts:
		if not loadout_name is String or not _valid_loadout(loadouts[loadout_name], sockets):
			_clear()
			return false
	_loadouts = loadouts.duplicate(true)
	_items = _read_items(items_root)
	_items_root = items_root
	var fallback: Variant = manifest_entry.get("defaultLoadout")
	if fallback is String and _loadouts.has(fallback):
		return apply_loadout(StringName(fallback))
	return true


func apply_loadout(loadout_name: StringName) -> bool:
	var key := String(loadout_name)
	if not _loadouts.has(key):
		return false
	var scenes: Array[Dictionary] = []
	var loadout: Dictionary = _loadouts[key]
	if loadout["mode"] == "carry":
		for entry: Dictionary in loadout["items"]:
			var scene := _item_scene(entry)
			if scene == null:
				return false
			scenes.append({"socket": entry["socket"], "scene": scene})
	for offset: Node3D in _offsets.values():
		for child: Node in offset.get_children():
			offset.remove_child(child)
			child.queue_free()
	for placed: Dictionary in scenes:
		var packed: PackedScene = placed["scene"]
		var offset_node: Node3D = _offsets[placed["socket"]]
		offset_node.add_child(packed.instantiate())
	_current = loadout_name
	loadout_changed.emit(loadout_name)
	return true


func current_loadout() -> StringName:
	return _current


func socket_offset(socket: String) -> Node3D:
	return _offsets.get(socket)


func _notification(what: int) -> void:
	if what == NOTIFICATION_PREDELETE:
		_clear()


func _add_socket(skeleton: Skeleton3D, socket: String, spec: Dictionary) -> void:
	var attachment := BoneAttachment3D.new()
	attachment.name = "Socket_" + socket
	skeleton.add_child(attachment)
	attachment.bone_name = spec["bone"]
	var offset := Node3D.new()
	offset.name = "Offset"
	var pos: Array = spec["pos"]
	var quat: Array = spec["quat"]
	offset.position = Vector3(pos[0], pos[1], pos[2])
	offset.quaternion = Quaternion(quat[0], quat[1], quat[2], quat[3]).normalized()
	attachment.add_child(offset)
	_attachments.append(attachment)
	_offsets[socket] = offset


func _valid_socket(spec: Variant, skeleton: Skeleton3D) -> bool:
	if not spec is Dictionary:
		return false
	var bone: Variant = spec.get("bone")
	if not bone is String or skeleton.find_bone(bone) < 0:
		return false
	return _numbers(spec.get("pos"), 3) and _numbers(spec.get("quat"), 4)


func _valid_loadout(loadout: Variant, sockets: Dictionary) -> bool:
	if not loadout is Dictionary or not loadout.get("mode") in MODES or not loadout.get("items") is Array:
		return false
	var used: Dictionary = {}
	for entry: Variant in loadout["items"]:
		if not entry is Dictionary:
			return false
		var socket: Variant = entry.get("socket")
		if not socket is String or not sockets.has(socket) or used.has(socket):
			return false
		if not entry.get("item") is String or not entry.get("itemRev") is String:
			return false
		used[socket] = true
	return true


func _numbers(value: Variant, count: int) -> bool:
	if not value is Array or value.size() != count:
		return false
	for component: Variant in value:
		if not (component is float or component is int):
			return false
	return true


func _read_items(root: String) -> Dictionary:
	var path := root.path_join("manifest.json")
	if not FileAccess.file_exists(path):
		return {}
	var manifest: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	if not manifest is Dictionary or manifest.get("schemaVersion") != 2 or not manifest.get("items") is Dictionary:
		return {}
	return manifest["items"]


# The loadout pins the reviewed item revision; a different published item is refused.
func _item_scene(entry: Dictionary) -> PackedScene:
	var item: Variant = _items.get(entry["item"])
	if not item is Dictionary or item.get("rev") != entry["itemRev"] or not item.get("path") is String:
		return null
	if RegEx.create_from_string(ITEM_PATH).search(item["path"]) == null:
		return null
	var path := _items_root.path_join(item["path"])
	if not ResourceLoader.exists(path):
		return null
	return load(path) as PackedScene  # validate-allow: security/resource-load-variable (ITEM_PATH-checked manifest path under items_root)


func _clear() -> void:
	for attachment in _attachments:
		if is_instance_valid(attachment):
			var holder := attachment.get_parent()
			if holder != null:
				holder.remove_child(attachment)
			attachment.queue_free()
	_attachments.clear()
	_offsets.clear()
	_loadouts.clear()
	_items.clear()
	_current = &""
