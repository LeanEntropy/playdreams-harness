class_name PlayDreamsCharacterExtensions
extends RefCounted

## The saved settings of the game's own effects (Game look in the studio), read from manifest.json
## while the game runs. They are never stored on the imported scene, so a publish that changed only a
## value reaches the game without a new import. An exported game needs *.json in the export preset's
## non-resource filter.


## Every value of one extension, or an empty Dictionary. Numbers arrive as float.
static func values(character_id: String, extension_id: String, export_root := "res://characters") -> Dictionary:
	var path := export_root.path_join("manifest.json")
	if not FileAccess.file_exists(path):
		return {}
	var node: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	for key: String in ["characters", character_id, "extensions", extension_id, "values"]:
		if not node is Dictionary:
			return {}
		node = node.get(key)
	return node if node is Dictionary else {}
