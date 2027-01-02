extends Node
## Source 1 of the representative-renderer perf gate (plan v2 §6.1): the in-engine sampler that runs
## inside a PACKAGED, signed TEST BUILD on a real device.
##
## Register it as a NORMAL autoload in project.godot:
##     [autoload]
##     PdDevicePerfProbe="*res://pipeline/device_perf_probe.gd"
##
## THE INSTRUCTION THIS REPLACES, AND THE BUG IT CAUSED. This header used to say "register it as an
## autoload in the test build's export preset". GODOT HAS NO SUCH THING — autoloads live in project
## settings, not in an export preset, so there is no test-only registration to make and the
## instruction was unfollowable. Following the only reading available (a normal autoload) put a
## test-only driver in EVERY build: the editor's F5, a desktop run and the shipped APK alike. The
## player pressed Play and watched the game play itself. An instruction nobody can follow is how
## this shipped, so it is stated plainly here instead.
##
## HOW A TEST-ONLY DRIVER IS ACTUALLY KEPT OUT OF A SHIPPED BUILD — two mechanisms, both real:
##   1. ARMING (what this file uses). The autoload ships everywhere and is INERT unless the launcher
##      arms it on the command line. Costs nothing on a player launch and needs no build variant.
##      This is the right mechanism for a probe, because the perf gate must sample the SAME artifact
##      the store gets — a probe compiled out of the release build measures a build nobody ships.
##   2. CUSTOM EXPORT FEATURE (for a driver that must not exist in the artifact at all). Godot has
##      no per-preset autoload, but it does have per-preset FEATURE TAGS: add a custom feature (e.g.
##      `pd_autoplay`) to the test preset only, and gate on `OS.has_feature("pd_autoplay")`. It is
##      baked in at BUILD time, so it also survives Android dropping an intent extra — which command
##      -line arming does not. Use this for an autoplay/replay driver; use arming for this probe.
## Never re-introduce a third story in which an export preset carries an autoload. It cannot.
##
## WHY THIS FILE EXISTS AT ALL. godot/perf_probe.gd runs under `--headless`, whose DUMMY renderer
## makes every render monitor meaningless — it therefore samples none of them, and says so. The
## monitors below are real ONLY under a hardware renderer, and they are exactly the costs
## footage-derived art inflates: draw calls, primitives, video memory and texture memory. That gap is
## the reason the perf verdict cannot come from the headless probe.
##
## It samples a DISTRIBUTION (p50/p95/p99/max), never an average, and records FIRST-USE stalls from a
## cold start: Godot's resource cache hides a first-play cost on every later play, so a warm run is
## the wrong measurement. The game marks its own moments with
##     get_node("/root/PdDevicePerfProbe").mark("anim:pair-clear")
## and the worst frame inside the window after each mark is attributed to it. With no marks at all
## the probe reports the worst post-boot spike, labelled `unmarked` — an unattributed stall, stated
## as unattributed rather than dressed up as a per-animation number.
##
## Output goes to LOGCAT as chunked [PD_PROBE:perf:<runId>:i/n] lines (probe-markers.mjs), because a
## release-signed APK is not debuggable and its user:// directory cannot be pulled.
##
## THE RUN ID — WHAT IT PROVES AND WHAT IT DOES NOT (adversarial review 2026-08-03, finding #3).
## The harness generates a random run id per launch and hands it to the launched activity; this probe
## echoes it in every marker line and inside the payload, so the harness can tell THIS launch's output
## from a stale buffer, another app, or a second invocation. That is ACCIDENTAL-FAILURE AND
## STALE-EVIDENCE DETECTION — it is NOT attestation. A deliberately broken build reads the same run id
## and can echo it back; no secret the verifier holds can reach a shipped build, so no MAC is possible.
## Do not describe this as authentication anywhere.
##
## HOW THE RUN ID ARRIVES: as a `--pd-run-id=<id>` engine command-line argument, injected by
## `local-launch-smoke.mjs` through the Android launch intent (the `command_line_params` /
## `command_line` string-array extras the Godot Android activity forwards to the engine command line).
## If that channel does not reach this probe on some device or engine build, the payload carries the
## literal run id `none`, the harness's artifact-bound read REFUSES it, and the gate is UNVERIFIABLE —
## never a pass. The fix is to repair the channel, not to relax the requirement.
##
## It ALSO carries Gate 1's device side. conformance_probe.gd is a `SceneTree` script and therefore
## only exists on the headless (source-bound) path; without the block below, the ARTIFACT-bound
## conformance gate would have no producer inside the packaged build and could never pass — a gate
## that structurally cannot pass is not a gate. So this autoload runs the project's own conformance
## driver once, from the same cold start, and prints a [PD_PROBE:conformance:i/n] payload in the
## identical schema. Both gates therefore read one launch of one artifact.

## OPT-IN, AND WHY IT HAS TO BE. This is a normal `[autoload]`, so it is present in EVERY build.
## WITHOUT `--pd-probe` this node is inert: it never samples, never calls `set_process(true)`, and
## never touches the game. WITH it, every capability described above is unchanged, so the device
## gates still pass on the same artifact.
##
## `--pd-run-id=<id>` ALSO arms the probe. That is deliberate and it is a SAFETY property, not a
## convenience: a run id exists only because a harness gate launched this build to read its markers,
## and `local-launch-smoke.mjs`'s launch intent passes the run id WITHOUT `--pd-probe`. A launcher
## that passes the id but not the flag would otherwise produce silence indistinguishable from a
## clean run — the device conformance read would go `unverifiable` instead of failing loudly, which
## is a gate that silently stops gating. Arming on EITHER makes that unreachable by omission.
## No player launch carries either argument.
const ENABLE_FLAG: String = "--pd-probe"
const MARKER_NAME: String = "perf"
const CONFORMANCE_MARKER: String = "conformance"
const CONFORMANCE_DRIVER: String = "res://pipeline/conformance_driver.gd"
const CONFORMANCE_SCENARIOS: Array[String] = [
	"valid_match", "invalid_match", "scoring", "input_lockout", "termination"
]
const CHUNK_LEN: int = 512
## Frames the optional duration-observation pass may take before the probe gives up on it.
const OBSERVE_FRAME_BUDGET: int = 30000
const MARK_WINDOW_S: float = 0.5
const WARMUP_FRAMES: int = 5
## Must equal PROBE_SCHEMA_VERSION in probe-markers.mjs. A mismatch is refused there, not coerced.
const PROBE_SCHEMA_VERSION: int = 2
const NO_RUN_ID: String = "none"
## The id list this probe RAN, digested into the payload's `scenarioSetSha` so the harness can tell a
## probe that sampled a different set from one that sampled the agreed set.
const SAMPLED_MONITORS: Array[String] = [
	"fps", "frameMs", "drawCalls", "primitives", "videoMemMb", "textureMemMb", "staticMemMb"
]

var seconds_target: float = 20.0
var _enabled: bool = false
var _run_id: String = NO_RUN_ID
var _elapsed: float = 0.0
var _frames: int = 0
var _fps: PackedFloat64Array = PackedFloat64Array()
var _frame_ms: PackedFloat64Array = PackedFloat64Array()
var _draw_calls: PackedFloat64Array = PackedFloat64Array()
var _primitives: PackedFloat64Array = PackedFloat64Array()
var _video_mem: PackedFloat64Array = PackedFloat64Array()
var _texture_mem: PackedFloat64Array = PackedFloat64Array()
var _static_mem: PackedFloat64Array = PackedFloat64Array()
var _marks: Array[Dictionary] = []
var _open_mark: Dictionary = {}
var _worst_unmarked_ms: float = 0.0
var _emitted: bool = false


func _ready() -> void:
	# Inert until proven otherwise. `_process` is the sampler AND the only thing that can reach
	# `_emit()`, so leaving it off is what makes a player launch cost nothing at all.
	set_process(false)
	_parse_args()
	if not _enabled:
		## A PLAYER LAUNCH. Say nothing, sample nothing, drive nothing — the board belongs to
		## whoever pressed Play, and it must sit untouched until they tap it. Not even the renderer
		## name is printed: `_renderer_name()` queries RenderingServer, and a probe that announces
		## itself on a player's launch is a probe that is still running.
		return
	set_process(true)
	print("[PD_DEVPERF] sampling for %.1fs on renderer=%s" % [seconds_target, _renderer_name()])
	_run_conformance()


func _run_conformance() -> void:
	## Gate 1, device side. Absence is reported, never faked: if the build carries no driver the
	## payload says so and the comparator scores every claim `untestable`, which counts against
	## coverage and never as a pass.
	if DisplayServer.get_name() == "headless":
		# conformance_probe.gd owns the headless (source-bound) path. Running the driver here too
		# would put a SECOND copy of every observed animation on the same frames as the one being
		# measured, so the two runs would contend and neither number would be clean.
		print("[PD_DEVPERF] headless — conformance_probe.gd owns the source-bound Gate 1 run")
		return
	if not ResourceLoader.exists(CONFORMANCE_DRIVER):
		print("[PD_DEVPERF] no conformance driver at %s — Gate 1 has nothing to drive" % CONFORMANCE_DRIVER)
		return
	var driver_script: Resource = load(CONFORMANCE_DRIVER)
	if driver_script == null:
		return
	var driver: Object = driver_script.new()
	if driver == null or not driver.has_method("run_scenario"):
		return
	if driver is Node:
		add_child(driver)
	if driver.has_method("seed_rng"):
		driver.call("seed_rng", 20260801)
	var scenarios: Dictionary = {}
	var skipped: Array[String] = []
	for id in CONFORMANCE_SCENARIOS:
		var observed: Variant = driver.call("run_scenario", id)
		if typeof(observed) != TYPE_DICTIONARY or (observed as Dictionary).is_empty():
			skipped.append(id)
			continue
		scenarios[id] = observed
	var observed_durations: Dictionary = await _observe_durations(driver)
	for id in observed_durations:
		if scenarios.has(id):
			(scenarios[id] as Dictionary).merge(observed_durations[id] as Dictionary, true)
	# `scenarioSetSha` digests the scenario set this probe was ASKED to run (CONFORMANCE_SCENARIOS) —
	# the harness compares it with its own list. What actually executed is the same set MINUS
	# `notExposed`, which the comparator scores `untestable` and counts against coverage.
	_print_chunked_as(
		CONFORMANCE_MARKER,
		{"schema": 1, "driver": CONFORMANCE_DRIVER, "seed": 20260801, "scenarios": scenarios, "notExposed": skipped},
		CONFORMANCE_SCENARIOS
	)
	if driver is Node:
		(driver as Node).queue_free()


func _observe_durations(driver: Object) -> Dictionary:
	## The optional measurement pass (see conformance_probe.gd's header for the contract). A
	## SYNCHRONOUS `run_scenario` cannot time anything, so a driver answering a duration there can
	## only echo a config constant — which duration-evidence.mjs refuses. This is the device side of
	## the only path that can produce a real timing. Bounded by a frame budget: a driver that never
	## finishes costs frames, never the whole gate.
	if not driver.has_method("observe_durations") or not driver.has_signal("durations_observed"):
		print("[PD_DEVPERF] driver exposes no observe_durations() — every duration claim is untestable")
		return {}
	# One frame first: `_ready` runs while the parent is still setting up children, so nodes added
	# there are refused. After a frame the tree is live.
	await get_tree().process_frame
	var box: Dictionary = {"done": false, "result": {}}
	var on_done := func(result: Dictionary) -> void:
		box["done"] = true
		box["result"] = result
	Signal(driver, "durations_observed").connect(on_done)
	driver.call("observe_durations")
	var waited: int = 0
	while not bool(box["done"]) and waited < OBSERVE_FRAME_BUDGET:
		await get_tree().process_frame
		waited += 1
	if not bool(box["done"]):
		printerr("[PD_DEVPERF] observe_durations did not finish within %d frames — durations untestable" % OBSERVE_FRAME_BUDGET)
		return {}
	return box["result"] as Dictionary


func _parse_args() -> void:
	for arg in OS.get_cmdline_user_args() + OS.get_cmdline_args():
		if arg == ENABLE_FLAG:
			_enabled = true
		elif arg.begins_with("--perf-seconds="):
			var v := float(arg.substr("--perf-seconds=".length()))
			if v > 0.0:
				seconds_target = v
		elif arg.begins_with("--pd-run-id="):
			var id := arg.substr("--pd-run-id=".length()).strip_edges()
			if id != "":
				_run_id = id
				# See ENABLE_FLAG: a run id is a launcher's fingerprint, so it arms the probe on its
				# own. A gate can therefore never go silent because a caller passed one and not the
				# other — which is exactly what local-launch-smoke.mjs's intent does.
				_enabled = true
	if not _enabled:
		return
	if _run_id == NO_RUN_ID:
		print("[PD_DEVPERF] no --pd-run-id reached this build — the harness will refuse this payload")


func _identity(scenario_ids: Array[String]) -> Dictionary:
	## The self-declared build identity every payload carries. SELF-DECLARED is the honest word: the
	## harness checks these fields are present and match what it expected to launch, which catches the
	## wrong build, a drifted scenario set and a schema change — it does not authenticate anything.
	var pkg := ""
	if OS.has_method("get_bundle_id"):
		pkg = String(OS.call("get_bundle_id"))
	if pkg == "":
		pkg = String(ProjectSettings.get_setting("application/config/name", ""))
	return {
		"runId": _run_id,
		"package": pkg,
		"version": String(ProjectSettings.get_setting("application/config/version", "")),
		"probeSchemaVersion": PROBE_SCHEMA_VERSION,
		"scenarioSetSha": _set_sha(scenario_ids),
		# Device wall clock. The harness places it in the launch window with a generous skew
		# tolerance: host and device clocks are independent, so this catches a WEEK-old buffer, not
		# a second-scale discrepancy.
		"launchedAtMs": int(Time.get_unix_time_from_system() * 1000.0),
	}


func _set_sha(ids: Array[String]) -> String:
	## Must match probe-markers.mjs::scenarioSetSha — join on "\n", sha256, first 16 hex chars.
	return "\n".join(PackedStringArray(ids)).sha256_text().substr(0, 16)


func _renderer_name() -> String:
	## The name the verdict module classifies. A dummy/headless or software-GL context is refused
	## there, so this string is load-bearing: it must describe the ACTUAL context, never a guess.
	var ds := DisplayServer.get_name()
	var method := String(ProjectSettings.get_setting("rendering/renderer/rendering_method", "?"))
	var adapter := RenderingServer.get_video_adapter_name()
	return "%s/%s/%s" % [ds, method, adapter]


func mark(label: String) -> void:
	## Open an attribution window. The worst frame inside it is charged to `label` — the FIRST call
	## for a label is the cold one, which is the only one that measures the uncached cost.
	##
	## Callers are GAME code marking its own moments, so this stays safe to call on a player launch:
	## with the probe disarmed there is no `_process` to close the window, and accumulating a
	## dictionary nobody drains is a slow leak. Refuse it instead.
	if not _enabled:
		return
	_open_mark = {
		"label": label,
		"remaining": MARK_WINDOW_S,
		"worstMs": 0.0,
		"cold": not _label_seen(label),
	}


func _label_seen(label: String) -> bool:
	for m in _marks:
		if String(m.get("label", "")) == label:
			return true
	return false


func _process(delta: float) -> void:
	if _emitted:
		return
	_elapsed += delta
	_frames += 1
	var frame_ms := delta * 1000.0
	_sample(frame_ms)
	_charge_stall(frame_ms, delta)
	if _elapsed >= seconds_target:
		_emit()


func _sample(frame_ms: float) -> void:
	_fps.append(Performance.get_monitor(Performance.TIME_FPS))
	_frame_ms.append(frame_ms)
	_draw_calls.append(Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME))
	_primitives.append(Performance.get_monitor(Performance.RENDER_TOTAL_PRIMITIVES_IN_FRAME))
	_video_mem.append(Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED))
	_texture_mem.append(Performance.get_monitor(Performance.RENDER_TEXTURE_MEM_USED))
	_static_mem.append(Performance.get_monitor(Performance.MEMORY_STATIC))


func _charge_stall(frame_ms: float, delta: float) -> void:
	## The first frames after boot are always long (window creation, first draw) and charging them to
	## an animation would be a lie, so they are skipped outright.
	if _frames <= WARMUP_FRAMES:
		return
	if _open_mark.is_empty():
		if frame_ms > _worst_unmarked_ms:
			_worst_unmarked_ms = frame_ms
		return
	if frame_ms > float(_open_mark["worstMs"]):
		_open_mark["worstMs"] = frame_ms
	_open_mark["remaining"] = float(_open_mark["remaining"]) - delta
	if float(_open_mark["remaining"]) <= 0.0:
		_marks.append(_open_mark.duplicate())
		_open_mark = {}


func _emit() -> void:
	_emitted = true
	set_process(false)
	if not _open_mark.is_empty():
		_marks.append(_open_mark.duplicate())
		_open_mark = {}
	var payload := {
		"schema": 1,
		"source": "engine",
		"rendererName": _renderer_name(),
		"framesSampled": _frames,
		"secondsSampled": snappedf(_elapsed, 0.001),
		"fps": _dist(_fps),
		"frameMs": _dist(_frame_ms),
		"drawCalls": _dist(_draw_calls),
		"primitives": _dist(_primitives),
		"videoMemMb": _dist_scaled(_video_mem, 1048576.0),
		"textureMemMb": _dist_scaled(_texture_mem, 1048576.0),
		"staticMemMb": _dist_scaled(_static_mem, 1048576.0),
		"firstUseStallMs": _stalls(),
	}
	_print_chunked(payload)
	print("[PD_DEVPERF] done frames=%d" % _frames)


func _stalls() -> Dictionary:
	var cold: Array = []
	var worst := _worst_unmarked_ms
	var worst_label := "unmarked"
	for m in _marks:
		if not bool(m.get("cold", false)):
			continue
		var ms := float(m.get("worstMs", 0.0))
		cold.append({"label": String(m.get("label", "?")), "worstMs": snappedf(ms, 0.01)})
		if ms > worst:
			worst = ms
			worst_label = String(m.get("label", "?"))
	return {
		"worst": snappedf(worst, 0.01),
		"worstLabel": worst_label,
		"coldMarks": cold,
		"attributed": cold.size() > 0,
	}


func _dist(values: PackedFloat64Array) -> Dictionary:
	return _dist_scaled(values, 1.0)


func _dist_scaled(values: PackedFloat64Array, divisor: float) -> Dictionary:
	if values.is_empty():
		return {"n": 0}
	var sorted := Array(values)
	sorted.sort()
	var total := 0.0
	for v in sorted:
		total += v
	return {
		"n": sorted.size(),
		"p50": _at(sorted, 50, divisor),
		"p95": _at(sorted, 95, divisor),
		"p99": _at(sorted, 99, divisor),
		"max": snappedf(float(sorted[sorted.size() - 1]) / divisor, 0.001),
		"mean": snappedf((total / float(sorted.size())) / divisor, 0.001),
	}


func _at(sorted: Array, p: int, divisor: float) -> float:
	var idx := int(ceil((float(p) / 100.0) * float(sorted.size()))) - 1
	idx = clampi(idx, 0, sorted.size() - 1)
	return snappedf(float(sorted[idx]) / divisor, 0.001)


func _print_chunked(payload: Dictionary) -> void:
	_print_chunked_as(MARKER_NAME, payload, SAMPLED_MONITORS)


func _print_chunked_as(marker: String, payload: Dictionary, scenario_ids: Array[String]) -> void:
	## MUST match probe-markers.mjs exactly — logcat truncates long lines, so the JSON is sliced, and
	## the run id rides in EVERY chunk so a set stitched from two launches is detectable.
	# Identity WINS the merge: a probe payload can never overwrite the fields the harness binds on.
	var doc := payload.duplicate(true)
	doc.merge(_identity(scenario_ids), true)
	var json := JSON.stringify(doc)
	var total := int(ceil(float(json.length()) / float(CHUNK_LEN)))
	if total < 1:
		total = 1
	for i in range(total):
		var start := i * CHUNK_LEN
		var slice_len := mini(CHUNK_LEN, json.length() - start)
		print(
			(
				"[PD_PROBE:%s:%s:%d/%d] %s"
				% [marker, _run_id, i + 1, total, json.substr(start, slice_len)]
			)
		)
