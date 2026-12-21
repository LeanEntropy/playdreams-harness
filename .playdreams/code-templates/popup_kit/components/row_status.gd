class_name RowStatus
extends PanelContainer
## FRAMEWORK component — a status row: [icon · label · {chevron | ✓ Owned}]. When NOT owned it
## behaves like RowNav (whole row taps → `activated`, chevron visible); when owned it shows a check
## disc + "Owned" label and stops taking taps. Presentation only — the popup controller decides what
## "owned" means and connects `activated` (§3). Look: PopupRow / PopupRowLabel / PopupNav / PopupOwned.

signal activated

var _owned: bool = false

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
	set_owned(_owned)


## Swap the trailing chevron for the "Owned" check + label and freeze the row's tap.
func set_owned(owned: bool) -> void:
	_owned = owned
	if not is_node_ready():
		return
	(%Nav as Control).visible = not owned
	(%Owned as Control).visible = owned


func _gui_input(event: InputEvent) -> void:
	if not _owned and PopupBinding.is_tap(event):
		accept_event()
		activated.emit()
