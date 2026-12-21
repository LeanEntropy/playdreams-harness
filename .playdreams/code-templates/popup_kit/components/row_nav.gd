@tool
class_name RowNav
extends PanelContainer
## FRAMEWORK component — a tappable list row: [icon · label · ⟶ · chevron]. The WHOLE row is the
## tap target (seniors-first legibility), handled here via `_gui_input`; the chevron disc is a
## non-interactive visual (PopupNav). Presentation only — behaviour binds to `activated`, never to
## the inner nodes (§3). Row look = PopupRow; label = PopupRowLabel; icon/chevron = ThemedIcon.

signal activated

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


func _gui_input(event: InputEvent) -> void:
	if PopupBinding.is_tap(event):
		accept_event()
		activated.emit()
