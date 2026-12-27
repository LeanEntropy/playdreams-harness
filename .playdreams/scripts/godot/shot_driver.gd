extends SceneTree
## Harness-shipped named-shot driver (Godot 4.6+) for run-capture-shot.mjs.
##
## Runs WINDOWED (the headless server's dummy renderer draws nothing), its window started hidden on
## Windows by the runner, with the engine's
## --fixed-fps pinning the frame delta, so N frames are always N * (1/fps) simulated seconds and the
## physics tick count per frame is fixed. Nothing is installed in the project: the runner passes this
## file by absolute path and the shot after a bare `--` (read from OS.get_cmdline_user_args()):
##   godot --path <p> --position 5000,5000 --fixed-fps <fps> --resolution WxH --script <abs>
##         -- --shot=<base64 json> --out=<abs png> --run-id=<token>
## The shot is the RESOLVED definition (godot-shots.mjs resolveShot). Flow: seed the global RNG,
## change to the scene, wait until it is current_scene, pose the camera, run the apply hook, advance
## `frames` frames, force one draw, save the root viewport to --out and quit. Markers:
##   [SHOT-INFO] {json}            versions, sizes and frame counters for the sidecar
##   [SHOT] saved=<path> run_id=<token>
##   [SHOT] error=<code> run_id=<token>   (exit code 1)

const SCENE_WAIT_FRAMES := 120
const DRAW_WAIT_FRAMES := 120
## Beyond any screen. Windows accepts it for a running window; as a START position it is pulled back.
const OFF_SCREEN := Vector2i(-32000, -32000)

var _shot: Dictionary = {}
var _out: String = ""
var _run_id: String = ""
var _phase: String = "boot"
var _wait: int = 0
var _frames_left: int = 0


func _initialize() -> void:
	_parse_args()
	if _shot.is_empty() or _out == "":
		_fail("bad_args")
		return
	seed(int(_shot.get("seed", 0)))
	var vp: Dictionary = _shot.get("viewport", {})
	var size := Vector2i(int(vp.get("width", 1280)), int(vp.get("height", 720)))
	# A project that starts maximised or fullscreen shows its window whatever the runner asks for, and
	# keeps the screen's size: back to a normal window, moved where no screen is. Asked of the display
	# server, since `root` does not know its real mode this early.
	if (
		OS.get_name() == "Windows"
		and DisplayServer.window_get_mode() != DisplayServer.WINDOW_MODE_WINDOWED
	):
		DisplayServer.window_set_mode(DisplayServer.WINDOW_MODE_WINDOWED)
		DisplayServer.window_set_position(OFF_SCREEN)
		DisplayServer.window_set_size(size)
	root.size = size
	var scene_path := String(_shot.get("scene", ""))
	var packed: PackedScene = null
	if ResourceLoader.exists(scene_path):
		packed = load(scene_path) as PackedScene  # validate-allow: security/resource-load-variable
	if packed == null:
		_fail("scene_load_failed:%s" % scene_path)
		return
	if change_scene_to_packed(packed) != OK:
		_fail("instantiate_failed:%s" % scene_path)
		return
	_phase = "pending"


func _process(_delta: float) -> bool:
	match _phase:
		"pending":
			if current_scene == null:
				_wait += 1
				if _wait > SCENE_WAIT_FRAMES:
					_fail("scene_change_timeout")
				return false
			if not _pose_camera() or not _run_apply():
				return false
			_frames_left = int(_shot.get("frames", 0))
			_phase = "advance"
		"advance":
			if _frames_left > 0:
				_frames_left -= 1
				return false
			_phase = "draw"
			_wait = 0
			RenderingServer.frame_post_draw.connect(_on_drawn, CONNECT_ONE_SHOT)
			# Draw now instead of waiting for a frame the OS may never composite for a hidden window.
			RenderingServer.force_draw(false)
		"draw":
			_wait += 1
			if _wait > DRAW_WAIT_FRAMES:
				_fail("draw_timeout")
	return false


func _pose_camera() -> bool:
	var cam_def: Variant = _shot.get("camera")
	if not (cam_def is Dictionary):
		return true
	var cam: Dictionary = cam_def
	if cam.has("node"):
		var node := current_scene.get_node_or_null(NodePath(String(cam["node"])))
		if node is Camera3D:
			(node as Camera3D).make_current()
		elif node is Camera2D:
			(node as Camera2D).make_current()
		else:
			_fail("camera_not_found:%s" % cam["node"])
			return false
		return true
	var pos: Array = cam.get("pos", [])
	if pos.size() == 2:
		var c2 := Camera2D.new()
		current_scene.add_child(c2)
		c2.global_position = Vector2(pos[0], pos[1])
		var z := float(cam.get("zoom", 1.0))
		c2.zoom = Vector2(z, z)
		c2.make_current()
		return true
	var c3 := Camera3D.new()
	current_scene.add_child(c3)
	c3.global_position = Vector3(pos[0], pos[1], pos[2])
	if cam.has("look"):
		var look: Array = cam["look"]
		var target := Vector3(look[0], look[1], look[2])
		var dir := (target - c3.global_position).normalized()
		var up := Vector3.UP if absf(dir.dot(Vector3.UP)) < 0.999 else Vector3.FORWARD
		c3.look_at(target, up)
	if cam.has("fov"):
		c3.fov = float(cam["fov"])
	c3.make_current()
	return true


func _run_apply() -> bool:
	var apply_def: Variant = _shot.get("apply")
	if apply_def == null or String(apply_def) == "":
		return true
	var apply_path := String(apply_def)
	var script := load(apply_path) as GDScript  # validate-allow: security/resource-load-variable
	if script == null:
		_fail("apply_load_failed:%s" % apply_path)
		return false
	var hook: Variant = script.new()
	if not (hook is Object and (hook as Object).has_method("apply")):
		_fail("apply_missing_method:%s" % apply_path)
		return false
	(hook as Object).call("apply", current_scene, _shot)
	return true


func _on_drawn() -> void:
	var img := root.get_texture().get_image()
	DirAccess.make_dir_recursive_absolute(_out.get_base_dir())
	var info := {
		"run_id": _run_id,
		"godot": Engine.get_version_info().get("string", ""),
		"renderer": RenderingServer.get_current_rendering_method(),
		"adapter": RenderingServer.get_video_adapter_name(),
		"window": [root.size.x, root.size.y],
		"canvas": [img.get_width(), img.get_height()],
		"process_frames": Engine.get_process_frames(),
		"physics_frames": Engine.get_physics_frames(),
		"physics_tps": Engine.physics_ticks_per_second,
	}
	print("[SHOT-INFO] %s" % JSON.stringify(info))
	var err := img.save_png(_out)
	if err != OK:
		_fail("save_failed:%d" % err)
		return
	print("[SHOT] saved=%s run_id=%s" % [_out, _run_id])
	_phase = "done"
	quit(0)


func _fail(code: String) -> void:
	print("[SHOT] error=%s run_id=%s" % [code, _run_id])
	_phase = "failed"
	quit(1)


func _parse_args() -> void:
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--shot="):
			var parsed: Variant = JSON.parse_string(
				Marshalls.base64_to_utf8(arg.substr("--shot=".length()))
			)
			if parsed is Dictionary:
				_shot = parsed
		elif arg.begins_with("--out="):
			_out = arg.substr("--out=".length())
		elif arg.begins_with("--run-id="):
			_run_id = arg.substr("--run-id=".length())
