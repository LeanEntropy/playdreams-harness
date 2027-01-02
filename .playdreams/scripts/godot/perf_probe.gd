extends SceneTree
## Harness-shipped headless performance probe (Godot 4.6+).
##
## Run via run-perf.mjs — the probe's own args follow a bare `--`, so the engine never reads them
## (`--scene` is also an engine option) and the probe reads OS.get_cmdline_user_args() only:
##   godot --headless --path <project> --script <abs path to this file>
##         -- [--scene=res://x.tscn] --run-id=<token> --frames=180 --out=<abs path>
##
## SCOPE: a headless CPU/logic/memory regression proxy. The headless server uses a
## DUMMY renderer, so frame/GPU render time is NOT meaningful and is deliberately
## NOT sampled. We sample only monitors that are real headless:
##   TIME_PROCESS, TIME_PHYSICS_PROCESS, MEMORY_STATIC,
##   OBJECT_NODE_COUNT, OBJECT_ORPHAN_NODE_COUNT
## Real web/GPU frame-time measurement is a future hook (a windowed/web capture run),
## intentionally NOT built here.
##
## The probe changes to the project's main scene (or the --scene screen) with
## change_scene_to_packed, waits until it is current_scene (polled each frame — the same on 4.6+,
## no reliance on a version-specific signal), then samples every frame for N frames. It writes
## perf-metrics.json: avg/p95 process+physics ms, peak static MB, max node/orphan counts, the run
## id it was handed, and one row per ABSOLUTE elapsed second in "seconds" (`s` = whole seconds since
## the scene became current; a second with no frame — a stall — has no row; the last row, which the
## run ends inside, is `partial`). A --scene that will not load prints
## "[PERF_PROBE] error=scene_load_failed:<path>" and writes no metrics.

const SCENE_WAIT_FRAMES := 120

var _frames_target: int = 180
var _out_path: String = "res://perf-metrics.json"
var _scene_arg: String = ""
## Echoed into the metrics so the runner can tell this run's file from a leftover.
var _run_id: String = ""
var _scene_path: String = ""
var _pending: bool = false
var _wait_frames: int = 0
var _failed: bool = false
var _frames_run: int = 0
var _t0_ms: int = 0
var _seconds: Array[Dictionary] = []
var _sec_index: int = -1
var _sec: Dictionary = {}
var _proc_ms: PackedFloat64Array = PackedFloat64Array()
var _phys_ms: PackedFloat64Array = PackedFloat64Array()
var _peak_static_mem: float = 0.0
var _max_nodes: int = 0
var _max_orphans: int = 0
var _booted: bool = false


func _initialize() -> void:
	_parse_args()
	_scene_path = _scene_arg
	if _scene_path == "":
		_scene_path = String(ProjectSettings.get_setting("application/run/main_scene", ""))
	if _scene_path == "":
		_emit_error("no_main_scene")
		return
	var packed: PackedScene = null
	if ResourceLoader.exists(_scene_path):
		packed = load(_scene_path) as PackedScene
	if packed == null:
		var kind := "scene_load_failed" if _scene_arg != "" else "load_failed"
		_emit_error("%s:%s" % [kind, _scene_path])
		return
	var err := change_scene_to_packed(packed)
	if err != OK:
		_emit_error("instantiate_failed:%s code=%d" % [_scene_path, err])
		return
	_pending = true


func _process(_delta: float) -> bool:
	if _failed:
		return true
	if _pending:
		# The change is deferred: sample only once the screen IS current_scene.
		if current_scene != null:
			_pending = false
			_booted = true
			_t0_ms = Time.get_ticks_msec()
			print("[PERF_PROBE] booted scene=%s frames=%d" % [_scene_path, _frames_target])
			return false
		_wait_frames += 1
		if _wait_frames > SCENE_WAIT_FRAMES:
			_emit_error("scene_change_timeout:%s" % _scene_path)
			return true
		return false
	if not _booted:
		return true
	_sample()
	_frames_run += 1
	if _frames_run >= _frames_target:
		_finish()
		return true  # request quit
	return false


func _physics_process(_delta: float) -> bool:
	# Keep the physics tick alive so TIME_PHYSICS_PROCESS reflects real work.
	return false


func _parse_args() -> void:
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--frames="):
			var n := int(arg.substr("--frames=".length()))
			if n > 0:
				_frames_target = n
		elif arg.begins_with("--out="):
			var p := arg.substr("--out=".length())
			if p != "":
				_out_path = p
		elif arg.begins_with("--scene="):
			_scene_arg = arg.substr("--scene=".length())
		elif arg.begins_with("--run-id="):
			_run_id = arg.substr("--run-id=".length())


func _sample() -> void:
	# Performance monitors return seconds for the TIME_* family; convert to ms.
	var proc := Performance.get_monitor(Performance.TIME_PROCESS) * 1000.0
	var phys := Performance.get_monitor(Performance.TIME_PHYSICS_PROCESS) * 1000.0
	_proc_ms.append(proc)
	_phys_ms.append(phys)
	var mem := Performance.get_monitor(Performance.MEMORY_STATIC)
	if mem > _peak_static_mem:
		_peak_static_mem = mem
	var nodes := int(Performance.get_monitor(Performance.OBJECT_NODE_COUNT))
	if nodes > _max_nodes:
		_max_nodes = nodes
	var orphans := int(Performance.get_monitor(Performance.OBJECT_ORPHAN_NODE_COUNT))
	if orphans > _max_orphans:
		_max_orphans = orphans
	_bucket(proc, phys, mem, nodes, orphans)


## Fold one frame into its ABSOLUTE elapsed second. Moving to a later second closes the open row; a
## jump of more than one second leaves the skipped seconds without a row (a stall).
func _bucket(proc: float, phys: float, mem: float, nodes: int, orphans: int) -> void:
	var idx: int = int(float(Time.get_ticks_msec() - _t0_ms) / 1000.0)
	if idx != _sec_index:
		_close_second(false)
		_sec_index = idx
	if _sec.is_empty():
		_sec = {"n": 0, "proc_sum": 0.0, "proc_max": 0.0, "phys_sum": 0.0, "phys_max": 0.0,
			"mem": 0.0, "nodes": 0, "orphans": 0}
	_sec["n"] = int(_sec["n"]) + 1
	_sec["proc_sum"] = float(_sec["proc_sum"]) + proc
	_sec["proc_max"] = maxf(float(_sec["proc_max"]), proc)
	_sec["phys_sum"] = float(_sec["phys_sum"]) + phys
	_sec["phys_max"] = maxf(float(_sec["phys_max"]), phys)
	_sec["mem"] = maxf(float(_sec["mem"]), mem)
	_sec["nodes"] = maxi(int(_sec["nodes"]), nodes)
	_sec["orphans"] = maxi(int(_sec["orphans"]), orphans)


## Emit the open second as one row (max + mean per timing monitor, peak for the rest). `partial`
## marks the row the run ended inside: it did not cover a whole second. A run under 1 s is one row.
func _close_second(partial: bool) -> void:
	if _sec.is_empty():
		return
	var n := float(_sec["n"])
	_seconds.append({
		"s": _sec_index,
		"frames": int(_sec["n"]),
		"partial": partial,
		"processMsMax": _round4(float(_sec["proc_max"])),
		"processMsMean": _round4(float(_sec["proc_sum"]) / n),
		"physicsMsMax": _round4(float(_sec["phys_max"])),
		"physicsMsMean": _round4(float(_sec["phys_sum"]) / n),
		"staticMemMB": _round4(float(_sec["mem"]) / 1048576.0),
		"nodeCount": int(_sec["nodes"]),
		"orphanNodes": int(_sec["orphans"]),
	})
	_sec = {}


func _avg(values: PackedFloat64Array) -> float:
	if values.is_empty():
		return 0.0
	var total := 0.0
	for v in values:
		total += v
	return total / float(values.size())


func _p95(values: PackedFloat64Array) -> float:
	if values.is_empty():
		return 0.0
	var sorted := Array(values)
	sorted.sort()
	# Nearest-rank p95: index of the value at the 95th percentile.
	var idx := int(ceil(0.95 * sorted.size())) - 1
	idx = clampi(idx, 0, sorted.size() - 1)
	return sorted[idx]


func _finish() -> void:
	_close_second(true)
	var metrics := {
		"schema": 1,
		"framesRequested": _frames_target,
		"framesSampled": _frames_run,
		"processMsAvg": _round4(_avg(_proc_ms)),
		"processMsP95": _round4(_p95(_proc_ms)),
		"physicsMsAvg": _round4(_avg(_phys_ms)),
		"physicsMsP95": _round4(_p95(_phys_ms)),
		"peakStaticMemMB": _round4(_peak_static_mem / 1048576.0),
		"maxNodeCount": _max_nodes,
		"maxOrphanNodes": _max_orphans,
		"renderMs": null,  # NOT measured headless (dummy renderer); future windowed/web hook.
		"scene": null,
		"runId": _run_id,
		"seconds": _seconds,
	}
	if _scene_arg != "":
		metrics["scene"] = _scene_arg
	_write_metrics(metrics)
	print("[PERF_PROBE] done frames=%d out=%s" % [_frames_run, _out_path])


func _write_metrics(metrics: Dictionary) -> void:
	var f := FileAccess.open(_out_path, FileAccess.WRITE)
	if f == null:
		_emit_error("write_failed:%s code=%d" % [_out_path, FileAccess.get_open_error()])
		return
	f.store_string(JSON.stringify(metrics, "  "))
	f.close()


func _round4(v: float) -> float:
	return snappedf(v, 0.0001)


func _emit_error(reason: String) -> void:
	_failed = true
	printerr("[PERF_PROBE] error=%s" % reason)
	quit(1)
