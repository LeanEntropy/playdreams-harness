extends Control
class_name Title

signal play_pressed

func _ready() -> void:
	_wire_handlers()

func _wire_handlers() -> void:
	var n: Node
	n = find_child("play", true, false)
	if n and n.has_signal("pressed"):
		n.pressed.connect(func(_a = null) -> void: play_pressed.emit())

func show_screen() -> void:
	visible = true

func hide_screen() -> void:
	visible = false
