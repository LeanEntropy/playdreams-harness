@tool
class_name Badge
extends Panel
## FRAMEWORK component — a small count disc (PopupBadge): a themed disc with a centred count label.
## Presentation only; the controller sets `count`.

@export var count: int = 0:
	set(v):
		count = v
		if is_node_ready():
			(%Count as Label).text = str(v)


func _ready() -> void:
	(%Count as Label).text = str(count)
