@tool
class_name ThemedIcon
extends TextureRect
## FRAMEWORK component — a theme-driven icon. Fetches its texture by role from the composed
## PopupIcons registry (get_theme_icon(role, &"PopupIcons")) and re-fetches on every skin change, so
## an icon follows any skin swap with zero per-instance art. Content icons modulate by the skin's
## `icon_tint`; chrome glyphs (✕ ›) by `glyph_tint` (set `tint_key` to &"glyph_tint"). No baked
## composites — the glyph is ALWAYS a separate layer from any background (hard project rule).

const ICON_TYPE := &"PopupIcons"

@export var icon_role: StringName = &"":
	set(v):
		icon_role = v
		_refresh()
## Which PopupIcons tint colour modulates this icon: &"icon_tint" (content) / &"glyph_tint" (chrome).
@export var tint_key: StringName = &"icon_tint":
	set(v):
		tint_key = v
		_refresh()


func _ready() -> void:
	_refresh()


func _notification(what: int) -> void:
	if what == NOTIFICATION_THEME_CHANGED:
		# Godot may fire this before the node is ready (adjudication #9) — guard it.
		if not is_node_ready():
			await ready
		_refresh()


## Pull the current texture + tint from the active theme. Safe before the node is in the tree
## (theme lookups need a tree) — _ready re-runs it once installed.
func _refresh() -> void:
	if icon_role == &"" or not is_inside_tree():
		return
	if has_theme_icon(icon_role, ICON_TYPE):
		texture = get_theme_icon(icon_role, ICON_TYPE)
	if has_theme_color(tint_key, ICON_TYPE):
		self_modulate = get_theme_color(tint_key, ICON_TYPE)
