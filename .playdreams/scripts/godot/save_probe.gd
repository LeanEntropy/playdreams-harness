extends SceneTree
## Harness-shipped save+readback probe (Godot 4.6+). Run via run-save-probe.mjs, twice, as
## two SEPARATE processes on the SAME isolated user:// root. The probe's own args follow a bare `--`:
##   godot --headless --path <project> --script <abs path to this file> -- --phase=save|load
##         --run-id=<token> --out=<abs path> --target=<res://x.gd | /root/Node>
##         --snapshot=<method> --save=<method> --load=<method> [--mutate=<method>]
##
## phase=save: boot the main scene, digest snapshot() (fresh), call mutate() if declared, digest
##   snapshot() again (the state being saved), call save(), write both digests.
## phase=load: boot the main scene, call load(), digest snapshot() (the reconstructed state).
## phase=views (run-save-probe.mjs --views, A34): boot, digest snapshot(), then per --views name call
##   open(name) on --view-target, settle, close(name), settle, digest again; writes every digest. A
##   read-only view that changes the domain state shows as a digest that differs from the first.
## The runner compares the two processes' digests; a file on disk is never the evidence.
##
## The digest is sha256 over a canonical text of the snapshot: dictionary keys sorted, a float with
## no fractional part written as an int (a JSON round-trip turns 5 into 5.0). Hook methods may be
## coroutines. Any failure prints "[SAVE_PROBE] error=<reason>", writes {runId, phase, error} and
## quits 1 — the runner reads that as unverifiable, never as a pass.

const SETTLE_FRAMES := 5
const SCENE_WAIT_FRAMES := 120

var _phase: String = ""
var _run_id: String = ""
var _out_path: String = ""
var _target_ref: String = ""
var _methods: Dictionary = {"snapshot": "", "save": "", "load": "", "mutate": "", "open": "", "close": ""}
var _view_target_ref: String = ""
var _views: PackedStringArray = PackedStringArray()
var _pending: bool = false
var _wait: int = 0
var _started: bool = false
var _done: bool = false


func _initialize() -> void:
	_parse_args()
	if _phase != "save" and _phase != "load" and _phase != "views":
		_fail("bad_phase:%s" % _phase)
		return
	var main_scene := String(ProjectSettings.get_setting("application/run/main_scene", ""))
	if main_scene == "":
		return  # no main scene: autoloads alone carry the game state
	var packed: PackedScene = null
	if ResourceLoader.exists(main_scene):
		packed = load(main_scene) as PackedScene
	if packed == null:
		_fail("load_failed:%s" % main_scene)
		return
	if change_scene_to_packed(packed) != OK:
		_fail("instantiate_failed:%s" % main_scene)
		return
	_pending = true


func _process(_delta: float) -> bool:
	if _done:
		return true
	if _pending:
		if current_scene == null:
			_wait += 1
			if _wait > SCENE_WAIT_FRAMES:
				_fail("scene_change_timeout")
			return _done
		_pending = false
		_wait = 0
	_wait += 1
	if not _started and _wait >= SETTLE_FRAMES:
		_started = true
		_run()
	return _done


func _parse_args() -> void:
	for arg in OS.get_cmdline_user_args():
		var eq := arg.find("=")
		if not arg.begins_with("--") or eq == -1:
			continue
		var key := arg.substr(2, eq - 2)
		var value := arg.substr(eq + 1)
		if key == "phase":
			_phase = value
		elif key == "run-id":
			_run_id = value
		elif key == "out":
			_out_path = value
		elif key == "target":
			_target_ref = value
		elif key == "view-target":
			_view_target_ref = value
		elif key == "views":
			_views = value.split(",", false)
		elif _methods.has(key):
			_methods[key] = value


func _run() -> void:
	var target: Object = await _resolve_target(_target_ref)
	if target == null:
		return
	if _phase == "views":
		await _run_views(target)
		return
	for key in ["snapshot", _phase]:
		var m := String(_methods[key])
		if m == "" or not target.has_method(m):
			_fail("hook_missing:%s=%s" % [key, m])
			return
	var result := {"runId": _run_id, "phase": _phase}
	if _phase == "save":
		result["freshDigest"] = _digest(await target.call(String(_methods["snapshot"])))
		var mutate := String(_methods["mutate"])
		if mutate != "":
			if not target.has_method(mutate):
				_fail("hook_missing:mutate=%s" % mutate)
				return
			await target.call(mutate)
		result["digest"] = _digest(await target.call(String(_methods["snapshot"])))
		await target.call(String(_methods["save"]))
	else:
		await target.call(String(_methods["load"]))
		result["digest"] = _digest(await target.call(String(_methods["snapshot"])))
	await process_frame
	if _write(result):
		print("[SAVE_PROBE] done phase=%s digest=%s" % [_phase, result["digest"]])
		_done = true
		quit(0)


func _resolve_target(ref: String) -> Object:
	if ref.begins_with("res://"):
		var script := load(ref) as GDScript
		if script == null:
			_fail("target_load_failed:%s" % ref)
			return null
		var obj: Object = script.new()
		if obj is Node:
			root.add_child(obj as Node)
			await process_frame
		return obj
	var node := root.get_node_or_null(NodePath(ref))
	if node == null:
		_fail("target_missing:%s" % ref)
	return node


func _run_views(state: Object) -> void:
	var snap := String(_methods["snapshot"])
	if snap == "" or not state.has_method(snap):
		_fail("hook_missing:snapshot=%s" % snap)
		return
	var ui: Object = state
	if _view_target_ref != "" and _view_target_ref != _target_ref:
		ui = await _resolve_target(_view_target_ref)
		if ui == null:
			return
	for key in ["open", "close"]:
		var m := String(_methods[key])
		if m == "" or not ui.has_method(m):
			_fail("hook_missing:%s=%s" % [key, m])
			return
	if _views.is_empty():
		_fail("no_views")
		return
	var result := {"runId": _run_id, "phase": _phase, "digest": _digest(await state.call(snap))}
	var per_view := {}
	for view in _views:
		await ui.call(String(_methods["open"]), view)
		await _settle()
		await ui.call(String(_methods["close"]), view)
		await _settle()
		per_view[view] = _digest(await state.call(snap))
	result["views"] = per_view
	if _write(result):
		print("[SAVE_PROBE] done phase=views views=%d" % per_view.size())
		_done = true
		quit(0)


func _settle() -> void:
	for _i in SETTLE_FRAMES:
		await process_frame


func _digest(state: Variant) -> String:
	return _canon(state).sha256_text()


func _canon(v: Variant) -> String:
	var t := typeof(v)
	if t == TYPE_DICTIONARY:
		var d: Dictionary = v
		var pairs := PackedStringArray()
		for k in d.keys():
			pairs.append("%s:%s" % [_canon(k), _canon(d[k])])
		pairs.sort()
		return "{%s}" % ",".join(pairs)
	# TYPE_PACKED_BYTE_ARRAY..TYPE_PACKED_STRING_ARRAY: the scalar packed arrays.
	if t == TYPE_ARRAY or (t >= TYPE_PACKED_BYTE_ARRAY and t <= TYPE_PACKED_STRING_ARRAY):
		var parts := PackedStringArray()
		for item in v:
			parts.append(_canon(item))
		return "[%s]" % ",".join(parts)
	if t == TYPE_FLOAT:
		var f: float = v
		if is_finite(f) and f == floorf(f) and absf(f) < 9.0e15:
			return str(int(f))
		return var_to_str(f)
	if t == TYPE_STRING_NAME:
		return var_to_str(String(v))
	return var_to_str(v)


func _write(result: Dictionary) -> bool:
	if _out_path == "":
		_fail("no_out_path")
		return false
	var f := FileAccess.open(_out_path, FileAccess.WRITE)
	if f == null:
		_fail("write_failed:%s code=%d" % [_out_path, FileAccess.get_open_error()])
		return false
	f.store_string(JSON.stringify(result))
	f.close()
	return true


func _fail(reason: String) -> void:
	if _done:
		return
	_done = true
	printerr("[SAVE_PROBE] error=%s" % reason)
	if _out_path != "":
		var f := FileAccess.open(_out_path, FileAccess.WRITE)
		if f != null:
			f.store_string(JSON.stringify({"runId": _run_id, "phase": _phase, "error": reason}))
			f.close()
	quit(1)
