extends Node
## Feature-regression markers, owned by the Screenshot autoload (screenshot.gd), which adds this
## node as its child. Read by .playdreams/scripts/feature-checks.mjs.
##
## EVENT MARKERS. `Screenshot.feature_event(name)` prints `[FEATURE-EVENT] <name> <t_ms> frame=<n>`
## ONLY when a capture flag (`--capture=<label>`) is present, so a shipped game never prints it.
## `t_ms` is Time.get_ticks_msec() (wall clock); `frame` is Engine.get_process_frames(), which under
## `--fixed-fps <n>` is deterministic game time (frame * 1000 / n ms).
##
## HITCH INJECTION. User args (after a bare `--`, OS.get_cmdline_user_args()):
## `--pd-hitch-ms=<n> --pd-hitch-frame=<k>` block ONE process frame for n ms once frame k is reached,
## so a cold-start stall is reproducible under `run-capture.mjs --user-arg`. Both are needed; a
## missing or malformed one leaves the hitch off. n is capped at MAX_HITCH_MS.

const HITCH_MS_ARG := "--pd-hitch-ms="
const HITCH_FRAME_ARG := "--pd-hitch-frame="
const MAX_HITCH_MS := 10000

var events_enabled := false
var hitch_ms := 0
var hitch_frame := -1
var _name_re := RegEx.new()


func _init() -> void:
	_name_re.compile("^[A-Za-z0-9_.:-]{1,64}$")
	set_process(false)


## The hitch pair from user args as Vector2i(ms, frame); Vector2i(0, -1) when off or malformed.
static func parse_hitch(user_args: PackedStringArray) -> Vector2i:
	var ms := 0
	var frame := -1
	for arg in user_args:
		if arg.begins_with(HITCH_MS_ARG):
			var v := arg.substr(HITCH_MS_ARG.length())
			ms = v.to_int() if v.is_valid_int() else 0
		elif arg.begins_with(HITCH_FRAME_ARG):
			var f := arg.substr(HITCH_FRAME_ARG.length())
			frame = f.to_int() if f.is_valid_int() else -1
	if ms <= 0 or frame < 0:
		return Vector2i(0, -1)
	return Vector2i(mini(ms, MAX_HITCH_MS), frame)


func configure(capture_on: bool, user_args: PackedStringArray) -> void:
	events_enabled = capture_on
	var h := parse_hitch(user_args)
	hitch_ms = h.x
	hitch_frame = h.y
	if hitch_ms > 0:
		print("[FEATURE-HITCH] ms=%d frame=%d" % [hitch_ms, hitch_frame])
		set_process(true)


func _process(_delta: float) -> void:
	if Engine.get_process_frames() < hitch_frame:
		return
	set_process(false)
	OS.delay_msec(hitch_ms)
	print("[FEATURE-HITCH] done frame=%d" % Engine.get_process_frames())


func emit_event(event_name: String) -> void:
	if not events_enabled:
		return
	if _name_re.search(event_name) == null:
		print("[FEATURE-EVENT] error=bad_name")
		return
	print("[FEATURE-EVENT] %s %d frame=%d" % [
		event_name, Time.get_ticks_msec(), Engine.get_process_frames()
	])
