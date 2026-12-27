@tool
extends EditorScenePostImport

# Only the current binding gets metadata. Older digest files may coexist.
func _post_import(scene: Node) -> Object:
	var source := get_source_file()
	var folder := source.get_base_dir()
	var character_id := folder.get_file()
	var root := folder.get_base_dir()
	var manifest_path := root.path_join("manifest.json")
	var manifest: Variant = JSON.parse_string(FileAccess.get_file_as_string(manifest_path))
	# Schema 1 and 2 both import; the v2 fields (sockets, loadouts, springs, face) are optional.
	if not manifest is Dictionary or (manifest.get("schemaVersion") != 1 and manifest.get("schemaVersion") != 2):
		push_error("Invalid character manifest at " + manifest_path)
		return null

	var entry := _record(_record(manifest, "characters"), character_id)
	var model := _record(_record(entry, "files"), "default")
	var relative_path := character_id.path_join(source.get_file())
	if model.get("path") != relative_path:
		push_warning("No active character binding for " + source)
		return scene

	var digest := FileAccess.get_sha256(source)
	var expected := character_id + "." + digest + ".glb"
	if digest.is_empty() or model.get("sha256") != digest or source.get_file() != expected:
		push_error("Character digest mismatch for " + source)
		return null
	if not _valid_entry(entry) or model.get("decoders") != []:
		push_error("Unsupported character entry for " + source)
		return null

	scene.set_meta("playdreams_character", character_id)
	scene.set_meta("playdreams_revision", entry["rev"])
	scene.set_meta("playdreams_outfit", entry["outfitRev"])
	scene.set_meta("playdreams_sha256", digest)
	scene.set_meta("playdreams_clips", PackedStringArray(entry["clips"]))
	_restore_positions(scene, source)
	# Preserve the original node binding even when the importer renames a mesh.
	var document := _read_glb(source)
	var atlas := _baked_atlas(document)
	if not atlas.is_empty():
		scene.set_meta("playdreams_eye_atlas", atlas)
	var track := _record(_record(document, "extras"), "headOffset")
	if not track.is_empty():
		var nodes: Array = document.get("nodes", [])
		var joint := int(track.get("node", -1))
		if joint >= 0 and joint < nodes.size() and track.get("node") == joint:
			for skin in document.get("skins", []):
				if joint in skin.get("joints", []).map(_as_int):
					scene.set_meta("playdreams_head_offset", track)
					break
	if manifest["schemaVersion"] == 2:
		_set_v2_metas(scene, entry)
	return scene


# Godot's import removes position keys that it finds small, in the rig's own unit. Under a x100 armature
# (usual for Blender and FBX files) that is centimetres of body movement. The keys come back from the GLB,
# read here by Godot itself. A retargeted or rescaled rig is only compared. A loss that stays is reported.
const CLOSE := 0.00005  # metres in the game: a movement this near to the GLB's is the same
const SEEN := 0.001     # metres in the game: a loss from here on is reported

func _restore_positions(scene: Node, source: String) -> void:
	var players := scene.find_children("*", "AnimationPlayer", true, false)
	if players.is_empty():
		return
	var state := GLTFState.new()
	state.set("handle_binary_image", 0)  # discard: only the clips are wanted
	var document := GLTFDocument.new()
	var whole: Node = null
	if document.append_from_file(source, state) == OK:
		whole = document.generate_scene(state, 120)  # 24, 30 and 60 frames a second all fall on it
	if whole == null:
		push_warning("PlayDreams: the clips of " + source + " could not be compared with the GLB. Small body movements may be missing.")
		return
	var player: AnimationPlayer = players[0]
	var problems := PackedStringArray()
	for from: AnimationPlayer in whole.find_children("*", "AnimationPlayer", true, false):
		for clip_name in from.get_animation_list():
			var kept := _imported_name(player, clip_name)
			var why := "not found after the import"
			if not kept.is_empty():
				why = _copy_positions(from, clip_name, player.get_animation(kept))
			if not why.is_empty():
				problems.append(clip_name + " (" + why + ")")
	whole.free()
	if not problems.is_empty():
		push_warning("PlayDreams: small body movements may be missing in " + source + ": "
			+ ", ".join(problems) + ". If one of these clips looks stiffer than in the studio, ask Claude to check this file's import settings (Optimizer, retargeting).")


# Godot turns "Run-loop", "Run_loop", "Run$cycle" and "Run-loop2" into a looping "Run" or "Run2".
func _imported_name(player: AnimationPlayer, clip_name: String) -> String:
	if player.has_animation(clip_name):
		return clip_name
	var number := RegEx.create_from_string("[0-9.\\s]*$").search(clip_name).get_string()
	var body := clip_name.left(clip_name.length() - number.length())
	for word in ["loop_mode", "loop", "cycle"]:
		var short := body.replacen("$" + word, "")
		if short == body and (body.to_lower().ends_with("-" + word) or body.to_lower().ends_with("_" + word)):
			short = body.left(-word.length() - 1)
		if short != body and player.has_animation(short + number):
			return short + number
	return ""


# -> why a movement could not be compared, or "".
func _copy_positions(player: AnimationPlayer, clip_name: String, to: Animation) -> String:
	var from := player.get_animation(clip_name)
	if not is_equal_approx(from.length, to.length):
		return "another length"
	var why := ""
	for track in from.get_track_count():
		if from.track_get_type(track) != Animation.TYPE_POSITION_3D or from.track_get_key_count(track) == 0:
			continue
		var path := from.track_get_path(track)
		var metre := 1.0 / _scale_of(player.get_node(player.root_node), path)
		var target := to.find_track(path, Animation.TYPE_POSITION_3D)
		var start: Vector3 = from.track_get_key_value(track, 0)
		if target < 0 or to.track_get_key_count(target) == 0:
			if _farthest(from, track, func(_time: float) -> Vector3: return start) > SEEN * metre:
				why = _unless_moved(from, track, to, metre)
			continue
		var now := func(time: float) -> Vector3: return to.position_track_interpolate(target, time)
		if _farthest(from, track, now) <= CLOSE * metre:
			continue
		if start.distance_to(now.call(0.0)) > 0.001 + start.length() * 0.001 or to.track_is_compressed(target):
			why = _unless_moved(from, track, to, metre)
			continue
		for key in range(to.track_get_key_count(target) - 1, -1, -1):
			to.track_remove_key(target, key)
		for key in _needed_keys(from, track, CLOSE * metre):
			to.position_track_insert_key(target, from.track_get_key_time(track, key), from.track_get_key_value(track, key))
	return why


# Retargeting and root scale rename, turn and resize a track: does one still make the same movement?
func _unless_moved(from: Animation, track: int, to: Animation, metre: float) -> String:
	var start: Vector3 = from.track_get_key_value(track, 0)
	var most := 0
	var far := 0.0
	for key in from.track_get_key_count(track):
		var moved: float = start.distance_to(from.track_get_key_value(track, key))
		if moved > far:
			far = moved
			most = key
	for other in to.get_track_count():
		if to.track_get_type(other) != Animation.TYPE_POSITION_3D or to.track_get_key_count(other) == 0:
			continue
		var begin := to.position_track_interpolate(other, 0.0)
		var size := begin.distance_to(to.position_track_interpolate(other, from.track_get_key_time(track, most))) / far
		if size > 0.0 and range(from.track_get_key_count(track)).all(func(key: int) -> bool:
				var moved := begin.distance_to(to.position_track_interpolate(other, from.track_get_key_time(track, key)))
				return absf(moved / size - start.distance_to(from.track_get_key_value(track, key))) < SEEN * metre):
			return ""
	return "movement of " + String(from.track_get_path(track).get_concatenated_subnames())


func _farthest(from: Animation, track: int, other: Callable) -> float:
	var far := 0.0
	for key in from.track_get_key_count(track):
		far = maxf(far, other.call(from.track_get_key_time(track, key)).distance_to(from.track_get_key_value(track, key)))
	return far


# The keys that keep the movement within `close`, when the rest lie on the straight lines between them.
func _needed_keys(from: Animation, track: int, close: float) -> Array:
	var last := from.track_get_key_count(track) - 1
	var needed := {0: true, last: true}
	var spans := [[0, last]]
	while not spans.is_empty():
		var span: Array = spans.pop_back()
		var start: Vector3 = from.track_get_key_value(track, span[0])
		var end: Vector3 = from.track_get_key_value(track, span[1])
		var begin := from.track_get_key_time(track, span[0])
		var time := from.track_get_key_time(track, span[1]) - begin
		var far := close
		var worst := -1
		for key in range(span[0] + 1, span[1]):
			var on_line := start.lerp(end, (from.track_get_key_time(track, key) - begin) / time)
			var off := on_line.distance_to(from.track_get_key_value(track, key))
			if off > far:
				far = off
				worst = key
		if worst > 0:
			needed[worst] = true
			spans.append_array([[span[0], worst], [worst, span[1]]])
	var keys := needed.keys()
	keys.sort()
	return keys


# How large one unit of this track is in the game.
func _scale_of(root: Node, path: NodePath) -> float:
	var node := root.get_node_or_null(NodePath(path.get_concatenated_names()))
	var size := 1.0
	if node is Skeleton3D:
		var bone: int = node.find_bone(path.get_concatenated_subnames())
		while bone >= 0:
			bone = node.get_bone_parent(bone)
			if bone >= 0:
				size *= _largest(node.get_bone_rest(bone).basis)
	elif node != null:
		node = node.get_parent()
	while node is Node3D:
		size *= _largest(node.transform.basis)
		node = node.get_parent()
	return maxf(size, 0.000001)


func _largest(basis: Basis) -> float:
	var size := basis.get_scale().abs()
	return maxf(size.x, maxf(size.y, size.z))


# v2 only: the reviewed sockets, loadouts, springs and face clips, as the manifest carries them.
# PlayDreamsCharacterLoadout and PlayDreamsCharacterSprings validate them against the skeleton.
func _set_v2_metas(scene: Node, entry: Dictionary) -> void:
	var fields := {
		"sockets": ["playdreams_sockets", TYPE_DICTIONARY],
		"loadouts": ["playdreams_loadouts", TYPE_DICTIONARY],
		"springs": ["playdreams_springs", TYPE_ARRAY],
		"faceClips": ["playdreams_face_clips", TYPE_ARRAY],
		"defaultLoadout": ["playdreams_default_loadout", TYPE_STRING],
	}
	for field: String in fields:
		var spec: Array = fields[field]
		var value: Variant = entry.get(field)
		if value != null and typeof(value) == spec[1]:
			scene.set_meta(spec[0], value)


func _read_glb(source: String) -> Dictionary:
	var file := FileAccess.open(source, FileAccess.READ)
	file.seek(12)
	var length := file.get_32()
	if file.get_32() != 0x4e4f534a or length > file.get_length() - 20:
		return {}
	return JSON.parse_string(file.get_buffer(length).get_string_from_utf8())


func _baked_atlas(document: Dictionary) -> Dictionary:
	var nodes: Array = document.get("nodes", [])
	for index in nodes.size():
		var atlas := _record(_record(nodes[index], "extras"), "eyeAtlas")
		if atlas.has("playback"):
			return {"node": index, "name": nodes[index].get("name", ""), "atlas": atlas}
	return {}


# JSON numbers parse as float, and Array.has() never matches the int joint against a float.
func _as_int(value: Variant) -> int:
	return int(value)


func _record(parent: Dictionary, field: String) -> Dictionary:
	var value: Variant = parent.get(field)
	return value if value is Dictionary else {}


func _valid_entry(entry: Dictionary) -> bool:
	for field in ["rev", "outfitRev", "approval"]:
		if not entry.get(field) is String or entry[field].is_empty():
			return false
	if not entry.get("clips") is Array:
		return false
	for clip in entry["clips"]:
		if not clip is String:
			return false
	return true
