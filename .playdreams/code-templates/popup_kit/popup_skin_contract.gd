class_name PopupSkinContract
extends RefCounted
## FRAMEWORK — parses popup-skin.contract.json into typed accessors.
##
## The frozen cross-project interface (§6.1). ONE source of truth shared by the composer
## (which builds a Theme from it) and the validators (which check a Theme / skin / scene
## against it) — so the two can never drift. Reads a res:// file only (read-only; safe in
## exported games). No fixed on-screen px live here — only source-art slot geometry.

const DEFAULT_PATH := "res://ui/popup_kit/popup-skin.contract.json"

var _data: Dictionary = {}
var _ok: bool = false
var _error: String = ""

## Load + parse the contract JSON. Returns true on success.
func load_from(path: String = DEFAULT_PATH) -> bool:
	_ok = false
	_error = ""
	if not FileAccess.file_exists(path):
		_error = "contract file not found: %s" % path
		return false
	var text := FileAccess.get_file_as_string(path)
	var parsed: Variant = JSON.parse_string(text)
	if typeof(parsed) != TYPE_DICTIONARY:
		_error = "contract JSON did not parse to a Dictionary: %s" % path
		return false
	_data = parsed
	_ok = true
	return true

func is_loaded() -> bool:
	return _ok

func error() -> String:
	return _error

## Convenience: a loaded contract or push a hard error.
static func load_default() -> PopupSkinContract:
	var c := PopupSkinContract.new()
	if not c.load_from():
		push_error("PopupSkinContract: %s" % c.error())
	return c

# --- State matrix / tints -------------------------------------------------

func state_matrix() -> PackedStringArray:
	var out := PackedStringArray()
	for s in _data.get("stateMatrix", []):
		out.append(String(s))
	return out

func state_tint(state: String) -> Color:
	var tints: Dictionary = _data.get("stateTints", {})
	var arr: Variant = tints.get(state, null)
	if typeof(arr) != TYPE_ARRAY or (arr as Array).size() < 4:
		return Color.WHITE
	var a: Array = arr
	return Color(float(a[0]), float(a[1]), float(a[2]), float(a[3]))

# --- Slots ----------------------------------------------------------------

func slot_ids() -> PackedStringArray:
	var out := PackedStringArray()
	var slots: Dictionary = _data.get("slots", {})
	for k in slots.keys():
		out.append(String(k))
	return out

func has_slot(slot_id: String) -> bool:
	return (_data.get("slots", {}) as Dictionary).has(slot_id)

func _slot(slot_id: String) -> Dictionary:
	return (_data.get("slots", {}) as Dictionary).get(slot_id, {})

func slot_kind(slot_id: String) -> String:
	return String(_slot(slot_id).get("kind", "nine-slice"))

func slot_base(slot_id: String) -> Vector2i:
	var b: Variant = _slot(slot_id).get("base", [0, 0])
	if typeof(b) == TYPE_ARRAY and (b as Array).size() >= 2:
		return Vector2i(int(b[0]), int(b[1]))
	return Vector2i.ZERO

## Nine-slice / pill margins as [l, t, r, b].
func slot_margins(slot_id: String) -> Vector4i:
	return _v4(_slot(slot_id).get("margins", [0, 0, 0, 0]))

## Baked-shadow expand margins as [l, t, r, b].
func slot_expand(slot_id: String) -> Vector4i:
	return _v4(_slot(slot_id).get("expand", [0, 0, 0, 0]))

func slot_draw_center(slot_id: String) -> bool:
	return bool(_slot(slot_id).get("drawCenter", true))

func slot_axis(slot_id: String, axis: String) -> String:
	var a: Dictionary = _slot(slot_id).get("axisStretch", {})
	return String(a.get(axis, "stretch"))

## Procedural-fallback fill for a slot (contract default; a skin surface_tint overrides this).
func slot_proc_fill(slot_id: String) -> Color:
	var p: Dictionary = _slot(slot_id).get("proc", {})
	return _color(p.get("fill", ""), Color.TRANSPARENT)

func slot_proc_border(slot_id: String) -> Color:
	var p: Dictionary = _slot(slot_id).get("proc", {})
	return _color(p.get("border", ""), Color.TRANSPARENT)

func slot_proc_border_w(slot_id: String) -> int:
	var p: Dictionary = _slot(slot_id).get("proc", {})
	return int(p.get("borderW", 0))

func slot_proc_radius(slot_id: String) -> int:
	var p: Dictionary = _slot(slot_id).get("proc", {})
	return int(p.get("radius", 0))

## True when the contract can build a procedural fill for this slot (fill alpha > 0).
func slot_has_proc_fill(slot_id: String) -> bool:
	return slot_proc_fill(slot_id).a > 0.0

# --- Types (theme_type_variation contract) --------------------------------

func type_ids() -> PackedStringArray:
	var out := PackedStringArray()
	var types: Dictionary = _data.get("types", {})
	for k in types.keys():
		out.append(String(k))
	return out

func _type(type_id: String) -> Dictionary:
	return (_data.get("types", {}) as Dictionary).get(type_id, {})

func type_base(type_id: String) -> String:
	return String(_type(type_id).get("base", "Control"))

func type_is_interactive(type_id: String) -> bool:
	return bool(_type(type_id).get("interactive", false))

func type_is_label(type_id: String) -> bool:
	return bool(_type(type_id).get("isLabel", false))

func type_slot(type_id: String) -> String:
	return String(_type(type_id).get("slot", ""))

func type_style_source(type_id: String) -> String:
	return String(_type(type_id).get("styleSource", "texture"))

func type_palette_fill(type_id: String) -> String:
	return String(_type(type_id).get("paletteFill", ""))

func type_text_color_key(type_id: String) -> String:
	return String(_type(type_id).get("textColor", ""))

func type_outline_color_key(type_id: String) -> String:
	return String(_type(type_id).get("outlineColor", ""))

func type_font_role(type_id: String) -> String:
	return String(_type(type_id).get("font", ""))

func type_scale_key(type_id: String) -> String:
	return String(_type(type_id).get("typeScale", ""))

## Font outline size (px) for a type's text, or 0 when the type carries no outline.
func type_outline_size(type_id: String) -> int:
	return int(_type(type_id).get("outlineSize", 0))

func type_chrome_icon(type_id: String) -> String:
	return String(_type(type_id).get("chromeIcon", ""))

## Which slot art a given interactive state uses (toggle maps on/off; others use one slot).
func type_state_slot(type_id: String, state: String) -> String:
	var t := _type(type_id)
	if t.has("stateSlots"):
		return String((t.get("stateSlots", {}) as Dictionary).get(state, ""))
	return String(t.get("slot", ""))

# --- Promised items (composer builds these; validators require these) -----

## The stylebox item names the composed theme MUST carry for this type.
func promised_styleboxes(type_id: String) -> PackedStringArray:
	if type_is_interactive(type_id):
		return state_matrix()
	if type_is_label(type_id):
		return PackedStringArray()
	return PackedStringArray(["panel"])

## The color item names the composed theme MUST carry for this type.
func promised_colors(type_id: String) -> PackedStringArray:
	if type_is_label(type_id) and type_text_color_key(type_id) != "":
		return PackedStringArray(["font_color"])
	return PackedStringArray()

# --- Emergency fallback ---------------------------------------------------

func emergency_fill() -> Color:
	return _color((_data.get("emergency", {}) as Dictionary).get("fill", "#8a8a8a"), Color(0.54, 0.54, 0.54))

func emergency_border() -> Color:
	return _color((_data.get("emergency", {}) as Dictionary).get("border", "#5a5a5a"), Color(0.35, 0.35, 0.35))

func emergency_border_w() -> int:
	return int((_data.get("emergency", {}) as Dictionary).get("borderW", 2))

func emergency_radius() -> int:
	return int((_data.get("emergency", {}) as Dictionary).get("radius", 8))

# --- Components (logical API) ---------------------------------------------

func component_ids() -> PackedStringArray:
	var out := PackedStringArray()
	for k in (_data.get("components", {}) as Dictionary).keys():
		out.append(String(k))
	return out

func component_required_roles(component_id: String) -> PackedStringArray:
	var c: Dictionary = (_data.get("components", {}) as Dictionary).get(component_id, {})
	var out := PackedStringArray()
	for r in c.get("requiredRoles", []):
		out.append(String(r))
	return out

func component_controller_base(component_id: String) -> String:
	var c: Dictionary = (_data.get("components", {}) as Dictionary).get(component_id, {})
	return String(c.get("controllerBase", ""))

# --- Helpers --------------------------------------------------------------

func _v4(v: Variant) -> Vector4i:
	if typeof(v) == TYPE_ARRAY and (v as Array).size() >= 4:
		var a: Array = v
		return Vector4i(int(a[0]), int(a[1]), int(a[2]), int(a[3]))
	return Vector4i.ZERO

func _color(hex: Variant, fallback: Color) -> Color:
	var s := String(hex)
	if s.is_empty():
		return fallback
	return Color.from_string(s, fallback)
