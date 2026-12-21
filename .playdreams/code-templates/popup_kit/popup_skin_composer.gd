class_name PopupSkinComposer
extends RefCounted
## FRAMEWORK — the pure, runtime composer: a PopupSkin → a self-contained Theme of ONLY Popup* types.
##
## PURE and in-memory (§1.4): it NEVER writes res:// — baking to disk is the editor-only
## PopupSkinBaker. Deterministic given (skin, contract) so it is golden-file testable.
##
## Per-slot fallback precedence is EXACT and never crosses skins (locked decision 2):
##   1. explicit skin texture            → StyleBoxTexture
##   2. procedural StyleBoxFlat from THIS skin's palette/tokens (skin surface_tint, else contract default)
##   3. framework emergency StyleBoxFlat (neutral grey)
## A skin is NEVER filled from another skin's art.

## Compose the live Theme popups install. `profile` is optional — when present it supplies
## label font sizes (framework carries no fixed px; metrics are game data).
func compose(skin: PopupSkin, contract: PopupSkinContract, profile: PopupLayoutProfile = null) -> Theme:
	var theme := Theme.new()
	if skin == null or contract == null or not contract.is_loaded():
		push_error("PopupSkinComposer.compose: null skin or unloaded contract")
		return theme
	for type_id in contract.type_ids():
		_compose_type(theme, skin, contract, profile, type_id)
	_apply_icons(theme, skin)
	return theme


## Icon registry: every role in the skin's icon_overrides is published on the PopupIcons type so a
## ThemedIcon child can fetch it by role (get_theme_icon(role, &"PopupIcons")). The two tint colours
## travel alongside so content icons (icon_tint) and chrome glyphs (glyph_tint) modulate per skin.
## Icons come ONLY from the skin (no framework/game paths here) — a skin owns its glyph set.
func _apply_icons(theme: Theme, skin: PopupSkin) -> void:
	for role in skin.icon_overrides:
		var tex: Texture2D = skin.icon_overrides[role]
		if tex != null:
			theme.set_icon(role, &"PopupIcons", tex)
	theme.set_color(&"icon_tint", &"PopupIcons", skin.icon_tint)
	theme.set_color(&"glyph_tint", &"PopupIcons", skin.glyph_tint)


func _compose_type(theme: Theme, skin: PopupSkin, contract: PopupSkinContract, profile: PopupLayoutProfile, type_id: String) -> void:
	# Register the variation base (e.g. PopupClose → Button) — WITHOUT this a control's
	# theme_type_variation never enters the lookup chain and silently resolves main.tres instead.
	# This maps only the variation name; it never adds items to the base type, so the composed theme
	# still contains ONLY Popup* item types (the only-Popup* validator stays green).
	var base := contract.type_base(type_id)
	if base != "":
		theme.set_type_variation(StringName(type_id), StringName(base))
	if contract.type_is_interactive(type_id):
		for state in contract.state_matrix():
			var slot := contract.type_state_slot(type_id, state)
			var tint := _state_tint(skin, contract, state)
			theme.set_stylebox(state, type_id, _resolve_stylebox(skin, contract, slot, tint))
		_apply_text(theme, skin, contract, profile, type_id)
	elif contract.type_is_label(type_id):
		_apply_text(theme, skin, contract, profile, type_id)
	else:
		# Non-interactive panel type: one `panel` stylebox.
		var sb: StyleBox
		if contract.type_style_source(type_id) == "flat":
			var col := skin.palette_color(StringName(contract.type_palette_fill(type_id)), Color(0, 0, 0, 0.55))
			sb = _flat(col, col, 0, 0, contract)
		else:
			sb = _resolve_stylebox(skin, contract, contract.type_slot(type_id), Color.WHITE)
		theme.set_stylebox("panel", type_id, sb)
		_apply_text(theme, skin, contract, profile, type_id)


## Fonts + text colors for any type that carries text. Font sizes come from the profile (px is
## game data); colors from the skin palette. All opportunistic — the matrix only *requires* the
## label `font_color`, which is always produced from the palette.
func _apply_text(theme: Theme, skin: PopupSkin, contract: PopupSkinContract, profile: PopupLayoutProfile, type_id: String) -> void:
	var font_role := contract.type_font_role(type_id)
	if font_role != "":
		var f := skin.font_for(StringName(font_role))
		if f != null:
			theme.set_font("font", type_id, f)
	var scale_key := contract.type_scale_key(type_id)
	if profile != null and scale_key != "":
		var px := profile.type_scale(StringName(scale_key))
		if px > 0:
			theme.set_font_size("font_size", type_id, px)
	var text_key := contract.type_text_color_key(type_id)
	if text_key != "":
		theme.set_color("font_color", type_id, skin.palette_color(StringName(text_key)))
	var outline_key := contract.type_outline_color_key(type_id)
	if outline_key != "":
		theme.set_color("font_outline_color", type_id, skin.palette_color(StringName(outline_key)))
	var osize := contract.type_outline_size(type_id)
	if osize > 0:
		theme.set_constant("outline_size", type_id, osize)


# --- Per-slot resolution (the fallback ladder) ----------------------------

func _resolve_stylebox(skin: PopupSkin, contract: PopupSkinContract, slot_id: String, tint: Color) -> StyleBox:
	if slot_id.is_empty():
		return emergency_stylebox(contract)
	var slot := StringName(slot_id)
	# Tier 1 — explicit skin texture.
	var tex := skin.texture_for(slot)
	if tex != null:
		return _texture_box(tex, skin, contract, slot_id, tint)
	# Tier 2 — procedural StyleBoxFlat from THIS skin's palette/tokens.
	var fill := skin.surface_tint_for(slot)
	if fill.a <= 0.0:
		fill = contract.slot_proc_fill(slot_id)
	if fill.a > 0.0:
		return _flat_from_slot(skin, contract, slot_id, fill, tint)
	# Tier 3 — framework emergency.
	return emergency_stylebox(contract)


## Procedural StyleBoxFlat honouring per-slot skin overrides: border colour, per-side border widths
## (a zero side drops that edge), and per-corner radii (top-only header, bottom-only footer). Falls
## back to the contract's uniform border/radius when the skin declares no override. `tint` is the
## per-state modulate (multiplied into fill + border so hover/pressed/disabled need no extra art).
func _flat_from_slot(skin: PopupSkin, contract: PopupSkinContract, slot_id: String, fill: Color, tint: Color) -> StyleBoxFlat:
	var slot := StringName(slot_id)
	var sb := StyleBoxFlat.new()
	sb.bg_color = _apply_tint(fill, tint)
	# Border colour — skin override, else contract default.
	var border := skin.border_tint_for(slot)
	if border.a <= 0.0:
		border = contract.slot_proc_border(slot_id)
	# Border widths [l,t,r,b] — skin override, else uniform contract width on every side.
	var bw := skin.border_widths_for(slot)
	if bw.x < 0:
		var uw := contract.slot_proc_border_w(slot_id)
		bw = Vector4i(uw, uw, uw, uw)
	if border.a > 0.0:
		sb.border_color = _apply_tint(border, tint)
		sb.border_width_left = maxi(0, bw.x)
		sb.border_width_top = maxi(0, bw.y)
		sb.border_width_right = maxi(0, bw.z)
		sb.border_width_bottom = maxi(0, bw.w)
	# Corner radii [tl,tr,br,bl] — skin override, else uniform contract radius on every corner.
	var cr := skin.corner_radii_for(slot)
	if cr.x < 0:
		var ur := contract.slot_proc_radius(slot_id)
		cr = Vector4i(ur, ur, ur, ur)
	sb.corner_radius_top_left = maxi(0, cr.x)
	sb.corner_radius_top_right = maxi(0, cr.y)
	sb.corner_radius_bottom_right = maxi(0, cr.z)
	sb.corner_radius_bottom_left = maxi(0, cr.w)
	return sb


func _texture_box(tex: Texture2D, skin: PopupSkin, contract: PopupSkinContract, slot_id: String, tint: Color) -> StyleBoxTexture:
	var sb := StyleBoxTexture.new()
	sb.texture = tex
	sb.modulate_color = tint
	sb.draw_center = contract.slot_draw_center(slot_id)
	var kind := contract.slot_kind(slot_id)
	var m: Vector4i = skin.margins.get(StringName(slot_id), contract.slot_margins(slot_id))
	if kind == "sprite":
		sb.set_texture_margin_all(0.0)
	else:
		# nine-slice + h-pill both use the [l,t,r,b] fixed-corner insets.
		sb.set_texture_margin(SIDE_LEFT, float(m.x))
		sb.set_texture_margin(SIDE_TOP, float(m.y))
		sb.set_texture_margin(SIDE_RIGHT, float(m.z))
		sb.set_texture_margin(SIDE_BOTTOM, float(m.w))
	var e: Vector4i = skin.expand_margins.get(StringName(slot_id), contract.slot_expand(slot_id))
	sb.set_expand_margin(SIDE_LEFT, float(e.x))
	sb.set_expand_margin(SIDE_TOP, float(e.y))
	sb.set_expand_margin(SIDE_RIGHT, float(e.z))
	sb.set_expand_margin(SIDE_BOTTOM, float(e.w))
	sb.axis_stretch_horizontal = _axis(contract.slot_axis(slot_id, "h"))
	sb.axis_stretch_vertical = _axis(contract.slot_axis(slot_id, "v"))
	return sb


func _flat(fill: Color, border: Color, border_w: int, radius: int, _contract: PopupSkinContract) -> StyleBoxFlat:
	var sb := StyleBoxFlat.new()
	sb.bg_color = fill
	if border_w > 0 and border.a > 0.0:
		sb.set_border_width_all(border_w)
		sb.border_color = border
	if radius > 0:
		sb.set_corner_radius_all(radius)
	return sb


## The last-resort box (also exposed for the tier-3 validation test).
func emergency_stylebox(contract: PopupSkinContract = null) -> StyleBoxFlat:
	if contract != null and contract.is_loaded():
		return _flat(contract.emergency_fill(), contract.emergency_border(), contract.emergency_border_w(), contract.emergency_radius(), contract)
	var sb := StyleBoxFlat.new()
	sb.bg_color = Color(0.54, 0.54, 0.54)
	sb.set_border_width_all(2)
	sb.border_color = Color(0.35, 0.35, 0.35)
	sb.set_corner_radius_all(8)
	return sb


# --- Helpers --------------------------------------------------------------

func _state_tint(skin: PopupSkin, contract: PopupSkinContract, state: String) -> Color:
	var override_tint: Color = skin.state_tints.get(StringName(state), Color.TRANSPARENT)
	if override_tint.a > 0.0:
		return override_tint
	return contract.state_tint(state)


func _apply_tint(base: Color, tint: Color) -> Color:
	return Color(
		clampf(base.r * tint.r, 0.0, 1.0),
		clampf(base.g * tint.g, 0.0, 1.0),
		clampf(base.b * tint.b, 0.0, 1.0),
		clampf(base.a * tint.a, 0.0, 1.0))


func _axis(mode: String) -> StyleBoxTexture.AxisStretchMode:
	match mode:
		"tile": return StyleBoxTexture.AXIS_STRETCH_MODE_TILE
		"tile_fit": return StyleBoxTexture.AXIS_STRETCH_MODE_TILE_FIT
		_: return StyleBoxTexture.AXIS_STRETCH_MODE_STRETCH
