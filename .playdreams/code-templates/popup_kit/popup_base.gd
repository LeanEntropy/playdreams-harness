class_name PopupBase
extends CanvasLayer
## FRAMEWORK — the inheritable popup frame. Behavior only (open/close/fade/modal); it never names
## a color, texture or stylebox — the look flows entirely through the composed Popup* Theme.
##
## PER-POPUP THEME INSTALL (§1.4, the biggest engine-correctness fix). Godot's theme-inheritance
## chain is BROKEN by any node that is neither Control nor Window, and every popup here is a
## CanvasLayer with a Control child — so assigning the composed theme to the root Window would
## NEVER reach the popup. The theme is therefore installed on THIS popup's own %Root Control, so
## the whole subtree resolves it without crossing the CanvasLayer boundary. _ready() self-asserts
## that the required Popup* items actually resolved and FAILS LOUD if a regression breaks it.

signal opened
signal closed

@export var dismissable: bool = true
## Optional structural metrics; falls back to UISkin.active_profile when unset.
@export var layout_profile: PopupLayoutProfile

@onready var _root: Control = %Root
@onready var _scrim: Panel = %Scrim
@onready var _frame: PanelContainer = %Frame
@onready var _header: Panel = %Header
@onready var _title: Label = %Title
@onready var _close: Button = %Close
@onready var _content: VBoxContainer = %Content
@onready var _footer: Panel = %Footer


func _ready() -> void:
	_install_theme()
	UISkin.skin_changed.connect(_on_skin_changed)
	_wire_modal()
	_apply_profile()
	# Self-assert: fail LOUD if the composed skin did not reach this CanvasLayer-rooted popup.
	var missing := assert_theme_resolves()
	if not missing.is_empty():
		push_error("PopupBase(%s): composed Popup* theme did not resolve on %%Root — %s" % [name, missing])
	assert(missing.is_empty(), "PopupBase theme self-assert failed: %s" % [missing])


func _exit_tree() -> void:
	if UISkin.skin_changed.is_connected(_on_skin_changed):
		UISkin.skin_changed.disconnect(_on_skin_changed)


# --- Public contract (commands down / signals up) -------------------------

func open() -> void:
	show()
	if _root != null:
		_root.modulate.a = 0.0
		var t := create_tween()
		t.tween_property(_root, "modulate:a", 1.0, 0.3).set_trans(Tween.TRANS_SINE)
	_grab_initial_focus()
	opened.emit()


func close() -> void:
	if _root != null:
		var t := create_tween()
		t.tween_property(_root, "modulate:a", 0.0, 0.2)
		await t.finished
	if not is_instance_valid(self):
		return
	closed.emit()
	hide()


func set_title(text: String) -> void:
	if _title != null:
		_title.text = text


## The %Content container concrete popups fill with instanced components.
func content() -> VBoxContainer:
	return _content


## Returns the missing required Popup* items (empty = ok). No active skin ⇒ nothing to assert.
func assert_theme_resolves() -> PackedStringArray:
	var missing := PackedStringArray()
	if UISkin.composed == null or _root == null:
		return missing
	# (stylebox item, Popup* type) pairs that MUST resolve to the composed box on %Root.
	var required := [["panel", &"PopupScrim"], ["panel", &"PopupFrame"], ["panel", &"PopupHeader"]]
	for pair in required:
		var item: StringName = pair[0]
		var type: StringName = pair[1]
		if not _root.has_theme_stylebox(item, type):
			missing.append("%s/%s (unresolved)" % [type, item])
			continue
		# Identity proof: the resolved box must be the COMPOSED one, not main.tres's — i.e. the
		# per-popup install actually reached across the CanvasLayer boundary.
		if _root.get_theme_stylebox(item, type) != UISkin.composed.get_stylebox(item, type):
			missing.append("%s/%s (resolved != composed — propagation broken)" % [type, item])
	return missing


# --- Internals ------------------------------------------------------------

func _install_theme() -> void:
	if UISkin.composed != null and _root != null:
		_root.theme = UISkin.composed


## The re-skin path. Ready-guarded (adjudication #9): Godot may fire this before children exist,
## and re-assigning %Root.theme fires NOTIFICATION_THEME_CHANGED down the Control subtree — which
## the component controllers (ThemedIcon / ToggleSwitch) handle, themselves ready-guarded. PopupBase
## itself is a CanvasLayer (a Node), so it never receives the Control-only NOTIFICATION_THEME_CHANGED;
## this guarded handler is its equivalent.
func _on_skin_changed(_skin: PopupSkin, theme: Theme) -> void:
	if not is_node_ready():
		await ready
	if _root != null:
		_root.theme = theme


func _wire_modal() -> void:
	if _scrim != null:
		_scrim.mouse_filter = Control.MOUSE_FILTER_STOP
		_scrim.gui_input.connect(_on_scrim_input)
	if _close != null:
		_close.pressed.connect(_on_close_pressed)


func _on_scrim_input(event: InputEvent) -> void:
	if not dismissable:
		return
	var tapped := false
	if event is InputEventMouseButton:
		tapped = (event as InputEventMouseButton).pressed
	elif event is InputEventScreenTouch:
		tapped = (event as InputEventScreenTouch).pressed
	if tapped:
		close()


func _on_close_pressed() -> void:
	close()


func _unhandled_input(event: InputEvent) -> void:
	if dismissable and event.is_action_pressed(&"ui_cancel"):
		get_viewport().set_input_as_handled()
		close()


func _grab_initial_focus() -> void:
	if _close != null and dismissable:
		_close.grab_focus()


func _apply_profile() -> void:
	var p: PopupLayoutProfile = layout_profile
	if p == null:
		p = UISkin.active_profile
	if p == null:
		return
	if _frame != null:
		_frame.custom_minimum_size.x = float(p.max_width_cap)
	if _header != null:
		_header.custom_minimum_size.y = float(p.header_height)
	if _close != null:
		_close.custom_minimum_size = Vector2(p.close_size, p.close_size)
	if _content != null:
		_content.add_theme_constant_override(&"separation", p.content_separation)
