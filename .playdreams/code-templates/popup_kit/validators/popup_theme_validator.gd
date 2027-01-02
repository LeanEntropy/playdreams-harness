class_name PopupThemeValidator
extends RefCounted
## FRAMEWORK validator (§8.3 P0-a) — the composed-Theme item-matrix + ONLY-Popup*-types check.
##
## Asserts, against the contract: (1) every promised item of every Popup* type actually resolves
## in the composed Theme — every interactive type carries its FULL state matrix (self-containment,
## adjudication #11); (2) the Theme contains ONLY Popup* types — no base Control/Button/Label or
## default items leak in (adjudication #3), which would otherwise clobber main.tres for the subtree.

## Returns { ok: bool, errors: PackedStringArray, warnings: PackedStringArray }.
static func validate(theme: Theme, contract: PopupSkinContract) -> Dictionary:
	var errors := PackedStringArray()
	var warnings := PackedStringArray()
	if theme == null:
		errors.append("theme is null")
		return _result(errors, warnings)
	if contract == null or not contract.is_loaded():
		errors.append("contract not loaded")
		return _result(errors, warnings)

	# (1) Item matrix — every promised item present per type.
	for type_id in contract.type_ids():
		for sb in contract.promised_styleboxes(type_id):
			if not theme.has_stylebox(sb, type_id):
				errors.append("missing stylebox %s/%s" % [type_id, sb])
		for col in contract.promised_colors(type_id):
			if not theme.has_color(col, type_id):
				errors.append("missing color %s/%s" % [type_id, col])

	# (2) Only Popup* types — no base/default leak.
	for type_id in _all_types(theme):
		if not type_id.begins_with("Popup"):
			errors.append("non-Popup type leaked into composed theme: '%s'" % type_id)

	return _result(errors, warnings)


## Every type carrying any item of any kind (the union across all item categories).
static func _all_types(theme: Theme) -> PackedStringArray:
	var seen := {}
	var lists := [
		theme.get_stylebox_type_list(),
		theme.get_color_type_list(),
		theme.get_constant_type_list(),
		theme.get_font_type_list(),
		theme.get_font_size_type_list(),
		theme.get_icon_type_list(),
		theme.get_type_list(),
	]
	for lst in lists:
		for t in lst:
			seen[String(t)] = true
	var out := PackedStringArray()
	for k in seen.keys():
		out.append(String(k))
	return out


static func _result(errors: PackedStringArray, warnings: PackedStringArray) -> Dictionary:
	return {"ok": errors.is_empty(), "errors": errors, "warnings": warnings}
