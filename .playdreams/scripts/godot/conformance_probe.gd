extends SceneTree
## Layer C replay driver, headless side (plan v2 §5.1). Loads the PROJECT's own conformance driver,
## runs the golden scenarios against it with a seeded RNG, and writes the observed run.
##
##   godot --headless --path <project> --script <abs path to this file>
##         --out=<abs path to conformance-run.json> [--driver=res://…] [--scenarios=a,b]
##
## The driver contract is deliberately the SAME one the generated GUT suite reads, so Layer B and
## Layer C grade the identical surface and cannot drift:
##     func seed_rng(seed: int) -> void
##     func run_scenario(id: String) -> Dictionary   # field -> value, keyed by the trace's `field`
## A scenario the driver does not implement must return an EMPTY dictionary. It must never return a
## plausible-looking default: an absent observation is scored `untestable` by the comparator, which
## counts against coverage, while a fabricated one would be scored `pass`.
##
## OPTIONAL, and the only way a DURATION claim can be answered at all:
##     signal durations_observed(result: Dictionary)   # { scenarioId: { field: observation } }
##     func observe_durations() -> void                # coroutine; emits the signal when finished
## `run_scenario` is synchronous, so it cannot time anything — a driver answering a duration there
## can only echo a config constant, and duration-evidence.mjs refuses exactly that. The observation
## must carry a named clock and two edges on it (`valueS`, `evidence:"observed"`, `startS`, `endS`,
## `frames`, `source`); anything else is scored `untestable`. A driver without this pair is not
## broken — its duration rows are simply untestable, which is the honest verdict, never a pass.
##
## This path is SOURCE-bound. conformance-run.mjs labels it binding:"source" and refuses to let it
## satisfy the artifact-bound gate; the artifact answer comes from the packaged build on a device.
##
## The run identity below (`runId`, `package`, `version`, `probeSchemaVersion`, `scenarioSetSha`) is
## the SAME payload identity the packaged-build probe prints, so both bindings are read with one
## schema. On this path the harness spawns the process itself and reads the file it named, so the run
## id is a freshness/mix-up check on our own invocation — it is not, and is never described as,
## attestation of anything (see probe-markers.mjs' header for why no MAC is possible on either path).

const DEFAULT_DRIVER: String = "res://pipeline/conformance_driver.gd"
## Must equal PROBE_SCHEMA_VERSION in probe-markers.mjs.
const PROBE_SCHEMA_VERSION: int = 2
const NO_RUN_ID: String = "none"
## Frames the optional duration-observation pass may take before the probe gives up on it. Generous
## (several animations, each with a settle window) but finite: a hung driver must not hang the gate.
const OBSERVE_FRAME_BUDGET: int = 30000
## The scenario set trace-golden.mjs emits. Kept in sync BY NAME with SCENARIOS there, so a scenario
## added to Layer B is asked of Layer C too.
const DEFAULT_SCENARIOS: Array[String] = [
	"valid_match", "invalid_match", "scoring", "input_lockout", "termination"
]

var _out_path: String = "conformance-run.json"
var _driver_path: String = DEFAULT_DRIVER
var _scenarios: PackedStringArray = PackedStringArray(DEFAULT_SCENARIOS)
var _seed: int = 20260801
var _run_id: String = NO_RUN_ID


func _initialize() -> void:
	_parse_args()
	# NOTE: a variable-path `load()` is unavoidable here and is the one place it is correct — the
	# driver is supplied BY THE PROJECT under test, so it cannot be preloaded by this harness file.
	var driver_script: Resource = load(_driver_path)
	if driver_script == null:
		_fail("driver_not_found:%s" % _driver_path)
		return
	var driver: Object = driver_script.new()
	if driver == null:
		_fail("driver_instantiate_failed:%s" % _driver_path)
		return
	if driver is Node:
		root.add_child(driver)
	if driver.has_method("seed_rng"):
		driver.call("seed_rng", _seed)
	if not driver.has_method("run_scenario"):
		_fail("driver_missing_run_scenario:%s" % _driver_path)
		return

	var scenarios: Dictionary = {}
	var skipped: Array[String] = []
	for id in _scenarios:
		var observed: Variant = driver.call("run_scenario", id)
		if typeof(observed) != TYPE_DICTIONARY or (observed as Dictionary).is_empty():
			skipped.append(id)
			continue
		scenarios[id] = observed
	var observed_durations: Dictionary = await _observe_durations(driver)
	for id in observed_durations:
		if scenarios.has(id):
			(scenarios[id] as Dictionary).merge(observed_durations[id] as Dictionary, true)
	var pkg := ""
	if OS.has_method("get_bundle_id"):
		pkg = String(OS.call("get_bundle_id"))
	if pkg == "":
		pkg = String(ProjectSettings.get_setting("application/config/name", ""))
	_write(
		{
			"schema": 1,
			"binding": "source",
			"driver": _driver_path,
			"seed": _seed,
			"runId": _run_id,
			"package": pkg,
			"version": String(ProjectSettings.get_setting("application/config/version", "")),
			"probeSchemaVersion": PROBE_SCHEMA_VERSION,
			# Digest of the scenario set this run was ASKED for; `notExposed` is the executed delta.
			# Identical rule to probe-markers.mjs::scenarioSetSha — join on "\n", sha256, 16 hex.
			"scenarioSetSha": "\n".join(_scenarios).sha256_text().substr(0, 16),
			"launchedAtMs": int(Time.get_unix_time_from_system() * 1000.0),
			"scenarios": scenarios,
			# Named, not hidden: a scenario the build did not expose is the comparator's
			# `untestable`, and coverage is supposed to drop when it happens.
			"notExposed": skipped,
		}
	)
	print("[PD_CONFORMANCE] scenarios=%d notExposed=%d out=%s" % [scenarios.size(), skipped.size(), _out_path])
	quit(0)


func _observe_durations(driver: Object) -> Dictionary:
	## Awaits the driver's optional measurement pass. Bounded by a frame budget rather than an
	## `await` on the signal alone, so a driver that emits synchronously — or never emits at all —
	## costs a bounded number of frames instead of hanging the probe forever.
	if not driver.has_method("observe_durations") or not driver.has_signal("durations_observed"):
		print("[PD_CONFORMANCE] driver exposes no observe_durations() — every duration claim is untestable")
		return {}
	# One frame first: inside `_initialize` the root is still being set up, so nodes added there have
	# no SceneTree yet and `add_child` is refused. After a frame the tree is live.
	await process_frame
	var box: Dictionary = {"done": false, "result": {}}
	var on_done := func(result: Dictionary) -> void:
		box["done"] = true
		box["result"] = result
	Signal(driver, "durations_observed").connect(on_done)
	driver.call("observe_durations")
	var waited: int = 0
	while not bool(box["done"]) and waited < OBSERVE_FRAME_BUDGET:
		await process_frame
		waited += 1
	if not bool(box["done"]):
		printerr("[PD_CONFORMANCE] observe_durations did not finish within %d frames — durations untestable" % OBSERVE_FRAME_BUDGET)
		return {}
	return box["result"] as Dictionary


func _parse_args() -> void:
	for arg in OS.get_cmdline_user_args() + OS.get_cmdline_args():
		if arg.begins_with("--out="):
			_out_path = arg.substr("--out=".length())
		elif arg.begins_with("--driver="):
			_driver_path = arg.substr("--driver=".length())
		elif arg.begins_with("--seed="):
			_seed = int(arg.substr("--seed=".length()))
		elif arg.begins_with("--pd-run-id="):
			var id := arg.substr("--pd-run-id=".length()).strip_edges()
			if id != "":
				_run_id = id
		elif arg.begins_with("--scenarios="):
			var raw := arg.substr("--scenarios=".length())
			if raw != "":
				_scenarios = PackedStringArray(raw.split(","))


func _write(doc: Dictionary) -> void:
	var f := FileAccess.open(_out_path, FileAccess.WRITE)
	if f == null:
		_fail("write_failed:%s code=%d" % [_out_path, FileAccess.get_open_error()])
		return
	f.store_string(JSON.stringify(doc, "  "))
	f.close()


func _fail(reason: String) -> void:
	printerr("[PD_CONFORMANCE] error=%s" % reason)
	quit(1)
