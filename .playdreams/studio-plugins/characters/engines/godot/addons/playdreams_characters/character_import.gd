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
