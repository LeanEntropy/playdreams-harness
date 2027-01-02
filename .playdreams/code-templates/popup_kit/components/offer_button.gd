@tool
class_name OfferButton
extends Button
## FRAMEWORK component — an IAP / offer pill (PopupOffer): native centred label (price / CTA) plus an
## optional leading icon by role (e.g. an ad-slash or crown). Same shape as CTAButton, its own theme
## type so a skin styles offers distinctly. Text = native `text`; tap = native `pressed`.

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
