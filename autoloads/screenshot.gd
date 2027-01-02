extends Node
## Screenshot capture autoload for the PlayDreams CLI template.
## Captures the current game viewport to res://screenshots/<label>.png and
## prints a [SCREENSHOT] marker line that .playdreams/scripts/run-capture.mjs detects.

const CaptureFlow := preload("capture_flow.gd")
const CaptureRects := preload("capture_rects.gd")
const FeatureMarkers := preload("feature_markers.gd")
const SCREENSHOT_DIR := "res://screenshots"
## Hard bound on waiting for a rendered frame once the capture point is reached (capture_flow.gd).
## The runner's own budget (capture-timeout.mjs) keeps a 30 s margin above the requested waits.
const DRAW_TIMEOUT_MS := 10000

## On boot, honor a `--capture=<label>` command-line flag so run-capture.mjs can drive a
## headless-ish capture without a bespoke scene. `--capture-after-frames=N` (default 2) waits
## N frames first, so a scene that spawns or advances state renders before the shot is taken.
## The flag MUST be passed directly in argv; Godot 4.6 does not forward args after a bare `--`
## to get_cmdline_args().
## Burst mode (motion verification): `--capture-burst=N` writes N sequential frames
## (<label>-b000.png ...) spaced `--capture-burst-interval=M` frames apart (default 4), each
## preceded by `[SCREENSHOT-FRAME] label=<frame label> frame=<n> t_ms=<ms>`, then prints a
## [SCREENSHOT-BURST] done marker — motion-verdict.mjs and sequence-verdict.mjs consume the set.
## Store-dimension capture: `--capture-size=WxH` forces the window (and thus the composited
## viewport texture) to exactly W x H before the shot is taken.
## Every saved shot is preceded by `[SCREENSHOT-SIZE] window=WxH canvas=WxH scale=S label=L`; the
## label ties the size to its PNG (a burst prints one per frame; the runner judges the last).
## User args (after a bare `--`, OS.get_cmdline_user_args()) are the game's; the only ones read
## here are the hitch pair (feature_markers.gd). `feature_event(name)` prints the event markers.
##
## CAPTURE TIMING. `--capture-after-frames` counts RENDER frames, but forced-state code usually
## advances on REAL time (`get_tree().create_timer(...)`). A hidden window can run far above
## 60fps, so a modest frame count elapses BEFORE the state is applied and the shot silently shows
## the PRE-forced state — a non-blank, passing, WRONG screenshot. Two additions:
##   `--capture-on-ready` (+ `--capture-ready-timeout=<seconds>`, default 20): wait until the game
##     calls `Screenshot.mark_ready()`, then shoot. DETERMINISTIC, preferred. If the signal never
##     arrives, it prints `[SCREENSHOT] error=ready_timeout` and quits nonzero.
##   `--capture-after-seconds=<seconds>`: a real-time wait, for a project that cannot call in.
## Godot's engine-level `--fixed-fps <n>` pins the frame delta, so a frame count and a
## `create_timer` advance in lockstep.

## Set by mark_ready(); `--capture-on-ready` waits on it.
var _capture_ready := false
var _markers: FeatureMarkers

## A game beat for feature-checks.mjs: `[FEATURE-EVENT] <name> <t_ms> frame=<n>`, under a capture only.
func feature_event(event_name: String) -> void:
	if _markers != null:
		_markers.emit_event(event_name)

## The game calls this once the state it wants photographed is fully built.
func mark_ready() -> void:
	_capture_ready = true

func _ready() -> void:
	var label := ""
	var after_frames := 2
	var after_seconds := 0.0
	var on_ready := false
	var ready_timeout := 20.0
	var burst := 0
	var burst_interval := 4
	var capture_size := Vector2i.ZERO
	var witness_json := ""
	for arg in OS.get_cmdline_args():
		if arg.begins_with("--witness="):
			witness_json = arg.substr("--witness=".length())
		elif arg.begins_with("--capture="):
			label = arg.substr("--capture=".length())
		elif arg.begins_with("--capture-after-frames="):
			after_frames = maxi(0, int(arg.substr("--capture-after-frames=".length())))
		elif arg.begins_with("--capture-after-seconds="):
			after_seconds = maxf(0.0, float(arg.substr("--capture-after-seconds=".length())))
		elif arg == "--capture-on-ready":
			on_ready = true
		elif arg.begins_with("--capture-ready-timeout="):
			ready_timeout = maxf(0.1, float(arg.substr("--capture-ready-timeout=".length())))
		elif arg.begins_with("--capture-burst="):
			burst = maxi(0, int(arg.substr("--capture-burst=".length())))
		elif arg.begins_with("--capture-burst-interval="):
			burst_interval = maxi(1, int(arg.substr("--capture-burst-interval=".length())))
		elif arg.begins_with("--capture-size="):
			var dims := arg.substr("--capture-size=".length()).split("x")
			if dims.size() == 2:
				capture_size = Vector2i(maxi(1, int(dims[0])), maxi(1, int(dims[1])))
	_markers = FeatureMarkers.new()
	add_child(_markers)
	_markers.configure(label != "", OS.get_cmdline_user_args())
	# The controls witness (Task 1.12) takes over the boot: it injects REAL input and prints the
	# game's own state before/after, never a PNG. It must be checked before the capture branch.
	if witness_json != "":
		await _run_witness(witness_json)
		return
	if label != "":
		if capture_size.x > 0 and capture_size.y > 0:
			_apply_capture_size(capture_size)
		if on_ready:
			var signalled: bool = await _await_ready(label, ready_timeout)
			if not signalled:
				return
		if burst > 1:
			_auto_capture_burst(label, after_frames, after_seconds, burst, burst_interval)
		else:
			_auto_capture(label, after_frames, after_seconds)

## Beyond any screen. Windows accepts it for a running window; as a START position it is pulled back.
const OFF_SCREEN := Vector2i(-32000, -32000)

## Resize the window to the requested capture size. The OS clamps a titled window to the desktop
## height (I045/I114), and a clamped window would save a wrong-size PNG, so a size TALLER than the
## screen lifts that limit first. On Windows by the window's own maximum size: going borderless there
## makes Godot SHOW the window the capture runner started hidden (seen on 4.8). Elsewhere borderless.
func _apply_capture_size(capture_size: Vector2i) -> void:
	var window := get_window()
	# A project that starts maximised or fullscreen shows its window whatever the runner asks for, and
	# keeps the screen's size: back to a normal window, moved where no screen is.
	if OS.get_name() == "Windows" and window.mode != Window.MODE_WINDOWED:
		window.mode = Window.MODE_WINDOWED
		window.position = OFF_SCREEN
	var screen_size: Vector2i = DisplayServer.screen_get_size(window.current_screen)
	if capture_size.y > screen_size.y:
		if OS.get_name() == "Windows":
			window.max_size = capture_size
		else:
			window.borderless = true
	window.size = capture_size

## Block until mark_ready() fires. Returns false (after an error marker and a quit) past the
## wall-clock deadline — a missed signal must FAIL, never fall back to a frame count.
func _await_ready(label: String, timeout_seconds: float) -> bool:
	var deadline := Time.get_ticks_msec() + int(timeout_seconds * 1000.0)
	while not _capture_ready:
		if Time.get_ticks_msec() >= deadline:
			print("[SCREENSHOT] error=ready_timeout label=%s after=%.1fs" % [label, timeout_seconds])
			get_tree().quit(1)
			return false
		await get_tree().process_frame
	return true

## Wait real time when asked (seconds), otherwise a render-frame count.
func _wait_before_capture(after_frames: int, after_seconds: float) -> void:
	if after_seconds > 0.0:
		await get_tree().create_timer(after_seconds).timeout
		return
	for _i in after_frames:
		await get_tree().process_frame

func _auto_capture(label: String, after_frames: int, after_seconds: float) -> void:
	await _wait_before_capture(after_frames, after_seconds)
	capture(label)

func _auto_capture_burst(label: String, after_frames: int, after_seconds: float, count: int, interval: int) -> void:
	await _wait_before_capture(after_frames, after_seconds)
	for i in count:
		if i > 0:
			for _j in interval:
				await get_tree().process_frame
		var frame_label := "%s-b%03d" % [label, i]
		print("[SCREENSHOT-FRAME] label=%s frame=%d t_ms=%d" % [
			frame_label, Engine.get_process_frames(), Time.get_ticks_msec()
		])
		if not await capture(frame_label, false, false):
			return
	print("[SCREENSHOT-BURST] done=%d label=%s" % [count, label])
	get_tree().quit()

## Capture the current viewport. `label` names the PNG (kebab-case). `quit_after` quits once the
## shot is saved (false from a behavior scene that quits itself). `dump_rects` writes
## <label>.rects.json beside the PNG (capture_rects.gd), announced by `[SCREENSHOT-RECTS]` before the
## saved marker; a failed dump prints `[SCREENSHOT-RECTS] error=<code>` and the shot still saves.
## Returns false when no frame was saved. A draw that never arrives (I078/I080) is forced and polled
## against a hard deadline (capture_flow.gd); on the deadline this prints
## `[SCREENSHOT] error=draw_timeout` and quits with code 1, whatever `quit_after` says.
func capture(label: String, quit_after := true, dump_rects := true) -> bool:
	var flow: CaptureFlow = CaptureFlow.new(
		label, Callable(Time, "get_ticks_msec"), RenderingServer.frame_post_draw, DRAW_TIMEOUT_MS
	)
	flow.error_marker.connect(func(line: String) -> void: print(line))
	flow.mark_ready()
	while flow.tick() == CaptureFlow.State.READY:
		# Draws now (emitting frame_post_draw) instead of waiting for a frame the OS may never
		# composite. No buffer swap: the viewport texture is what gets read, not the screen.
		RenderingServer.force_draw(false)
		if flow.tick() != CaptureFlow.State.READY:
			break
		await get_tree().process_frame
	flow.dispose()
	if flow.state != CaptureFlow.State.DRAWN:
		get_tree().quit(1)
		return false

	_ensure_dir()
	var path := "%s/%s.png" % [SCREENSHOT_DIR, label]
	var img := get_viewport().get_texture().get_image()
	# The window and the canvas actually rendered, for the runner's result: a scene that pins its
	# own canvas renders a canvas that differs from its window (run-capture reports both).
	var win_size: Vector2i = get_window().size
	var canvas_size: Vector2i = img.get_size()
	print("[SCREENSHOT-SIZE] window=%dx%d canvas=%dx%d scale=%.2f label=%s" % [
		win_size.x, win_size.y, canvas_size.x, canvas_size.y, DisplayServer.screen_get_scale(), label
	])
	var err := img.save_png(path)
	if err != OK:
		print("[SCREENSHOT] error=save_failed label=%s code=%d" % [label, err])
	else:
		if dump_rects:
			CaptureRects.write_beside(get_viewport(), canvas_size, label, SCREENSHOT_DIR)
		flow.mark_saved()
		print("[SCREENSHOT] saved=screenshots/%s.png label=%s" % [label, label])

	if quit_after:
		get_tree().quit()
	return err == OK

func _ensure_dir() -> void:
	var abs_dir := ProjectSettings.globalize_path(SCREENSHOT_DIR)
	if not DirAccess.dir_exists_absolute(abs_dir):
		DirAccess.make_dir_recursive_absolute(abs_dir)
		# A dir this autoload creates holds only harness captures (read from disk by the runners,
		# never load()ed by the game): .gdignore keeps Godot from importing them. A screenshots/ that
		# already existed may be the game's own, so it is never touched.
		var ignore := FileAccess.open(abs_dir.path_join(".gdignore"), FileAccess.WRITE)
		if ignore != null:
			ignore.close()

## THE CONTROLS WITNESS (Task 1.12). `--witness=<json>` carries one play-witness entry
## ({action, expect:{path}}). This injects the declared input as REAL input (Input.parse_input_event
## + flush_buffered_events, which reaches the InputMap off-screen) and prints the game's OWN state at
## `expect.path` before and after, for controls-witness-godot.mjs to judge. Only that path is read.
func _run_witness(spec_json: String) -> void:
	var spec: Variant = JSON.parse_string(spec_json)
	if typeof(spec) != TYPE_DICTIONARY:
		print("[WITNESS] error=bad_spec")
		get_tree().quit(1)
		return
	var expect: Dictionary = spec.get("expect", {})
	var path := String(expect.get("path", ""))
	var action: Dictionary = spec.get("action", {})
	# Let the game reach a playable state before reading/injecting (60 frames, as the spike used).
	for _i in 60:
		await get_tree().process_frame
	print("[WITNESS] before=%s" % JSON.stringify(_witness_read(path)))
	await _inject(action)
	print("[WITNESS] after=%s" % JSON.stringify(_witness_read(path)))
	get_tree().quit()

## Read the declared dotted path into a nested Dictionary mirroring the path, so the producer's
## getPath resolves the same leaf. Segment 0 names an autoload singleton (/root/<Name>); the rest are
## property (.get()) / Dictionary steps. A segment that does not resolve yields null — the producer
## treats a null observed as an UNRESOLVED witness, never a pass (a missing var reads as null here,
## which Godot cannot distinguish from a real null, so "did not move a consequence" is the honest read).
func _witness_read(path: String) -> Dictionary:
	var segs := path.split(".", false)
	if segs.is_empty():
		return {}
	var node: Object = get_node_or_null(NodePath("/root/" + segs[0]))
	var value: Variant = _witness_walk(node, segs, 1)
	var nested: Variant = value
	for i in range(segs.size() - 1, -1, -1):
		nested = {segs[i]: nested}
	return nested

func _witness_walk(root: Variant, segs: PackedStringArray, from: int) -> Variant:
	var cur: Variant = root
	for i in range(from, segs.size()):
		if cur == null:
			return null
		if cur is Object:
			cur = (cur as Object).get(segs[i])
		elif cur is Dictionary:
			cur = (cur as Dictionary).get(segs[i])
		else:
			return null
	return cur

## Inject the declared action as REAL input, hold, then release. Godot-4 APIs only
## (get_viewport().get_visible_rect(), Input.warp_mouse) — the spike proved these reach the InputMap.
func _inject(action: Dictionary) -> void:
	var type := String(action.get("type", ""))
	var hold_ms := int(action.get("holdMs", 150))
	if type == "key":
		var down := InputEventKey.new()
		down.keycode = OS.find_keycode_from_string(String(action.get("key", "")))
		down.pressed = true
		_send(down)
		await _hold(hold_ms)
		var up := down.duplicate()
		up.pressed = false
		_send(up)
	elif type == "click" or type == "drag":
		var size := Vector2(get_viewport().get_visible_rect().size)
		var at := Vector2(float(action.get("x", 0.5)), float(action.get("y", 0.5))) * size
		Input.warp_mouse(at)
		_send(_mouse_button(at, true))
		await _hold(hold_ms)
		if type == "drag":
			at = Vector2(float(action.get("toX", 0.5)), float(action.get("toY", 0.5))) * size
			Input.warp_mouse(at)
			var motion := InputEventMouseMotion.new()
			motion.position = at
			_send(motion)
		_send(_mouse_button(at, false))
	await _hold(int(action.get("settleMs", 150)))

func _mouse_button(at: Vector2, pressed: bool) -> InputEventMouseButton:
	var ev := InputEventMouseButton.new()
	ev.button_index = MOUSE_BUTTON_LEFT
	ev.pressed = pressed
	ev.position = at
	return ev

func _send(ev: InputEvent) -> void:
	Input.parse_input_event(ev)
	Input.flush_buffered_events()

func _hold(ms: int) -> void:
	await get_tree().create_timer(maxf(0.0, float(ms) / 1000.0)).timeout
