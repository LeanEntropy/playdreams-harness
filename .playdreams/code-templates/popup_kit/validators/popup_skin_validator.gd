class_name PopupSkinValidator
extends RefCounted
## FRAMEWORK validator (§8.3 P0-b, adjudication #19) — each contract slot is resolvable, and any
## explicit texture passes lightweight import checks.
##
## Resolvable = one of the fallback tiers can produce a box: explicit skin texture, OR a procedural
## fill (skin surface_tint, else the contract's default palette fill). A slot with none is an error
## (it would drop to the framework emergency grey — a partial skin still RUNS, but the validator
## flags the gap). Never checks against another skin's art (locked decision 2).

## Returns { ok, errors, warnings, resolvable: {slot: "texture"|"procedural"|"emergency"} }.
static func validate(skin: PopupSkin, contract: PopupSkinContract) -> Dictionary:
	var errors := PackedStringArray()
	var warnings := PackedStringArray()
	var resolvable := {}
	if skin == null:
		errors.append("skin is null")
		return _result(errors, warnings, resolvable)
	if contract == null or not contract.is_loaded():
		errors.append("contract not loaded")
		return _result(errors, warnings, resolvable)

	for slot_id in contract.slot_ids():
		var slot := StringName(slot_id)
		var tex := skin.texture_for(slot)
		if tex != null:
			resolvable[slot_id] = "texture"
			_check_texture(slot_id, tex, skin, contract, errors, warnings)
		elif skin.surface_tint_for(slot).a > 0.0 or contract.slot_has_proc_fill(slot_id):
			resolvable[slot_id] = "procedural"
		else:
			resolvable[slot_id] = "emergency"
			errors.append("slot '%s' has no texture and no procedural fill (would use emergency grey)" % slot_id)

	return _result(errors, warnings, resolvable)


static func _check_texture(slot_id: String, tex: Texture2D, skin: PopupSkin, contract: PopupSkinContract, errors: PackedStringArray, warnings: PackedStringArray) -> void:
	var size := tex.get_size()
	if size.x <= 0.0 or size.y <= 0.0:
		errors.append("slot '%s' texture has zero size" % slot_id)
		return
	# The DRAWN nine-slice / pill margins (the skin's per-slot override, else the contract default — the
	# same lookup the composer uses) must fit inside the source art (l+r <= w, t+b <= h).
	var m: Vector4i = skin.margins.get(StringName(slot_id), contract.slot_margins(slot_id))
	if contract.slot_kind(slot_id) != "sprite":
		if float(m.x + m.z) > size.x:
			errors.append("slot '%s' h-margins (%d+%d) exceed texture width %d" % [slot_id, m.x, m.z, int(size.x)])
		if float(m.y + m.w) > size.y:
			errors.append("slot '%s' v-margins (%d+%d) exceed texture height %d" % [slot_id, m.y, m.w, int(size.y)])
	# Lightweight import sanity — the source should be a real 2D texture resource.
	if not (tex is CompressedTexture2D or tex is ImageTexture or tex is PortableCompressedTexture2D):
		warnings.append("slot '%s' texture is a %s (expected an imported 2D texture)" % [slot_id, tex.get_class()])


static func _result(errors: PackedStringArray, warnings: PackedStringArray, resolvable: Dictionary) -> Dictionary:
	return {"ok": errors.is_empty(), "errors": errors, "warnings": warnings, "resolvable": resolvable}
