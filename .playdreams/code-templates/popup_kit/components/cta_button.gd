@tool
class_name CTAButton
extends Button
## FRAMEWORK component — the primary action pill (PopupCTA): the native Button renders the centred
## label (font/colour/size/outline all from the composed theme); an optional leading icon rides as a
## ThemedIcon overlay by role. Text uses the native `text` property; the tap is the native `pressed`.

@export var icon_role: StringName = &"":
	set(v):
		icon_role = v
		if is_node_ready():
			_apply_icon()


func _ready() -> void:
	_apply_icon()


func _apply_icon() -> void:
	var ic := %Icon as ThemedIcon
	ic.icon_role = icon_role
	ic.visible = icon_role != &""
