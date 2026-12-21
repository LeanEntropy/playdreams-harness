@tool
class_name ToggleSwitch
extends Button
## FRAMEWORK component — a track+knob switch. The track look is the native Button state matrix
## (PopupToggle: off art for normal/hover/focus/disabled, on art for pressed/hover_pressed — stamped
## by the composer), so ON holds under hover. The knob is a themed Panel (PopupToggleKnob) slid by
## this script. PRESENTATION ONLY: it exposes `set_state()` + the native `toggled` signal and holds
## NO game callable (adjudication #13) — the popup controller owns the binding.

const KNOB_MARGIN := 4.0
const SLIDE_TIME := 0.14

@onready var _knob: Panel = %Knob


func _ready() -> void:
	toggle_mode = true
	if not toggled.is_connected(_on_toggled):
		toggled.connect(_on_toggled)
	if not resized.is_connected(_reposition):
		resized.connect(_reposition)
	_place_knob(button_pressed, false)


func _notification(what: int) -> void:
	if what == NOTIFICATION_THEME_CHANGED:
		if not is_node_ready():
			await ready
		_place_knob(button_pressed, false)


## Seed the visual without emitting `toggled` (so binding a getter never fires the setter).
func set_state(on: bool, animate: bool = false) -> void:
	set_pressed_no_signal(on)
	_place_knob(on, animate)


func _on_toggled(on: bool) -> void:
	_place_knob(on, true)


func _reposition() -> void:
	_place_knob(button_pressed, false)


func _place_knob(on: bool, animate: bool) -> void:
	if _knob == null:
		return
	var tx := (size.x - _knob.size.x - KNOB_MARGIN) if on else KNOB_MARGIN
	if animate and not Engine.is_editor_hint():
		create_tween().tween_property(_knob, "position:x", tx, SLIDE_TIME) \
			.set_trans(Tween.TRANS_CUBIC).set_ease(Tween.EASE_OUT)
	else:
		_knob.position.x = tx
