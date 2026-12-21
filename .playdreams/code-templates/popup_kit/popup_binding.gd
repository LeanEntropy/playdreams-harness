class_name PopupBinding
extends RefCounted
## FRAMEWORK — the non-visual binding helper (§3.2, adjudication #13).
##
## Keeps game getters/setters OUT of the visual components: a ToggleSwitch exposes only
## `set_state()` / `toggled` and never stores a game callable. The popup CONTROLLER owns the
## binding — this helper is the reusable idiom for "seed the visual from a getter, write the
## setter on the signal", generalizing the proven `_bind_toggle` pattern minus its visual half.

## Bind a ToggleSwitch-like node (has `set_state(bool)` + `toggled(bool)`) to a getter/setter pair.
static func bind_toggle(toggle: Object, getter: Callable, setter: Callable) -> void:
	if toggle == null or not getter.is_valid() or not setter.is_valid():
		push_error("PopupBinding.bind_toggle: invalid toggle/getter/setter")
		return
	if toggle.has_method("set_state"):
		toggle.set_state(bool(getter.call()))
	if toggle.has_signal("toggled"):
		toggle.toggled.connect(func(on: bool) -> void: setter.call(on))


## Bind an activatable row/button (has an `activated` or `pressed` signal) to a handler.
static func bind_action(node: Object, handler: Callable) -> void:
	if node == null or not handler.is_valid():
		push_error("PopupBinding.bind_action: invalid node/handler")
		return
	if node.has_signal("activated"):
		node.activated.connect(handler)
	elif node.has_signal("pressed"):
		node.pressed.connect(handler)


## True when an input event is a primary press/touch — the shared "row was tapped" test the
## full-row-tappable components (RowNav / RowStatus) use in their `_gui_input`. A full-row tap
## target is deliberate: seniors-first legibility wants the whole row hittable, not just a chevron.
static func is_tap(event: InputEvent) -> bool:
	if event is InputEventMouseButton:
		var mb := event as InputEventMouseButton
		return mb.pressed and mb.button_index == MOUSE_BUTTON_LEFT
	if event is InputEventScreenTouch:
		return (event as InputEventScreenTouch).pressed
	return false
