class_name TouchInputHelper
extends RefCounted
## GUT helper for the touch/input matrix (projects with android/ios targets).
##
## Synthesized input does NOT propagate through the SceneTree under --headless
## (see _gut-testing.md), so these helpers build the event objects and DELIVER
## them straight to a node's _input/_gui_input — headless-safe by construction.
##
## The bug class this exists for: touch DOUBLE-FIRE. With the default project
## setting input_devices/pointing/emulate_mouse_from_touch=true, one physical
## tap arrives as an InputEventScreenTouch AND an emulated InputEventMouseButton;
## a handler that reacts to both fires twice — and ships to the APK unseen,
## because desktop testing only ever sends the mouse event. Pattern:
##
##   var counter := {"n": 0}
##   node.pressed.connect(func(): counter.n += 1)
##   TouchInputHelper.tap_with_mouse_emulation(node, node.get_global_rect().get_center())
##   assert_eq(counter.n, 1, "one physical tap must fire the handler exactly once")


static func touch_press(pos: Vector2, index: int = 0) -> InputEventScreenTouch:
	var ev := InputEventScreenTouch.new()
	ev.position = pos
	ev.index = index
	ev.pressed = true
	return ev


static func touch_release(pos: Vector2, index: int = 0) -> InputEventScreenTouch:
	var ev := InputEventScreenTouch.new()
	ev.position = pos
	ev.index = index
	ev.pressed = false
	return ev


static func touch_drag(pos: Vector2, relative: Vector2, index: int = 0) -> InputEventScreenDrag:
	var ev := InputEventScreenDrag.new()
	ev.position = pos
	ev.relative = relative
	ev.index = index
	return ev


## The event emulate_mouse_from_touch synthesizes alongside a touch.
static func emulated_mouse_button(pos: Vector2, pressed: bool) -> InputEventMouseButton:
	var ev := InputEventMouseButton.new()
	ev.position = pos
	ev.global_position = pos
	ev.button_index = MOUSE_BUTTON_LEFT
	ev.pressed = pressed
	# Mark it as touch-emulated, exactly like the engine does.
	ev.device = InputEvent.DEVICE_ID_EMULATION
	return ev


## Deliver an event directly to the node (headless-safe). Controls get
## _gui_input; everything gets _input when it is overridden.
static func deliver(node: Node, ev: InputEvent) -> void:
	if node is Control and node.has_method("_gui_input"):
		node._gui_input(ev)
	if node.has_method("_input"):
		node._input(ev)


## One clean tap: touch press + release, delivered directly.
static func tap(node: Node, pos: Vector2, index: int = 0) -> void:
	deliver(node, touch_press(pos, index))
	deliver(node, touch_release(pos, index))


## One PHYSICAL tap as a mobile device delivers it with mouse emulation on:
## the touch pair AND the emulated mouse pair. A single-fire handler must
## count exactly ONE activation after this.
static func tap_with_mouse_emulation(node: Node, pos: Vector2, index: int = 0) -> void:
	deliver(node, touch_press(pos, index))
	deliver(node, emulated_mouse_button(pos, true))
	deliver(node, touch_release(pos, index))
	deliver(node, emulated_mouse_button(pos, false))


## Replay a drag path (press, N drag steps, release) — swipe/slider handlers.
static func drag_path(node: Node, from: Vector2, to: Vector2, steps: int = 5, index: int = 0) -> void:
	deliver(node, touch_press(from, index))
	var last := from
	for i in range(1, steps + 1):
		var p := from.lerp(to, float(i) / float(steps))
		deliver(node, touch_drag(p, p - last, index))
		last = p
	deliver(node, touch_release(to, index))
