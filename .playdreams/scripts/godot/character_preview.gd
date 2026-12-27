extends SceneTree
## Harness-shipped still pictures of a game's own character (Godot 4.6+) for characters-godot-preview.mjs.
##
## Stays open and waits. Nothing is installed in the project: the studio passes this file by its full
## path, starts it protected (lib/godot-protected-start.mjs) and talks over the process's own pipes.
##   stdin, one JSON object per line: first { code, scene, character, folder }, then one per picture:
##     { id, extension, values, clip, seconds, eye, target, width, height, check }
##   stdout: "[PREVIEW] {json}" with that `code`, so text the game prints is not taken for an answer.
## The main scene is not started and the tree is paused. After each picture the first request is drawn
## once more, unseen: a difference means that the game keeps something between pictures.

const NOISE := "Failed to read the root certificate store."  # the protection itself causes this one
const BACKDROP := Color8(207, 205, 199)
const FOV := 32.0
const ASSETS := ["glb", "gltf", "fbx", "png", "jpg", "jpeg", "webp", "svg", "tga", "bmp", "hdr", "exr"]

class Errors extends Logger:
	var rows: Array = []
	var lock := Mutex.new()

	func _log_error(_f: String, file: String, line: int, code: String, rationale: String, _n: bool, type: int, traces: Array[ScriptBacktrace]) -> void:
		var text := rationale if rationale else code
		if type == ERROR_TYPE_WARNING or text.begins_with(NOISE):
			return
		if traces.size() and traces[0].get_frame_count():
			file = traces[0].get_frame_file(0)
			line = traces[0].get_frame_line(0)
		lock.lock()
		rows.append({"text": text.left(400), "file": file, "line": line})
		rows.resize(mini(rows.size(), 20))
		lock.unlock()

	func take() -> Array:
		lock.lock()
		var all := rows
		rows = []
		lock.unlock()
		return all


var errors := Errors.new()
var reader := Thread.new()
var setup := {}
var stage: SubViewport
var camera: Camera3D
var key_light := DirectionalLight3D.new()
var fill_light := DirectionalLight3D.new()
var packed: PackedScene
var files := {}
var digests := {}
var first := {}
var first_digest := ""
var saved := ""
var queue: Array = []
var busy := false

func _initialize() -> void:
	OS.add_logger(errors)
	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)
	reader.start(_read)

func _say(message: Dictionary) -> void:
	message["code"] = setup["code"]
	print("[PREVIEW] ", JSON.stringify(message))

func _read() -> void:
	# One byte per read: a larger read returns a full buffer without saying how much of it is real.
	var line := PackedByteArray()
	while true:
		var got := OS.read_buffer_from_stdin(1)
		if got.is_empty() or got[0] == 0:
			quit.call_deferred(0)
			return
		if got[0] != 10:
			line.append(got[0])
			continue
		_take.call_deferred(line.get_string_from_utf8())
		line.clear()

func _take(line: String) -> void:
	var message: Dictionary = JSON.parse_string(line)
	if setup.is_empty():
		setup = message
		_open()
		return
	queue.append(message)
	if busy:
		return
	busy = true
	while queue.size():
		var request: Dictionary = queue.pop_front()
		_rest(false)
		var answer := await _draw(request, true)
		var digest: String = answer.get("digest", "")
		answer.erase("digest")
		_say(answer)
		if answer.get("ok") and request.get("check"):
			if first.is_empty():
				first = request
				first_digest = digest
			var again := await _draw(first, false)
			_say({"check": request["id"], "same": again.get("digest", "") == first_digest})
		_rest(true)
	busy = false

func _rest(on: bool) -> void:
	OS.low_processor_usage_mode = on
	OS.low_processor_usage_mode_sleep_usec = 15000
	Engine.max_fps = 60 if on else 0
	RenderingServer.render_loop_enabled = not on

func _open() -> void:
	await process_frame
	paused = true  # the game's own nodes stand still between pictures
	var start_errors := errors.take()
	var bad: Array = []
	_follow(setup["scene"], bad)
	errors.take()
	if bad.is_empty():
		packed = load(setup["scene"]) as PackedScene
		_build_stage()
	_rest(true)
	var version := Engine.get_version_info()
	_say({"ready": true, "version": "%d.%d.%d" % [version.major, version.minor, version.patch], "bad": bad,
		"files": files.keys(), "loaded": packed != null, "errors": errors.take(), "start_errors": start_errors})

## The scene's files and the ones its scripts name, each compared with what Godot stored at its import.
func _follow(path: String, bad: Array) -> void:
	if files.has(path):
		return
	files[path] = true
	var there := FileAccess.file_exists(path)
	if not there and not ResourceLoader.exists(path):
		bad.append({"kind": "missing", "file": path})
		return
	if FileAccess.file_exists(path + ".import"):
		var sidecar := ConfigFile.new()
		sidecar.load(path + ".import")
		if sidecar.get_value("remap", "importer", "") in ["keep", "skip"]:
			return
		var made := PackedStringArray()
		for key: String in sidecar.get_section_keys("remap") if sidecar.has_section("remap") else PackedStringArray():
			if key == "path" or key.begins_with("path."):
				made.append(sidecar.get_value("remap", key))
		if made.is_empty() or not Array(made).all(func(p: String) -> bool: return FileAccess.file_exists(p)):
			bad.append({"kind": "not_imported", "file": path})
			return
		var stored := ConfigFile.new()
		stored.load("res://.godot/imported/%s-%s.md5" % [path.get_file(), path.md5_text()])
		if stored.get_value("", "source_md5", "") != FileAccess.get_md5(path):
			bad.append({"kind": "changed", "file": path})
			return
	elif there and path.get_extension().to_lower() in ASSETS:
		bad.append({"kind": "not_imported", "file": path})
		return
	if path.ends_with(".gd"):
		var named := RegEx.create_from_string("[\"']((?:res|uid)://[^\"']+)[\"']")
		for hit in named.search_all(FileAccess.get_file_as_string(path)):
			var other := _path_of(hit.get_string(1))
			if other.get_extension() and (FileAccess.file_exists(other) or ResourceLoader.exists(other)):
				_follow(other, bad)
	for row in ResourceLoader.get_dependencies(path):
		var other := row.get_slice("::", 2) if row.contains("::") else row
		_follow(_path_of(other), bad)

func _path_of(path: String) -> String:
	if not path.begins_with("uid://"):
		return path
	var id := ResourceUID.text_to_id(path)
	return ResourceUID.get_id_path(id) if ResourceUID.has_id(id) else path

func _build_stage() -> void:
	stage = SubViewport.new()
	stage.own_world_3d = true
	stage.render_target_update_mode = SubViewport.UPDATE_DISABLED
	stage.msaa_3d = Viewport.MSAA_4X
	root.add_child(stage)
	var world := WorldEnvironment.new()
	world.environment = Environment.new()
	world.environment.background_mode = Environment.BG_COLOR
	world.environment.background_color = BACKDROP
	world.environment.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	world.environment.ambient_light_color = Color(0.5, 0.5, 0.49)
	stage.add_child(world)
	key_light.light_energy = 1.1
	stage.add_child(key_light)
	fill_light.light_energy = 0.35
	stage.add_child(fill_light)
	camera = Camera3D.new()
	camera.fov = FOV
	stage.add_child(camera)
	camera.current = true

func _nodes(actor: Node) -> Array:
	return [actor] + actor.find_children("*", "", true, false)

func _draw(request: Dictionary, save: bool) -> Dictionary:
	errors.take()
	stage.size = Vector2i(int(request["width"]), int(request["height"]))
	var actor := packed.instantiate()
	stage.add_child(actor)
	actor.process_mode = Node.PROCESS_MODE_DISABLED
	var answer := await _picture(actor, request, save)
	var broken := errors.take()  # Godot draws on after an error, so the picture is withheld
	if broken.size():
		answer = {"error": "script", "errors": broken}
	actor.free()
	answer["id"] = request["id"]
	return answer

func _picture(actor: Node, request: Dictionary, save: bool) -> Dictionary:
	var all := _nodes(actor)
	if request["clip"]:
		var player: AnimationPlayer = null
		for node in all:
			if node is AnimationPlayer and node.has_animation(request["clip"]):
				player = node
		if player == null:
			return {"error": "no_clip"}
		player.play(request["clip"])
		player.seek(request["seconds"], true)
		player.pause()
	var found := false
	for node in all:
		if node.has_method("playdreams_extension_id") and node.has_method("playdreams_apply") and String(node.playdreams_extension_id()) == request["extension"]:
			found = true
			node.playdreams_apply(request["values"].duplicate(true), request["seconds"])
	if not found:
		return {"error": "no_component"}
	# Two whole frames, so that queued work (skeletons, transforms) is done, then the bones are applied
	# explicitly. After one frame a later picture can show the character without its pose, with no error.
	await process_frame
	await process_frame
	for node in _nodes(actor):
		if node is Skeleton3D:
			node.force_update_all_bone_transforms()
	_aim(actor, request)
	stage.render_target_update_mode = SubViewport.UPDATE_ONCE
	RenderingServer.force_draw(false)
	var image := stage.get_texture().get_image()
	if image != null and not image.is_empty():
		image.convert(Image.FORMAT_RGB8)
	var data := image.get_data() if image != null else PackedByteArray()
	if data.is_empty() or _flat(data):
		return {"error": "blank"}
	var hash := HashingContext.new()
	hash.start(HashingContext.HASH_SHA256)
	hash.update(data)
	var answer := {"ok": true, "digest": hash.finish().hex_encode()}
	if save:
		DirAccess.remove_absolute(saved)  # the studio removes nothing in here while the game runs
		saved = "%s/%s.png" % [setup["folder"], request["id"]]
		if image.save_png(saved) != OK:
			return {"error": "not_saved"}
	answer.merge(_model(actor))
	return answer

func _flat(data: PackedByteArray) -> bool:
	var same := 0
	for value: int in {data[0]: true, data[1]: true, data[2]: true}:
		same += data.count(value)
	return same == data.size()

## The published model behind this scene and a checksum of its bytes as they are now.
func _model(actor: Node) -> Dictionary:
	# A scene that inherits the model carries its own path, so the followed files count too.
	var paths: Array = _nodes(actor).map(func(node: Node) -> String: return node.scene_file_path) + files.keys()
	paths = paths.filter(func(path: String) -> bool: return path.get_extension() in ["glb", "gltf"])
	var own := paths.filter(func(path: String) -> bool: return path.get_file().begins_with(setup["character"] + "."))
	var used: String = (own + paths + [""])[0]
	if used and not digests.has(used):
		digests[used] = FileAccess.get_sha256(used)
	return {"model": digests.get(used, ""), "path": used}

func _aim(actor: Node, request: Dictionary) -> void:
	var box := AABB()
	var any := false
	for node in _nodes(actor):
		if node is VisualInstance3D and not node is Light3D and node.is_visible_in_tree():
			var part: AABB = node.global_transform * node.get_aabb()
			box = box.merge(part) if any else part
			any = true
	var size := maxf(box.size.length(), 0.001)
	var target := box.get_center()
	var eye := target + Vector3(0.82, 0.22, 0.53) * size * 2.05
	if request.get("eye") and request.get("target"):
		eye = Vector3(request["eye"][0], request["eye"][1], request["eye"][2])
		target = Vector3(request["target"][0], request["target"][1], request["target"][2])
	var up := Vector3.BACK if (target - eye).normalized().abs().is_equal_approx(Vector3.UP) else Vector3.UP
	camera.look_at_from_position(eye, target, up)
	var away := eye.distance_to(box.get_center())
	camera.near = maxf(maxf(away - size * 2.0, away * 0.01), 0.001)
	camera.far = away + size * 4.0
	# The light follows the camera's side, so the character is lit from every angle.
	key_light.rotation = Vector3(deg_to_rad(-45), camera.rotation.y - deg_to_rad(30), 0)
	fill_light.rotation = Vector3(deg_to_rad(-20), camera.rotation.y + deg_to_rad(130), 0)
	# Else Godot hands these to the renderer a frame later, and every picture has the last one's camera.
	for node: Node3D in [camera, key_light, fill_light]:
		node.force_update_transform()
