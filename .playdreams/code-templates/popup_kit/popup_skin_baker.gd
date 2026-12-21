@tool
class_name PopupSkinBaker
extends RefCounted
## FRAMEWORK — EDITOR-ONLY baker (adjudication #8). Bakes a PopupSkin → a plain `theme.gen.tres`
## on disk for in-editor preview + no-code consumers.
##
## HARD RULE: it NEVER runs at runtime. Exported games cannot write res://, so every entry point
## is guarded by `Engine.is_editor_hint()`. The runtime composer (PopupSkinComposer / UISkin)
## composes purely in memory; only this editor tool touches disk.

## Bake one skin to `<skin_dir>/theme.gen.tres`. No-op (returns false) outside the editor.
## Returns true on a successful save.
static func bake_skin(skin: PopupSkin, out_path: String, contract: PopupSkinContract = null, profile: PopupLayoutProfile = null) -> bool:
	if not Engine.is_editor_hint():
		push_error("PopupSkinBaker.bake_skin refused: not in the editor (res:// is read-only at runtime).")
		return false
	if skin == null:
		push_error("PopupSkinBaker.bake_skin: null skin")
		return false
	var c := contract
	if c == null:
		c = PopupSkinContract.load_default()
	var theme := PopupSkinComposer.new().compose(skin, c, profile)
	var err := ResourceSaver.save(theme, out_path)
	if err != OK:
		push_error("PopupSkinBaker.bake_skin: save failed (%d) → %s" % [err, out_path])
		return false
	print("PopupSkinBaker: baked %s → %s" % [skin.id, out_path])
	return true


## Bake every skin listed in the registry, each to its own folder's theme.gen.tres.
## Editor-only; returns the number baked.
static func bake_all(registry_path: String = "res://ui/skins/skins.json") -> int:
	if not Engine.is_editor_hint():
		push_error("PopupSkinBaker.bake_all refused: not in the editor.")
		return 0
	if not FileAccess.file_exists(registry_path):
		return 0
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(registry_path))
	if typeof(parsed) != TYPE_DICTIONARY:
		return 0
	var contract := PopupSkinContract.load_default()
	var profile: PopupLayoutProfile = null
	var pp := String((parsed as Dictionary).get("profile", ""))
	if not pp.is_empty() and ResourceLoader.exists(pp):
		var r: Resource = load(pp)
		if r is PopupLayoutProfile:
			profile = r
	var baked := 0
	for entry in (parsed as Dictionary).get("skins", []):
		if typeof(entry) != TYPE_DICTIONARY or not entry.has("path"):
			continue
		var path := String(entry["path"])
		if not ResourceLoader.exists(path):
			continue
		var skin: Resource = load(path)
		if not (skin is PopupSkin):
			continue
		var out_path := path.get_base_dir().path_join("theme.gen.tres")
		if bake_skin(skin, out_path, contract, profile):
			baked += 1
	return baked
