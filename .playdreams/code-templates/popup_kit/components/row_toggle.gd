@tool
class_name RowToggle
extends PanelContainer
## FRAMEWORK component — a list row whose trailing control is a ToggleSwitch: [icon · label · switch].
## Only the switch is interactive (the row body is not tappable — matches the Auto-complete row).
## Relays the switch's logical API (`set_state` down / `toggled` up) so a controller binds the ROW as
## a toggle without reaching inside it. Presentation only. Look: PopupRow / PopupRowLabel + toggle.

signal toggled(on: bool)

@export var label_text: String = "":
	set(v):
		label_text = v
		if is_node_ready():
			(%Label as Label).text = v
@export var icon_role: StringName = &"":
	set(v):
		icon_role = v
		if is_node_ready():
			(%Icon as ThemedIcon).icon_role = v


func _ready() -> void:
	(%Label as Label).text = label_text
	(%Icon as ThemedIcon).icon_role = icon_role
	(%Toggle as ToggleSwitch).toggled.connect(func(on: bool) -> void: toggled.emit(on))


## Seed the switch without firing `toggled`.
func set_state(on: bool, animate: bool = false) -> void:
	(%Toggle as ToggleSwitch).set_state(on, animate)
