class_name PopupSceneValidator
extends RefCounted
## FRAMEWORK validator (§8.3 P0-c, adjudication #14/#15) — a popup scene is wired correctly.
##
## Asserts: (1) the scene commits NO root `theme` — a committed local theme outranks the runtime
## install and would freeze that popup on one skin; (2) the controller extends PopupBase;
## (3) the contract's required role nodes (%Root, %Content, …) exist. The role name is the joint
## between behavior and presentation (§3), so a silent restructure that breaks a binding is caught
## here instead of at runtime.

## Returns { ok, errors, warnings }.
static func validate(scene_path: String, contract: PopupSkinContract) -> Dictionary:
	var errors := PackedStringArray()
	var warnings := PackedStringArray()

	if not ResourceLoader.exists(scene_path):
		errors.append("scene not found: %s" % scene_path)
		return _result(errors, warnings)

	# (1) No committed root theme — scan the scene text (authoritative; instantiate would run
	# _ready and install one). `^theme = ` matches only a committed Theme, never
	# `theme_type_variation` / `theme_override_*` (those start with `theme_`).
	if FileAccess.file_exists(scene_path):
		var text := FileAccess.get_file_as_string(scene_path)
		var re := RegEx.new()
		re.compile("(?m)^theme = ")
		if re.search(text) != null:
			errors.append("scene commits a local `theme` (blocks runtime skin swap) — remove it: %s" % scene_path)

	var packed: PackedScene = load(scene_path)
	if packed == null:
		errors.append("failed to load PackedScene: %s" % scene_path)
		return _result(errors, warnings)

	# Instantiate WITHOUT entering the tree (so _ready does not run), inspect, then free.
	var inst := packed.instantiate()
	if inst == null:
		errors.append("failed to instantiate: %s" % scene_path)
		return _result(errors, warnings)

	# (2) Controller extends PopupBase.
	if not (inst is PopupBase):
		errors.append("root controller does not extend PopupBase: %s" % scene_path)

	# (3) Required role nodes present.
	for role in contract.component_required_roles("PopupBase"):
		if _find_named(inst, role) == null:
			errors.append("missing required role node '%%%s' in %s" % [role, scene_path])

	inst.free()
	return _result(errors, warnings)


## Depth-first search for a node named `node_name` (the role). Returns it or null.
static func _find_named(root: Node, node_name: String) -> Node:
	if root.name == node_name:
		return root
	for child in root.get_children():
		var found := _find_named(child, node_name)
		if found != null:
			return found
	return null


static func _result(errors: PackedStringArray, warnings: PackedStringArray) -> Dictionary:
	return {"ok": errors.is_empty(), "errors": errors, "warnings": warnings}
